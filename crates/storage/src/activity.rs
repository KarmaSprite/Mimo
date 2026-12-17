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

impl Store {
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
            for (prefix, before, delta, targets) in [
                ("record", records, day.recorded, &[10, 50, 100, 500][..]),
                (
                    "focus",
                    focus / 3_600_000,
                    (focus + day.focus_ms) / 3_600_000 - focus / 3_600_000,
                    &[1, 10, 50, 100, 500][..],
                ),
            ] {
                for n in targets {
                    if before < *n && before + delta >= *n {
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
