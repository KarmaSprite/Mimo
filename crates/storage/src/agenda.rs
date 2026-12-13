use crate::{
    check_updated, current_state, next_revision, snapshot, unavailable, write_failed, Store,
};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgendaNote {
    pub id: String,
    pub rev: i64,
    pub title: String,
    pub plain: String,
    pub pinned: bool,
    pub reference: Option<String>,
    pub updated_ms: i64,
    pub rank: Option<i64>,
    pub goal_day: Option<String>,
    pub done: bool,
}

const VISIBLE: &str = "n.masked = 0 AND n.archived = 0 AND n.deleted_ms IS NULL";
const UNSCHEDULED: &str = "NOT EXISTS (
    SELECT 1 FROM entry_origins o JOIN schedule_entries e ON e.id = o.entry_id
    WHERE o.note_id = n.id AND e.active = 1
)";

impl Store {
    pub fn agenda_notes(&self) -> Result<Vec<AgendaNote>, String> {
        let query = format!(
            "SELECT n.id, n.rev, n.title, n.plain, n.pinned, n.reference_day,
                    n.updated_ms, n.agenda_rank, n.agenda_goal_day, n.agenda_done
             FROM notes n WHERE {VISIBLE} AND {UNSCHEDULED}
             ORDER BY n.agenda_rank IS NULL, n.agenda_rank, n.pinned DESC, n.updated_ms DESC, n.id"
        );
        let mut statement = self.connection.prepare(&query).map_err(unavailable)?;
        let rows = statement
            .query_map([], |row| {
                Ok(AgendaNote {
                    id: row.get(0)?,
                    rev: row.get(1)?,
                    title: row.get(2)?,
                    plain: row.get(3)?,
                    pinned: row.get(4)?,
                    reference: row.get(5)?,
                    updated_ms: row.get(6)?,
                    rank: row.get(7)?,
                    goal_day: row.get(8)?,
                    done: row.get(9)?,
                })
            })
            .map_err(unavailable)?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(unavailable)
    }

    pub fn order_notes(&mut self, ids: &[String]) -> Result<(), String> {
        let distinct: HashSet<_> = ids.iter().collect();
        if distinct.len() != ids.len() {
            return Err("invalid_input".into());
        }
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        transaction
            .execute(
                "UPDATE notes SET agenda_rank = NULL WHERE agenda_rank IS NOT NULL",
                [],
            )
            .map_err(write_failed)?;
        {
            let mut statement = transaction
                .prepare(&format!(
                    "UPDATE notes AS n SET agenda_rank = ?1
                     WHERE n.id = ?2 AND {VISIBLE} AND {UNSCHEDULED}"
                ))
                .map_err(write_failed)?;
            for (rank, id) in (0_i64..).zip(ids) {
                if statement.execute(params![rank, id]).map_err(write_failed)? != 1 {
                    return Err("invalid_input".into());
                }
            }
        }
        transaction.commit().map_err(write_failed)
    }

    pub fn note_plan(
        &mut self,
        id: &str,
        rev: i64,
        goal_day: Option<&str>,
        done: bool,
    ) -> Result<(), String> {
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        let state = current_state(&transaction, id, rev)?;
        if state.masked {
            return Err("private".into());
        }
        let (previous_goal, previous_done): (Option<String>, bool) = transaction
            .query_row(
                &format!(
                    "SELECT n.agenda_goal_day, n.agenda_done FROM notes n
                     WHERE n.id = ?1 AND {VISIBLE} AND {UNSCHEDULED}"
                ),
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(unavailable)?
            .ok_or_else(|| "invalid_input".to_owned())?;
        if previous_goal.as_deref() == goal_day && previous_done == done {
            return Ok(());
        }
        let changed = transaction
            .execute(
                "UPDATE notes SET rev = ?1, agenda_goal_day = ?2, agenda_done = ?3
                 WHERE id = ?4 AND rev = ?5",
                params![next_revision(rev)?, goal_day, done, id, rev],
            )
            .map_err(write_failed)?;
        check_updated(changed)?;
        snapshot(&transaction, id)?;
        transaction.commit().map_err(write_failed)
    }
}
