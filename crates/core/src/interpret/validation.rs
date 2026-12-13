use super::time::{durations, mention, Mention, INVALID_TIME};
use super::{
    add_issue, apply_time, cancel_marker, change_parts, find_place, is_direct_command, is_due,
    is_injection, mark_tentative, mentions_no_action, question_for, vague_target, MAX_EVIDENCE,
    MAX_ITEMS, OBJECT_ISSUE,
};
use crate::{CandidateBatch, CandidateIntent, CandidateItem, Interpretation, Proposal};
use chrono::NaiveDate;
use serde_json::Value;

const INVALID: &str = "invalid_candidate";
const MAX_OUTPUT_BYTES: usize = 32_768;

pub fn validate(
    raw: &str,
    text: &str,
    reference: NaiveDate,
    now_ms: i64,
) -> Result<Interpretation, String> {
    if raw.len() > MAX_OUTPUT_BYTES
        || text.chars().take(2_001).count() > 2_000
        || is_injection(text)
    {
        return Err(INVALID.into());
    }
    let batch: CandidateBatch = serde_json::from_str(raw).map_err(|_| INVALID)?;
    let structure: Value = serde_json::from_str(raw).map_err(|_| INVALID)?;
    // Serde's Option accepts an omitted key, but the wire schema requires explicit nulls.
    if batch.v != 1
        || batch.items.len() > MAX_ITEMS
        || structure.as_object().is_none_or(|object| object.len() != 3)
        || structure["items"].as_array().is_none_or(|items| {
            items
                .iter()
                .any(|item| item.as_object().is_none_or(|fields| fields.len() != 10))
        })
        || !batch
            .question
            .as_deref()
            .is_none_or(|question| valid_label(question, 150))
    {
        return Err(INVALID.into());
    }

    let mut items = Vec::with_capacity(batch.items.len());
    for item in batch.items {
        let proposal = validate_item(item, text, reference, now_ms)?;
        if items.contains(&proposal) {
            return Err(INVALID.into());
        }
        items.push(proposal);
    }
    Ok(Interpretation {
        question: question_for(&items).or(batch.question),
        items,
        ..Interpretation::default()
    })
}

fn validate_item(
    item: CandidateItem,
    source: &str,
    reference: NaiveDate,
    now_ms: i64,
) -> Result<Proposal, &'static str> {
    if !valid_label(&item.title, 80)
        || !bounded_text(&item.evidence, MAX_EVIDENCE)
        || item.issues.len() > 6
        || item
            .issues
            .iter()
            .enumerate()
            .any(|(index, issue)| !valid_label(issue, 80) || item.issues[..index].contains(issue))
        || item
            .minutes
            .is_some_and(|value| !(1..=1440).contains(&value))
    {
        return Err(INVALID);
    }

    let evidence = item.evidence.as_str();
    let context = evidence_context(source, evidence).ok_or(INVALID)?;
    if mentions_no_action(context)
        || is_direct_command(context)
        || !title_is_grounded(&item.title, evidence)
    {
        return Err(INVALID);
    }
    for value in [&item.when, &item.due, &item.target, &item.place]
        .into_iter()
        .flatten()
    {
        if !valid_label(value, 150) || !evidence.contains(value) {
            return Err(INVALID);
        }
    }

    let target = item.target.as_deref();
    let (prior, time_context) = match item.intent {
        CandidateIntent::Add if target.is_none() => (None, evidence),
        CandidateIntent::Change => {
            let (old, destination) = change_parts(evidence).ok_or(INVALID)?;
            if target.is_some_and(|target| !old.contains(target) || opaque_target(target)) {
                return Err(INVALID);
            }
            (
                mention(old, reference, None).and_then(|time| time.day),
                destination,
            )
        }
        CandidateIntent::Cancel if cancel_marker(evidence).is_some() => {
            if target.is_some_and(opaque_target)
                || item.when.is_some()
                || item.due.is_some()
                || item.minutes.is_some()
                || item.place.is_some()
            {
                return Err(INVALID);
            }
            (None, evidence)
        }
        CandidateIntent::Link
            if ["关联", "对应", "链接"]
                .iter()
                .any(|word| evidence.contains(word)) =>
        {
            if target.is_none_or(opaque_target)
                || item.when.is_some()
                || item.due.is_some()
                || item.minutes.is_some()
                || item.place.is_some()
            {
                return Err(INVALID);
            }
            (None, evidence)
        }
        _ => return Err(INVALID),
    };
    if item
        .place
        .as_deref()
        .is_some_and(|place| !grounded_place(time_context, place))
    {
        return Err(INVALID);
    }

    let context_time = mention(time_context, reference, prior);
    let inferred_day = context_time.as_ref().and_then(|time| time.day).or(prior);
    let when = item
        .when
        .as_deref()
        .map(|value| grounded_time(value, time_context, reference, inferred_day))
        .transpose()?;
    let due = item
        .due
        .as_deref()
        .map(|value| grounded_time(value, time_context, reference, inferred_day))
        .transpose()?;
    let has_deadline = context_time
        .as_ref()
        .is_some_and(|time| is_due(time_context, time));
    if (due.is_some() && !has_deadline)
        || (has_deadline && when.is_some() && due.is_none())
        || item.minutes.is_some_and(|minutes| {
            !durations(time_context).any(|value| value == minutes)
                && !when.as_ref().is_some_and(|when| {
                    when.end_ms
                        .zip(when.start_ms)
                        .is_some_and(|(end, start)| end - start == i64::from(minutes) * 60_000)
                })
        })
    {
        return Err(INVALID);
    }
    let ambiguous_target = target.is_none_or(vague_target);
    let repeated_evidence = source.match_indices(evidence).nth(1).is_some();

    let mut proposal = Proposal {
        kind: item.kind,
        intent: item.intent,
        title: item.title,
        evidence: evidence.to_owned(),
        time_text: None,
        start_ms: None,
        end_ms: None,
        due_ms: None,
        day: None,
        minutes: item.minutes,
        place: item.place,
        target: item.target.filter(|target| !vague_target(target)),
        issues: item.issues,
    };
    if ambiguous_target
        && matches!(
            proposal.intent,
            CandidateIntent::Change | CandidateIntent::Cancel
        )
    {
        add_issue(&mut proposal, OBJECT_ISSUE);
    }
    if repeated_evidence {
        add_issue(&mut proposal, "原文中有多处相同证据");
    }
    if let Some(when) = when {
        apply_time(&mut proposal, when, false, now_ms);
    }
    if let Some(due) = due {
        apply_time(&mut proposal, due, true, now_ms);
    }
    mark_tentative(&mut proposal, context);
    Ok(proposal)
}

fn grounded_time<'a>(
    spoken: &'a str,
    context: &str,
    reference: NaiveDate,
    fallback: Option<NaiveDate>,
) -> Result<Mention<'a>, &'static str> {
    if !context.contains(spoken) {
        return Err(INVALID);
    }
    let time = mention(spoken, reference, fallback).ok_or(INVALID)?;
    if time.text.trim() != spoken.trim() || time.issues.contains(&INVALID_TIME) {
        return Err(INVALID);
    }
    Ok(time)
}

fn evidence_context<'a>(source: &'a str, evidence: &str) -> Option<&'a str> {
    // Widen to the surrounding sentence so shrinking a quote cannot bypass a nearby negation.
    let start = source.find(evidence)?;
    let end = start + evidence.len();
    let breaks = ['。', '；', ';', '！', '!', '？', '?', '\n', '\r'];
    let context_start = source[..start]
        .rmatch_indices(breaks)
        .next()
        .map_or(0, |(i, ch)| i + ch.len());
    let context_end = source[end..].find(breaks).map_or(source.len(), |i| end + i);
    Some(source[context_start..context_end].trim())
}

fn grounded_place(context: &str, place: &str) -> bool {
    find_place(context).is_some_and(|name| name == place)
        || ["地点", "在", "去", "位于"].into_iter().any(|word| {
            context.contains(&format!("{word}{place}"))
                || context.contains(&format!("{word}：{place}"))
                || context.contains(&format!("{word}: {place}"))
        })
}

fn opaque_target(target: &str) -> bool {
    let value = target.as_bytes();
    value.len() == 36
        && value.iter().enumerate().all(|(i, ch)| {
            if [8, 13, 18, 23].contains(&i) {
                *ch == b'-'
            } else {
                ch.is_ascii_hexdigit()
            }
        })
}

fn title_is_grounded(title: &str, evidence: &str) -> bool {
    if evidence.contains(title) {
        return true;
    }
    let subject = ["提交", "上交", "完成", "修改", "调整", "取消", "交"]
        .into_iter()
        .find_map(|word| title.strip_prefix(word))
        .unwrap_or(title);
    let subject = ["截止时间", "调课", "改期", "调整", "取消", "变更"]
        .into_iter()
        .find_map(|word| subject.strip_suffix(word))
        .unwrap_or(subject);
    let subject = subject.trim();
    !subject.is_empty() && evidence.contains(subject)
}

fn valid_label(text: &str, max: usize) -> bool {
    bounded_text(text, max) && !text.contains(['<', '>', '\x60']) && !is_injection(text)
}

fn bounded_text(text: &str, max: usize) -> bool {
    !text.trim().is_empty()
        && text.chars().take(max + 1).count() <= max
        && !text
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
}
