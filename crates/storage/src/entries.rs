use crate::{check_updated, next_revision, unavailable, write_failed, Store};
use deskplan_core::agenda::overlaps;
use deskplan_core::{CandidateIntent, CandidateKind, Entry, Proposal, Receipt};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Confirmation {
    pub source_id: String,
    pub source_rev: i64,
    pub proposal: Proposal,
    pub target: Option<(String, i64)>,
    pub automatic: bool,
}

#[derive(Clone, PartialEq, Eq, Deserialize, Serialize)]
struct SavedEntry {
    value: Proposal,
    active: bool,
    manual: bool,
    source: Option<(String, i64)>,
    reminder_min: Option<u16>,
}

struct StoredEntry {
    id: String,
    rev: i64,
    masked: bool,
    saved: SavedEntry,
}

const ENTRY_MASK: &str = "(e.retained_mask OR EXISTS (
    SELECT 1 FROM entry_origins o JOIN notes n ON n.id = o.note_id
    WHERE o.entry_id = e.id AND n.masked = 1
))";

impl Store {
    pub fn entries(&self) -> Result<Vec<Entry>, String> {
        let query =
            entry_query("e.active = 1 ORDER BY e.busy_start_ms IS NULL, e.busy_start_ms, e.id");
        let mut statement = self.connection.prepare(&query).map_err(unavailable)?;
        let rows = statement.query_map([], read_entry).map_err(unavailable)?;
        let entries = rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(unavailable)?;
        Ok(entries
            .into_iter()
            .filter_map(StoredEntry::into_view)
            .collect())
    }

    pub fn add_fixed(
        &mut self,
        value: Proposal,
        reminder_min: Option<u16>,
        source: Option<(String, i64)>,
        expected_conflicts: &[(String, i64)],
    ) -> Result<Receipt, String> {
        self.add_fixed_at(value, reminder_min, source, expected_conflicts, None)
    }

    pub fn add_fixed_at(
        &mut self,
        value: Proposal,
        reminder_min: Option<u16>,
        source: Option<(String, i64)>,
        expected_conflicts: &[(String, i64)],
        version: Option<i64>,
    ) -> Result<Receipt, String> {
        validate_value(&value)?;
        if value.kind != CandidateKind::Event
            || value.intent != CandidateIntent::Add
            || value.start_ms.is_none()
            || value.due_ms.is_some()
            || value.target.is_some()
            || reminder_min.is_some_and(|minutes| minutes > 1440)
        {
            return Err("invalid_input".into());
        }
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        verify_plan(&transaction, version)?;
        if let Some((id, rev)) = &source {
            validate_source(&transaction, id, *rev, &value.evidence)?;
        }
        if let Some(id) = find_duplicate(&transaction, &value)? {
            return Ok(duplicate(id));
        }

        let id = Uuid::new_v4().to_string();
        let saved = SavedEntry {
            value,
            active: true,
            manual: true,
            source,
            reminder_min,
        };
        let conflicts = find_conflicts(&transaction, &id, &saved)?;
        let mut expected = expected_conflicts.to_vec();
        expected.sort_unstable();
        if conflicts != expected {
            return Err("stale_revision".into());
        }
        let revision = write_entry(&transaction, &id, None, &saved)?;
        if let Some(source) = &saved.source {
            add_origin(&transaction, &id, source)?;
        }
        let receipt = record_operation(
            &transaction,
            &id,
            revision,
            None,
            None,
            saved.source.as_ref(),
        )?;
        transaction.commit().map_err(write_failed)?;
        Ok(receipt)
    }

    pub fn confirm(&mut self, input: Confirmation) -> Result<Receipt, String> {
        validate_value(&input.proposal)?;
        if input.proposal.evidence.trim().is_empty()
            || (input.proposal.intent == CandidateIntent::Add) != input.target.is_none()
        {
            return Err("invalid_input".into());
        }
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        validate_source(
            &transaction,
            &input.source_id,
            input.source_rev,
            &input.proposal.evidence,
        )?;
        let key = digest(&(
            &input.source_id,
            input.source_rev,
            &input.proposal,
            &input.target,
        ))?;
        if let Some(existing) = prior_confirmation(&transaction, &key)? {
            return Ok(existing);
        }
        let previous = input
            .target
            .as_ref()
            .map(|(id, rev)| checked_entry(&transaction, id, *rev))
            .transpose()?;
        let mut saved = match &previous {
            Some(previous) => apply_proposal(&previous.saved, &input.proposal)?,
            None => SavedEntry {
                value: input.proposal.clone(),
                active: true,
                manual: false,
                source: None,
                reminder_min: None,
            },
        };
        if input.automatic {
            validate_automatic(&transaction, &input, previous.as_ref(), &saved)?;
        }
        if previous.is_none() {
            if let Some(id) = find_duplicate(&transaction, &saved.value)? {
                return Ok(duplicate(id));
            }
        }

        let source = (input.source_id, input.source_rev);
        saved.source = Some(source.clone());
        let id = previous
            .as_ref()
            .map_or_else(|| Uuid::new_v4().to_string(), |entry| entry.id.clone());
        if previous.as_ref().is_some_and(|entry| entry.saved == saved) {
            return Ok(duplicate(id));
        }
        check_conflict(&transaction, &id, &saved)?;
        let revision = write_entry(&transaction, &id, previous.as_ref(), &saved)?;
        let inserted = add_origin(&transaction, &id, &source)?;
        let receipt = record_operation(
            &transaction,
            &id,
            revision,
            previous.as_ref(),
            Some(&key),
            (inserted > 0).then_some(&source),
        )?;
        transaction.commit().map_err(write_failed)?;
        Ok(receipt)
    }

    pub fn edit_entry(
        &mut self,
        id: &str,
        rev: i64,
        value: Proposal,
        reminder_min: Option<u16>,
    ) -> Result<Receipt, String> {
        self.edit_entry_at(id, rev, value, reminder_min, None)
    }

    pub fn edit_entry_at(
        &mut self,
        id: &str,
        rev: i64,
        mut value: Proposal,
        reminder_min: Option<u16>,
        version: Option<i64>,
    ) -> Result<Receipt, String> {
        validate_value(&value)?;
        if reminder_min.is_some_and(|minutes| minutes > 1440) {
            return Err("invalid_input".into());
        }
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        verify_plan(&transaction, version)?;
        let previous = checked_entry(&transaction, id, rev)?;
        if value.kind != previous.saved.value.kind {
            return Err("invalid_input".into());
        }
        value.intent = CandidateIntent::Add;
        value.evidence = previous.saved.value.evidence.clone();
        value.target = None;
        let saved = SavedEntry {
            value,
            manual: true,
            reminder_min,
            ..previous.saved.clone()
        };
        // A versioned preview lists all overlaps for explicit confirmation.
        if version.is_none() {
            check_conflict(&transaction, id, &saved)?;
        }
        let revision = write_entry(&transaction, id, Some(&previous), &saved)?;
        let receipt = record_operation(&transaction, id, revision, Some(&previous), None, None)?;
        transaction.commit().map_err(write_failed)?;
        Ok(receipt)
    }

    pub fn undo(&mut self, undo_id: &str) -> Result<(), String> {
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        let operation = transaction
            .query_row(
                "SELECT entry_id, before_json, result_rev, added_note_id, added_note_rev, undone
             FROM entry_operations WHERE id = ?1",
                [undo_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<i64>>(4)?,
                        row.get::<_, bool>(5)?,
                    ))
                },
            )
            .optional()
            .map_err(unavailable)?
            .ok_or_else(|| "not_found".to_owned())?;
        let (id, before, revision, note_id, note_rev, undone) = operation;
        if undone {
            return Ok(());
        }
        let current = load_entry(&transaction, &id)?;
        check_editable(&current, revision)?;
        let saved = match before {
            Some(before) => serde_json::from_str(&before).map_err(unavailable)?,
            None => SavedEntry {
                active: false,
                source: None,
                ..current.saved.clone()
            },
        };
        check_conflict(&transaction, &id, &saved)?;
        write_entry(&transaction, &id, Some(&current), &saved)?;
        if let Some((note_id, note_rev)) = note_id.zip(note_rev) {
            transaction.execute(
                "DELETE FROM entry_origins WHERE entry_id = ?1 AND note_id = ?2 AND note_rev = ?3",
                params![id, note_id, note_rev],
            ).map_err(write_failed)?;
        }
        transaction
            .execute(
                "UPDATE entry_operations SET undone = 1 WHERE id = ?1",
                [undo_id],
            )
            .map_err(write_failed)?;
        transaction.commit().map_err(write_failed)
    }
}

fn verify_plan(connection: &Connection, expected: Option<i64>) -> Result<(), String> {
    if let Some(version) = expected {
        let actual: i64 = connection
            .query_row("SELECT version FROM plan_state WHERE id=1", [], |r| {
                r.get(0)
            })
            .map_err(unavailable)?;
        if actual != version {
            return Err("stale_revision".into());
        }
    }
    Ok(())
}

impl StoredEntry {
    fn into_view(self) -> Option<Entry> {
        let mut saved = self.saved;
        if self.masked {
            let (start, end) = busy_time(&saved)?;
            saved = SavedEntry {
                active: true,
                source: None,
                manual: false,
                reminder_min: None,
                value: Proposal {
                    kind: CandidateKind::Event,
                    intent: CandidateIntent::Add,
                    title: "忙碌".into(),
                    evidence: String::new(),
                    time_text: None,
                    start_ms: Some(start),
                    end_ms: end,
                    due_ms: None,
                    day: None,
                    minutes: None,
                    place: None,
                    target: None,
                    issues: Vec::new(),
                },
            };
        }
        let (source_id, source_rev) = saved.source.unzip();
        Some(Entry {
            id: self.id,
            rev: self.rev,
            masked: self.masked,
            manual: saved.manual,
            source_id,
            source_rev,
            reminder_min: saved.reminder_min,
            value: saved.value,
        })
    }
}

fn validate_source(
    connection: &Connection,
    id: &str,
    rev: i64,
    evidence: &str,
) -> Result<(), String> {
    let (revision, masked, plain) = connection
        .query_row(
            "SELECT rev, masked, CASE WHEN masked = 0 THEN plain ELSE '' END
         FROM notes WHERE id = ?1 AND deleted_ms IS NULL",
            [id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, bool>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()
        .map_err(unavailable)?
        .ok_or_else(|| "not_found".to_owned())?;
    if masked {
        return Err("private".into());
    }
    if revision != rev {
        return Err("stale_revision".into());
    }
    if !plain.contains(evidence) {
        return Err("invalid_input".into());
    }
    Ok(())
}

fn add_origin(
    connection: &Connection,
    entry_id: &str,
    source: &(String, i64),
) -> Result<usize, String> {
    connection
        .execute(
            "INSERT INTO entry_origins(entry_id, note_id, note_rev) VALUES (?1, ?2, ?3)
             ON CONFLICT(entry_id, note_id, note_rev) DO NOTHING",
            params![entry_id, source.0, source.1],
        )
        .map_err(write_failed)
}

fn validate_value(value: &Proposal) -> Result<(), String> {
    if value.title.trim().is_empty()
        || value
            .end_ms
            .is_some_and(|end| value.start_ms.is_none_or(|start| end <= start))
        || value
            .minutes
            .is_some_and(|minutes| !(1..=1440).contains(&minutes))
        || value.day.as_deref().is_some_and(|day| !valid_day(day))
    {
        return Err("invalid_input".into());
    }
    Ok(())
}

fn valid_day(day: &str) -> bool {
    let [year, month, date] = day
        .split('-')
        .collect::<Vec<_>>()
        .try_into()
        .unwrap_or(["", "", ""]);
    if year.len() != 4
        || month.len() != 2
        || date.len() != 2
        || !day
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte == b'-')
    {
        return false;
    }
    let (Ok(year), Ok(month), Ok(date)) =
        (year.parse::<u16>(), month.parse::<u8>(), date.parse::<u8>())
    else {
        return false;
    };
    let last = match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => return false,
    };
    year > 0 && (1..=last).contains(&date)
}

fn apply_proposal(previous: &SavedEntry, proposal: &Proposal) -> Result<SavedEntry, String> {
    if previous.value.kind != proposal.kind {
        return Err("invalid_input".into());
    }
    let mut updated = previous.clone();
    updated.value.evidence.clone_from(&proposal.evidence);
    updated.value.target = None;
    match proposal.intent {
        CandidateIntent::Change => {
            if proposal.start_ms.is_none()
                && proposal.due_ms.is_none()
                && proposal.day.is_none()
                && proposal.place.is_none()
                && proposal.minutes.is_none()
            {
                return Err("invalid_input".into());
            }
            if proposal.start_ms.is_some() {
                updated.value.start_ms = proposal.start_ms;
                updated.value.end_ms = proposal.end_ms;
            }
            if proposal.due_ms.is_some() {
                updated.value.due_ms = proposal.due_ms;
            }
            if proposal.start_ms.is_some() || proposal.due_ms.is_some() || proposal.day.is_some() {
                updated.value.day.clone_from(&proposal.day);
                updated.value.time_text.clone_from(&proposal.time_text);
            }
            if proposal.place.is_some() {
                updated.value.place.clone_from(&proposal.place);
            }
            if proposal.minutes.is_some() {
                updated.value.minutes = proposal.minutes;
            }
            updated.value.issues.clone_from(&proposal.issues);
        }
        CandidateIntent::Cancel => updated.active = false,
        CandidateIntent::Link => (),
        CandidateIntent::Add => return Err("invalid_input".into()),
    }
    Ok(updated)
}

fn validate_automatic(
    connection: &Connection,
    input: &Confirmation,
    previous: Option<&StoredEntry>,
    next: &SavedEntry,
) -> Result<(), String> {
    let value = &input.proposal;
    if !value.issues.is_empty() || (value.start_ms.is_none() && value.due_ms.is_none()) {
        return Err("invalid_input".into());
    }
    let (auto_add, follow) = connection
        .query_row(
            "SELECT auto_add, follow FROM ai_policy WHERE singleton = 1",
            [],
            |row| Ok((row.get::<_, bool>(0)?, row.get::<_, bool>(1)?)),
        )
        .map_err(unavailable)?;
    let associated: i64 = connection
        .query_row(
            "SELECT count(*) FROM schedule_entries e WHERE e.active = 1 AND EXISTS (
            SELECT 1 FROM entry_origins o WHERE o.entry_id = e.id AND o.note_id = ?1
         )",
            [&input.source_id],
            |row| row.get(0),
        )
        .map_err(unavailable)?;
    match (value.intent, previous) {
        (CandidateIntent::Add, None) if auto_add && associated == 0 => Ok(()),
        (CandidateIntent::Change, Some(previous)) if follow && associated == 1 => {
            let old = &previous.saved;
            if old.manual
                || !old
                    .source
                    .as_ref()
                    .is_some_and(|(id, rev)| id == &input.source_id && *rev < input.source_rev)
                || next.value.place != old.value.place
                || next.value.minutes != old.value.minutes
                || (next.value.start_ms, next.value.end_ms, next.value.due_ms)
                    == (old.value.start_ms, old.value.end_ms, old.value.due_ms)
                || next
                    .value
                    .due_ms
                    .zip(next.value.end_ms.or(next.value.start_ms))
                    .is_some_and(|(due, end)| end > due)
            {
                return Err("invalid_input".into());
            }
            Ok(())
        }
        _ => Err("invalid_input".into()),
    }
}

fn busy_time(saved: &SavedEntry) -> Option<(i64, Option<i64>)> {
    if saved.active && saved.value.kind == CandidateKind::Event {
        saved
            .value
            .start_ms
            .map(|start| (start, saved.value.end_ms))
    } else {
        None
    }
}

fn check_conflict(connection: &Connection, id: &str, saved: &SavedEntry) -> Result<(), String> {
    if find_conflicts(connection, id, saved)?.is_empty() {
        Ok(())
    } else {
        Err("conflict".into())
    }
}

fn find_conflicts(
    connection: &Connection,
    id: &str,
    saved: &SavedEntry,
) -> Result<Vec<(String, i64)>, String> {
    let Some((start, end)) = busy_time(saved) else {
        return Ok(Vec::new());
    };
    let mut statement = connection
        .prepare(
            "SELECT id, rev, busy_start_ms, busy_end_ms FROM schedule_entries
             WHERE active = 1 AND id <> ?1 AND busy_start_ms IS NOT NULL AND busy_start_ms <= ?2
             ORDER BY id",
        )
        .map_err(unavailable)?;
    let others = statement
        .query_map(params![id, end.unwrap_or(start)], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .map_err(unavailable)?;
    let mut conflicts = Vec::new();
    for other in others {
        let (other_id, other_rev, other_start, other_end) = other.map_err(unavailable)?;
        if overlaps(start, end, other_start, other_end) {
            conflicts.push((other_id, other_rev));
        }
    }
    Ok(conflicts)
}

fn entry_query(predicate: &str) -> String {
    format!(
        "SELECT e.id, e.rev, {ENTRY_MASK}, e.active, e.manual, e.source_id, e.source_rev,
                    e.reminder_min, e.value_json FROM schedule_entries e WHERE {predicate}"
    )
}

fn read_entry(row: &Row<'_>) -> rusqlite::Result<StoredEntry> {
    let value = serde_json::from_str(&row.get::<_, String>(8)?).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(8, rusqlite::types::Type::Text, Box::new(error))
    })?;
    Ok(StoredEntry {
        id: row.get(0)?,
        rev: row.get(1)?,
        masked: row.get(2)?,
        saved: SavedEntry {
            value,
            active: row.get(3)?,
            manual: row.get(4)?,
            source: row.get::<_, Option<String>>(5)?.zip(row.get(6)?),
            reminder_min: row.get(7)?,
        },
    })
}

fn load_entry(connection: &Connection, id: &str) -> Result<StoredEntry, String> {
    connection
        .query_row(&entry_query("e.id = ?1"), [id], read_entry)
        .optional()
        .map_err(unavailable)?
        .ok_or_else(|| "not_found".to_owned())
}

fn check_editable(entry: &StoredEntry, revision: i64) -> Result<(), String> {
    if entry.masked {
        return Err("private".into());
    }
    if entry.rev != revision {
        return Err("stale_revision".into());
    }
    Ok(())
}

fn checked_entry(connection: &Connection, id: &str, revision: i64) -> Result<StoredEntry, String> {
    let entry = load_entry(connection, id)?;
    check_editable(&entry, revision)?;
    if !entry.saved.active {
        return Err("not_found".into());
    }
    Ok(entry)
}

fn write_entry(
    connection: &Connection,
    id: &str,
    previous: Option<&StoredEntry>,
    state: &SavedEntry,
) -> Result<i64, String> {
    let old_rev = previous.map_or(0, |entry| entry.rev);
    let revision = next_revision(old_rev)?;
    let value_json = serde_json::to_string(&state.value).map_err(write_failed)?;
    let key = dedup_key(&state.value)?;
    let (start, end) = busy_time(state).map_or((None, None), |(start, end)| (Some(start), end));
    let (source_id, source_rev) = state.source.as_ref().map(|(id, rev)| (id, rev)).unzip();
    let updated = connection.execute(
        "INSERT INTO schedule_entries(id, rev, active, manual, source_id, source_rev, reminder_min,
                                      value_json, dedup_key, busy_start_ms, busy_end_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(id) DO UPDATE SET rev = excluded.rev, active = excluded.active, manual = excluded.manual,
             source_id = excluded.source_id, source_rev = excluded.source_rev, reminder_min = excluded.reminder_min,
             value_json = excluded.value_json, dedup_key = excluded.dedup_key,
             busy_start_ms = excluded.busy_start_ms, busy_end_ms = excluded.busy_end_ms
         WHERE schedule_entries.rev = ?12",
        params![id, revision, state.active, state.manual, source_id, source_rev, state.reminder_min,
                value_json, key, start, end, old_rev],
    ).map_err(write_failed)?;
    check_updated(updated)?;
    Ok(revision)
}

fn digest(value: &impl Serialize) -> Result<String, String> {
    let bytes = serde_json::to_vec(value).map_err(write_failed)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn dedup_key(value: &Proposal) -> Result<String, String> {
    let title = value
        .title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    let fuzzy_time = (value.start_ms.is_none() && value.due_ms.is_none())
        .then_some((&value.day, &value.time_text));
    digest(&(
        value.kind,
        title,
        value.start_ms,
        value.end_ms,
        value.due_ms,
        fuzzy_time,
        value.minutes,
        &value.place,
    ))
}

fn find_duplicate(connection: &Connection, value: &Proposal) -> Result<Option<String>, String> {
    let query = format!("SELECT id FROM schedule_entries e WHERE e.active = 1 AND e.dedup_key = ?1 AND NOT {ENTRY_MASK} ORDER BY id LIMIT 1");
    connection
        .query_row(&query, [dedup_key(value)?], |row| row.get(0))
        .optional()
        .map_err(unavailable)
}

fn duplicate(id: String) -> Receipt {
    Receipt {
        item_id: id,
        undo_id: None,
        duplicate: true,
    }
}

fn prior_confirmation(connection: &Connection, key: &str) -> Result<Option<Receipt>, String> {
    let id: Option<String> = connection
        .query_row(
            "SELECT entry_id FROM entry_operations WHERE request_key = ?1 AND undone = 0",
            [key],
            |row| row.get(0),
        )
        .optional()
        .map_err(unavailable)?;
    let Some(id) = id else {
        return Ok(None);
    };
    if load_entry(connection, &id)?.masked {
        return Err("private".into());
    }
    Ok(Some(duplicate(id)))
}

fn record_operation(
    connection: &Connection,
    id: &str,
    revision: i64,
    previous: Option<&StoredEntry>,
    key: Option<&str>,
    added_source: Option<&(String, i64)>,
) -> Result<Receipt, String> {
    let undo_id = Uuid::new_v4().to_string();
    let prior = previous
        .map(|entry| serde_json::to_string(&entry.saved))
        .transpose()
        .map_err(write_failed)?;
    let (note_id, note_rev) = added_source.map(|(id, rev)| (id, rev)).unzip();
    connection.execute(
        "INSERT INTO entry_operations(id, entry_id, request_key, before_json, result_rev, added_note_id, added_note_rev)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![undo_id, id, key, prior, revision, note_id, note_rev],
    ).map_err(write_failed)?;
    Ok(Receipt {
        item_id: id.to_owned(),
        undo_id: Some(undo_id),
        duplicate: false,
    })
}

pub struct BatchEvent {
    pub previous: Option<(String, i64)>,
    pub proposal: Proposal,
    pub cancel: bool,
    pub reminder: Option<u16>,
    pub series: Option<String>,
}

pub struct BatchUndo {
    events: Vec<(String, i64, SavedEntry)>,
    notes: Vec<String>,
}

impl Store {
    pub fn local_preferences(&self) -> Result<Option<String>, String> {
        self.connection
            .query_row(
                "SELECT payload FROM local_preferences WHERE id=1",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(unavailable)
    }
    pub fn set_local_preferences(&self, payload: &str) -> Result<(), String> {
        if payload.len() > 2_000_000 {
            return Err("snapshot_limit".into());
        }
        self.connection
            .execute(
                "INSERT OR REPLACE INTO local_preferences VALUES (1, ?1)",
                [payload],
            )
            .map_err(write_failed)?;
        Ok(())
    }
    pub fn series_map(&self) -> Result<std::collections::HashMap<String, String>, String> {
        let mut query=self.connection.prepare("SELECT entry_id,series FROM shift_series JOIN schedule_entries ON entry_id=id WHERE active=1").map_err(unavailable)?;
        let rows = query
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(unavailable)?;
        rows.collect::<rusqlite::Result<_>>().map_err(unavailable)
    }
    pub fn import_kinds(&self) -> Result<std::collections::HashMap<String, String>, String> {
        let mut query = self
            .connection
            .prepare("SELECT note_id,kind FROM imported_notes")
            .map_err(unavailable)?;
        let rows = query
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(unavailable)?;
        rows.collect::<rusqlite::Result<_>>().map_err(unavailable)
    }
    // All rows share one preview version and commit before reminders can observe them.
    pub fn apply_batch(
        &mut self,
        version: i64,
        events: Vec<BatchEvent>,
        notes: Vec<(String, String)>,
    ) -> Result<BatchUndo, String> {
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        verify_plan(&tx, Some(version))?;
        let mut undo = BatchUndo {
            events: vec![],
            notes: vec![],
        };
        let mut series = std::collections::HashMap::<String, String>::new();
        for item in events {
            let mut value = item.proposal;
            validate_value(&value)?;
            if value.kind != CandidateKind::Event
                || value.start_ms.is_none()
                || item.reminder.is_some_and(|n| n > 1440)
                || value.title.chars().count() > 200
                || value
                    .place
                    .as_ref()
                    .is_some_and(|p| p.chars().count() > 200)
            {
                return Err("invalid_input".into());
            }
            let old = match item.previous {
                Some((id, rev)) => {
                    let e = checked_entry(&tx, &id, rev)?;
                    if !e.saved.manual
                        || e.saved.value.kind != CandidateKind::Event
                        || e.saved.value.title != value.title
                    {
                        return Err("stale_revision".into());
                    }
                    value.evidence = e.saved.value.evidence.clone();
                    Some(e)
                }
                None if !item.cancel => None,
                _ => return Err("invalid_input".into()),
            };
            let id = old
                .as_ref()
                .map(|e| e.id.clone())
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            if !item.cancel && find_duplicate(&tx, &value)?.is_some_and(|key| key != id) {
                return Err("duplicate".into());
            }
            let saved = SavedEntry {
                value,
                active: !item.cancel,
                manual: true,
                source: old.as_ref().and_then(|e| e.saved.source.clone()),
                reminder_min: item.reminder,
            };
            let rev = write_entry(&tx, &id, old.as_ref(), &saved)?;
            if old.is_none() {
                if let Some(label) = item.series {
                    let group = series
                        .entry(label)
                        .or_insert_with(|| Uuid::new_v4().to_string());
                    tx.execute(
                        "INSERT INTO shift_series VALUES(?1,?2)",
                        params![id, group.as_str()],
                    )
                    .map_err(write_failed)?;
                }
            }
            undo.events.push((
                id,
                rev,
                old.map(|e| e.saved).unwrap_or(SavedEntry {
                    active: false,
                    ..saved
                }),
            ));
        }
        for (kind, plain) in notes {
            if !matches!(kind.as_str(), "note" | "task")
                || plain.trim().is_empty()
                || plain.chars().count() > 2000
            {
                return Err("invalid_input".into());
            }
            let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM notes WHERE NOT masked AND deleted_ms IS NULL AND plain=?1)",[&plain],|r|r.get(0)).map_err(unavailable)?;
            if exists {
                return Err("duplicate".into());
            }
            let id = Uuid::new_v4().to_string();
            let body = serde_json::json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":plain}]}]});
            crate::document::validate(&body)?;
            tx.execute("INSERT INTO notes(id,rev,title,plain,body_json,created_ms,updated_ms,selected) VALUES(?1,1,'',?2,?3,?4,?4,0)",params![id,plain,body.to_string(),crate::now_ms()]).map_err(write_failed)?;
            tx.execute(
                "INSERT INTO imported_notes VALUES(?1,?2)",
                params![id, kind],
            )
            .map_err(write_failed)?;
            crate::snapshot(&tx, &id)?;
            undo.notes.push(id);
        }
        tx.commit().map_err(write_failed)?;
        Ok(undo)
    }
    pub fn undo_batch(&mut self, undo: &BatchUndo, version: i64) -> Result<(), String> {
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        verify_plan(&tx, Some(version))?;
        for (id, rev, before) in undo.events.iter().rev() {
            let current = load_entry(&tx, id)?;
            if current.masked || current.rev != *rev {
                return Err("stale_revision".into());
            }
            write_entry(&tx, id, Some(&current), before)?;
        }
        for id in &undo.notes {
            let count=tx.execute("DELETE FROM notes WHERE id=?1 AND rev=1 AND NOT masked AND id IN (SELECT note_id FROM imported_notes)",[id]).map_err(write_failed)?;
            check_updated(count)?;
        }
        tx.commit().map_err(write_failed)
    }
}

#[cfg(test)]
mod batch_tests {
    use super::*;
    fn event(start: i64) -> BatchEvent {
        BatchEvent {
            previous: None,
            series: Some("weekly".into()),
            cancel: false,
            reminder: Some(10),
            proposal: Proposal {
                kind: CandidateKind::Event,
                intent: CandidateIntent::Add,
                title: "上班".into(),
                evidence: String::new(),
                time_text: None,
                start_ms: Some(start),
                end_ms: Some(start + 3600000),
                due_ms: None,
                day: Some("2026-12-19".into()),
                minutes: None,
                place: None,
                target: None,
                issues: vec![],
            },
        }
    }
    #[test]
    fn import_rolls_back_and_shift_exception_only_moves_one() {
        let tmp = tempfile::tempdir().unwrap();
        let mut store = Store::open(tmp.path()).unwrap();
        let at = 1797674400000;
        let initial = store.plan_version().unwrap();
        assert!(store
            .apply_batch(initial, vec![event(at), event(at)], vec![])
            .is_err());
        assert!(store.entries().unwrap().is_empty());
        let undo = store
            .apply_batch(
                initial,
                vec![event(at), event(at + 604800000)],
                vec![("task".into(), "拿快递".into())],
            )
            .unwrap();
        let map = store.series_map().unwrap();
        assert_eq!(map.len(), 2);
        assert_eq!(map.values().next(), map.values().last());
        assert_eq!(store.agenda_notes().unwrap().len(), 1);
        store
            .undo_batch(&undo, store.plan_version().unwrap())
            .unwrap();
        assert!(store.agenda_notes().unwrap().is_empty());
        assert!(store.entries().unwrap().is_empty());
        store
            .apply_batch(
                store.plan_version().unwrap(),
                vec![event(at), event(at + 604800000)],
                vec![],
            )
            .unwrap();
        let mut change = event(at + 86400000);
        let first = &store.entries().unwrap()[0];
        change.previous = Some((first.id.clone(), first.rev));
        let undo = store
            .apply_batch(store.plan_version().unwrap(), vec![change], vec![])
            .unwrap();
        assert_eq!(
            store.entries().unwrap()[1].value.start_ms,
            Some(at + 604800000)
        );
        store
            .undo_batch(&undo, store.plan_version().unwrap())
            .unwrap();
        assert_eq!(store.entries().unwrap()[0].value.start_ms, Some(at));
    }
}

#[cfg(test)]
mod resident_cycle {
    use super::*;
    #[test]
    fn jump_across_midnight_does_not_redeliver_or_reopen_missed_alerts() {
        let tmp = tempfile::tempdir().unwrap();
        let mut db = Store::open(tmp.path()).unwrap();
        let at = 1797696000000i64;
        let events = [0, 1, 2]
            .into_iter()
            .map(|day| BatchEvent {
                previous: None,
                cancel: false,
                series: None,
                reminder: Some(10),
                proposal: Proposal {
                    kind: CandidateKind::Event,
                    intent: CandidateIntent::Add,
                    title: "合成班次".into(),
                    evidence: String::new(),
                    time_text: None,
                    start_ms: Some(at + day * 86400000 + 600000),
                    end_ms: Some(at + day * 86400000 + 3600000),
                    due_ms: None,
                    day: None,
                    minutes: None,
                    place: None,
                    target: None,
                    issues: vec![],
                },
            })
            .collect();
        db.apply_batch(db.plan_version().unwrap(), events, vec![])
            .unwrap();
        let mut alerts = 0;
        for time in [
            at - 10000,
            at,
            at + 10000,
            at - 60000,
            at,
            at + 86400000 + 3600000,
            at + 172800000,
            at + 172800000,
        ] {
            db.clock_tick(time, false, false, |n| {
                alerts += n;
                true
            })
            .unwrap();
        }
        assert_eq!(alerts, 2);
        drop(db);
        let mut db = Store::open(tmp.path()).unwrap();
        db.clock_tick(at + 172800000, false, false, |_| {
            panic!("duplicate after restart")
        })
        .unwrap();
    }
}
