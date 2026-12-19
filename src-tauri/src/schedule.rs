pub(crate) mod exchange;
pub(crate) mod planning;

use crate::{
    memos::{self, MemoDb},
    understanding::reference,
};
use chrono::{DateTime, NaiveDate, TimeZone as _};
use deskplan_core::{
    agenda::{classify, overlaps, Priority},
    CandidateIntent, CandidateKind, Entry, Proposal, Receipt, TimeZone,
};
use deskplan_storage::{AgendaNote, Store};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{Emitter, State, WebviewWindow};
use uuid::Uuid;

fn parse_day(day: &str) -> Result<NaiveDate, String> {
    if day.is_empty() {
        return Err("invalid_input".into());
    }
    reference(day, 0)
}

fn midnight(day: NaiveDate) -> Result<i64, String> {
    let time = day.and_hms_opt(0, 0, 0).ok_or("invalid_input")?;
    TimeZone::Asia__Shanghai
        .from_local_datetime(&time)
        .single()
        .map(|v| v.timestamp_millis())
        .ok_or("invalid_input".into())
}

fn local_day(ms: i64) -> Result<String, String> {
    let day = DateTime::from_timestamp_millis(ms)
        .ok_or("invalid_input")?
        .with_timezone(&TimeZone::Asia__Shanghai)
        .date_naive()
        .to_string();
    parse_day(&day)?;
    Ok(day)
}

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScheduleItem {
    id: String,
    parent_id: Option<String>,
    minutes: Option<u32>,
    rev: i64,
    kind: &'static str,
    title: String,
    day: String,
    start_ms: Option<i64>,
    end_ms: Option<i64>,
    due_ms: Option<i64>,
    place: Option<String>,
    evidence: Option<String>,
    source_id: Option<String>,
    source_rev: Option<i64>,
    source_label: &'static str,
    fixed: bool,
    locked: bool,
    conflict: bool,
    conflict_with: Vec<String>,
    reason: Option<&'static str>,
    bucket: Option<&'static str>,
    goal_day: Option<String>,
    done: bool,
    reminder_min: Option<u16>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScheduleView {
    day: String,
    items: Vec<ScheduleItem>,
    cancelled_course_review: bool,
}

fn entry_item(entry: &Entry, day: &str, kind: &'static str) -> ScheduleItem {
    let value = &entry.value;
    let fixed = kind == "fixed";
    let unassigned = kind == "unassigned";
    ScheduleItem {
        id: format!("entry:{}", entry.id),
        rev: entry.rev,
        minutes: value.minutes.map(u32::from),
        kind,
        title: value.title.clone(),
        day: day.to_owned(),
        start_ms: value.start_ms.filter(|_| fixed || unassigned),
        end_ms: value.end_ms.filter(|_| fixed || unassigned),
        due_ms: value.due_ms.filter(|_| kind == "deadline"),
        place: value.place.clone(),
        evidence: (!value.evidence.is_empty()).then(|| value.evidence.clone()),
        source_id: entry.source_id.clone(),
        source_rev: entry.source_rev,
        source_label: if entry.masked {
            "忙碌"
        } else if entry.manual {
            "手动安排"
        } else {
            "已确认"
        },
        fixed,
        bucket: unassigned.then_some(if value.kind == CandidateKind::Goal {
            "goal"
        } else {
            "action"
        }),
        reason: unassigned.then_some(if value.start_ms.is_some() {
            "原文指定了时间，尚未占用时段"
        } else if value.day.is_some() {
            "仅确定日期，时间待定"
        } else {
            "尚未安排时间"
        }),
        reminder_min: entry.reminder_min,
        ..Default::default()
    }
}

fn priority(note: &AgendaNote) -> Priority {
    let text = if note.plain.trim().is_empty() {
        &note.title
    } else {
        &note.plain
    };
    classify(text)
}

fn excerpt(plain: &str) -> Option<String> {
    (!plain.trim().is_empty()).then(|| plain.trim().chars().take(180).collect())
}

fn note_item(note: AgendaNote, priority: Priority, day: &str) -> ScheduleItem {
    let title = if note.title.trim().is_empty() {
        note.plain
            .trim()
            .lines()
            .next()
            .unwrap_or("图片备忘")
            .chars()
            .take(80)
            .collect()
    } else {
        note.title
    };
    ScheduleItem {
        id: format!("memo:{}", note.id),
        rev: note.rev,
        kind: "unassigned",
        title,
        day: day.to_owned(),
        source_id: Some(note.id),
        source_rev: Some(note.rev),
        source_label: "备忘",
        evidence: excerpt(&note.plain),
        locked: note.rank.is_some(),
        reason: Some(priority.reason),
        bucket: Some(priority.bucket),
        goal_day: note.goal_day.filter(|_| priority.bucket == "goal"),
        done: note.done && priority.bucket == "action",
        ..Default::default()
    }
}

// Busy intervals are half-open. A single known start is a point, never an inferred duration.
fn fixed_start(value: &Proposal) -> Option<i64> {
    value
        .start_ms
        .filter(|_| value.kind == CandidateKind::Event)
}

fn mark_conflicts(items: &mut [ScheduleItem]) {
    for i in 0..items.len() {
        let (previous, tail) = items.split_at_mut(i);
        let item = &mut tail[0];
        let Some(start) = item.start_ms else { continue };
        for other in previous {
            if other
                .start_ms
                .is_some_and(|time| overlaps(start, item.end_ms, time, other.end_ms))
            {
                item.conflict = true;
                item.conflict_with.push(other.title.clone());
                other.conflict = true;
                other.conflict_with.push(item.title.clone());
            }
        }
    }
}

fn project(store: &Store, day: String) -> Result<ScheduleView, String> {
    let date = parse_day(&day)?;
    let start = midnight(date)?;
    let end = midnight(date.succ_opt().ok_or("invalid_input")?)?;
    let mut items = Vec::new();
    let mut deadlines = Vec::new();
    let mut untimed = Vec::new();
    for entry in store.entries()? {
        let value = &entry.value;
        let time = fixed_start(value);
        if time.is_some_and(|ms| overlaps(ms, value.end_ms, start, Some(end))) {
            items.push(entry_item(&entry, &day, "fixed"));
        }
        if let Some(due) = value.due_ms {
            if (start..end).contains(&due) {
                deadlines.push(entry_item(&entry, &day, "deadline"));
            }
        }
        // G03 can retain a suggested start on an action. Show it without reserving the slot.
        if time.is_none() {
            if let Some(ms) = value.start_ms {
                if (start..end).contains(&ms) {
                    untimed.push(entry_item(&entry, &day, "unassigned"));
                }
            } else if value.due_ms.is_none() && value.day.as_ref().is_none_or(|d| d == &day) {
                untimed.push(entry_item(
                    &entry,
                    value.day.as_deref().unwrap_or(""),
                    "unassigned",
                ));
            }
        }
    }
    let (extra, cancelled_course_review) = planning::extra_items(store, &day)?;
    let mut scheduled = std::collections::HashSet::new();
    for item in extra {
        if item
            .start_ms
            .is_some_and(|ms| overlaps(ms, item.end_ms, start, Some(end)))
        {
            if let Some(id) = &item.parent_id {
                scheduled.insert(id.clone());
            }
            items.push(item);
        }
    }
    untimed.retain(|item| !scheduled.contains(&item.id));
    items.sort_by_key(|i| i.start_ms);
    mark_conflicts(&mut items);
    deadlines.sort_by_key(|i| i.due_ms);
    items.extend(deadlines);
    items.extend(untimed);
    items.extend(
        sorted_notes(store, &day)?
            .into_iter()
            .filter(|n| !scheduled.contains(&n.id)),
    );
    Ok(ScheduleView {
        day,
        items,
        cancelled_course_review,
    })
}

fn sorted_notes(store: &Store, day: &str) -> Result<Vec<ScheduleItem>, String> {
    let mut notes: Vec<_> = store
        .agenda_notes()?
        .into_iter()
        .map(|n| (priority(&n), n))
        .collect();
    notes.sort_by_key(|(p, n)| {
        (
            n.rank.is_none(),
            n.rank,
            n.done && p.bucket == "action",
            !n.pinned,
            p.rank,
        )
    });
    let kinds = store.import_kinds()?;
    Ok(notes
        .into_iter()
        .map(|(p, n)| {
            let kind = kinds.get(&n.id);
            let mut item = note_item(n, p, day);
            if let Some(k) = kind {
                item.bucket = Some(if k == "task" { "action" } else { "note" });
            }
            item
        })
        .collect())
}

// Export only display fields from the same redacted projection as the main window.
#[cfg(all(windows, feature = "native-widget"))]
pub(crate) fn widget_rows(
    store: &Store,
    now: i64,
    hints: &HashMap<String, (String, Option<String>)>,
) -> Result<Vec<(String, Option<String>, i64, i64)>, String> {
    let day = local_day(now)?;
    let items = project(store, day.clone())?.items;
    let linked: std::collections::HashSet<_> = items
        .iter()
        .filter(|i| i.kind != "unassigned")
        .filter_map(|i| i.source_id.clone())
        .collect();
    Ok(items
        .into_iter()
        .filter(|i| !i.done)
        .filter_map(|i| match i.kind {
            "fixed" | "course" | "block" => {
                let start = i.start_ms?;
                let end = i.end_ms.unwrap_or(start);
                if end <= now {
                    return None;
                }
                if i.source_label == "忙碌" {
                    return Some(("忙碌".into(), None, start, end));
                }
                Some((i.title, i.place, start, end))
            }
            "unassigned"
                if i.id.starts_with("memo:")
                    && i.bucket != Some("goal")
                    && !i.source_id.as_ref().is_some_and(|id| linked.contains(id)) =>
            {
                match hints.get(i.source_id.as_ref()?) {
                    Some((kind, date))
                        if kind != "task" || date.as_ref().is_some_and(|d| d > &day) =>
                    {
                        return None
                    }
                    None if i.bucket == Some("note") => return None,
                    _ => {}
                }
                Some((i.title, None, 0, 0))
            }
            _ => None,
        })
        .take(10)
        .collect())
}

#[tauri::command]
pub(crate) async fn schedule_day(
    db: State<'_, MemoDb>,
    day: String,
    widget_task_ids: Option<std::collections::HashSet<String>>,
) -> Result<ScheduleView, String> {
    let mut view = db.with(|store| project(store, day))?;
    // Narrow only the already redacted projection. The clock picker, week
    // and full schedule still need the complete day, even in the quick HWND.
    if let Some(tasks) = widget_task_ids {
        view.items.retain_mut(|item| {
            item.evidence = None;
            item.bucket != Some("note")
                || item.source_id.as_ref().is_some_and(|id| tasks.contains(id))
        });
    }
    Ok(view)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ScheduleDraft {
    action: String,
    id: Option<String>,
    rev: Option<i64>,
    title: String,
    start_ms: i64,
    end_ms: Option<i64>,
    place: Option<String>,
    reminder_min: Option<u16>,
    source_id: Option<String>,
    source_rev: Option<i64>,
    evidence: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct Preview {
    token: String,
    before: Option<ScheduleItem>,
    after: ScheduleItem,
    conflicts: Vec<ScheduleItem>,
}

struct Ticket {
    version: i64,
    additional: Vec<(String, i64)>,
    edit: Option<(String, i64)>,
    value: Proposal,
    reminder_min: Option<u16>,
    source: Option<(String, i64)>,
    conflicts: Vec<(String, i64)>,
    issued: Instant,
}

const TTL: Duration = Duration::from_secs(15 * 60);

#[derive(Default)]
pub(crate) struct Previews(Mutex<HashMap<String, Ticket>>);

impl Previews {
    fn issue(&self, ticket: Ticket) -> Result<String, String> {
        let mut pending = self.0.lock().map_err(|_| "unavailable")?;
        pending.retain(|_, t| t.issued.elapsed() < TTL);
        if pending.len() >= 64 {
            if let Some(id) = pending
                .iter()
                .min_by_key(|(_, t)| t.issued)
                .map(|(id, _)| id.clone())
            {
                pending.remove(&id);
            }
        }
        let token = Uuid::new_v4().to_string();
        pending.insert(token.clone(), ticket);
        Ok(token)
    }
}

fn eligible(store: &Store, id: &str, rev: i64) -> Result<AgendaNote, String> {
    store
        .agenda_notes()?
        .into_iter()
        .find(|n| n.id == id && n.rev == rev)
        .ok_or_else(|| "stale_revision".to_owned())
}

fn related_busy(store: &Store, value: &Proposal) -> Result<Vec<ScheduleItem>, String> {
    let start = value.start_ms.ok_or("invalid_input")?;
    Ok(planning::extra_items(store, &local_day(start)?)?
        .0
        .into_iter()
        .filter(|i| {
            i.start_ms
                .is_some_and(|ms| overlaps(start, value.end_ms, ms, i.end_ms))
        })
        .collect())
}

fn preview(store: &Store, previews: &Previews, draft: ScheduleDraft) -> Result<Preview, String> {
    let title = draft.title.trim();
    let place = draft
        .place
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let version = store.plan_version()?;
    let editing = match (draft.action.as_str(), draft.id.as_deref(), draft.rev) {
        ("add", None, None) => None,
        ("edit", Some(id), Some(rev))
            if draft.source_id.is_none() && draft.source_rev.is_none() =>
        {
            let key = id.strip_prefix("entry:").ok_or("invalid_input")?;
            let entry = store
                .entries()?
                .into_iter()
                .find(|e| {
                    e.id == key
                        && e.rev == rev
                        && e.manual
                        && !e.masked
                        && fixed_start(&e.value).is_some()
                })
                .ok_or("stale_revision")?;
            Some(entry)
        }
        _ => return Err("invalid_input".into()),
    };
    if title.is_empty()
        || title.chars().count() > 200
        || place.is_some_and(|v| v.chars().count() > 200)
        || draft.end_ms.is_some_and(|v| v <= draft.start_ms)
        || draft.reminder_min.is_some_and(|v| v > 1440)
    {
        return Err("invalid_input".into());
    }
    let day = local_day(draft.start_ms)?;
    if let Some(end) = draft.end_ms {
        local_day(end)?;
    }
    let evidence = match (&draft.source_id, draft.source_rev) {
        (None, None) => None,
        (Some(id), Some(rev)) => {
            let source = eligible(store, id, rev)?;
            excerpt(&source.plain)
        }
        _ => return Err("invalid_input".into()),
    };
    if draft.evidence.is_some() && draft.evidence != evidence {
        return Err("stale_revision".into());
    }
    let value = Proposal {
        kind: CandidateKind::Event,
        intent: CandidateIntent::Add,
        title: title.into(),
        evidence: evidence.unwrap_or_default(),
        time_text: None,
        start_ms: Some(draft.start_ms),
        end_ms: draft.end_ms,
        due_ms: None,
        day: Some(day.clone()),
        minutes: None,
        place: place.map(str::to_string),
        target: None,
        issues: Vec::new(),
    };
    let mut conflicts = vec![];
    let mut keys = vec![];
    for entry in store.entries()? {
        if editing.as_ref().is_some_and(|old| old.id == entry.id) {
            continue;
        }
        if fixed_start(&entry.value)
            .is_some_and(|ms| overlaps(draft.start_ms, draft.end_ms, ms, entry.value.end_ms))
        {
            conflicts.push(entry_item(&entry, &day, "fixed"));
            keys.push((entry.id, entry.rev));
        }
    }
    let extra = related_busy(store, &value)?;
    let additional = extra.iter().map(|e| (e.id.clone(), e.rev)).collect();
    conflicts.extend(extra);
    let before = editing.as_ref().map(|e| {
        entry_item(
            e,
            &e.value.day.clone().unwrap_or_else(|| day.clone()),
            "fixed",
        )
    });
    let entry = Entry {
        id: "preview".into(),
        rev: 0,
        masked: false,
        manual: true,
        source_id: draft.source_id,
        source_rev: draft.source_rev,
        reminder_min: draft.reminder_min,
        value,
    };
    let mut after = entry_item(&entry, &day, "fixed");
    after.conflict = !conflicts.is_empty();
    after.conflict_with = conflicts.iter().map(|i| i.title.clone()).collect();
    let token = previews.issue(Ticket {
        version,
        additional,
        edit: editing.map(|e| (e.id, e.rev)),
        value: entry.value,
        reminder_min: entry.reminder_min,
        source: entry.source_id.zip(entry.source_rev),
        conflicts: keys,
        issued: Instant::now(),
    })?;
    Ok(Preview {
        token,
        before,
        after,
        conflicts,
    })
}

#[tauri::command]
pub(crate) async fn schedule_preview(
    db: State<'_, MemoDb>,
    previews: State<'_, Previews>,
    input: ScheduleDraft,
) -> Result<Preview, String> {
    db.with(|store| preview(store, &previews, input))
}

#[tauri::command]
pub(crate) async fn schedule_confirm<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, MemoDb>,
    previews: State<'_, Previews>,
    token: String,
) -> Result<Receipt, String> {
    let receipt = db.with(|store| {
        let ticket = previews
            .0
            .lock()
            .map_err(|_| "unavailable")?
            .remove(&token)
            .filter(|t| t.issued.elapsed() < TTL)
            .ok_or("stale_revision")?;
        if let Some((id, rev)) = &ticket.source {
            eligible(store, id, *rev)?;
        }
        if let Some((id, rev)) = ticket.edit {
            return store.edit_entry_at(
                &id,
                rev,
                ticket.value,
                ticket.reminder_min,
                Some(ticket.version),
            );
        }
        // Independent fixed events may be confirmed in either order. SQLite
        // rechecks entry conflicts and this snapshot inside the write transaction.
        let version = store.plan_version()?;
        if version != ticket.version {
            let live: Vec<_> = related_busy(store, &ticket.value)?
                .into_iter()
                .map(|i| (i.id, i.rev))
                .collect();
            if live != ticket.additional {
                return Err("stale_revision".into());
            }
        }
        store.add_fixed_at(
            ticket.value,
            ticket.reminder_min,
            ticket.source,
            &ticket.conflicts,
            Some(version),
        )
    })?;
    announce(&window);
    Ok(receipt)
}

fn announce<R: tauri::Runtime>(window: &WebviewWindow<R>) {
    // The submitting view refreshes from its receipt. Invalidate only its peer.
    let peer = if window.label() == "main" {
        "quick"
    } else {
        "main"
    };
    let _ = window.emit_to(peer, "schedule-changed", ());
    let _ = window.emit("clock-changed", ());
}

#[tauri::command]
pub(crate) async fn schedule_undo<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, MemoDb>,
    undo_id: String,
) -> Result<(), String> {
    db.with(|s| {
        if let Some(token) = undo_id.strip_prefix("blocks:") {
            s.undo_blocks(token)
        } else if let Some(token) = undo_id.strip_prefix("course:") {
            s.undo_course(token)
        } else {
            s.undo(&undo_id)
        }
    })?;
    announce(&window);
    Ok(())
}

#[tauri::command]
pub(crate) async fn schedule_reorder<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, MemoDb>,
    day: String,
    ids: Vec<String>,
) -> Result<(), String> {
    parse_day(&day)?;
    let ids = ids
        .iter()
        .map(|id| {
            id.strip_prefix("memo:")
                .map(str::to_owned)
                .ok_or("invalid_input")
        })
        .collect::<Result<Vec<_>, _>>()?;
    db.with(|s| s.order_notes(&ids))?;
    announce(&window);
    Ok(())
}

#[tauri::command]
pub(crate) async fn schedule_note_plan<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, MemoDb>,
    id: String,
    rev: i64,
    goal_day: Option<String>,
    done: bool,
) -> Result<(), String> {
    if let Some(day) = &goal_day {
        parse_day(day)?;
    }
    let memo = db.with(|store| {
        let note = eligible(store, &id, rev)?;
        let bucket = priority(&note).bucket;
        if (done && bucket != "action") || (goal_day.is_some() && bucket != "goal") {
            return Err("invalid_input".into());
        }
        store.note_plan(&id, rev, goal_day.as_deref(), done)?;
        db.analyst.invalidate(&id);
        store.get(&id, false)
    })?;
    memos::notify(&window, &memo);
    Ok(())
}
