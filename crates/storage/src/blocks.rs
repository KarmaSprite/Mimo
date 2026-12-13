use crate::{check_updated, next_revision, unavailable, write_failed, Store};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    pub id: String,
    pub rev: i64,
    pub parent: String,
    pub start_ms: i64,
    pub end_ms: i64,
    pub locked: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockChange {
    pub before: Option<Block>,
    pub after: Option<Block>,
}

const BLOCK_QUERY: &str =
    "SELECT id, rev, coalesce('entry:' || entry_id, 'memo:' || memo_id), start_ms, end_ms, locked
     FROM blocks";

impl Store {
    /// Internal busy blocks, including blocks whose parent is temporarily hidden.
    pub fn blocks(&self) -> Result<Vec<Block>, String> {
        let mut statement = self
            .connection
            .prepare(&format!("{BLOCK_QUERY} ORDER BY start_ms, id"))
            .map_err(unavailable)?;
        let rows = statement.query_map([], read_block).map_err(unavailable)?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(unavailable)
    }

    pub fn plan_version(&self) -> Result<i64, String> {
        plan_version(&self.connection)
    }

    pub fn apply_blocks(
        &mut self,
        expected: i64,
        changes: &[BlockChange],
    ) -> Result<String, String> {
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        if plan_version(&transaction)? != expected {
            return Err("stale_revision".into());
        }
        for change in changes {
            if let Some(after) = &change.after {
                if let Some(before) = &change.before {
                    if after.id != before.id || after.parent != before.parent {
                        return Err("invalid_input".into());
                    }
                    if after.rev != next_revision(before.rev)? {
                        return Err("stale_revision".into());
                    }
                } else if after.rev != 1 {
                    return Err("invalid_input".into());
                }
            }
        }
        write_blocks(&transaction, changes)?;

        let id = Uuid::new_v4().to_string();
        let version = plan_version(&transaction)?;
        let snapshot = serde_json::to_string(changes).map_err(write_failed)?;
        transaction
            .execute(
                "INSERT INTO block_undo (slot, id, result_version, changes_json) VALUES (1, ?1, ?2, ?3)
                 ON CONFLICT(slot) DO UPDATE SET id = excluded.id,
                   result_version = excluded.result_version, changes_json = excluded.changes_json",
                params![id, version, snapshot],
            )
            .map_err(write_failed)?;
        transaction.commit().map_err(write_failed)?;
        Ok(id)
    }

    pub fn undo_blocks(&mut self, undo_id: &str) -> Result<(), String> {
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        let version = plan_version(&transaction)?;
        let snapshot: Option<String> = transaction
            .query_row(
                "SELECT changes_json FROM block_undo WHERE id = ?1 AND result_version = ?2
                 AND changes_json IS NOT NULL",
                params![undo_id, version],
                |row| row.get(0),
            )
            .optional()
            .map_err(unavailable)?;
        let snapshot = snapshot.ok_or("stale_revision")?;
        let changes: Vec<BlockChange> = serde_json::from_str(&snapshot).map_err(unavailable)?;
        let mut reverse = Vec::with_capacity(changes.len());
        for BlockChange { before, after } in changes {
            let mut restored = before;
            if let Some(block) = &mut restored {
                block.rev = next_revision(after.as_ref().map_or(block.rev, |current| current.rev))?;
            }
            reverse.push(BlockChange {
                before: after,
                after: restored,
            });
        }
        write_blocks(&transaction, &reverse)?;
        transaction
            .execute("DELETE FROM block_undo WHERE id = ?1", [undo_id])
            .map_err(write_failed)?;
        transaction.commit().map_err(write_failed)
    }
}

fn plan_version(connection: &Connection) -> Result<i64, String> {
    connection
        .query_row("SELECT version FROM plan_state WHERE id = 1", [], |row| {
            row.get(0)
        })
        .map_err(unavailable)
}

fn read_block(row: &Row<'_>) -> rusqlite::Result<Block> {
    Ok(Block {
        id: row.get(0)?,
        rev: row.get(1)?,
        parent: row.get(2)?,
        start_ms: row.get(3)?,
        end_ms: row.get(4)?,
        locked: row.get(5)?,
    })
}

fn write_blocks(connection: &Connection, changes: &[BlockChange]) -> Result<(), String> {
    if changes.is_empty() {
        return Err("invalid_input".into());
    }
    let mut ids = HashSet::with_capacity(changes.len());
    let mut load = connection
        .prepare(&format!("{BLOCK_QUERY} WHERE id = ?1"))
        .map_err(unavailable)?;
    for change in changes {
        let target = change
            .before
            .as_ref()
            .or(change.after.as_ref())
            .ok_or("invalid_input")?;
        if !Uuid::parse_str(&target.id).is_ok_and(|id| id.to_string() == target.id)
            || !ids.insert(&target.id)
        {
            return Err("invalid_input".into());
        }
        let actual = load
            .query_row([&target.id], read_block)
            .optional()
            .map_err(unavailable)?;
        if actual != change.before {
            return Err("stale_revision".into());
        }
    }

    // Swaps and moves into a slot vacated by the same batch are valid.
    let mut delete = connection
        .prepare("DELETE FROM blocks WHERE id = ?1 AND rev = ?2")
        .map_err(write_failed)?;
    for before in changes.iter().filter_map(|change| change.before.as_ref()) {
        check_updated(
            delete
                .execute(params![before.id, before.rev])
                .map_err(write_failed)?,
        )?;
    }
    for after in changes.iter().filter_map(|change| change.after.as_ref()) {
        insert_block(connection, after)?;
    }
    Ok(())
}

fn insert_block(connection: &Connection, block: &Block) -> Result<(), String> {
    let (kind, parent) = block.parent.split_once(':').ok_or("invalid_input")?;
    let (entry, memo) = match kind {
        "entry" if !parent.is_empty() => (Some(parent), None),
        "memo" if !parent.is_empty() => (None, Some(parent)),
        _ => return Err("invalid_input".into()),
    };
    if block.start_ms >= block.end_ms {
        return Err("invalid_input".into());
    }
    let collision: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM blocks WHERE start_ms < ?1 AND end_ms > ?2)",
            params![block.end_ms, block.start_ms],
            |row| row.get(0),
        )
        .map_err(unavailable)?;
    if collision {
        return Err("conflict".into());
    }
    let inserted = connection
        .execute(
            "INSERT INTO blocks (id, rev, entry_id, memo_id, start_ms, end_ms, locked)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
             WHERE (?3 IS NULL OR EXISTS (SELECT 1 FROM schedule_entries WHERE id = ?3 AND active = 1))
               AND (?4 IS NULL OR EXISTS (SELECT 1 FROM notes WHERE id = ?4))",
            params![block.id, block.rev, entry, memo, block.start_ms, block.end_ms, block.locked],
        )
        .map_err(write_failed)?;
    if inserted != 1 {
        return Err("invalid_input".into());
    }
    Ok(())
}
