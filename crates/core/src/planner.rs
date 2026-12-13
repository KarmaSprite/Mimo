//! Deterministic local scheduling for one allowed time window.

use std::cmp::Reverse;
use std::collections::{BTreeSet, BinaryHeap};

use crate::agenda::overlaps;

const MINUTE: i64 = 60_000;

/// Unix milliseconds. Intervals are half-open, with equal endpoints denoting a busy point.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Span {
    pub start: i64,
    pub end: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Task {
    pub id: String,
    pub minutes: Option<u32>,
    pub deadline: Option<i64>,
    pub priority: usize,
    pub original: Option<Span>,
    pub min_chunk: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub placed: Vec<(String, Vec<Span>)>,
    /// Keep the original block for any skipped task that has one.
    pub skipped: Vec<(String, String)>,
    /// Free spans remaining after the placed and retained blocks and all buffers.
    pub free: Vec<Span>,
}

/// Validates a manual placement against the current time, deadline, and busy snapshot.
pub fn fits(slot: Span, now: i64, deadline: Option<i64>, busy: &[Span]) -> Result<(), String> {
    if busy.iter().any(|span| span.start > span.end) {
        return Err("invalid_input".into());
    }
    validate_slot(slot, now, deadline)?;
    if busy.iter().any(|span| {
        let end = (span.start < span.end).then_some(span.end);
        overlaps(slot.start, Some(slot.end), span.start, end)
    }) {
        return Err("conflict".into());
    }
    Ok(())
}

fn validate_slot(slot: Span, now: i64, deadline: Option<i64>) -> Result<(), &'static str> {
    if slot.start >= slot.end {
        return Err("invalid_input");
    }
    if slot.start < now {
        return Err("past");
    }
    if deadline.is_some_and(|deadline| slot.end > deadline) {
        return Err("deadline");
    }
    Ok(())
}

/// Schedules each task once in deadline, priority, and input order.
///
/// The caller includes fixed blocks, rests, and other unavailable times in `busy`
/// and passes each selected task's existing block as `original`.
pub fn plan(
    window: Span,
    now: i64,
    busy: &[Span],
    buffer_min: u32,
    tasks: &[Task],
) -> Result<Plan, String> {
    let mut ids = BTreeSet::new();
    if window.start >= window.end
        || busy.iter().any(|span| span.start > span.end)
        || tasks.iter().any(|task| {
            task.id.trim().is_empty()
                || !ids.insert(task.id.as_str())
                || task.original.is_some_and(|span| span.start >= span.end)
                || task.min_chunk == Some(0)
        })
    {
        return Err("invalid_input".into());
    }

    let start = round_up(window.start.max(now)).unwrap_or(window.end);
    let allowed: Vec<_> = (start < window.end)
        .then_some(Span {
            start,
            end: window.end,
        })
        .into_iter()
        .collect();
    let buffer = i64::from(buffer_min) * MINUTE;
    let mut order: Vec<_> = (0..tasks.len()).collect();
    order.sort_by_key(|&index| {
        let task = &tasks[index];
        (task.deadline.is_none(), task.deadline, task.priority)
    });
    let mut occupied: Vec<_> = busy.iter().map(|&span| with_buffer(span, buffer)).collect();
    let mut retained: Vec<Option<String>> = vec![None; tasks.len()];

    'replan: loop {
        occupied.sort_unstable_by_key(|span| span.start);
        let mut result = Plan {
            placed: Vec::new(),
            skipped: Vec::new(),
            free: subtract(&allowed, &occupied),
        };
        for &index in &order {
            let task = &tasks[index];
            if let Some(reason) = &retained[index] {
                result.skipped.push((task.id.clone(), reason.clone()));
                continue;
            }
            match place(task, &result.free) {
                Ok(chunks) => {
                    let blocks: Vec<_> = chunks
                        .iter()
                        .map(|&span| with_buffer(span, buffer))
                        .collect();
                    result.free = subtract(&result.free, &blocks);
                    result.placed.push((task.id.clone(), chunks));
                }
                Err(reason) => {
                    if let Some(original) = task.original {
                        // Each restart reserves one more original, so the number of passes is bounded.
                        occupied.push(with_buffer(original, buffer));
                        retained[index] = Some(format!("{reason}，已保留原安排"));
                        continue 'replan;
                    }
                    result.skipped.push((task.id.clone(), reason));
                }
            }
        }
        return Ok(result);
    }
}

fn round_up(time: i64) -> Option<i64> {
    let remainder = time.rem_euclid(MINUTE);
    let extra = if remainder == 0 {
        0
    } else {
        MINUTE - remainder
    };
    time.checked_add(extra)
}

fn with_buffer(span: Span, buffer: i64) -> Span {
    // A point must block any placement containing its timestamp, even with zero buffer.
    let after = if span.start == span.end {
        buffer.max(1)
    } else {
        buffer
    };
    Span {
        start: span.start.saturating_sub(buffer),
        end: span.end.saturating_add(after),
    }
}

// Both inputs are ordered by start. Walking a cursor through each gap coalesces busy overlaps.
fn subtract(free: &[Span], busy: &[Span]) -> Vec<Span> {
    let mut result = Vec::new();
    let mut blocks = busy.iter().peekable();
    for gap in free {
        let mut cursor = gap.start;
        while let Some(block) = blocks.peek() {
            if block.start >= gap.end {
                break;
            }
            if block.end > cursor {
                if block.start > cursor {
                    result.push(Span {
                        start: cursor,
                        end: block.start,
                    });
                }
                cursor = block.end;
            }
            if block.end > gap.end {
                break;
            }
            blocks.next();
        }
        if cursor < gap.end {
            result.push(Span {
                start: cursor,
                end: gap.end,
            });
        }
    }
    result
}

fn place(task: &Task, free: &[Span]) -> Result<Vec<Span>, String> {
    let Some(minutes) = task.minutes.filter(|&minutes| minutes > 0) else {
        return Err("未填写有效时长".into());
    };
    let duration = i64::from(minutes) * MINUTE;
    let gaps = free.iter().filter_map(|gap| {
        let start = round_up(gap.start)?;
        let end = gap.end.min(task.deadline.unwrap_or(gap.end));
        (start < end).then_some(Span { start, end })
    });
    // Prefer a single uninterrupted block when one is available.
    if let Some(slot) = gaps.clone().find_map(|gap| {
        let slot = Span {
            start: gap.start,
            end: gap.start.checked_add(duration)?,
        };
        validate_slot(slot, gap.start, Some(gap.end)).ok()?;
        Some(slot)
    }) {
        return Ok(vec![slot]);
    }

    let context = if task.deadline.is_some() {
        "截止前"
    } else {
        "本次窗口内"
    };
    if let Some(min_chunk) = task.min_chunk.filter(|&chunk| chunk <= minutes / 2) {
        let minimum = i64::from(min_chunk) * MINUTE;
        let max_chunks = (minutes / min_chunk) as usize;
        let mut choices = BinaryHeap::new();
        let mut available = 0_i64;
        for gap in gaps {
            let capacity = gap.end.saturating_sub(gap.start) / MINUTE * MINUTE;
            if capacity < minimum {
                continue;
            }
            // Keep the largest capacities within the chunk limit. Prefer earlier gaps on ties.
            choices.push((Reverse(capacity), gap.start));
            available += capacity;
            if choices.len() > max_chunks {
                let (Reverse(smallest), _) = choices.pop().expect("one choice was just added");
                available -= smallest;
            }
            if available >= duration {
                let mut gaps = choices.into_vec();
                gaps.sort_unstable_by_key(|&(_, start)| start);
                let mut remaining = duration;
                let mut reserve = (gaps.len() as i64 - 1) * minimum;
                let chunks = gaps
                    .into_iter()
                    .map(|(Reverse(capacity), start)| {
                        let length = capacity.min(remaining - reserve);
                        remaining -= length;
                        reserve -= minimum;
                        Span {
                            start,
                            end: start + length,
                        }
                    })
                    .collect();
                return Ok(chunks);
            }
        }
        let available = available / MINUTE;
        return Err(format!(
            "{context}能用于分段的空档共 {available} 分钟，本次需要 {minutes} 分钟（每段至少 {min_chunk} 分钟）"
        ));
    }

    let longest = gaps
        .map(|gap| gap.end.saturating_sub(gap.start) / MINUTE)
        .max()
        .unwrap_or(0);
    Err(format!(
        "{context}最长连续空档只有 {longest} 分钟，本次需要 {minutes} 分钟"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::DateTime;
    use serde_json::Value;

    fn span(start: i64, end: i64) -> Span {
        Span {
            start: start * MINUTE,
            end: end * MINUTE,
        }
    }

    fn task(id: &str, minutes: u32) -> Task {
        Task {
            id: id.into(),
            minutes: Some(minutes),
            deadline: None,
            priority: 0,
            original: None,
            min_chunk: None,
        }
    }

    fn epoch(time: &str) -> i64 {
        DateTime::parse_from_rfc3339(time)
            .unwrap()
            .timestamp_millis()
    }

    fn time(hour_minute: &str) -> i64 {
        epoch(&format!("2026-12-17T{hour_minute}:00+08:00"))
    }

    fn interval(start: &str, end: &str) -> Span {
        Span {
            start: time(start),
            end: time(end),
        }
    }

    #[test]
    fn m17_merges_fixed_and_rest_times_and_places_in_deadline_order() {
        let data: Value =
            serde_json::from_str(include_str!("../../../examples/acceptance.json")).unwrap();
        let fixture = data["cases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|case| case["id"] == "M17")
            .unwrap();
        let b1 = data["fixed_events"]
            .as_array()
            .unwrap()
            .iter()
            .find(|event| event["id"] == "B1")
            .unwrap();
        let busy = [
            interval("14:00", "15:35"), // A1 after the accepted one-time change in M17.
            Span {
                start: epoch(b1["start"].as_str().unwrap()),
                end: epoch(b1["end"].as_str().unwrap()),
            },
            interval(
                fixture["breaks"][0][0].as_str().unwrap(),
                fixture["breaks"][0][1].as_str().unwrap(),
            ),
        ];
        let window = interval(
            fixture["window"][0].as_str().unwrap(),
            fixture["window"][1].as_str().unwrap(),
        );
        let now = epoch(fixture["clock"].as_str().unwrap());
        let tasks: Vec<_> = fixture["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .rev()
            .enumerate()
            .map(|(priority, entry)| Task {
                deadline: entry["deadline"].as_str().map(epoch),
                // Keep the report last in the input and give the review priority over the project.
                priority: 2 - priority,
                ..task(
                    entry["title"].as_str().unwrap(),
                    entry["minutes"].as_u64().unwrap().try_into().unwrap(),
                )
            })
            .collect();

        assert_eq!(
            plan(window, now, &busy, 0, &[]).unwrap().free,
            [interval("15:35", "16:20"), interval("16:40", "18:00")]
        );
        let result = plan(window, now, &busy, 0, &tasks).unwrap();
        assert_eq!(
            result.placed,
            [
                ("报告".into(), vec![interval("16:40", "17:40")]),
                ("复习".into(), vec![interval("15:35", "16:15")]),
            ]
        );
        assert_eq!(
            result.free,
            [interval("16:15", "16:20"), interval("17:40", "18:00")]
        );
        let [(id, reason)] = result.skipped.as_slice() else {
            panic!("expected one skipped project");
        };
        assert_eq!(id, "项目");
        assert!(reason.contains("90 分钟"));
        assert_eq!(result, plan(window, now, &busy, 0, &tasks).unwrap());
    }

    #[test]
    fn m18_allows_touching_edges_and_replanning_the_same_block() {
        let window = interval("13:00", "15:00");
        let now = time("12:30");
        let busy = [interval("14:00", "15:00")];
        let slot = interval("13:00", "14:00");
        let task = task("待办", 60);
        let first = plan(window, now, &busy, 0, std::slice::from_ref(&task)).unwrap();
        assert_eq!(first.placed, [("待办".into(), vec![slot])]);
        assert!(first.skipped.is_empty());
        assert_eq!(fits(slot, now, Some(slot.end), &busy), Ok(()));

        let scheduled_task = Task {
            original: Some(slot),
            ..task
        };
        assert_eq!(plan(window, now, &busy, 0, &[scheduled_task]), Ok(first));
    }

    #[test]
    fn m19_reports_how_much_time_is_available_before_deadline() {
        let window = interval("16:00", "17:00");
        let report = Task {
            deadline: Some(time("16:30")),
            ..task("报告", 45)
        };
        let result = plan(window, window.start, &[], 0, &[report]).unwrap();
        assert!(result.placed.is_empty());
        assert_eq!(result.free, [window]);
        assert_eq!(
            result.skipped,
            [(
                "报告".into(),
                "截止前最长连续空档只有 30 分钟，本次需要 45 分钟".into()
            )]
        );
    }

    #[test]
    fn split_leaves_enough_time_for_the_minimum_final_chunk() {
        let task = Task {
            min_chunk: Some(20),
            ..task("报告", 60)
        };
        let result = plan(span(0, 85), 0, &[span(45, 55)], 0, &[task]).unwrap();
        assert_eq!(
            result.placed,
            [("报告".into(), vec![span(0, 40), span(55, 75)])]
        );
        assert!(result.skipped.is_empty());
        assert_eq!(result.free, [span(40, 45), span(75, 85)]);
    }

    #[test]
    fn split_failure_leaves_all_gaps_available() {
        let task = Task {
            min_chunk: Some(20),
            ..task("报告", 60)
        };
        let result = plan(span(0, 70), 0, &[span(45, 55)], 0, &[task]).unwrap();
        assert!(result.placed.is_empty());
        assert_eq!(result.free, [span(0, 45), span(55, 70)]);
        assert!(result.skipped[0].1.contains("共 45 分钟"));
    }

    #[test]
    fn split_redistributes_time_across_three_chunks() {
        let task = Task {
            min_chunk: Some(20),
            ..task("报告", 70)
        };
        let result = plan(span(0, 100), 0, &[span(40, 45), span(70, 75)], 0, &[task]).unwrap();
        assert_eq!(
            result.placed,
            [("报告".into(), vec![span(0, 30), span(45, 65), span(75, 95)])]
        );
    }

    #[test]
    fn split_can_skip_a_small_gap_to_fit_the_chunk_limit() {
        let task = Task {
            min_chunk: Some(30),
            ..task("报告", 80)
        };
        let result = plan(span(0, 140), 0, &[span(30, 40), span(70, 80)], 0, &[task]).unwrap();
        assert_eq!(
            result.placed,
            [("报告".into(), vec![span(0, 30), span(80, 130)])]
        );
    }

    #[test]
    fn retained_originals_are_reserved_before_replanning_other_tasks() {
        let mut unknown = task("未知", 0);
        unknown.minutes = None;
        unknown.original = Some(span(0, 30));
        unknown.priority = 2;
        let mut medium = task("项目", 50);
        medium.original = Some(span(50, 70));
        medium.priority = 1;
        let mut last = task("总结", 15);
        last.priority = 3;
        let result = plan(
            span(0, 100),
            0,
            &[span(85, 100)],
            0,
            &[unknown, medium, task("复习", 20), last],
        )
        .unwrap();
        assert_eq!(
            result.placed,
            [
                ("复习".into(), vec![span(30, 50)]),
                ("总结".into(), vec![span(70, 85)]),
            ]
        );
        assert_eq!(result.skipped.len(), 2);
        assert!(result
            .skipped
            .iter()
            .all(|(_, reason)| reason.contains("已保留原安排")));
        assert!(result.free.is_empty());
    }

    #[test]
    fn respects_buffers_around_fixed_blocks_and_between_tasks() {
        let tasks = [task("甲", 10), task("乙", 10), task("丙", 10)];
        let result = plan(span(0, 70), 0, &[span(20, 30)], 5, &tasks).unwrap();
        assert_eq!(
            result.placed,
            [
                ("甲".into(), vec![span(0, 10)]),
                ("乙".into(), vec![span(35, 45)]),
                ("丙".into(), vec![span(50, 60)]),
            ]
        );
        assert_eq!(result.free, [span(65, 70)]);
    }

    #[test]
    fn rounds_to_minutes_without_placing_over_a_busy_point() {
        let busy = [span(2, 2)];
        let tasks = [task("甲", 1), task("乙", 1)];
        let result = plan(span(0, 5), 1, &busy, 0, &tasks).unwrap();
        assert_eq!(
            result.placed,
            [
                ("甲".into(), vec![span(1, 2)]),
                ("乙".into(), vec![span(3, 4)]),
            ]
        );
        assert_eq!(fits(span(2, 3), 0, None, &busy), Err("conflict".into()));
        assert_eq!(fits(span(1, 2), 0, None, &busy), Ok(()));
        assert_eq!(fits(span(3, 4), 0, None, &busy), Ok(()));
    }

    #[test]
    fn manual_validation_reports_invalid_past_deadline_and_conflict() {
        assert_eq!(fits(span(1, 1), 0, None, &[]), Err("invalid_input".into()));
        assert_eq!(fits(span(1, 2), 2 * MINUTE, None, &[]), Err("past".into()));
        assert_eq!(
            fits(span(1, 3), 0, Some(2 * MINUTE), &[]),
            Err("deadline".into())
        );
        assert_eq!(
            fits(span(1, 3), 0, None, &[span(2, 4)]),
            Err("conflict".into())
        );
    }
}
