use crate::{CandidateIntent, CandidateKind};
use serde::{Deserialize, Serialize};

/// Local interpretation only. Absolute times are UTC milliseconds (Asia/Shanghai for display).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    pub kind: CandidateKind,
    pub intent: CandidateIntent,
    pub title: String,
    pub evidence: String,
    pub time_text: Option<String>,
    pub start_ms: Option<i64>,
    pub end_ms: Option<i64>,
    pub due_ms: Option<i64>,
    pub day: Option<String>,
    pub minutes: Option<u16>,
    pub place: Option<String>,
    pub target: Option<String>,
    pub issues: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Interpretation {
    pub items: Vec<Proposal>,
    pub question: Option<String>,
    pub complex: bool,
    pub query_day: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub rev: i64,
    pub masked: bool,
    pub manual: bool,
    pub source_id: Option<String>,
    pub source_rev: Option<i64>,
    pub reminder_min: Option<u16>,
    pub value: Proposal,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub item_id: String,
    pub undo_id: Option<String>,
    pub duplicate: bool,
}
