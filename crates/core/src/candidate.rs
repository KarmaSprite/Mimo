use serde::{Deserialize, Serialize};

/// Wire data for interpretation candidates, subject to validation before use.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CandidateBatch {
    pub v: u8,
    pub items: Vec<CandidateItem>,
    pub question: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CandidateItem {
    pub kind: CandidateKind,
    pub intent: CandidateIntent,
    pub title: String,
    pub evidence: String,
    pub when: Option<String>,
    pub due: Option<String>,
    pub minutes: Option<u16>,
    pub target: Option<String>,
    pub place: Option<String>,
    pub issues: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CandidateKind {
    Action,
    Event,
    Goal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CandidateIntent {
    Add,
    Change,
    Cancel,
    Link,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidate_fixture_round_trips_with_its_wire_fields() {
        let fixture = include_str!("../../../examples/candidate.json");
        let expected: serde_json::Value = serde_json::from_str(fixture).unwrap();
        let candidates: CandidateBatch = serde_json::from_str(fixture).unwrap();

        assert_eq!(candidates.v, 1);
        assert_eq!(candidates.items.len(), 2);
        assert_eq!(candidates.items[0].intent, CandidateIntent::Change);
        assert_eq!(candidates.items[1].kind, CandidateKind::Action);
        assert_eq!(serde_json::to_value(candidates).unwrap(), expected);
    }
}
