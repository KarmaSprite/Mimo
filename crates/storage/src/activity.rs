use super::{unavailable, write_failed, Store};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Day {
    day: String,
    #[serde(skip)]
    monday: String,
    completed: i64,
    recorded: i64,
    focus_ms: i64,
}

#[derive(Serialize)]
pub struct Activity {
    days: Vec<Day>,
    pins: BTreeMap<String, String>,
    #[serde(rename = "pinTimes", skip_serializing_if = "BTreeMap::is_empty")]
    times: BTreeMap<String, String>,
}

fn award(db: &Connection, code: &str, day: &str, at: Option<i64>) -> Result<(), String> {
    // Preserve the v5 schema for older backups. Live awards use local ISO
    // minutes. A historical day never acquires the time of a later retry.
    db.execute(
        "INSERT OR IGNORE INTO activity_pins(code,earned)
         VALUES(?1,coalesce(strftime('%Y-%m-%dT%H:%M',?3/1000,'unixepoch','+8 hours'),?2))",
        params![code, day, at],
    )
    .map_err(write_failed)?;
    Ok(())
}

const FOCUS_DAY: i64 = 25 * 60_000;

#[derive(Clone, Copy)]
enum Weekly {
    Done,
    Focus,
    Record,
}
const WEEKLY: [Weekly; 3] = [Weekly::Done, Weekly::Focus, Weekly::Record];

impl Weekly {
    fn code(self, monday: &str) -> String {
        let name = match self {
            Self::Done => "week-done",
            Self::Focus => "week-focus",
            Self::Record => "week-record",
        };
        format!("{name}@{monday}")
    }

    fn target(self) -> i64 {
        match self {
            Self::Focus => 3,
            _ => 5,
        }
    }

    fn qualifies(self, day: &Day) -> bool {
        match self {
            Self::Done => day.completed > 0,
            Self::Focus => day.focus_ms >= FOCUS_DAY,
            Self::Record => day.recorded > 0,
        }
    }

    // Only scan this week's entries, bounded by the actual event day. A week
    // is identified by its Monday, even if Thursday belongs to another year.
    fn check(self, db: &Connection, ms: i64, increment: i64) -> Result<(), String> {
        let (day, monday, start, end): (String, String, i64, i64) = db
            .query_row(
                "WITH d AS (SELECT date(?1/1000,'unixepoch','+8 hours') AS day)
             SELECT day,date(day,'weekday 0','-6 days'),
                    unixepoch(day,'weekday 0','-6 days','-8 hours')*1000,
                    unixepoch(day,'+16 hours')*1000 FROM d",
                [ms],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(unavailable)?;
        if end - start < self.target() * 24 * HOUR {
            return Ok(());
        }
        let (n, new_day): (i64, bool) = match self {
            // The caller already checked this is the first checkoff today.
            Self::Done => db.query_row(
                "SELECT count(DISTINCT day) FROM activity_checkoffs WHERE day BETWEEN ?1 AND ?2",
                [&monday, &day],
                |r| Ok((r.get(0)?, true)),
            ),
            Self::Record => db.query_row(
                "SELECT count(DISTINCT date(created_ms/1000,'unixepoch','+8 hours')),
                        count(*) FILTER (WHERE created_ms>=?3)=1 FROM notes
                  WHERE id NOT IN (SELECT note_id FROM imported_notes) AND created_ms>=?1 AND created_ms<?2",
                [start, end, end - 24 * HOUR],
                |r| Ok((r.get(0)?, r.get(1)?)),
            ),
            Self::Focus => db.query_row(
                "SELECT count(*), coalesce(max(d=?3 AND total-?4<?5),0) FROM (
                    SELECT date(ended_ms/1000,'unixepoch','+8 hours') d, sum(elapsed_ms) total
                    FROM focus_sessions WHERE ended_ms>=?1 AND ended_ms<?2
                    GROUP BY d HAVING total>=?5)",
                params![start, end, day, increment, FOCUS_DAY],
                |r| Ok((r.get(0)?, r.get(1)?)),
            ),
        }
        .map_err(unavailable)?;
        if new_day && n == self.target() {
            award(db, &self.code(&monday), &day, Some(ms))?;
        }
        Ok(())
    }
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
        award(db, &format!("done-{total}"), &day, Some(ms))?;
    }
    if matches!(today, 3 | 5 | 10 | 20) {
        award(db, &format!("daily-{today}"), &day, Some(ms))?;
    }
    match (ms / 3_600_000 + 8) % 24 {
        5..=8 if today == 1 => award(db, "dawn", &day, Some(ms))?,
        21..=23 => award(db, "night", &day, Some(ms))?,
        _ => (),
    }
    if old {
        award(db, "return", &day, Some(ms))?;
    }
    if today == 1 {
        Weekly::Done.check(db, ms, 1)?;
    }
    Ok(())
}

// Event-time work stays inside the writing transaction. Existing G28
// awards are immutable. A missing legacy award is dated by the history
// query, never by the next save or the next focus session.
pub(super) fn recorded(db: &Connection, ms: i64) -> Result<(), String> {
    let n: i64 = db
        .query_row("SELECT count(*) FROM notes WHERE id NOT IN (SELECT note_id FROM imported_notes)", [], |r| r.get(0))
        .map_err(unavailable)?;
    if RECORDS.contains(&n) {
        let day: String = db
            .query_row("SELECT date(?1/1000,'unixepoch','+8 hours')", [ms], |r| {
                r.get(0)
            })
            .map_err(unavailable)?;
        award(db, &format!("record-{n}"), &day, Some(ms))?;
    }
    Weekly::Record.check(db, ms, 1)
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
            award(db, &format!("focus-{n}"), &day, Some(ended))?;
        }
    }
    Weekly::Focus.check(db, ended, elapsed)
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
                 ORDER BY rowid LIMIT 25",
            )?;
            let rows = query.query_map([cursor], |r| {
                let code: String = r.get(0)?;
                Ok(code.split('@').next().unwrap_or_default().to_owned())
            })?;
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
                "SELECT d, sum(done), sum(recorded), sum(focus), date(d,'weekday 0','-6 days') FROM (
                    SELECT day d, count(*) done, 0 recorded, 0 focus
                      FROM activity_checkoffs GROUP BY day
                    UNION ALL
                    SELECT date(created_ms/1000,'unixepoch','+8 hours'), 0, count(*), 0
                      FROM notes WHERE id NOT IN (SELECT note_id FROM imported_notes) GROUP BY 1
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
                    monday: r.get(4)?,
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
        let mut monday = "";
        let mut counts = [0; WEEKLY.len()];
        for day in &days {
            if day.monday != monday {
                counts.fill(0);
                monday = &day.monday;
            }
            for (rule, n) in WEEKLY.iter().zip(&mut counts) {
                if !rule.qualifies(day) {
                    continue;
                }
                *n += 1;
                if *n == rule.target() {
                    let code = rule.code(monday);
                    if !pins.contains_key(&code) {
                        award(&tx, &code, &day.day, None)?;
                        pins.insert(code, day.day.clone());
                    }
                }
            }
            for (prefix, before, after, targets) in [
                ("record", records, records + day.recorded, RECORDS),
                ("focus", focus / HOUR, (focus + day.focus_ms) / HOUR, HOURS),
            ] {
                for n in targets {
                    if before < *n && after >= *n {
                        let code = format!("{prefix}-{n}");
                        if !pins.contains_key(&code) {
                            award(&tx, &code, &day.day, None)?;
                            pins.insert(code, day.day.clone());
                        }
                    }
                }
            }
            records += day.recorded;
            focus += day.focus_ms;
        }
        let mut times = BTreeMap::new();
        for (key, earned) in &mut pins {
            if let Some((date, time)) = earned.split_once('T') {
                times.insert(key.clone(), time.to_owned());
                *earned = date.to_owned();
            }
        }
        tx.commit().map_err(write_failed)?;
        Ok(Activity { days, pins, times })
    }
}
