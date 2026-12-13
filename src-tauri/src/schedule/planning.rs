//! The webview submits references and choices only. Titles, deadlines, time,
//! locks and the snapshot used at commit are always supplied by the desktop.
use super::{
    entry_item, fixed_start, local_day, mark_conflicts, midnight, parse_day, sorted_notes, MemoDb,
    ScheduleItem, TTL,
};
use chrono::Utc;
use deskplan_core::{
    planner::{self, Span, Task},
    Receipt,
};
use deskplan_storage::{
    blocks::{Block, BlockChange},
    courses::{Class, Instance},
    Store,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
    time::Instant,
};
use tauri::State;
use uuid::Uuid;

const MINUTE: i64 = 60_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    day: String,
    action: Action,
    tasks: Vec<Choice>,
    start_ms: Option<i64>,
    end_ms: Option<i64>,
    #[serde(default)]
    breaks: Vec<Interval>,
    #[serde(default)]
    buffer_min: u32,
    place: Option<String>,
}
#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Action {
    Place,
    Remove,
    Adjust,
    CourseMove,
    CourseCancel,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Choice {
    id: String,
    rev: i64,
    minutes: Option<u32>,
    min_chunk: Option<u32>,
    locked: Option<bool>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Interval {
    start_ms: i64,
    end_ms: i64,
}

#[derive(Serialize, Default)]
pub(crate) struct Preview {
    token: Option<String>,
    changes: Vec<Change>,
    skipped: Vec<Skipped>,
    free: Vec<Interval>,
}
#[derive(Serialize)]
struct Change {
    before: Option<ScheduleItem>,
    after: Option<ScheduleItem>,
    reason: String,
}
#[derive(Serialize)]
struct Skipped {
    title: String,
    reason: String,
}

enum Mutation {
    Blocks(Vec<BlockChange>),
    Course {
        id: String,
        rev: i64,
        original_start: i64,
        value: Option<Class>,
    },
    Applied(Receipt),
}
struct Ticket {
    version: i64,
    issued: Instant,
    mutation: Mutation,
}

#[derive(Default)]
pub(crate) struct Pending(Mutex<HashMap<String, Ticket>>);

impl Pending {
    fn issue(&self, version: i64, mutation: Mutation) -> Result<String, String> {
        let mut map = self.0.lock().map_err(|_| "unavailable")?;
        map.retain(|_, v| v.issued.elapsed() < TTL);
        if map.len() >= 64 {
            if let Some(key) = map
                .iter()
                .min_by_key(|(_, v)| v.issued)
                .map(|(k, _)| k.clone())
            {
                map.remove(&key);
            }
        }
        let token = Uuid::new_v4().to_string();
        map.insert(
            token.clone(),
            Ticket {
                version,
                issued: Instant::now(),
                mutation,
            },
        );
        Ok(token)
    }
    fn commit(&self, store: &mut Store, token: &str, now: i64) -> Result<Receipt, String> {
        let mut map = self.0.lock().map_err(|_| "unavailable")?;
        let ticket = map
            .get_mut(token)
            .filter(|v| v.issued.elapsed() < TTL)
            .ok_or("stale_revision")?;
        let undo = match &ticket.mutation {
            Mutation::Applied(receipt) => {
                return Ok(Receipt {
                    duplicate: true,
                    ..receipt.clone()
                })
            }
            Mutation::Blocks(changes) => {
                if changes
                    .iter()
                    .flat_map(|c| c.before.iter().chain(c.after.iter()))
                    .any(|b| b.start_ms < now)
                {
                    return Err("stale_revision".into());
                }
                format!("blocks:{}", store.apply_blocks(ticket.version, changes)?)
            }
            Mutation::Course {
                id,
                rev,
                original_start,
                value,
            } => {
                if *original_start < now || value.as_ref().is_some_and(|v| v.start_ms < now) {
                    return Err("stale_revision".into());
                }
                format!(
                    "course:{}",
                    store.change_course(ticket.version, id, *rev, value.as_ref())?
                )
            }
        };
        let receipt = Receipt {
            item_id: token.into(),
            undo_id: Some(undo),
            duplicate: false,
        };
        ticket.mutation = Mutation::Applied(receipt.clone());
        Ok(receipt)
    }
}

fn bounds(day: &str) -> Result<Span, String> {
    let d = parse_day(day)?;
    Ok(Span {
        start: midnight(d)?,
        end: midnight(d.succ_opt().ok_or("invalid_input")?)?,
    })
}

fn interval(start: i64, end: i64, range: Span) -> Result<Span, String> {
    if start < range.start
        || end > range.end
        || start >= end
        || start % MINUTE != 0
        || end % MINUTE != 0
    {
        return Err("invalid_input".into());
    }
    Ok(Span { start, end })
}

fn parents(store: &Store, day: &str) -> Result<Vec<ScheduleItem>, String> {
    let mut items = Vec::new();
    for entry in store.entries()? {
        if entry.masked || fixed_start(&entry.value).is_some() {
            continue;
        }
        let kind = if entry.value.due_ms.is_some() {
            "deadline"
        } else {
            "unassigned"
        };
        let mut item = entry_item(&entry, entry.value.day.as_deref().unwrap_or(day), kind);
        if let Some(due) = item.due_ms {
            item.day = local_day(due)?;
        }
        items.push(item);
    }
    items.sort_by_key(|item| item.due_ms.unwrap_or(i64::MAX));
    items.extend(sorted_notes(store, day)?);
    Ok(items)
}

fn block_item(block: &Block, parent: Option<&ScheduleItem>) -> Result<ScheduleItem, String> {
    // A hidden source occupies time without leaking its title, text, ID or deadline.
    let mut item = ScheduleItem {
        id: format!("block:{}", block.id),
        rev: block.rev,
        kind: "block",
        title: "忙碌".into(),
        source_label: "忙碌",
        day: local_day(block.start_ms)?,
        start_ms: Some(block.start_ms),
        end_ms: Some(block.end_ms),
        minutes: Some(((block.end_ms - block.start_ms) / MINUTE) as u32),
        locked: true,
        ..Default::default()
    };
    if let Some(parent) = parent {
        item.title = parent.title.clone();
        item.parent_id = Some(parent.id.clone());
        item.source_id = parent.source_id.clone();
        item.source_rev = parent.source_rev;
        item.source_label = "执行块";
        item.due_ms = parent.due_ms;
        item.evidence = parent.evidence.clone();
        item.locked = block.locked;
        item.done = parent.done;
    }
    Ok(item)
}

fn course_item(course: &Instance) -> Result<ScheduleItem, String> {
    let v = &course.value;
    Ok(ScheduleItem {
        id: format!("course:{}", course.id),
        rev: course.rev,
        kind: "course",
        title: v.title.clone(),
        fixed: true,
        source_label: "课程",
        locked: course.review,
        day: local_day(v.start_ms)?,
        start_ms: Some(v.start_ms),
        end_ms: Some(v.end_ms),
        place: v.room.clone(),
        reminder_min: v.reminder_min,
        reason: course.review.then_some("课表来源已变化，请核对本次安排"),
        ..Default::default()
    })
}

pub(super) fn extra_items(store: &Store, day: &str) -> Result<(Vec<ScheduleItem>, bool), String> {
    let mut items = Vec::new();
    let mut cancelled_course_review = false;
    for course in store.courses()? {
        if !course.cancelled {
            items.push(course_item(&course)?);
        } else if course.review && local_day(course.value.start_ms)? == day {
            cancelled_course_review = true;
        }
    }
    let blocks = store.blocks()?;
    if !blocks.is_empty() {
        let sources = parents(store, day)?;
        let lookup: HashMap<_, _> = sources.iter().map(|s| (&s.id, s)).collect();
        for block in blocks {
            items.push(block_item(&block, lookup.get(&block.parent).copied())?);
        }
    }
    Ok((items, cancelled_course_review))
}

#[tauri::command]
pub(crate) async fn plan_candidates(
    db: State<'_, MemoDb>,
    day: String,
) -> Result<Vec<ScheduleItem>, String> {
    let range = bounds(&day)?;
    db.with(|store| {
        let mut items = parents(store, &day)?;
        items.retain(|p| !p.done && p.due_ms.is_none_or(|due| due >= range.start));
        let mut blocks = Vec::new();
        for b in store.blocks()? {
            if b.start_ms >= range.start && b.start_ms < range.end && !b.locked {
                if let Some(source) = items.iter().find(|p| p.id == b.parent) {
                    blocks.push(block_item(&b, Some(source))?);
                }
            }
        }
        items.extend(blocks);
        Ok(items)
    })
}

fn preview_course(store: &Store, input: &Request, now: i64) -> Result<(Preview, Mutation), String> {
    let choice = &input.tasks[0];
    let id = choice.id.strip_prefix("course:").ok_or("invalid_input")?;
    let course = store
        .courses()?
        .into_iter()
        .find(|c| c.id == id && c.rev == choice.rev && !c.cancelled && !c.review)
        .ok_or("stale_revision")?;
    let before = course_item(&course)?;
    if course.value.start_ms < now {
        return Err("past".into());
    }
    let mut change = Change {
        before: Some(before),
        after: None,
        reason: "只取消本次课程，其他周次保持不变".into(),
    };
    let mut value = None;
    if input.action == Action::CourseMove {
        let start = input.start_ms.ok_or("invalid_input")?;
        let end = input.end_ms.ok_or("invalid_input")?;
        let day = local_day(start)?;
        interval(start, end, bounds(&day)?)?;
        if start < now {
            return Err("past".into());
        }
        if input
            .place
            .as_ref()
            .is_some_and(|p| p.chars().count() > 200)
        {
            return Err("invalid_input".into());
        }
        let room = match &input.place {
            None => course.value.room.clone(),
            Some(room) => (!room.trim().is_empty()).then(|| room.trim().to_string()),
        };
        let moved = Class {
            start_ms: start,
            end_ms: end,
            room,
            ..course.value.clone()
        };
        let mut rows = super::project(store, day)?.items;
        rows.retain(|i| i.id != choice.id && matches!(i.kind, "course" | "fixed" | "block"));
        rows.push(course_item(&Instance {
            value: moved.clone(),
            ..course.clone()
        })?);
        mark_conflicts(&mut rows);
        let after = rows.pop().ok_or("invalid_input")?;
        change.reason = if after.conflict {
            format!(
                "本次调课与{}冲突，确认后仍保留双方",
                after.conflict_with.join("、")
            )
        } else {
            "仅调整本次课程，其他周次保持不变".into()
        };
        change.after = Some(after);
        value = Some(moved);
    }
    Ok((
        Preview {
            changes: vec![change],
            ..Default::default()
        },
        Mutation::Course {
            id: id.into(),
            rev: course.rev,
            original_start: course.value.start_ms,
            value,
        },
    ))
}

struct Selected<'a> {
    source: &'a ScheduleItem,
    old: Option<&'a Block>,
    choice: &'a Choice,
    priority: usize,
}

impl Selected<'_> {
    fn task(&self) -> Task {
        let original = self.old.map(|b| Span {
            start: b.start_ms,
            end: b.end_ms,
        });
        let minutes = if let Some(span) = original {
            Some(((span.end - span.start) / MINUTE) as u32)
        } else {
            self.choice.minutes.or(self.source.minutes)
        };
        Task {
            id: self.choice.id.clone(),
            minutes,
            deadline: self.source.due_ms,
            priority: self.priority,
            original,
            min_chunk: self.choice.min_chunk,
        }
    }
    fn change(
        &self,
        slot: Option<Span>,
        reason: &str,
    ) -> Result<Option<(Change, BlockChange)>, String> {
        let before = self.old.cloned();
        let after = slot.map(|s| Block {
            id: self
                .old
                .map(|b| b.id.clone())
                .unwrap_or_else(|| Uuid::new_v4().to_string()),
            rev: self.old.map_or(1, |b| b.rev + 1),
            parent: self.source.id.clone(),
            start_ms: s.start,
            end_ms: s.end,
            locked: self.choice.locked.unwrap_or(false),
        });
        if let (Some(a), Some(b)) = (&before, &after) {
            if (a.start_ms, a.end_ms, a.locked) == (b.start_ms, b.end_ms, b.locked) {
                return Ok(None);
            }
        }
        let project = |b: &Block| block_item(b, Some(self.source));
        Ok(Some((
            Change {
                before: before.as_ref().map(project).transpose()?,
                after: after.as_ref().map(project).transpose()?,
                reason: reason.into(),
            },
            BlockChange { before, after },
        )))
    }
}

fn preview_blocks(
    store: &Store,
    input: &Request,
    now: i64,
    range: Span,
) -> Result<(Preview, Mutation), String> {
    let sources = parents(store, &input.day)?;
    let blocks = store.blocks()?;
    let mut selected = Vec::new();
    let mut removed = HashSet::new();
    let mut ids = HashSet::new();
    for choice in &input.tasks {
        if !ids.insert(&choice.id)
            || choice.minutes.is_some_and(|m| m == 0 || m > 1440)
            || choice
                .min_chunk
                .is_some_and(|m| m == 0 || m > 1440 || input.action != Action::Adjust)
        {
            return Err("invalid_input".into());
        }
        let old = if let Some(id) = choice.id.strip_prefix("block:") {
            let b = blocks
                .iter()
                .find(|b| b.id == id && b.rev == choice.rev)
                .ok_or("stale_revision")?;
            if b.start_ms < now {
                return Err("past".into());
            }
            if b.start_ms < range.start || b.end_ms > range.end || choice.min_chunk.is_some() {
                return Err("invalid_input".into());
            }
            if b.locked
                && !(input.action == Action::Place
                    && choice.locked == Some(false)
                    && input.start_ms == Some(b.start_ms)
                    && choice.minutes.map(|m| i64::from(m) * MINUTE) == Some(b.end_ms - b.start_ms))
            {
                return Err("locked".into());
            }
            removed.insert(id);
            Some(b)
        } else {
            None
        };
        let parent = old.map_or(&choice.id, |b| &b.parent);
        let (priority, source) = sources
            .iter()
            .enumerate()
            .find(|(_, p)| &p.id == parent)
            .ok_or("stale_revision")?;
        if old.is_none() && source.rev != choice.rev {
            return Err("stale_revision".into());
        }
        if source.done && input.action != Action::Remove {
            return Err("invalid_input".into());
        }
        selected.push(Selected {
            source,
            old,
            choice,
            priority,
        });
    }
    let mut busy: Vec<_> = store
        .entries()?
        .iter()
        .filter_map(|e| {
            fixed_start(&e.value).map(|start| Span {
                start,
                end: e.value.end_ms.unwrap_or(start),
            })
        })
        .collect();
    busy.extend(
        store
            .courses()?
            .iter()
            .filter(|c| !c.cancelled)
            .map(|c| Span {
                start: c.value.start_ms,
                end: c.value.end_ms,
            }),
    );
    busy.extend(
        blocks
            .iter()
            .filter(|b| !removed.contains(b.id.as_str()))
            .map(|b| Span {
                start: b.start_ms,
                end: b.end_ms,
            }),
    );
    for rest in &input.breaks {
        busy.push(interval(rest.start_ms, rest.end_ms, range)?);
    }
    let mut result = Preview::default();
    let mut changes = Vec::new();
    let mut record = |s: &Selected<'_>, slot, reason: &str| -> Result<(), String> {
        if let Some((change, planned)) = s.change(slot, reason)? {
            result.changes.push(change);
            changes.push(planned);
        }
        Ok(())
    };
    let first = &selected[0];
    match input.action {
        Action::Remove => {
            if first.old.is_none() {
                return Err("invalid_input".into());
            }
            record(first, None, "只撤下本次执行时间，保留来源、截止和其他安排")?;
        }
        Action::Place => {
            let start = input.start_ms.ok_or("invalid_input")?;
            let minutes = first.choice.minutes.ok_or("invalid_input")?;
            let end = start
                .checked_add(i64::from(minutes) * MINUTE)
                .ok_or("invalid_input")?;
            if input.end_ms.is_some_and(|v| v != end) {
                return Err("invalid_input".into());
            }
            let slot = interval(start, end, range)?;
            let same_time = first
                .old
                .is_some_and(|b| (b.start_ms, b.end_ms) == (start, end));
            if !same_time {
                planner::fits(slot, now, first.source.due_ms, &busy)?;
            }
            let reason = if first.choice.locked == Some(true) {
                "锁定这段时间，调整节奏时保留"
            } else if same_time {
                "解除本次时间锁定"
            } else {
                "按指定时间安排，原截止保持不变"
            };
            record(first, Some(slot), reason)?;
        }
        Action::Adjust => {
            let window = interval(
                input.start_ms.ok_or("invalid_input")?,
                input.end_ms.ok_or("invalid_input")?,
                range,
            )?;
            if window.end <= now {
                return Err("past".into());
            }
            let tasks: Vec<_> = selected.iter().map(Selected::task).collect();
            let plan = planner::plan(window, now, &busy, input.buffer_min, &tasks)?;
            let lookup = |id: &str| {
                selected
                    .iter()
                    .find(|s| s.choice.id == id)
                    .ok_or("invalid_input")
            };
            for (id, slots) in plan.placed {
                let s = lookup(&id)?;
                let reason = if slots.len() > 1 {
                    "按允许的最短分段排入，保留总时长"
                } else if s.source.due_ms.is_some() {
                    "截止前最早可用的连续空档"
                } else {
                    "按优先顺序排入最早可用空档"
                };
                for slot in slots {
                    record(s, Some(slot), reason)?;
                }
            }
            for (id, reason) in plan.skipped {
                let s = lookup(&id)?;
                let reason = if let Some(b) = s.old {
                    format!("{}–{}，{reason}", clock(b.start_ms)?, clock(b.end_ms)?)
                } else {
                    reason
                };
                result.skipped.push(Skipped {
                    title: s.source.title.clone(),
                    reason,
                });
            }
            result.free = plan
                .free
                .into_iter()
                .filter_map(|s| {
                    let start_ms = (s.start + MINUTE - 1) / MINUTE * MINUTE;
                    let end_ms = s.end / MINUTE * MINUTE;
                    (start_ms < end_ms).then_some(Interval { start_ms, end_ms })
                })
                .collect();
        }
        _ => return Err("invalid_input".into()),
    }
    Ok((result, Mutation::Blocks(changes)))
}

fn clock(ms: i64) -> Result<String, String> {
    Ok(chrono::DateTime::from_timestamp_millis(ms)
        .ok_or("invalid_input")?
        .with_timezone(&deskplan_core::TimeZone::Asia__Shanghai)
        .format("%H:%M")
        .to_string())
}

fn build_preview(
    store: &Store,
    pending: &Pending,
    input: Request,
    now: i64,
) -> Result<Preview, String> {
    let range = bounds(&input.day)?;
    if input.tasks.is_empty()
        || input.tasks.len() > 128
        || input.breaks.len() > 64
        || input.buffer_min > 1440
        || (input.action != Action::Adjust
            && (input.tasks.len() != 1 || input.buffer_min != 0 || !input.breaks.is_empty()))
    {
        return Err("invalid_input".into());
    }
    let version = store.plan_version()?;
    let (mut preview, mutation) = match input.action {
        Action::CourseMove | Action::CourseCancel => preview_course(store, &input, now)?,
        _ => preview_blocks(store, &input, now, range)?,
    };
    if version != store.plan_version()? {
        return Err("stale_revision".into());
    }
    if !preview.changes.is_empty() {
        preview.token = Some(pending.issue(version, mutation)?);
    }
    Ok(preview)
}

#[tauri::command]
pub(crate) async fn plan_preview(
    db: State<'_, MemoDb>,
    pending: State<'_, Pending>,
    input: Request,
) -> Result<Preview, String> {
    db.with(|store| build_preview(store, &pending, input, Utc::now().timestamp_millis()))
}
#[tauri::command]
pub(crate) async fn plan_confirm<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    db: State<'_, MemoDb>,
    pending: State<'_, Pending>,
    token: String,
) -> Result<Receipt, String> {
    let receipt = db.with(|store| pending.commit(store, &token, Utc::now().timestamp_millis()))?;
    if !receipt.duplicate {
        super::announce(&window);
    }
    Ok(receipt)
}
