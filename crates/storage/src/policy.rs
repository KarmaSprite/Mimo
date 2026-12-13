//! Persist explicit consent separately from anonymous, one-attempt budget receipts.
use super::{unavailable, write_failed, Store};
use rusqlite::{params, TransactionBehavior};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub mode: String,
    pub daily_limit: u32,
    pub follow: bool,
    pub auto_add: bool,
}

pub struct Snapshot {
    pub policy: Policy,
    pub epoch: i64,
    pub used: u32,
}

impl Store {
    pub fn selected(&self, id: &str) -> Result<bool, String> {
        self.connection
            .query_row("SELECT selected FROM notes WHERE id=?1", [id], |row| {
                row.get(0)
            })
            .map_err(unavailable)
    }
    pub fn policy(&self, day: &str) -> Result<Snapshot, String> {
        self.connection.query_row(
           "SELECT mode,daily_limit,follow,auto_add,epoch,(SELECT count(*) FROM ai_calls WHERE day=?1)
            FROM ai_policy WHERE singleton=1",[day],|r|Ok(Snapshot{
               policy:Policy{mode:r.get(0)?,daily_limit:r.get(1)?,follow:r.get(2)?,auto_add:r.get(3)?},
               epoch:r.get(4)?,used:r.get(5)?
            })).map_err(unavailable)
    }
    pub fn set_policy(&mut self, p: &Policy) -> Result<(), String> {
        if !matches!(p.mode.as_str(), "local" | "manual" | "hybrid") || p.daily_limit > 100 {
            return Err("invalid_input".into());
        }
        self.connection.execute(
            "UPDATE ai_policy SET mode=?1,daily_limit=?2,follow=?3,auto_add=?4,epoch=epoch+1 WHERE singleton=1",
            params![p.mode,p.daily_limit,p.follow,p.auto_add]).map_err(write_failed)?;
        Ok(())
    }

    // The action ID is a fresh UUID, never the note ID. A crash burns the reservation.
    pub fn reserve_call(&mut self, call: Call<'_>) -> Result<bool, String> {
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        let n=tx.execute(
          "INSERT INTO ai_calls(action_id,day,category,route,model,result)
           SELECT ?1,?2,?3,'deepseek',?4,'pending' FROM ai_policy
           WHERE epoch=?5 AND (mode='hybrid' OR (mode='manual' AND ?3='organize'))
           AND ?3 IN ('organize','save')
           AND daily_limit>(SELECT count(*) FROM ai_calls WHERE day=?2)
           AND EXISTS(SELECT 1 FROM notes WHERE id=?6 AND rev=?7 AND masked=0 AND archived=0 AND deleted_ms IS NULL
                      AND (selected=0 OR ?3='organize')
                      AND NOT EXISTS(SELECT 1 FROM attachments WHERE note_id=?6))
           ON CONFLICT(action_id) DO NOTHING",
           params![call.action,call.day,call.trigger,call.model,call.epoch,call.id,call.rev]).map_err(write_failed)?;
        tx.commit().map_err(write_failed)?;
        Ok(n == 1)
    }
    pub fn finish_call(
        &self,
        action: &str,
        code: &str,
        elapsed: i64,
        usage: Option<(u32, u32)>,
    ) -> Result<(), String> {
        self.connection
            .execute(
                "UPDATE ai_calls SET result=?2,elapsed_ms=?3,prompt_tokens=?4,completion_tokens=?5
            WHERE action_id=?1 AND result='pending'",
                params![
                    action,
                    code,
                    elapsed,
                    usage.map(|v| v.0),
                    usage.map(|v| v.1)
                ],
            )
            .map_err(write_failed)?;
        Ok(())
    }
}

pub struct Call<'a> {
    pub action: &'a str,
    pub day: &'a str,
    pub trigger: &'a str,
    pub model: &'a str,
    pub epoch: i64,
    pub id: &'a str,
    pub rev: i64,
}
