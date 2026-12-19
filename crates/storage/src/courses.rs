//! Read-only boundary to an imported timetable. Never infer hours from period numbers.
use crate::{check_updated, unavailable, write_failed, Store};
use deskplan_core::{CourseRange, CourseStatus};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Class {
    pub title: String,
    pub start_ms: i64,
    pub end_ms: i64,
    pub room: Option<String>,
    pub reminder_min: Option<u16>,
}

impl Class {
    fn validate(&self) -> Result<(), String> {
        if self.title.trim().is_empty()
            || self.start_ms >= self.end_ms
            || self.reminder_min.is_some_and(|m| m > 1440)
        {
            return Err("invalid_input".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Instance {
    pub id: String,
    pub rev: i64,
    pub value: Class,
    pub cancelled: bool,
    pub review: bool,
}

/// The source files have no durable occurrence IDs. A local date, first period
/// and title survive reordered rows, room changes and timetable corrections.
pub fn local_course_id(day: &str, first: u16, title: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(day.as_bytes());
    hash.update(first.to_be_bytes());
    hash.update(title.as_bytes());
    format!("local:{:x}", hash.finalize())
}

impl Store {
    /// Count replacements by original placement, even when a local exception
    /// has moved an instance into a different week or cancelled it.
    pub fn course_sources(&self, start: i64, end: i64) -> Result<Vec<String>, String> {
        if start >= end {
            return Err("invalid_input".into());
        }
        let mut stmt = self
            .connection
            .prepare(
                "SELECT id FROM course_instances WHERE NOT missing
            AND json_extract(base_json,'$.start_ms') < ?2
            AND json_extract(base_json,'$.end_ms') > ?1 ORDER BY id",
            )
            .map_err(unavailable)?;
        let rows = stmt
            .query_map(params![start, end], |r| r.get(0))
            .map_err(unavailable)?;
        rows.collect::<rusqlite::Result<_>>().map_err(unavailable)
    }

    /// A fresh range replaces only the original occurrences in this interval.
    /// A changed base never silently discards a local move or cancellation.
    pub fn sync_courses(
        &mut self,
        start: i64,
        end: i64,
        range: &CourseRange,
    ) -> Result<(), String> {
        self.sync_range(start, end, range, None)
    }

    pub fn sync_courses_at(
        &mut self,
        start: i64,
        end: i64,
        range: &CourseRange,
        version: i64,
    ) -> Result<(), String> {
        if range.occurrences.is_empty() {
            return Err("invalid_input".into());
        }
        self.sync_range(start, end, range, Some(version))
    }

    fn sync_range(
        &mut self,
        start: i64,
        end: i64,
        range: &CourseRange,
        expected: Option<i64>,
    ) -> Result<(), String> {
        if start >= end {
            return Err("invalid_input".into());
        }
        if range.status != CourseStatus::Fresh {
            return Err("course_unavailable".into());
        }
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        if let Some(version) = expected {
            let current: i64 = tx
                .query_row("SELECT version FROM plan_state WHERE id=1", [], |r| {
                    r.get(0)
                })
                .map_err(unavailable)?;
            if current != version {
                return Err("stale_revision".into());
            }
        }
        let mut old: HashMap<String, (String, bool, bool)> = {
            let mut q = tx
                .prepare(
                    "SELECT id, base_json, local_json IS NOT NULL, missing FROM course_instances",
                )
                .map_err(unavailable)?;
            let rows = q
                .query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?))))
                .map_err(unavailable)?;
            rows.collect::<rusqlite::Result<_>>().map_err(unavailable)?
        };
        let mut seen = HashSet::new();
        for c in &range.occurrences {
            let value = Class {
                title: c.title.clone(),
                start_ms: c.start.timestamp_millis(),
                end_ms: c.end.timestamp_millis(),
                room: c.room.clone(),
                reminder_min: None,
            };
            value.validate()?;
            if c.id.trim().is_empty()
                || !seen.insert(&c.id)
                || value.start_ms >= end
                || value.end_ms <= start
            {
                return Err("invalid_input".into());
            }
            let base = serde_json::to_string(&value).map_err(write_failed)?;
            if let Some((previous, _, false)) = old.remove(&c.id) {
                if previous == base {
                    continue;
                }
            }
            tx.execute("INSERT INTO course_instances(id,rev,base_json) VALUES(?1,1,?2)
               ON CONFLICT(id) DO UPDATE SET base_json=excluded.base_json,rev=rev+1,missing=0,review=(local_json IS NOT NULL)",
               params![c.id,base]).map_err(write_failed)?;
        }
        for (id, (base, local, missing)) in old {
            let value: Class = serde_json::from_str(&base).map_err(unavailable)?;
            if !missing && value.start_ms < end && start < value.end_ms {
                tx.execute(
                    "UPDATE course_instances SET missing=1,review=?2,rev=rev+1 WHERE id=?1",
                    params![id, local],
                )
                .map_err(write_failed)?;
            }
        }
        tx.commit().map_err(write_failed)
    }

    pub fn course_bases(&self) -> Result<Vec<(String, Class, bool)>, String> {
        let mut q = self.connection.prepare("SELECT id,base_json,local_json IS NOT NULL FROM course_instances WHERE NOT missing ORDER BY id").map_err(unavailable)?;
        let rows = q
            .query_map([], |r| Ok((r.get(0)?, r.get::<_, String>(1)?, r.get(2)?)))
            .map_err(unavailable)?;
        rows.map(|row| {
            let (id, base, local) = row.map_err(unavailable)?;
            Ok((id, serde_json::from_str(&base).map_err(unavailable)?, local))
        })
        .collect()
    }

    pub fn courses(&self) -> Result<Vec<Instance>, String> {
        let mut query = self
            .connection
            .prepare(
                "SELECT id, rev, base_json, local_json, review FROM course_instances
           WHERE NOT missing OR review ORDER BY id",
            )
            .map_err(unavailable)?;
        let rows = query
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get(4)?,
                ))
            })
            .map_err(unavailable)?;
        rows.map(|row| {
            let (id, rev, base, local, review) = row.map_err(unavailable)?;
            let overridden: Option<Class> = local
                .as_deref()
                .map(serde_json::from_str)
                .transpose()
                .map_err(unavailable)?
                .flatten();
            Ok(Instance {
                id,
                rev,
                review,
                cancelled: local.is_some() && overridden.is_none(),
                value: match overridden {
                    Some(v) => v,
                    None => serde_json::from_str(&base).map_err(unavailable)?,
                },
            })
        })
        .collect()
    }

    /// SQL NULL means no exception. JSON null means this occurrence was cancelled.
    pub fn change_course(
        &mut self,
        expected: i64,
        id: &str,
        rev: i64,
        value: Option<&Class>,
    ) -> Result<String, String> {
        if let Some(v) = value {
            v.validate()?;
        }
        let json = serde_json::to_string(&value).map_err(write_failed)?;
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        let version: i64 = tx
            .query_row("SELECT version FROM plan_state", [], |r| r.get(0))
            .map_err(unavailable)?;
        if version != expected {
            return Err("stale_revision".into());
        }
        let token = Uuid::new_v4().to_string();
        let saved=tx.execute("INSERT INTO course_undo(id,instance_id,result_rev,result_version,before_json)
            SELECT ?1,id,rev+1,(SELECT version+1 FROM plan_state),local_json FROM course_instances WHERE id=?2 AND rev=?3 AND NOT review AND NOT missing",
            params![token,id,rev]).map_err(write_failed)?;
        check_updated(saved)?;
        tx.execute(
            "UPDATE course_instances SET local_json=?2,rev=rev+1 WHERE id=?1",
            params![id, json],
        )
        .map_err(write_failed)?;
        tx.commit().map_err(write_failed)?;
        Ok(token)
    }

    pub fn undo_course(&mut self, token: &str) -> Result<(), String> {
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        let (id, rev, prior): (String, i64, Option<String>) = tx
            .query_row(
                "SELECT instance_id,result_rev,before_json FROM course_undo WHERE id=?1 AND result_version=(SELECT version FROM plan_state)",
                [token],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(unavailable)?
            .ok_or("stale_revision")?;
        let changed = tx
            .execute(
                "UPDATE course_instances SET local_json=?3,rev=rev+1 WHERE id=?1 AND rev=?2",
                params![id, rev, prior],
            )
            .map_err(write_failed)?;
        check_updated(changed)?;
        tx.execute("DELETE FROM course_undo WHERE id=?1", [token])
            .map_err(write_failed)?;
        tx.commit().map_err(write_failed)
    }
}
