use super::{unavailable, write_failed, Store};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Day {
    day: String,
    completed: i64,
    recorded: i64,
    focus_ms: i64,
}

#[derive(Serialize)]
pub struct Activity {
    days: Vec<Day>,
    pins: BTreeMap<String, String>,
}

fn award(db: &Connection, code: &str, day: &str) -> Result<(), String> {
    db.execute(
        "INSERT OR IGNORE INTO activity_pins(code,earned) VALUES(?1,?2)",
        [code, day],
    )
    .map_err(write_failed)?;
    Ok(())
}

// Called inside the same revision-checked transaction as the archive.
// Keep the first award even when an item is later put back on the list.
pub(super) fn complete(db: &Connection, id: &str, ms: i64) -> Result<(), String> {
    let (day, old): (String, bool) = db
        .query_row(
            "SELECT date(?2/1000,'unixepoch','+8 hours'), ?2-created_ms>=604800000
             FROM notes WHERE id=?1",
            params![id, ms],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(unavailable)?;
    db.execute(
        "INSERT INTO activity_checkoffs(note_id,day) VALUES(?1,?2)",
        [id, &day],
    )
    .map_err(write_failed)?;
    let (total, today): (i64, i64) = db
        .query_row(
            "SELECT (SELECT count(*) FROM activity_checkoffs),
                    (SELECT count(*) FROM activity_checkoffs WHERE day=?1)",
            [&day],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(unavailable)?;
    if matches!(total, 1 | 10 | 50 | 100 | 500 | 1000) {
        award(db, &format!("done-{total}"), &day)?;
    }
    if matches!(today, 3 | 5 | 10 | 20) {
        award(db, &format!("daily-{today}"), &day)?;
    }
    match (ms / 3_600_000 + 8) % 24 {
        5..=8 if today == 1 => award(db, "dawn", &day)?,
        21..=23 => award(db, "night", &day)?,
        _ => (),
    }
    if old {
        award(db, "return", &day)?;
    }
    Ok(())
}

// Event-time work stays inside the writing transaction. Existing G28
// awards are immutable. A missing legacy award is dated by the history
// query, never by the next save or the next focus session.
pub(super) fn recorded(db: &Connection, ms: i64) -> Result<(), String> {
    let n: i64 = db
        .query_row("SELECT count(*) FROM notes", [], |r| r.get(0))
        .map_err(unavailable)?;
    if RECORDS.contains(&n) {
        let day: String = db
            .query_row("SELECT date(?1/1000,'unixepoch','+8 hours')", [ms], |r| {
                r.get(0)
            })
            .map_err(unavailable)?;
        award(db, &format!("record-{n}"), &day)?;
    }
    Ok(())
}

const HOUR: i64 = 3_600_000;
const RECORDS: &[i64] = &[10, 50, 100, 500];
const HOURS: &[i64] = &[1, 10, 50, 100, 500];

pub(super) fn focused(db: &Connection, elapsed: i64, ended: i64) -> Result<(), String> {
    if elapsed == 0 {
        return Ok(());
    }
    let (sum, day): (i64, String) = db
        .query_row(
            "SELECT coalesce(sum(elapsed_ms),0),date(?1/1000,'unixepoch','+8 hours')
           FROM focus_sessions WHERE ended_ms IS NOT NULL",
            [ended],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(unavailable)?;
    for n in HOURS {
        if sum - elapsed < n * HOUR && sum >= n * HOUR {
            award(db, &format!("focus-{n}"), &day)?;
        }
    }
    Ok(())
}

impl Store {
    // The cursor lives only for this serialized write. Nothing to replay
    // on startup, backup restore, history reconciliation or a failed commit.
    pub fn pin_cursor(&self) -> Option<i64> {
        self.connection
            .query_row(
                "SELECT coalesce(max(rowid),0) FROM activity_pins",
                [],
                |r| r.get(0),
            )
            .ok()
    }

    pub fn new_pins(&self, cursor: i64) -> Vec<String> {
        let read = || -> rusqlite::Result<Vec<String>> {
            let mut query = self.connection.prepare(
                "SELECT code FROM activity_pins WHERE rowid > ?1
                 AND NOT EXISTS(SELECT 1 FROM focus_sessions WHERE current=1 AND state='running')
                 ORDER BY rowid LIMIT 22",
            )?;
            let rows = query.query_map([cursor], |r| r.get(0))?;
            rows.collect()
        };
        read().unwrap_or_default()
    }

    pub fn activity(&mut self) -> Result<Activity, String> {
        let tx = self.connection.transaction().map_err(unavailable)?;
        // Use creation, never edit time. Count actual elapsed time once on the end day,
        // even after a pause, an early stop or an extension of the same session.
        let days = tx
            .prepare(
                "SELECT d, sum(done), sum(recorded), sum(focus) FROM (
                    SELECT day d, count(*) done, 0 recorded, 0 focus
                      FROM activity_checkoffs GROUP BY day
                    UNION ALL
                    SELECT date(created_ms/1000,'unixepoch','+8 hours'), 0, count(*), 0
                      FROM notes GROUP BY 1
                    UNION ALL
                    SELECT date(ended_ms/1000,'unixepoch','+8 hours'), 0, 0, sum(elapsed_ms)
                      FROM focus_sessions WHERE ended_ms IS NOT NULL AND elapsed_ms>0 GROUP BY 1
                 ) WHERE d IS NOT NULL GROUP BY d ORDER BY d",
            )
            .map_err(unavailable)?
            .query_map([], |r| {
                Ok(Day {
                    day: r.get(0)?,
                    completed: r.get(1)?,
                    recorded: r.get(2)?,
                    focus_ms: r.get(3)?,
                })
            })
            .map_err(unavailable)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(unavailable)?;
        let mut pins = tx
            .prepare("SELECT code,earned FROM activity_pins")
            .map_err(unavailable)?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(unavailable)?
            .collect::<rusqlite::Result<BTreeMap<String, String>>>()
            .map_err(unavailable)?;
        let mut records = 0;
        let mut focus = 0;
        for day in &days {
            for (prefix, before, after, targets) in [
                ("record", records, records + day.recorded, RECORDS),
                ("focus", focus / HOUR, (focus + day.focus_ms) / HOUR, HOURS),
            ] {
                for n in targets {
                    if before < *n && after >= *n {
                        let code = format!("{prefix}-{n}");
                        if !pins.contains_key(&code) {
                            award(&tx, &code, &day.day)?;
                            pins.insert(code, day.day.clone());
                        }
                    }
                }
            }
            records += day.recorded;
            focus += day.focus_ms;
        }
        tx.commit().map_err(write_failed)?;
        Ok(Activity { days, pins })
    }
}
