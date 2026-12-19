use super::{
    fixed_start, local_day, CandidateIntent, CandidateKind, Emitter, MemoDb, Mutex, Proposal,
    State, Store, Uuid, WebviewWindow,
};
use deskplan_storage::{BatchEvent, BatchUndo};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Row {
    title: String,
    start_ms: i64,
    end_ms: Option<i64>,
    place: Option<String>,
    reminder_min: Option<u16>,
    series: Option<String>,
    id: Option<String>,
    rev: Option<i64>,
    #[serde(default)]
    cancel: bool,
    #[serde(default)]
    readonly: bool,
    #[serde(default)]
    masked: bool,
}

#[derive(Serialize)]
pub(crate) struct Catalog {
    version: i64,
    events: Vec<Row>,
    notes: Vec<(String, String, String)>,
}

fn catalog(store: &Store, include_notes: bool) -> Result<Catalog, String> {
    let version = store.plan_version()?;
    let series = store.series_map()?;
    let mut events = Vec::new();
    for e in store.entries()? {
        let Some(at) = fixed_start(&e.value) else {
            continue;
        };
        let masked = e.masked;
        events.push(Row {
            title: if masked {
                "忙碌".into()
            } else {
                e.value.title
            },
            start_ms: at,
            end_ms: e.value.end_ms,
            place: if masked { None } else { e.value.place },
            reminder_min: if masked { None } else { e.reminder_min },
            series: if masked {
                None
            } else {
                series.get(&e.id).cloned()
            },
            id: (!masked && e.manual).then_some(e.id),
            rev: (!masked && e.manual).then_some(e.rev),
            cancel: false,
            readonly: masked || !e.manual,
            masked,
        });
    }
    for c in store.courses()?.into_iter().filter(|c| !c.cancelled) {
        let v = c.value;
        events.push(Row {
            title: v.title,
            start_ms: v.start_ms,
            end_ms: Some(v.end_ms),
            place: v.room,
            reminder_min: v.reminder_min,
            series: None,
            id: None,
            rev: None,
            cancel: false,
            readonly: true,
            masked: false,
        });
    }
    for b in store.blocks()? {
        events.push(Row {
            title: "已安排的时间".into(),
            start_ms: b.start_ms,
            end_ms: Some(b.end_ms),
            place: None,
            reminder_min: None,
            series: None,
            id: None,
            rev: None,
            cancel: false,
            readonly: true,
            masked: true,
        });
    }
    let mut notes = vec![];
    if include_notes {
        let kinds = store.import_kinds()?;
        for n in store.agenda_notes()?.into_iter().filter(|n| !n.done) {
            let kind = kinds.get(&n.id).cloned().unwrap_or_else(|| {
                if super::priority(&n).bucket == "note" {
                    "note".into()
                } else {
                    "task".into()
                }
            });
            let text = if n.plain.trim().is_empty() {
                n.title
            } else {
                n.plain
            };
            if !text.trim().is_empty() {
                notes.push((n.id, kind, text))
            }
        }
    }
    Ok(Catalog {
        version,
        events,
        notes,
    })
}

#[derive(Default)]
pub(crate) struct LastBatch(Mutex<Option<(String, i64, BatchUndo)>>);

fn into_event(row: Row) -> Result<BatchEvent, String> {
    let day = local_day(row.start_ms)?;
    if let Some(end) = row.end_ms {
        local_day(end)?;
    }
    if row.id.is_some() != row.rev.is_some()
        || row.masked
        || row.readonly
        || row.series.as_ref().is_some_and(|s| s.len() > 80)
    {
        return Err("invalid_input".into());
    }
    Ok(BatchEvent {
        previous: row.id.zip(row.rev),
        cancel: row.cancel,
        reminder: row.reminder_min,
        series: row.series,
        proposal: Proposal {
            kind: CandidateKind::Event,
            intent: CandidateIntent::Add,
            title: row.title,
            evidence: String::new(),
            time_text: None,
            start_ms: Some(row.start_ms),
            end_ms: row.end_ms,
            due_ms: None,
            day: Some(day),
            minutes: None,
            place: row.place,
            target: None,
            issues: vec![],
        },
    })
}

#[tauri::command]
pub(crate) fn exchange_catalog(
    window: WebviewWindow,
    db: State<'_, MemoDb>,
    include_notes: bool,
) -> Result<Catalog, String> {
    if window.label() != "main" {
        return Err("wrong_window".into());
    }
    db.with(|s| catalog(s, include_notes))
}

#[tauri::command]
pub(crate) fn exchange_apply(
    window: WebviewWindow,
    db: State<'_, MemoDb>,
    last: State<'_, LastBatch>,
    version: i64,
    events: Vec<Row>,
    notes: Vec<(String, String)>,
) -> Result<String, String> {
    if window.label() != "main" || !(1..=3000).contains(&(events.len() + notes.len())) {
        return Err("invalid_input".into());
    }
    let changes = events
        .into_iter()
        .map(into_event)
        .collect::<Result<Vec<_>, _>>()?;
    let id = Uuid::new_v4().to_string();
    let mut slot = last.0.lock().map_err(|_| "unavailable")?;
    db.with(|s| {
        let undo = s.apply_batch(version, changes, notes)?;
        *slot = Some((id.clone(), s.plan_version()?, undo));
        Ok(())
    })?;
    let _ = window.emit("schedule-changed", ());
    let _ = window.emit("clock-changed", ());
    Ok(id)
}

#[tauri::command]
pub(crate) fn exchange_undo(
    window: WebviewWindow,
    db: State<'_, MemoDb>,
    last: State<'_, LastBatch>,
    token: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("wrong_window".into());
    }
    let mut slot = last.0.lock().map_err(|_| "unavailable")?;
    let (_, version, undo) = slot
        .as_ref()
        .filter(|(id, _, _)| id == &token)
        .ok_or("stale_revision")?;
    db.with(|s| s.undo_batch(undo, *version))?;
    *slot = None;
    let _ = window.emit("schedule-changed", ());
    let _ = window.emit("clock-changed", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exchange_json_and_sqlite_survive_restart_and_keep_imports_out_of_awards() {
        let tmp = tempfile::tempdir().unwrap();
        let mut db = Store::open(tmp.path()).unwrap();
        let sample = serde_json::json!({"title":"实验报告讨论","startMs":1797674400000i64,"endMs":1797679800000i64,"reminderMin":10,"place":"实训楼 403","series":"1"});
        let row: Row = serde_json::from_value(sample).unwrap();
        let notes = vec![
            ("task".to_owned(), "拿快递".to_owned()),
            ("note".to_owned(), "设计灵感".to_owned()),
        ];
        let version = db.plan_version().unwrap();
        db.apply_batch(version, vec![into_event(row).unwrap()], notes)
            .unwrap();
        drop(db);
        let mut db = Store::open(tmp.path()).unwrap();
        let result = catalog(&db, true).unwrap();
        assert_eq!(result.events.len(), 1);
        assert_eq!(result.events[0].reminder_min, Some(10));
        assert!(result.events[0].series.is_some());
        assert_eq!(result.notes.len(), 2);
        assert!(catalog(&db, false).unwrap().notes.is_empty());
        let activity = serde_json::to_value(db.activity().unwrap()).unwrap();
        assert!(activity["days"]
            .as_array()
            .unwrap()
            .iter()
            .all(|d| d["recorded"] == 0));
        let day = super::super::local_day(1797674400000).unwrap();
        let view = super::super::project(&db, day).unwrap();
        assert!(view
            .items
            .iter()
            .any(|i| i.title == "拿快递" && i.bucket == Some("action")));
        assert!(view
            .items
            .iter()
            .any(|i| i.title == "设计灵感" && i.bucket == Some("note")));
        assert_eq!(view.items.iter().filter(|i| i.fixed).count(), 1);
        assert!(db
            .apply_batch(version, vec![], vec![("task".into(), "旧预览".into())])
            .is_err());
        drop(db);
        let reopened = Store::open(tmp.path()).unwrap();
        let after = catalog(&reopened, true).unwrap();
        assert_eq!(after.events.len(), result.events.len());
        assert_eq!(after.notes.len(), result.notes.len());
    }
}
