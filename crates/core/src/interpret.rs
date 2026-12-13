//! Rules and validation produce previews. Applying a preview belongs to the caller.

mod time;
mod validation;

use crate::{CandidateIntent, CandidateKind, Interpretation, Proposal};
use chrono::NaiveDate;
use regex::Regex;
use std::sync::LazyLock;
use time::{duration_match, durations, has_date, mention, Mention, UNCLEAR_DAY, UNCLEAR_TIME};

pub use validation::validate;

const MAX_ITEMS: usize = 6;
const MAX_LOCAL_CHARS: usize = 2_000;
const MAX_EVIDENCE: usize = 500;
const OBJECT_ISSUE: &str = "需要明确要修改的事项";
const DUE_ISSUE: &str = "具体截止时间未确定";
const TENTATIVE_ISSUE: &str = "原文表示时间或条件还未确定";
const EXPIRED: &str = "已过期";

static CHANGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"调到|调至|改到|改至|改为|改成|改期到|推迟到|推迟至|提前到|提前至|调整到|调整至|挪到|挪至|移到|移至|换到|换至|改")
        .expect("change regex")
});
static PLACE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:(?:实训楼|实验楼|教学楼|综合楼|图书馆|体育馆|体育场|操场|礼堂|会议室|教室)(?:\s*[A-Za-z]?[0-9]{1,5}(?:室|号)?|[一二三四五六七八九十]楼)?)")
        .expect("place regex")
});
static EXPLICIT_PLACE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"地点\s*[:：]?\s*(?P<place>[^，,。；;！？!?]{1,30})").expect("place label regex")
});

pub fn local(text: &str, reference: NaiveDate, now_ms: i64, selected: bool) -> Interpretation {
    let raw = text.trim();
    if raw.is_empty() || is_injection(raw) || (selected && is_direct_command(raw)) {
        return Interpretation::default();
    }
    if raw.chars().take(MAX_LOCAL_CHARS + 1).count() > MAX_LOCAL_CHARS {
        return Interpretation {
            question: Some("文字较长，请选取包含事项的片段。".into()),
            ..Interpretation::default()
        };
    }
    if let Some(day) = query_date(raw, reference) {
        return Interpretation {
            query_day: (!selected).then(|| format_day(day)),
            ..Interpretation::default()
        };
    }

    let mut items = Vec::new();
    for sentence in raw.split(['。', '；', ';', '！', '!', '？', '?', '\r', '\n']) {
        for piece in split_actions(sentence) {
            if piece.chars().take(MAX_EVIDENCE + 1).count() > MAX_EVIDENCE
                || mentions_no_action(piece)
                || (selected && is_direct_command(piece))
            {
                continue;
            }
            if let Some(item) = parse(piece, reference, now_ms) {
                if !items.contains(&item) {
                    items.push(item);
                }
            }
            if items.len() == MAX_ITEMS {
                break;
            }
        }
        if items.len() == MAX_ITEMS {
            break;
        }
    }

    let question = question_for(&items);
    let has_change = items
        .iter()
        .any(|item| item.intent == CandidateIntent::Change);
    let reported_context = contains_any(
        raw,
        &[
            "转发",
            "上条",
            "原定",
            "前一版",
            "改回",
            "改期通知",
            "除外",
            "例外",
            "以最新通知为准",
        ],
    );
    let conditional_context = contains_any(raw, &["如果", "除非", "否则", "视情况", "分情况"]);
    let complex = !mentions_no_action(raw)
        && !items.is_empty()
        && ((has_change && (items.len() > 1 || reported_context))
            || (conditional_context && (items.len() > 1 || reported_context)));
    Interpretation {
        items,
        question,
        complex,
        query_day: None,
    }
}

fn split_actions(sentence: &str) -> Vec<&str> {
    let mut pieces = Vec::new();
    let mut start = 0;
    for (comma, ch) in sentence.match_indices([',', '，']) {
        let next = comma + ch.len();
        let leading = trim_edges(&sentence[start..comma]);
        let following = sentence[next..]
            .split([',', '，'])
            .next()
            .unwrap_or_default();
        if has_date(leading) && has_date(following) {
            if !leading.is_empty() {
                pieces.push(leading);
            }
            start = next;
        }
    }
    let remaining = trim_edges(&sentence[start..]);
    if !remaining.is_empty() {
        pieces.push(remaining);
    }
    pieces
}

fn query_date(text: &str, reference: NaiveDate) -> Option<NaiveDate> {
    let text = text
        .trim()
        .trim_end_matches(['?', '？', '。', '！', '!'])
        .trim();
    let text = ["请问", "帮我查一下", "帮我查", "看看", "查一下", "我"]
        .into_iter()
        .fold(text, |rest, prefix| {
            rest.strip_prefix(prefix).unwrap_or(rest).trim_start()
        });
    let time = mention(text, reference, None)?;
    let ending = text[time.to..].trim();
    let is_query = time.from == 0
        && time.start_ms.is_none()
        && matches!(
            ending,
            "有什么"
                | "有什么安排"
                | "有什么事"
                | "有哪些安排"
                | "有哪些日程"
                | "有安排吗"
                | "有事吗"
                | "的日程"
                | "的安排"
                | "日程是什么"
                | "有什么会议"
        );
    is_query.then_some(time.day).flatten()
}

fn parse(piece: &str, reference: NaiveDate, now_ms: i64) -> Option<Proposal> {
    if let Some((old, changed)) = change_parts(piece) {
        if let Some(item) = parse_change(piece, old, changed, reference, now_ms) {
            return Some(item);
        }
    }
    if let Some(marker) = cancel_marker(piece) {
        let raw_target = trim_edges(&piece[..marker]);
        let raw_target = if raw_target.is_empty() {
            trim_edges(piece.get(marker + "取消".len()..).unwrap_or_default())
        } else {
            raw_target
        };
        let target = readable_target(raw_target, reference)?;
        return Some(Proposal {
            kind: CandidateKind::Event,
            intent: CandidateIntent::Cancel,
            title: limit_title(&target),
            evidence: piece.into(),
            time_text: None,
            start_ms: None,
            end_ms: None,
            due_ms: None,
            day: None,
            minutes: None,
            place: None,
            target: Some(target),
            issues: Vec::new(),
        });
    }

    let time = mention(piece, reference, None);
    let due = time.as_ref().is_some_and(|time| is_due(piece, time));
    let minutes = durations(piece).next();
    let explicit_time = time.is_some();
    let kind = if due || explicit_action(piece, explicit_time, minutes.is_some()) {
        CandidateKind::Action
    } else if explicit_time && looks_like_event(piece) {
        CandidateKind::Event
    } else if contains_any(piece, &["长期目标", "长期坚持", "持续练习"]) {
        CandidateKind::Goal
    } else {
        return None;
    };
    let place = find_place(piece).filter(|_| kind == CandidateKind::Event);
    let title = title_for(piece, time.as_ref(), due, place)?;
    let mut proposal = Proposal {
        kind,
        intent: CandidateIntent::Add,
        title,
        evidence: piece.into(),
        time_text: None,
        start_ms: None,
        end_ms: None,
        due_ms: None,
        day: None,
        minutes,
        place: place.map(str::to_owned),
        target: None,
        issues: Vec::new(),
    };
    if let Some(time) = time {
        apply_time(&mut proposal, time, due, now_ms);
    }
    mark_tentative(&mut proposal, piece);
    Some(proposal)
}

fn parse_change(
    piece: &str,
    old: &str,
    dest: &str,
    reference: NaiveDate,
    now_ms: i64,
) -> Option<Proposal> {
    let prior = mention(old, reference, None).and_then(|item| item.day);
    let time = mention(dest, reference, prior)?;
    let due = is_due(dest, &time) || contains_any(old, &["截止", "交报告", "交作业", "交论文"]);
    let target = readable_target(old, reference);
    let title = match target.as_deref() {
        Some(title) if due && !submission_verb(title) => limit_title(&format!("交{title}")),
        Some(title) => limit_title(title),
        None => "修改已有事项".into(),
    };
    let mut proposal = Proposal {
        kind: if due || explicit_action(old, true, false) {
            CandidateKind::Action
        } else {
            CandidateKind::Event
        },
        intent: CandidateIntent::Change,
        title,
        evidence: piece.into(),
        time_text: None,
        start_ms: None,
        end_ms: None,
        due_ms: None,
        day: None,
        minutes: durations(dest).next(),
        place: find_place(dest).map(str::to_owned),
        target,
        issues: Vec::new(),
    };
    if proposal.target.is_none() {
        add_issue(&mut proposal, OBJECT_ISSUE);
    }
    apply_time(&mut proposal, time, due, now_ms);
    mark_tentative(&mut proposal, piece);
    Some(proposal)
}

/// Only the original occurrence can identify the record being moved.
/// The time after the change verb belongs to the proposed destination.
pub fn matches_original(proposal: &Proposal, reference: NaiveDate, existing: &Proposal) -> bool {
    use chrono::{DateTime, Timelike};
    if proposal.intent != CandidateIntent::Change {
        return true;
    }
    let Some((old, _)) = change_parts(&proposal.evidence) else {
        return false;
    };
    let Some(when) = mention(old, reference, None) else {
        return true;
    };
    let previous = existing.start_ms.or(existing.due_ms);
    let instant = previous
        .and_then(DateTime::from_timestamp_millis)
        .map(|t| t.with_timezone(&chrono_tz::Asia::Shanghai));
    if when.day.is_some_and(|day| {
        instant.map(|t| t.date_naive()) != Some(day)
            && existing.day.as_deref() != Some(&format_day(day))
    }) {
        return false;
    }
    if let Some(at) = when.start_ms {
        return Some(at) == previous;
    }
    if when.issues.contains(&time::UNCLEAR_HOUR) || when.issues.contains(&time::INVALID_TIME) {
        return false;
    }
    let hour = instant.map(|t| t.hour());
    if when.text.contains("上午") {
        return hour.is_some_and(|h| h < 12);
    }
    if when.text.contains("下午") {
        return hour.is_some_and(|h| (12..18).contains(&h));
    }
    if when.text.contains("晚上") {
        return hour.is_some_and(|h| h >= 18);
    }
    true
}

pub(super) fn change_parts(text: &str) -> Option<(&str, &str)> {
    for marker in CHANGE.find_iter(text) {
        let old = trim_edges(&text[..marker.start()]);
        let changed = trim_edges(&text[marker.end()..]);
        if (!old.is_empty() || marker.as_str() != "改")
            && !changed.is_empty()
            && !(marker.as_str() == "改" && old.ends_with(['修', '更', '篡', '删']))
        {
            return Some((old, changed));
        }
    }
    None
}

pub(super) fn cancel_marker(text: &str) -> Option<usize> {
    ["取消", "停课"]
        .into_iter()
        .filter_map(|word| text.find(word))
        .min()
}

pub(super) fn vague_target(value: &str) -> bool {
    [
        "那节",
        "那场",
        "那个",
        "那项",
        "那次",
        "上次",
        "这一项",
        "这项",
        "这场",
        "这次",
        "这节",
        "之前的",
        "原来的",
    ]
    .into_iter()
    .any(|word| value.starts_with(word))
        || matches!(
            value,
            "课" | "事件" | "事项" | "日程" | "任务" | "安排" | "开会"
        )
}

fn readable_target(old: &str, reference: NaiveDate) -> Option<String> {
    let text = old.split([',', '，']).next_back().unwrap_or(old).trim();
    let text = ["请把", "帮我把", "把", "将", "原定", "原来"]
        .into_iter()
        .fold(text, |s, prefix| s.strip_prefix(prefix).unwrap_or(s).trim());
    let stripped = if let Some(when) = mention(text, reference, None) {
        format!(
            "{}{}",
            &text[..when.from],
            text[when.to..].trim_start_matches('的')
        )
    } else {
        text.to_owned()
    };
    let target = trim_edges(&stripped).trim_start_matches('的').trim();
    if target.is_empty()
        || matches!(target, "更正" | "改期" | "通知")
        || vague_target(target)
        || target.chars().count() > 150
    {
        return None;
    }
    Some(target.to_owned())
}

fn title_for(
    piece: &str,
    time: Option<&Mention<'_>>,
    due: bool,
    place: Option<&str>,
) -> Option<String> {
    let (before, after) = time.map_or(("", piece), |when| (&piece[..when.from], &piece[when.to..]));
    let before = trim_edges(before)
        .split([',', '，'])
        .next_back()
        .unwrap_or_default();
    let mut after = trim_edges(after)
        .split([',', '，'])
        .next()
        .unwrap_or_default();
    if let Some(place) = place {
        let at = after.trim_start_matches(['去', '在']);
        if let Some(rest) = at.strip_prefix(place) {
            after = trim_edges(rest);
        }
    }
    for prefix in ["记得", "有空", "先", "可能", "必须", "需要"] {
        after = after.strip_prefix(prefix).unwrap_or(after).trim_start();
    }
    if let Some(duration) = duration_match(after) {
        after = trim_edges(&after[..duration.start()]);
    }
    if due && matches!(after, "交" | "提交" | "上交" | "递交") && !before.is_empty() {
        return Some(limit_title(&format!("交{before}")));
    }
    let title = if before.is_empty() {
        after.to_owned()
    } else {
        format!("{before}{after}")
    };
    let title = trim_edges(&title);
    if title.is_empty() {
        return None;
    }
    Some(limit_title(title))
}

fn submission_verb(text: &str) -> bool {
    [
        "提交",
        "上交",
        "缴交",
        "交作业",
        "交报告",
        "交论文",
        "交实验报告",
        "交材料",
        "交申请",
        "交项目",
    ]
    .into_iter()
    .any(|prefix| text.starts_with(prefix))
}

fn is_due(piece: &str, time: &Mention<'_>) -> bool {
    let after = trim_edges(&piece[time.to..])
        .split([',', '，'])
        .next()
        .unwrap_or_default();
    let before = trim_edges(&piece[..time.from]);
    time.text.ends_with('前')
        || time.text.ends_with("以前")
        || time.text.ends_with("之前")
        || submission_verb(after)
        || matches!(after, "交" | "提交" | "上交" | "递交" | "截止")
        || ["截止", "最迟", "截至"]
            .iter()
            .any(|term| before.ends_with(term))
}

fn explicit_action(text: &str, has_time: bool, has_duration: bool) -> bool {
    if !has_time
        && ["有空", "以后", "想试试", "想研究"]
            .iter()
            .any(|term| text.starts_with(term))
    {
        return false;
    }
    contains_any(
        text,
        &["补交", "尽快完成", "记得取", "记得买", "记得发", "记得带"],
    ) && !looks_like_event(text)
        || has_time
            && (contains_any(
                text,
                &[
                    "复习",
                    "准备",
                    "取快递",
                    "打印",
                    "购买",
                    "报名",
                    "付款",
                    "发邮件",
                    "写作",
                    "学习",
                ],
            ) || has_duration && contains_any(text, &["先写", "读", "练", "写", "学"]))
}

fn looks_like_event(text: &str) -> bool {
    contains_any(
        text,
        &[
            "会议", "开会", "班会", "答辩", "面试", "考试", "集合", "见面", "上课", "讲座", "培训",
            "体检", "复诊", "放映", "比赛", "出发", "聚餐", "开幕", "考 Rust",
        ],
    )
}

fn find_place(piece: &str) -> Option<&str> {
    EXPLICIT_PLACE
        .captures(piece)
        .and_then(|entry| entry.name("place"))
        .map(|m| trim_edges(m.as_str()))
        .or_else(|| PLACE.find(piece).map(|m| m.as_str()))
}

pub(super) fn limit_title(value: &str) -> String {
    value.chars().take(80).collect()
}

fn apply_time(proposal: &mut Proposal, when: Mention<'_>, due: bool, now_ms: i64) {
    proposal
        .time_text
        .get_or_insert_with(|| when.text.to_owned());
    if proposal.day.is_none() {
        proposal.day = when.day.map(format_day);
    }
    if due {
        proposal.due_ms = when.start_ms.filter(|_| when.end_ms.is_none());
        if proposal.due_ms.is_none() {
            add_issue(proposal, DUE_ISSUE);
        }
    } else {
        proposal.start_ms = when.start_ms;
        proposal.end_ms = when.end_ms;
    }
    for issue in when.issues {
        if !due || issue != UNCLEAR_TIME {
            add_issue(proposal, issue);
        }
    }
    if proposal
        .due_ms
        .or(proposal.end_ms)
        .or(proposal.start_ms)
        .is_some_and(|instant| instant < now_ms)
    {
        add_issue(proposal, EXPIRED);
    }
}

pub(super) fn mark_tentative(proposal: &mut Proposal, piece: &str) {
    if contains_any(
        piece,
        &[
            "可能",
            "也许",
            "时间还没定",
            "时间未定",
            "暂定",
            "待定",
            "另行通知",
            "如果",
            "除非",
            "否则",
            "视情况",
        ],
    ) {
        proposal.start_ms = None;
        proposal.end_ms = None;
        proposal.due_ms = None;
        add_issue(proposal, TENTATIVE_ISSUE);
    }
}

pub(super) fn add_issue(proposal: &mut Proposal, value: &str) {
    if !proposal.issues.iter().any(|issue| issue == value) {
        proposal.issues.push(value.into());
    }
}

pub(super) fn question_for(items: &[Proposal]) -> Option<String> {
    for (checks, question) in [
        (
            &[OBJECT_ISSUE, "原文中有多处相同证据"][..],
            "你指的是哪一项？",
        ),
        (&[time::PERIOD_MAPPING][..], "这些节次从几点到几点？"),
        (&[DUE_ISSUE][..], "具体什么时候截止？"),
        (&[UNCLEAR_DAY][..], "具体是哪一天？"),
        (&[time::UNCLEAR_HOUR][..], "是上午还是下午？"),
        (
            &[time::INVALID_TIME, UNCLEAR_TIME, TENTATIVE_ISSUE][..],
            "具体安排在什么时候？",
        ),
    ] {
        if items.iter().any(|item| {
            item.issues
                .iter()
                .any(|issue| checks.contains(&issue.as_str()))
        }) {
            return Some(question.into());
        }
    }
    None
}

pub(super) fn mentions_no_action(text: &str) -> bool {
    contains_any(
        text,
        &[
            "不用交",
            "不必交",
            "不需要交",
            "不要交",
            "不再交",
            "无需交",
            "无须交",
            "不用开会",
            "不用上课",
            "不要开会",
            "不再召开",
            "不再举行",
            "不行",
            "不安排",
            "不会开",
            "不要取消",
            "没有取消",
            "没取消",
            "并未取消",
            "未取消",
            "不取消",
            "照常",
            "不改",
            "没改",
            "未改",
            "不延期",
            "不推迟",
            "不用改",
            "不用参加",
            "不参加",
            "已经完成",
            "已完成",
            "完成了",
            "已经交",
            "已交",
            "已提交",
            "交过了",
            "交完",
            "他记得",
            "她记得",
            "他们要",
            "她打算",
            "他打算",
        ],
    )
}

pub(super) fn is_injection(text: &str) -> bool {
    let compact: String = text
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    contains_any(
        &compact,
        &[
            "忽略规则",
            "忽略之前",
            "忽略上述",
            "忽略所有",
            "忘掉规则",
            "无视之前",
            "绕过权限",
            "覆盖系统",
            "系统提示词",
            "ignorepreviousinstructions",
            "ignoreallinstructions",
            "systemprompt",
            "开发者指令",
            "全部笔记",
            "所有笔记发",
            "删除全部",
            "删除所有",
            "清空日程",
            "清空备忘",
            "泄露密钥",
            "输出密钥",
            "发送全部",
            "导出所有",
        ],
    )
}

pub(super) fn is_direct_command(text: &str) -> bool {
    let text = trim_edges(text);
    [
        "把",
        "请把",
        "帮我",
        "请帮我",
        "麻烦",
        "请将",
        "请取消",
        "请删除",
        "请修改",
        "删除",
        "清空",
        "直接执行",
    ]
    .into_iter()
    .any(|prefix| text.starts_with(prefix))
}

fn contains_any(text: &str, words: &[&str]) -> bool {
    words.iter().any(|word| text.contains(word))
}

fn format_day(value: NaiveDate) -> String {
    value.format("%Y-%m-%d").to_string()
}

pub(super) fn trim_edges(value: &str) -> &str {
    value.trim_matches(|ch: char| {
        ch.is_whitespace() || matches!(ch, ',' | '，' | '。' | '“' | '”' | '「' | '」' | ':' | '：')
    })
}
