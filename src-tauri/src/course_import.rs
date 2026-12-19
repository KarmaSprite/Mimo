//! Imported documents stay in the WebView. Rust accepts only a reviewed,
//! bounded set of rows and freezes the expanded dates behind one preview token.
use crate::{memos::MemoDb, understanding::reference};
use chrono::{DateTime, Datelike, Days, NaiveDate, NaiveTime, TimeZone as _, Utc, Weekday};
use deskplan_core::{CourseOccurrence, CourseRange, CourseStatus, TimeZone};
use deskplan_storage::{courses::local_course_id, Store};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Runtime, State};
use uuid::Uuid;

#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Draft {
    start_date: String,
    max_week: u16,
    times: Vec<Period>,
    rows: Vec<Course>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Period {
    node: u16,
    start_time: String,
    end_time: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Course {
    title: String,
    teacher: String,
    room: String,
    day: u16,
    start_node: u16,
    end_node: u16,
    weeks: Vec<Weeks>,
    start_time: String,
    end_time: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Weeks {
    start_week: u16,
    end_week: u16,
    #[serde(rename = "type")]
    parity: u8,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    token: String,
    start_date: String,
    end_date: String,
    existing: usize,
    count: usize,
    removed: usize,
    changes: Vec<String>,
}

struct Ticket {
    token: String,
    version: i64,
    issued: Instant,
    start: i64,
    end: i64,
    range: CourseRange,
}

#[derive(Default)]
pub(crate) struct Pending(Mutex<Option<Ticket>>);

type Hours = (NaiveTime, NaiveTime);

fn hours(start: &str, end: &str) -> Result<Hours, String> {
    let parse = |s: &str| {
        NaiveTime::parse_from_str(s, "%H:%M")
            .ok()
            .filter(|time| time.format("%H:%M").to_string() == s)
            .ok_or("course_time")
    };
    let interval = (parse(start)?, parse(end)?);
    if interval.0 >= interval.1 {
        return Err("course_time".into());
    }
    Ok(interval)
}

fn template(times: Vec<Period>) -> Result<BTreeMap<u16, Hours>, String> {
    let mut periods = BTreeMap::new();
    for item in times {
        if !(1..=32).contains(&item.node) || periods.contains_key(&item.node) {
            return Err("course_time".into());
        }
        if item.start_time.is_empty() && item.end_time.is_empty() {
            continue;
        }
        periods.insert(item.node, hours(&item.start_time, &item.end_time)?);
    }
    let mut last = None;
    for (start, end) in periods.values() {
        if last.is_some_and(|t| start < t) {
            return Err("course_time".into());
        }
        last = Some(end);
    }
    Ok(periods)
}

fn instant(day: NaiveDate, time: NaiveTime) -> Result<DateTime<Utc>, String> {
    TimeZone::Asia__Shanghai
        .from_local_datetime(&day.and_time(time))
        .single()
        .map(|value| value.with_timezone(&Utc))
        .ok_or_else(|| "course_date".into())
}

fn active_weeks(ranges: &[Weeks], max: u16) -> Result<BTreeSet<u16>, String> {
    if ranges.is_empty() || ranges.len() > 53 {
        return Err("course_weeks".into());
    }
    let mut weeks = BTreeSet::new();
    for r in ranges {
        if r.start_week == 0 || r.end_week > max || r.start_week > r.end_week || r.parity > 2 {
            return Err("course_weeks".into());
        }
        let mut matches = false;
        for week in r.start_week..=r.end_week {
            if r.parity == 0 || week % 2 == u16::from(r.parity % 2) {
                matches = true;
                weeks.insert(week);
            }
        }
        if !matches {
            return Err("course_weeks".into());
        }
    }
    Ok(weeks)
}

fn expand(input: Draft, first: NaiveDate) -> Result<BTreeMap<String, CourseOccurrence>, String> {
    if input.rows.is_empty() || input.rows.len() > 500 || input.times.len() > 32 {
        return Err("course_limit".into());
    }
    let periods = template(input.times)?;
    let mut instances = BTreeMap::new();
    for row in input.rows {
        let title = row.title.trim();
        if title.is_empty()
            || title == "无"
            || !(1..=7).contains(&row.day)
            || !(1..=32).contains(&row.start_node)
            || !(row.start_node..=32).contains(&row.end_node)
            || [&row.title, &row.room, &row.teacher]
                .iter()
                .any(|s| s.chars().count() > 200 || s.contains(char::is_control))
        {
            return Err("invalid_input".into());
        }
        let nodes: Vec<_> = (row.start_node..=row.end_node).collect();
        let (start, end) = if !row.start_time.is_empty() || !row.end_time.is_empty() {
            hours(&row.start_time, &row.end_time)?
        } else {
            if nodes.iter().any(|n| !periods.contains_key(n)) {
                return Err("course_time".into());
            }
            (periods[&row.start_node].0, periods[&row.end_node].1)
        };
        let place = [row.room.trim(), row.teacher.trim()]
            .into_iter()
            .filter(|s| !s.is_empty() && *s != "无")
            .collect::<Vec<_>>()
            .join(" · ");
        if place.chars().count() > 200 {
            return Err("invalid_input".into());
        }
        let room = (!place.is_empty()).then_some(place);
        for week in active_weeks(&row.weeks, input.max_week)? {
            let date = first + Days::new(u64::from((week - 1) * 7 + row.day - 1));
            let id = local_course_id(&date.to_string(), row.start_node, title);
            let occurrence = CourseOccurrence {
                id: id.clone(),
                title: title.to_owned(),
                room: room.clone(),
                start: instant(date, start)?,
                end: instant(date, end)?,
                periods: nodes.clone(),
            };
            if let Some(existing) = instances.get(&id) {
                if existing != &occurrence {
                    return Err("course_duplicate".into());
                }
            } else {
                instances.insert(id, occurrence);
            }
        }
    }
    Ok(instances)
}

fn prepare(store: &Store, pending: &Pending, input: Draft) -> Result<Preview, String> {
    let first = reference(&input.start_date, 0).map_err(|_| "course_date")?;
    if input.start_date.is_empty()
        || first.weekday() != Weekday::Mon
        || !(1..=53).contains(&input.max_week)
    {
        return Err("course_date".into());
    }
    let until = first + Days::new(u64::from(input.max_week) * 7);
    let last = until - Days::new(1);
    if last.year() > 2099 {
        return Err("course_date".into());
    }
    let start = instant(first, NaiveTime::MIN)?.timestamp_millis();
    let end = instant(until, NaiveTime::MIN)?.timestamp_millis();
    let occurrences = expand(input, first)?;
    let version = store.plan_version()?;
    let existing = store.course_sources(start, end)?;
    let mut changes = Vec::new();
    let mut old: Vec<_> = store
        .course_bases()?
        .into_iter()
        .filter(|(_, c, _)| c.start_ms < end && c.end_ms > start)
        .collect();
    let entries = store.entries()?;
    let fmt = |ms| {
        chrono::DateTime::from_timestamp_millis(ms)
            .map(|d| {
                d.with_timezone(&deskplan_core::TimeZone::Asia__Shanghai)
                    .format("%m-%d %H:%M")
                    .to_string()
            })
            .unwrap_or_default()
    };
    for c in occurrences.values() {
        let time = c.start.timestamp_millis();
        let finish = c.end.timestamp_millis();
        let desc = format!("{} {}", fmt(time), c.title);
        let exact = old.iter().position(|(id, _, _)| id == &c.id);
        // Infer a move only for a unique unmatched occurrence in the same teaching week.
        let unmatched = |id: &String, title: &str, at: i64| {
            !occurrences.contains_key(id)
                && title == c.title
                && (at - start) / 604_800_000 == (time - start) / 604_800_000
        };
        let found = exact.or_else(|| {
            let mut iter = old
                .iter()
                .enumerate()
                .filter(|(_, (id, b, _))| unmatched(id, &b.title, b.start_ms));
            let (index, _) = iter.next()?;
            if iter.next().is_some()
                || occurrences
                    .values()
                    .filter(|n| {
                        n.title == c.title
                            && !existing.contains(&n.id)
                            && (n.start.timestamp_millis() - start) / 604_800_000
                                == (time - start) / 604_800_000
                    })
                    .count()
                    != 1
            {
                return None;
            }
            Some(index)
        });
        if let Some(index) = found {
            let (_, b, local) = old.remove(index);
            let note = if local {
                " · 保留本地调整，请核对"
            } else {
                ""
            };
            if b.start_ms != time || b.end_ms != finish {
                changes.push(format!(
                    "调时　{} {}–{} → {}–{}{note}",
                    c.title,
                    fmt(b.start_ms),
                    fmt(b.end_ms),
                    fmt(time),
                    fmt(finish)
                ));
            }
            if b.room != c.room {
                changes.push(format!(
                    "换教室　{desc}　{} → {}{note}",
                    b.room.as_deref().unwrap_or("未定"),
                    c.room.as_deref().unwrap_or("未定")
                ));
            }
        } else {
            changes.push(format!("新增　{desc}"));
        }
        for event in &entries {
            if event.value.kind == deskplan_core::CandidateKind::Event
                && event.value.start_ms.is_some_and(|at| {
                    deskplan_core::agenda::overlaps(time, Some(finish), at, event.value.end_ms)
                })
            {
                changes.push(format!(
                    "冲突　{desc} 与 {}",
                    if event.masked {
                        "忙碌"
                    } else {
                        &event.value.title
                    }
                ));
            }
        }
    }
    for (_, b, local) in old {
        changes.push(format!(
            "取消　{} {}{}",
            fmt(b.start_ms),
            b.title,
            if local {
                " · 保留本地调整，请核对"
            } else {
                ""
            }
        ));
    }
    let preview = Preview {
        changes,
        token: Uuid::new_v4().to_string(),
        start_date: first.to_string(),
        end_date: last.to_string(),
        existing: existing.len(),
        count: occurrences.len(),
        removed: existing
            .iter()
            .filter(|id| !occurrences.contains_key(*id))
            .count(),
    };
    let range = CourseRange {
        status: CourseStatus::Fresh,
        updated_at: None,
        occurrences: occurrences.into_values().collect(),
    };
    let ticket = Ticket {
        token: preview.token.clone(),
        version,
        issued: Instant::now(),
        start,
        end,
        range,
    };
    *pending.0.lock().map_err(|_| "unavailable")? = Some(ticket);
    Ok(preview)
}

fn confirm(store: &mut Store, pending: &Pending, token: &str) -> Result<(), String> {
    let ticket = {
        let mut guard = pending.0.lock().map_err(|_| "unavailable")?;
        guard
            .take_if(|t| t.token == token)
            .filter(|t| t.issued.elapsed() < Duration::from_secs(900))
            .ok_or("stale_revision")?
    };
    store.sync_courses_at(ticket.start, ticket.end, &ticket.range, ticket.version)
}

#[tauri::command]
pub(crate) async fn course_preview(
    db: State<'_, MemoDb>,
    pending: State<'_, Pending>,
    input: Draft,
) -> Result<Preview, String> {
    db.with(|store| prepare(store, &pending, input))
}

#[tauri::command]
pub(crate) async fn course_confirm<R: Runtime>(
    db: State<'_, MemoDb>,
    pending: State<'_, Pending>,
    app: AppHandle<R>,
    token: String,
) -> Result<(), String> {
    db.with(|store| confirm(store, &pending, &token))?;
    let _ = app.emit("schedule-changed", ());
    let _ = app.emit("clock-changed", ());
    Ok(())
}
