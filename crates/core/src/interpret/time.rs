use chrono::{Datelike, Days, NaiveDate, NaiveTime, TimeZone as _};
use chrono_tz::Asia::Shanghai;
use regex::{Captures, Match, Regex};
use std::sync::LazyLock;

pub(super) const UNCLEAR_TIME: &str = "具体时间未确定";
pub(super) const UNCLEAR_HOUR: &str = "上午或下午未确定";
pub(super) const UNCLEAR_DAY: &str = "具体日期未确定";
pub(super) const PERIOD_MAPPING: &str = "节次时间需要本地课表映射";
pub(super) const INVALID_TIME: &str = "日期或时间无效";

static DATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?P<iso_y>[0-9]{4})-(?P<iso_m>[0-9]{1,2})-(?P<iso_d>[0-9]{1,2})",
        r"|(?:(?P<year>[0-9]{4})年\s*)?(?P<month>[0-9]{1,2}|[一二三四五六七八九十]{1,3})月\s*(?P<day>[0-9]{1,2}|[零一二三四五六七八九十]{1,3})[日号]",
        r"|(?P<relative>大后天|大前天|今天|明日|明天|后天|昨天|昨日|前天|今日|次日)",
        r"|(?P<prefix>下下|下|本|这|上)?(?:星期|周)(?P<weekday>[一二三四五六日天1-7])?",
    ))
    .expect("date regex")
});

const PART: &str = r"凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|夜里";
static DAY_PART: LazyLock<Regex> = LazyLock::new(|| Regex::new(PART).expect("day part regex"));
static CLOCK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?:(?P<part>{PART})\s*)?(?P<hour>[0-9]{{1,2}}|[零〇一二两三四五六七八九十]{{1,3}})(?:(?P<colon>[:：])(?P<numeric_min>[0-9]{{2}})|[点时](?:(?P<half>半|一刻|三刻)|(?P<min>[0-9]{{1,2}}|[零〇一二三四五六七八九十]{{1,3}})分|(?P<bare_min>[0-9]{{2}}))?)"
    ))
    .expect("clock regex")
});
static SECTION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"第\s*[0-9一二三四五六七八九十]+(?:[、和至到~～\-]\s*[0-9一二三四五六七八九十]+)*\s*节",
    )
    .expect("section regex")
});
static DURATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?P<half>半)个?小时|(?P<hours>[0-9]{1,3}|[零一二两三四五六七八九十百]{1,4})个?(?P<extra>半)?小时|(?P<minutes>[0-9]{1,4}|[零一二两三四五六七八九十百]{1,4})分钟")
        .expect("duration regex")
});

pub(super) struct Mention<'a> {
    pub text: &'a str,
    pub from: usize,
    pub to: usize,
    pub day: Option<NaiveDate>,
    pub start_ms: Option<i64>,
    pub end_ms: Option<i64>,
    pub issues: Vec<&'static str>,
}

pub(super) fn has_date(text: &str) -> bool {
    DATE.is_match(text)
}

pub(super) fn mention(
    text: &str,
    reference: NaiveDate,
    fallback: Option<NaiveDate>,
) -> Option<Mention<'_>> {
    let date = DATE.captures(text);
    let date_match = date.as_ref().and_then(|d| d.get(0));
    let clock = clock_matches(text).next();
    let section = SECTION.find(text);
    let part = DAY_PART.find(text);
    let time_match = [clock.as_ref().and_then(|c| c.get(0)), section, part]
        .into_iter()
        .flatten()
        .min_by_key(|m| m.start());

    let first = match (date_match, time_match) {
        (Some(a), Some(b)) => {
            if a.start() <= b.start() {
                a
            } else {
                b
            }
        }
        (Some(a), None) | (None, Some(a)) => a,
        (None, None) => return None,
    };
    // Join a date and clock only when the words between them do not name a separate action.
    let joined = date_match
        .zip(time_match)
        .is_some_and(|(a, b)| a.end() <= b.start() && text[a.end()..b.start()].trim().is_empty());
    let keep_date = date_match.is_some_and(|m| m.start() == first.start());
    let keep_clock = time_match.is_some_and(|m| m.start() == first.start()) || joined;
    let mut to = if joined {
        time_match.unwrap().end()
    } else {
        first.end()
    };
    let day = if keep_date {
        date.as_ref()
            .and_then(|value| resolve_date(value, reference))
    } else {
        fallback
    };
    let mut result = Mention {
        text: first.as_str(),
        from: first.start(),
        to,
        day,
        start_ms: None,
        end_ms: None,
        issues: Vec::new(),
    };
    if keep_date && day.is_none() {
        result
            .issues
            .push(if date.as_ref().is_some_and(is_week_only) {
                UNCLEAR_DAY
            } else {
                INVALID_TIME
            });
    } else if day.is_none() {
        result.issues.push(UNCLEAR_DAY);
    }

    if keep_clock {
        if let Some(section) = section.filter(|s| {
            time_match.is_some_and(|t| {
                t.start() == s.start()
                    || (part == Some(t)
                        && t.end() <= s.start()
                        && text[t.end()..s.start()].trim().is_empty())
            })
        }) {
            to = section.end();
            result.issues.push(PERIOD_MAPPING);
        } else if let Some(start) =
            clock.filter(|c| time_match.is_some_and(|t| t.start() == c.get(0).unwrap().start()))
        {
            let start_part = start.name("part").map(|m| m.as_str());
            match resolve_clock(&start, None) {
                Ok(value) => {
                    result.start_ms = day.and_then(|d| timestamp(d, value));
                    if let Some(end) = clock_matches(text).find(|c| c.get(0).unwrap().start() >= to)
                    {
                        let end_match = end.get(0).unwrap();
                        if matches!(
                            text[to..end_match.start()].trim(),
                            "到" | "至" | "-" | "—" | "~" | "～"
                        ) {
                            to = end_match.end();
                            match resolve_clock(&end, start_part) {
                                Ok(end_clock) if end_clock > value => {
                                    result.end_ms = day.and_then(|d| timestamp(d, end_clock))
                                }
                                _ => result.issues.push(INVALID_TIME),
                            }
                        }
                    }
                }
                Err(issue) => result.issues.push(issue),
            }
        } else {
            result.issues.push(UNCLEAR_TIME);
        }
    } else {
        result.issues.push(UNCLEAR_TIME);
    }
    if let Some(suffix) = ["以前", "之前", "前"]
        .into_iter()
        .find(|part| text[to..].trim_start().starts_with(part))
    {
        to += text[to..].len() - text[to..].trim_start().len() + suffix.len();
    }
    result.to = to;
    result.text = &text[result.from..to];
    Some(result)
}

fn clock_matches(text: &str) -> impl Iterator<Item = Captures<'_>> {
    CLOCK.captures_iter(text).filter(move |capture| {
        let matched = capture.get(0).unwrap();
        !text[..matched.start()].ends_with(|ch: char| ch.is_ascii_digit())
            && !text[matched.end()..].starts_with(|ch: char| ch.is_ascii_digit())
    })
}

fn is_week_only(date: &Captures<'_>) -> bool {
    date.name("weekday").is_none()
        && date.name("relative").is_none()
        && date.name("month").is_none()
        && date.name("iso_y").is_none()
}

fn resolve_date(date: &Captures<'_>, reference: NaiveDate) -> Option<NaiveDate> {
    let value = |key| date.name(key).and_then(|m| chinese_number(m.as_str()));
    if let Some(relative) = date.name("relative") {
        return match relative.as_str() {
            "大前天" => reference.checked_sub_days(Days::new(3)),
            "前天" => reference.checked_sub_days(Days::new(2)),
            "昨天" | "昨日" => reference.pred_opt(),
            "今天" | "今日" => Some(reference),
            "明天" | "明日" | "次日" => reference.succ_opt(),
            "后天" => reference.checked_add_days(Days::new(2)),
            "大后天" => reference.checked_add_days(Days::new(3)),
            _ => None,
        };
    }
    if let Some(year) = value("iso_y") {
        return NaiveDate::from_ymd_opt(year as i32, value("iso_m")?, value("iso_d")?);
    }
    if let Some(month) = value("month") {
        let year = value("year").map(|y| y as i32).unwrap_or(reference.year());
        return NaiveDate::from_ymd_opt(year, month, value("day")?);
    }
    let weekday = match date.name("weekday")?.as_str() {
        "日" | "天" | "7" => 7,
        n => chinese_number(n)?,
    };
    let week_shift = match date.name("prefix").map(|m| m.as_str()) {
        Some("下下") => 14,
        Some("下") => 7,
        Some("上") => -7,
        _ => 0,
    };
    let offset =
        i64::from(weekday) - i64::from(reference.weekday().number_from_monday()) + week_shift;
    if offset < 0 {
        reference.checked_sub_days(Days::new(offset.unsigned_abs()))
    } else {
        reference.checked_add_days(Days::new(offset as u64))
    }
}

fn resolve_clock(
    clock: &Captures<'_>,
    previous_part: Option<&str>,
) -> Result<NaiveTime, &'static str> {
    let number = |key| {
        clock
            .name(key)
            .and_then(|m: Match<'_>| chinese_number(m.as_str()))
    };
    let hour = number("hour").ok_or(INVALID_TIME)?;
    let minute = number("numeric_min")
        .or_else(|| number("min"))
        .or_else(|| number("bare_min"))
        .or_else(|| {
            Some(match clock.name("half")?.as_str() {
                "半" => 30,
                "一刻" => 15,
                "三刻" => 45,
                _ => return None,
            })
        })
        .unwrap_or(0);
    let explicit_part = clock.name("part").map(|m| m.as_str());
    let part = if hour <= 12 {
        explicit_part.or(previous_part)
    } else {
        explicit_part
    };
    let hour = match part {
        Some("凌晨" | "清晨" | "早上" | "上午") if hour < 12 => hour,
        Some("凌晨" | "清晨") if hour == 12 => return Err(UNCLEAR_HOUR),
        Some("中午") if hour == 12 || hour == 13 => hour,
        Some("中午") if hour == 1 => 13,
        Some("中午") if hour == 11 => 11,
        Some("下午" | "傍晚" | "晚上" | "夜里") if (1..=11).contains(&hour) => hour + 12,
        Some("下午" | "傍晚" | "晚上" | "夜里") if (13..24).contains(&hour) => hour,
        Some(_) => return Err(UNCLEAR_HOUR),
        None if clock.name("colon").is_some() || !(1..=12).contains(&hour) => hour,
        None => return Err(UNCLEAR_HOUR),
    };
    NaiveTime::from_hms_opt(hour, minute, 0).ok_or(INVALID_TIME)
}

fn timestamp(date: NaiveDate, clock: NaiveTime) -> Option<i64> {
    Shanghai
        .from_local_datetime(&date.and_time(clock))
        .single()
        .map(|value| value.timestamp_millis())
}

pub(super) fn durations(text: &str) -> impl Iterator<Item = u16> + '_ {
    DURATION.captures_iter(text).filter_map(|cap| {
        let value = if cap.name("half").is_some() {
            30
        } else if let Some(minutes) = cap.name("minutes") {
            chinese_number(minutes.as_str())?
        } else {
            chinese_number(cap.name("hours")?.as_str())? * 60
                + if cap.name("extra").is_some() { 30 } else { 0 }
        };
        (1..=1440).contains(&value).then_some(value as u16)
    })
}

pub(super) fn duration_match(text: &str) -> Option<Match<'_>> {
    DURATION.find(text)
}

fn chinese_number(value: &str) -> Option<u32> {
    if let Ok(number) = value.parse::<u32>() {
        return Some(number);
    }
    fn digit(ch: char) -> Option<u32> {
        Some(match ch {
            '零' | '〇' => 0,
            '一' => 1,
            '二' | '两' => 2,
            '三' => 3,
            '四' => 4,
            '五' => 5,
            '六' => 6,
            '七' => 7,
            '八' => 8,
            '九' => 9,
            _ => return None,
        })
    }
    if let Some((hundreds, tail)) = value.split_once('百') {
        let remainder = tail.trim_start_matches('零');
        return Some(
            chinese_number(hundreds)? * 100
                + if remainder.is_empty() {
                    0
                } else {
                    chinese_number(remainder)?
                },
        );
    }
    if let Some((tens, units)) = value.split_once('十') {
        return Some(
            if tens.is_empty() {
                10
            } else {
                chinese_number(tens)? * 10
            } + if units.is_empty() {
                0
            } else {
                chinese_number(units)?
            },
        );
    }
    value
        .chars()
        .try_fold(0u32, |n, ch| n.checked_mul(10)?.checked_add(digit(ch)?))
}
