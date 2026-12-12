use crate::ErrorCode;
use chrono::{DateTime, LocalResult, NaiveTime, Offset, TimeZone as _, Utc};

pub use chrono_tz::Tz as TimeZone;

pub trait Clock {
    fn now(&self) -> DateTime<Utc>;
}

#[derive(Clone, Copy, Debug)]
pub struct FixedClock {
    now: DateTime<Utc>,
}

impl FixedClock {
    pub fn new(now: DateTime<Utc>) -> Self {
        Self { now }
    }
}

impl Clock for FixedClock {
    fn now(&self) -> DateTime<Utc> {
        self.now
    }
}

/// Resolves a wall time on the calendar day after the clock's local date.
pub fn tomorrow_at(
    clock: &dyn Clock,
    zone: TimeZone,
    local_time: NaiveTime,
) -> Result<DateTime<TimeZone>, ErrorCode> {
    let now = clock.now().naive_utc();
    let offset = zone.offset_from_utc_datetime(&now).fix();
    let tomorrow = now
        .checked_add_offset(offset)
        .and_then(|local| local.date().succ_opt())
        .ok_or(ErrorCode::DateOutOfRange)?;

    match zone.from_local_datetime(&tomorrow.and_time(local_time)) {
        LocalResult::Single(instant) => Ok(instant),
        LocalResult::Ambiguous(_, _) => Err(ErrorCode::AmbiguousLocalTime),
        LocalResult::None => Err(ErrorCode::NonexistentLocalTime),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct AcceptanceFixture {
        timezone: TimeZone,
        clock: DateTime<Utc>,
        cases: Vec<AcceptanceCase>,
    }

    #[derive(Deserialize)]
    struct AcceptanceCase {
        id: String,
        clock: Option<DateTime<Utc>>,
    }

    fn acceptance_fixture() -> AcceptanceFixture {
        serde_json::from_str(include_str!("../../../examples/acceptance.json")).unwrap()
    }

    #[test]
    fn tomorrow_at_crosses_from_fixture_monday_to_tuesday() {
        let fixture = acceptance_fixture();
        let clock = FixedClock::new(fixture.clock);

        let preview = tomorrow_at(
            &clock,
            fixture.timezone,
            NaiveTime::from_hms_opt(15, 0, 0).unwrap(),
        )
        .unwrap();

        assert_eq!(preview.to_rfc3339(), "2026-12-15T15:00:00+08:00");
    }

    #[test]
    fn tomorrow_at_crosses_the_m15_year_boundary() {
        let fixture = acceptance_fixture();
        let m15 = fixture.cases.iter().find(|case| case.id == "M15").unwrap();
        let clock = FixedClock::new(m15.clock.unwrap());

        let preview = tomorrow_at(
            &clock,
            fixture.timezone,
            NaiveTime::from_hms_opt(14, 0, 0).unwrap(),
        )
        .unwrap();

        assert_eq!(preview.to_rfc3339(), "2027-01-01T14:00:00+08:00");
    }
}
