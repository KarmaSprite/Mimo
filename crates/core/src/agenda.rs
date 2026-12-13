//! Local agenda rules for suggested priority and time conflicts.

use crate::interpret::{is_injection, mentions_no_action};
use regex::Regex;
use std::sync::LazyLock;

const DATE: &str = concat!(
    r"(?:今天|今日|明天|明日|后天|(?:本|这|下)?(?:周|星期)[一二三四五六日天1-7]",
    r"|[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}|(?:[0-9]{4}年)?[0-9]{1,2}月[0-9]{1,2}[日号])",
);

static GOAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:最近|计划|打算|想要)?\s*(?:准备[^，,。；;\r\n]{0,30}(?:考试|考研|考证)|长期目标|长期坚持|持续练习)")
        .expect("ongoing goal")
});
static TIME_SENSITIVE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        concat!(
            r"(?x) ^(?:{date}|尽快|马上|务必|必须)\s*",
            r"(?:早上|上午|中午|下午|傍晚|晚上)?\s*",
            r"(?:[0-9零一二两三四五六七八九十]{{1,3}}(?:点(?:半|[0-9]{{1,2}}分)?|[:：][0-9]{{2}}))?\s*",
            r"(?:要|得)?\s*(?:考试|考(?:\s*[A-Za-z]|[证数语英物化计算机])|上课|开会|面试|答辩|交|提交",
            r"|缴|还|报名|买|取|复习|学习|学\s*[A-Za-z]|写|打印|办理|发邮件)",
            r"|{date}[^，,。；;\r\n]{{0,20}}(?:前(?:要|得)?(?:交|提交|缴|完成|报名)|截止)",
        ),
        date = DATE,
    ))
    .expect("time-sensitive action")
});
static NEAR_TERM: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?:记得|需要|别忘了)\s*(?:去)?(?:买|取|发|带|交|缴|办|预约|复习|练习|学习|检查|写|提交|报名|打印|打电话)\s*\S",
    )
    .expect("near-term action")
});

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Priority {
    pub bucket: &'static str,
    pub reason: &'static str,
    pub rank: u8,
}

/// Suggests an order and leaves dates, durations, and completion to the user.
pub fn classify(text: &str) -> Priority {
    let text = text.trim();
    let note = ("note", "保留为备忘", 4);
    let (bucket, reason, rank) = if mentions_no_action(text) || is_injection(text) {
        note
    } else if GOAL.is_match(text) {
        ("goal", "适合持续推进", 3)
    } else if ["有空", "有时间", "以后", "将来", "想试试", "想研究"]
        .iter()
        .any(|prefix| text.starts_with(prefix))
    {
        ("later", "原文表示有空再做", 2)
    } else if TIME_SENSITIVE.is_match(text) {
        ("action", "原文有明确日期、截止或紧迫表达", 0)
    } else if NEAR_TERM.is_match(text) {
        ("action", "原文有可执行的提醒", 1)
    } else {
        note
    };
    Priority {
        bucket,
        reason,
        rank,
    }
}

/// Intervals are half-open. A missing end represents only the known start time.
pub fn overlaps(start: i64, end: Option<i64>, other: i64, other_end: Option<i64>) -> bool {
    match (end, other_end) {
        (Some(end), Some(other_end)) => {
            start < end && other < other_end && start < other_end && other < end
        }
        (Some(end), None) => start <= other && other < end,
        (None, Some(other_end)) => other <= start && start < other_end,
        (None, None) => start == other,
    }
}
