pub mod agenda;
mod candidate;
mod course;
pub mod planner;
mod time;

use serde::{Deserialize, Serialize};
use std::num::NonZeroU64;

pub use candidate::{CandidateBatch, CandidateIntent, CandidateItem, CandidateKind};
pub use course::{CourseOccurrence, CourseRange, CourseSource, CourseStatus};
pub use time::{tomorrow_at, Clock, FixedClock, TimeZone};

/// Identifies the exact version of an original text used to produce a suggestion.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceRevision {
    pub source_id: String,
    pub revision: NonZeroU64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    Unauthorized,
    Private,
    StaleRevision,
    Duplicate,
    NoAvailableTime,
    SelectionUnreadable,
    MissingConfiguration,
    AiUnavailable,
    DiskWriteFailed,
    DateOutOfRange,
    AmbiguousLocalTime,
    NonexistentLocalTime,
}
mod proposal;
pub use proposal::{Entry, Interpretation, Proposal, Receipt};
pub mod interpret;
