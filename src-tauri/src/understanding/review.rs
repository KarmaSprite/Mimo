use super::{today, Analysis, Analyst, Ticket};
use chrono::NaiveDate;
use deskplan_core::{CandidateIntent as Intent, Entry, Interpretation, Proposal, Receipt};
use deskplan_storage::{policy::Snapshot, Confirmation, Store};
use serde::Serialize;
use std::time::Instant;

#[derive(Clone, Serialize)]
struct Suggestion {
    token: String,
    value: Proposal,
    previous: Option<Entry>,
    blocked: bool,
}
#[derive(Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Review {
    items: Vec<Suggestion>,
    question: Option<String>,
    pub(super) notice: String,
    results: Vec<Entry>,
    query_day: Option<String>,
    pub(super) receipt: Option<Receipt>,
}
impl Review {
    pub(super) fn notice(text: &str) -> Self {
        Self {
            notice: text.into(),
            ..Self::default()
        }
    }
}

pub(super) struct Context<'a> {
    pub input: &'a Analysis,
    pub snapshot: &'a Snapshot,
    pub analyst: &'a Analyst,
    pub now: i64,
    pub remote: bool,
}

fn on_day(e: &Entry, day: &str) -> bool {
    let v = &e.value;
    v.day.as_deref() == Some(day)
        || [v.start_ms, v.due_ms]
            .into_iter()
            .flatten()
            .any(|t| today(t).to_string() == day)
        || v.start_ms.zip(v.end_ms).is_some_and(|(a, b)| {
            today(a).to_string().as_str() < day && today(b - 1).to_string().as_str() >= day
        })
}

fn matches_target(entry: &Entry, target: &str) -> bool {
    if entry.masked || target.trim().chars().count() < 2 {
        return false;
    }
    let title = entry.value.title.trim();
    !title.is_empty() && (title.contains(target) || target.contains(title))
}

fn same_task(a: &Proposal, b: &Proposal) -> bool {
    a.title == b.title && a.kind == b.kind && a.place == b.place && a.minutes == b.minutes
}
fn same_time(a: &Proposal, b: &Proposal) -> bool {
    a.start_ms == b.start_ms && a.end_ms == b.end_ms && a.day == b.day && a.due_ms == b.due_ms
}
fn choose<'a>(
    entries: &'a [Entry],
    proposal: &Proposal,
    reference: NaiveDate,
    ctx: Option<&Context<'_>>,
    single: bool,
) -> (Option<&'a Entry>, bool) {
    if proposal.intent == Intent::Add {
        let Some(ctx) = ctx else { return (None, false) };
        let mut linked = entries
            .iter()
            .filter(|e| !e.masked && e.source_id.as_ref() == Some(&ctx.input.id));
        let first = linked.next();
        if first.is_none() {
            return (None, false);
        }
        let one = linked.next().is_none();
        let exact = entries
            .iter()
            .filter(|e| {
                !e.masked
                    && e.source_id.as_ref() == Some(&ctx.input.id)
                    && e.value.title == proposal.title
                    && e.value.kind == proposal.kind
            })
            .take(2)
            .collect::<Vec<_>>();
        if exact.len() == 1 {
            return (Some(exact[0]), one && single);
        }
        if one && single {
            return (first, false);
        }
        return (None, false);
    }
    let Some(target) = proposal.target.as_deref() else {
        return (None, false);
    };
    let mut matches = entries.iter().filter(|e| {
        matches_target(e, target)
            && e.value.kind == proposal.kind
            && deskplan_core::interpret::matches_original(proposal, reference, &e.value)
    });
    match (matches.next(), matches.next()) {
        (Some(e), None) => (Some(e), false),
        _ => (None, false),
    }
}

pub(super) fn prepare(
    s: &mut Store,
    result: Interpretation,
    reference: NaiveDate,
    ctx: Option<Context<'_>>,
) -> Result<Review, String> {
    let mut review = Review {
        question: result.question,
        query_day: result.query_day,
        ..Default::default()
    };
    if let Some(day) = &review.query_day {
        review.results = s
            .entries()?
            .into_iter()
            .filter(|e| on_day(e, day))
            .collect();
        review
            .results
            .sort_by_key(|e| e.value.start_ms.or(e.value.due_ms).unwrap_or(i64::MAX));
        review.notice = "本地查询".into();
        return Ok(review);
    }
    let single = result.items.len() == 1;
    if result.items.is_empty() {
        return Ok(review);
    }
    let entries = s.entries()?;
    for mut value in result.items {
        let (old, unique_link) = choose(&entries, &value, reference, ctx.as_ref(), single);
        let original_add = value.intent == Intent::Add;
        if let Some(old) = old {
            if original_add && same_task(&old.value, &value) && same_time(&old.value, &value) {
                review.notice = "已有相同事项，已保留原安排。".into();
                continue;
            }
            if original_add {
                value.intent = Intent::Change;
                value.target = Some(old.value.title.clone());
            }
            if old.manual {
                value.issues.push("原安排已手动修改，请核对差异。".into());
            }
        }
        let needs_target = value.intent != Intent::Add && old.is_none();
        if needs_target {
            review
                .question
                .get_or_insert_with(|| "要变更的是哪一项？请在原文里补充名称。".into());
        }
        let blocked = needs_target
            || value
                .issues
                .iter()
                .any(|i| !i.starts_with("原安排已手动") && !i.contains("已过期"));
        let target = old.map(|e| (e.id.clone(), e.rev));
        // A blocked row needs a distinct key for skipping, but never a confirmation ticket.
        let mut token = format!("preview-{}", review.items.len());
        if let Some(ctx) = ctx.as_ref().filter(|_| !blocked) {
            let input = ctx.input;
            let p = &ctx.snapshot.policy;
            let add = p.auto_add && old.is_none() && input.trigger == "save" && input.rev == 1;
            let follow = p.follow
                && unique_link
                && input.trigger == "edit"
                && old.is_some_and(|e| {
                    !e.manual
                        && same_task(&e.value, &value)
                        && e.source_rev.is_some_and(|v| v < input.rev)
                        && e.value.due_ms.is_some() == value.due_ms.is_some()
                        && e.value.start_ms.is_some() == value.start_ms.is_some()
                });
            if (add || follow)
                && single
                && original_add
                && !ctx.remote
                && !input.selected
                && !result.complex
                && review.question.is_none()
                && value.issues.is_empty()
                && value.start_ms.or(value.due_ms).is_some_and(|t| t > ctx.now)
            {
                match s.confirm(Confirmation {
                    source_id: input.id.clone(),
                    source_rev: input.rev,
                    proposal: value.clone(),
                    target: target.clone(),
                    automatic: true,
                }) {
                    Ok(receipt) => {
                        review.receipt = Some(receipt);
                        continue;
                    }
                    Err(e) if e == "conflict" => {
                        value.issues.push("时间有冲突，已保留原安排。".into())
                    }
                    Err(e) if e == "stale_revision" || e == "private" => return Err(e),
                    Err(_) => value.issues.push("未自动变更，请核对。".into()),
                }
            }
            token = ctx.analyst.issue(Ticket {
                id: input.id.clone(),
                rev: input.rev,
                epoch: ctx.snapshot.epoch,
                value: value.clone(),
                target,
                issued: Instant::now(),
            })?;
        }
        review.items.push(Suggestion {
            token,
            value,
            previous: old.cloned(),
            blocked,
        });
    }
    Ok(review)
}
