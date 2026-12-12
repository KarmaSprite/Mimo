use crate::{ErrorCode, TimeZone};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

pub trait CourseSource {
    /// Reads occurrences that overlap the half-open interval `[start, end)`.
    fn list_instances(
        &self,
        start: DateTime<Utc>,
        end: DateTime<Utc>,
        zone: TimeZone,
    ) -> Result<CourseRange, ErrorCode>;
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CourseRange {
    pub status: CourseStatus,
    pub updated_at: Option<DateTime<Utc>>,
    pub occurrences: Vec<CourseOccurrence>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CourseStatus {
    Fresh,
    Stale,
    Sample,
    Absent,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CourseOccurrence {
    /// Stable within the source and distinct for each recurrence.
    pub id: String,
    pub title: String,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    pub room: Option<String>,
    pub periods: Vec<u16>,
}
