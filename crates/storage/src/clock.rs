//! Wall-clock checkpoints survive suspension and restart. Reads are projections,
//! never additional elapsed-time writes. Only the tray worker delivers alerts.
use crate::{check_updated, unavailable, write_failed, Store};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

const MINUTE: i64 = 60_000;
// Allow for one normal ten-second worker interval plus scheduling jitter.
const ON_TIME: i64 = 15_000;

#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ClockAction {
    Start {
        task_id: Option<String>,
        minutes: Option<u16>,
    },
    Pause,
    Resume,
    Extend {
        minutes: Option<u16>,
    },
    Stop,
    Dismiss {
        id: String,
    },
    Snooze {
        id: String,
        minutes: Option<u16>,
    },
}

#[derive(Debug, Serialize)]
pub struct ClockView {
    pub focus: Option<Focus>,
    pub reminders: Vec<Reminder>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Focus {
    pub running: bool,
    pub remaining_ms: i64,
    pub elapsed_ms: i64,
    pub task_id: Option<String>,
    pub title: Option<String>,
    pub finished: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reminder {
    pub id: String,
    pub title: String,
    pub due_ms: i64,
    pub missed: bool,
}

fn duration(minutes: Option<u16>, default: u16) -> Result<i64, String> {
    match minutes.unwrap_or(default) {
        m @ 1..=1440 => Ok(i64::from(m) * MINUTE),
        _ => Err("invalid_input".into()),
    }
}

// A null title means masked. Absence means deleted or no longer eligible.
// Neither case may expose the historical task key or a cached label.
fn label(db: &Connection, task: &str) -> Result<Option<String>, String> {
    let (kind, key) = task.split_once(':').ok_or("invalid_input")?;
    let row = if kind == "block" {
        db.prepare_cached(
            "SELECT t.title FROM blocks b JOIN clock_labels t
             ON t.kind = CASE WHEN b.memo_id IS NULL THEN 'entry' ELSE 'memo' END
             AND t.id = coalesce(b.memo_id, b.entry_id) WHERE b.id = ?1",
        )
        .map_err(unavailable)?
        .query_row([key], |r| r.get::<_, Option<String>>(0))
    } else {
        db.prepare_cached("SELECT title FROM clock_labels WHERE id = ?1 AND kind = ?2")
            .map_err(unavailable)?
            .query_row([key, kind], |r| r.get::<_, Option<String>>(0))
    };
    row.optional().map(Option::flatten).map_err(unavailable)
}

struct Session {
    task: Option<String>,
    state: String,
    target: i64,
    elapsed: i64,
    checkpoint: i64,
    ended: Option<i64>,
}

impl Session {
    fn load(db: &Connection) -> Result<Option<Self>, String> {
        db.query_row(
            "SELECT task_id,state,target_ms,elapsed_ms,checkpoint_ms,ended_ms
                      FROM focus_sessions WHERE current = 1",
            [],
            |r| {
                Ok(Self {
                    task: r.get(0)?,
                    state: r.get(1)?,
                    target: r.get(2)?,
                    elapsed: r.get(3)?,
                    checkpoint: r.get(4)?,
                    ended: r.get(5)?,
                })
            },
        )
        .optional()
        .map_err(unavailable)
    }

    fn advance(&mut self, now: i64) -> bool {
        if self.state != "running" || now <= self.checkpoint {
            return false;
        }
        let spent = now
            .saturating_sub(self.checkpoint)
            .min(self.target - self.elapsed);
        self.elapsed += spent;
        self.checkpoint += spent;
        if self.elapsed == self.target {
            self.state = "finished".into();
            self.ended = Some(self.checkpoint);
            return true;
        }
        false
    }

    fn write(&self, db: &Connection, current: bool) -> Result<(), String> {
        check_updated(
            db.execute(
                "UPDATE focus_sessions SET state=?1, target_ms=?2, elapsed_ms=?3,
             checkpoint_ms=?4, ended_ms=?5, current=?6 WHERE current=1",
                params![
                    self.state,
                    self.target,
                    self.elapsed,
                    self.checkpoint,
                    self.ended,
                    current
                ],
            )
            .map_err(write_failed)?,
        )?;
        if let Some(end) = self.ended {
            crate::activity::focused(db, self.elapsed, end)?;
        }
        Ok(())
    }

    fn close(mut self, db: &Connection, now: i64) -> Result<(), String> {
        if self.ended.is_none() {
            self.state = "stopped".into();
            self.ended = Some(now.max(self.checkpoint));
        }
        self.write(db, false)
    }

    fn project(mut self, db: &Connection, now: i64) -> Result<Focus, String> {
        self.advance(now);
        let title = match &self.task {
            Some(task) => Some(match label(db, task)? {
                Some(value) => value,
                None => {
                    self.task = None;
                    "已隐藏".into()
                }
            }),
            None => None,
        };
        Ok(Focus {
            running: self.state == "running",
            finished: self.state == "finished",
            remaining_ms: self.target - self.elapsed,
            elapsed_ms: self.elapsed,
            task_id: self.task,
            title,
        })
    }
}

fn transition(db: &Connection, action: ClockAction, now: i64) -> Result<(), String> {
    let mut current = Session::load(db)?;
    if let Some(s) = &mut current {
        s.advance(now);
    }
    if let ClockAction::Start { task_id, minutes } = action {
        let target = duration(minutes, 25)?;
        if let Some(key) = &task_id {
            label(db, key)?.ok_or("not_found")?;
        }
        if let Some(s) = current {
            if s.task == task_id && s.ended.is_none() {
                return Ok(());
            }
            s.close(db, now)?;
        }
        db.execute("INSERT INTO focus_sessions(task_id,state,started_ms,checkpoint_ms,elapsed_ms,target_ms,current)
                    VALUES (?1,'running',?2,?2,0,?3,1)",params![task_id,now,target]).map_err(write_failed)?;
        return Ok(());
    }
    let mut s = current.ok_or("stale_revision")?;
    match action {
        ClockAction::Pause if s.state == "running" => s.state = "paused".into(),
        ClockAction::Resume if s.state == "paused" => {
            s.state = "running".into();
            s.checkpoint = now;
        }
        ClockAction::Extend { minutes } => {
            // Extend may arrive before the worker has persisted the natural end.
            if s.ended.is_some() {
                s.write(db, true)?;
            }
            s.target = s
                .target
                .checked_add(duration(minutes, 5)?)
                .ok_or("invalid_input")?;
            if s.ended.take().is_some() {
                s.state = "running".into();
                s.checkpoint = now;
            }
        }
        ClockAction::Stop => return s.close(db, now),
        _ => return Err("stale_revision".into()),
    }
    s.write(db, true)
}

fn acknowledge(db: &Connection, id: String, snooze_to: Option<i64>) -> Result<(), String> {
    check_updated(
        db.execute(
            "UPDATE clock_reminders SET state='dismissed'
         WHERE id=?1 AND id IN (SELECT id FROM clock_live WHERE state='inbox')",
            [&id],
        )
        .map_err(write_failed)?,
    )?;
    if let Some(due) = snooze_to {
        db.execute(
            "INSERT INTO clock_reminders(id,task_id,fire_ms,occurrence,due_ms,state)
             SELECT lower(hex(randomblob(16))),task_id,fire_ms,occurrence+1,?2,'pending'
             FROM clock_reminders WHERE id=?1",
            params![id, due],
        )
        .map_err(write_failed)?;
    }
    Ok(())
}

fn view(db: &Connection, now: i64) -> Result<ClockView, String> {
    let focus = Session::load(db)?.map(|s| s.project(db, now)).transpose()?;
    let mut q = db.prepare_cached(
        "SELECT id,task_id,due_ms,missed FROM clock_live WHERE state='inbox' ORDER BY due_ms, id"
    ).map_err(unavailable)?;
    let rows = q
        .query_map([], |r| {
            Ok((r.get(0)?, r.get::<_, String>(1)?, r.get(2)?, r.get(3)?))
        })
        .map_err(unavailable)?;
    let mut reminders = Vec::new();
    for row in rows {
        let (id, task, due_ms, missed) = row.map_err(unavailable)?;
        let title = label(db, &task)?.unwrap_or_else(|| "已隐藏".into());
        reminders.push(Reminder {
            id,
            title,
            due_ms,
            missed,
        });
    }
    Ok(ClockView { focus, reminders })
}

impl Store {
    pub fn clock_read(&self, now: i64) -> Result<ClockView, String> {
        let tx = self
            .connection
            .unchecked_transaction()
            .map_err(unavailable)?;
        let result = view(&tx, now)?;
        tx.commit().map_err(unavailable)?;
        Ok(result)
    }

    pub fn clock_action(&mut self, action: ClockAction, now: i64) -> Result<ClockView, String> {
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        match action {
            ClockAction::Dismiss { id } => acknowledge(&tx, id, None)?,
            ClockAction::Snooze { id, minutes } => {
                let due = now
                    .checked_add(duration(minutes, 5)?)
                    .ok_or("invalid_input")?;
                acknowledge(&tx, id, Some(due))?;
            }
            other => transition(&tx, other, now)?,
        }
        let result = view(&tx, now)?;
        tx.commit().map_err(write_failed)?;
        Ok(result)
    }

    /// Claim a whole batch before crossing the process boundary. A crash after
    /// the commit is ambiguous, so a stale claim gets review, never a retry.
    /// The callback receives a count only, even for public items.
    pub fn clock_tick(
        &mut self,
        now: i64,
        silent: bool,
        foreground: bool,
        deliver: impl FnOnce(usize) -> bool,
    ) -> Result<bool, String> {
        // During idle polls avoid a write lock, a claim UUID and the batch
        // updates. Check live data each time: imports, edits and clock jumps
        // must be seen on the next poll. A positive result is rechecked in
        // the original transaction before any state change or notification.
        let pending: bool = self
            .connection
            .prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM focus_sessions WHERE current=1 AND state='running')
                 OR EXISTS(SELECT 1 FROM clock_reminders
                           WHERE state IN ('held','claimed') OR (state='pending' AND due_ms<=?1))
                 OR EXISTS(SELECT 1 FROM clock_sources s WHERE fire_ms<=?1 AND NOT EXISTS (
                     SELECT 1 FROM clock_reminders r WHERE r.task_id=s.task_id
                     AND r.fire_ms=s.fire_ms AND r.occurrence=0))",
            )
            .map_err(unavailable)?
            .query_row([now], |r| r.get(0))
            .map_err(unavailable)?;
        if !pending {
            return Ok(false);
        }
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        let mut finished = None;
        let mut muted = silent;
        if let Some(mut s) = Session::load(&tx)? {
            if s.advance(now) {
                s.write(&tx, true)?;
                finished = s.ended;
            }
            muted |= s.state == "running";
        }
        // Only materialize a trigger at its due time. The live view also
        // checks every snooze against edits, cancellation and undo.
        tx.execute(
            "INSERT INTO clock_reminders(id,task_id,fire_ms,occurrence,due_ms,state)
             SELECT lower(hex(randomblob(16))),task_id,fire_ms,0,fire_ms,'pending'
             FROM clock_sources s WHERE fire_ms <= ?1 AND NOT EXISTS (
                 SELECT 1 FROM clock_reminders r WHERE r.task_id=s.task_id
                 AND r.fire_ms=s.fire_ms AND r.occurrence=0
             )",
            [now],
        )
        .map_err(write_failed)?;

        let earliest = now.saturating_sub(ON_TIME);
        // A second process can poll while the first has handed the batch to
        // the OS. Give that call at least 45 seconds to record its result.
        let claim = (!foreground && !muted).then(|| uuid::Uuid::new_v4().to_string());
        let mut visible = tx
            .execute(
                "UPDATE clock_reminders SET state='inbox',missed=1,claim_id=NULL
             WHERE state='claimed' AND due_ms<=?1",
                [now.saturating_sub(MINUTE)],
            )
            .map_err(write_failed)?;
        let mut count = 0;
        if muted {
            tx.execute(
                "UPDATE clock_reminders SET state='held',missed=1
                        WHERE state='pending' AND due_ms<=?1",
                [now],
            )
            .map_err(write_failed)?;
        } else {
            visible += tx
                .execute(
                    "UPDATE clock_reminders SET state='inbox',missed=1
                 WHERE id IN (SELECT id FROM clock_live WHERE state='held'
                    OR (state='pending' AND due_ms < ?1))",
                    [earliest],
                )
                .map_err(write_failed)?;
            let due = tx
                .execute(
                    "UPDATE clock_reminders SET state=?1,claim_id=?3
                 WHERE id IN (SELECT id FROM clock_live WHERE state='pending' AND due_ms<=?2)",
                    params![if foreground { "inbox" } else { "claimed" }, now, claim],
                )
                .map_err(write_failed)?;
            if foreground {
                visible += due;
            } else {
                count = due + usize::from(finished.is_some_and(|end| end >= earliest));
            }
        }
        tx.commit().map_err(write_failed)?;

        if count > 0 {
            let delivered = deliver(count);
            self.connection.execute(
                "UPDATE clock_reminders SET state=?1,claim_id=NULL WHERE state='claimed' AND claim_id=?2",
                params![if delivered {"sent"} else {"inbox"},claim]).map_err(write_failed)?;
        }
        Ok(finished.is_some() || visible > 0 || count > 0)
    }
}
