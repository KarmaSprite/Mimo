mod provider;
mod review;
#[cfg(test)]
mod tests;

use crate::memos::MemoDb;
use chrono::{DateTime, NaiveDate, Utc};
use deskplan_core::{interpret, Interpretation, Proposal, Receipt, TimeZone};
use deskplan_storage::{
    policy::{Call, Policy},
    Confirmation, Memo, Store,
};
use provider::{DeepSeek, Provider};
use review::Review;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{mpsc, Arc, Mutex, OnceLock, Weak},
    time::{Duration, Instant},
};
use tauri::{Emitter, State, WebviewWindow};
use uuid::Uuid;

const LIMIT: usize = 2000;
const TIMEOUT: Duration = Duration::from_secs(8);
const TTL: Duration = Duration::from_secs(15 * 60);

fn today(now: i64) -> NaiveDate {
    DateTime::from_timestamp_millis(now)
        .unwrap_or_default()
        .with_timezone(&TimeZone::Asia__Shanghai)
        .date_naive()
}
pub(crate) fn reference(day: &str, now: i64) -> Result<NaiveDate, String> {
    if day.is_empty() {
        return Ok(today(now));
    }
    NaiveDate::parse_from_str(day, "%Y-%m-%d")
        .ok()
        .filter(|d| d.to_string() == day && day.starts_with("20"))
        .ok_or("invalid_input".into())
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Analysis {
    id: String,
    rev: i64,
    action_id: String,
    trigger: String,
    reference: String,
    selected: bool,
}
struct Ticket {
    id: String,
    rev: i64,
    epoch: i64,
    value: Proposal,
    target: Option<(String, i64)>,
    issued: Instant,
}
type Shared = OnceLock<Result<Review, String>>;
#[derive(Default)]
pub(crate) struct Analyst {
    tickets: Mutex<HashMap<String, Ticket>>,
    active: Mutex<HashMap<String, Weak<Shared>>>,
}
impl Analyst {
    pub fn invalidate(&self, id: &str) {
        if let Ok(mut tickets) = self.tickets.lock() {
            tickets.retain(|_, v| v.id != id && v.issued.elapsed() < TTL);
        }
    }
    fn issue(&self, ticket: Ticket) -> Result<String, String> {
        let mut tickets = self.tickets.lock().map_err(|_| "unavailable")?;
        tickets.retain(|_, v| v.issued.elapsed() < TTL);
        if tickets.len() >= 256 {
            if let Some(old) = tickets
                .iter()
                .min_by_key(|(_, v)| v.issued)
                .map(|(k, _)| k.clone())
            {
                tickets.remove(&old);
            }
        }
        let token = Uuid::new_v4().to_string();
        tickets.insert(token.clone(), ticket);
        Ok(token)
    }
}

#[derive(Serialize)]
pub(crate) struct PolicyInfo {
    #[serde(flatten)]
    policy: Policy,
    online: bool,
    configured: bool,
    used: u32,
}
fn settings(db: &MemoDb) -> Result<PolicyInfo, String> {
    let provider = DeepSeek::load();
    let snapshot = db.with(|s| s.policy(&today(Utc::now().timestamp_millis()).to_string()))?;
    Ok(PolicyInfo {
        policy: snapshot.policy,
        used: snapshot.used,
        online: provider.online(),
        configured: provider.model().is_some(),
    })
}
#[tauri::command]
pub(crate) async fn read_policy(db: State<'_, MemoDb>) -> Result<PolicyInfo, String> {
    settings(&db)
}
fn change_policy(db: &MemoDb, input: Policy) -> Result<(), String> {
    db.with(|s| {
        s.set_policy(&input)?;
        db.analyst
            .tickets
            .lock()
            .map_err(|_| "unavailable")?
            .clear();
        Ok(())
    })
}
#[tauri::command]
pub(crate) async fn write_policy<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, MemoDb>,
    input: Policy,
) -> Result<PolicyInfo, String> {
    change_policy(&db, input)?;
    let _ = window.emit("policy-changed", ());
    settings(&db)
}

fn public_memo(store: &Store, input: &Analysis) -> Result<Memo, String> {
    let memo = store.get(&input.id, false)?;
    if memo.masked || memo.deleted_ms.is_some() || memo.archived {
        return Err("private".into());
    }
    if memo.rev != input.rev {
        return Err("stale_revision".into());
    }
    Ok(memo)
}

#[tauri::command]
pub(crate) async fn interpret_preview(
    db: State<'_, MemoDb>,
    text: String,
    reference: String,
    selected: bool,
) -> Result<Review, String> {
    let now = Utc::now().timestamp_millis();
    let day = self::reference(&reference, now)?;
    if text.chars().count() > LIMIT {
        return Ok(Review::notice("文字较长，请选择片段整理或仅保存。"));
    }
    let local = interpret::local(&text, day, now, selected);
    db.with(|s| review::prepare(s, local, day, None))
}

#[tauri::command]
pub(crate) async fn interpret_memo<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, MemoDb>,
    input: Analysis,
) -> Result<Review, String> {
    let db = db.inner().clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        analyze(
            &db,
            input,
            Arc::new(DeepSeek::load()),
            Utc::now().timestamp_millis(),
            TIMEOUT,
        )
    })
    .await
    .map_err(|_| "unavailable")??;
    if result.receipt.is_some() {
        let _ = window.emit("schedule-changed", ());
    }
    Ok(result)
}

fn analyze(
    db: &MemoDb,
    mut input: Analysis,
    provider: Arc<dyn Provider>,
    now: i64,
    timeout: Duration,
) -> Result<Review, String> {
    if !matches!(input.trigger.as_str(), "save" | "organize" | "edit")
        || Uuid::parse_str(&input.action_id).is_err()
    {
        return Err("invalid_input".into());
    }
    let date = today(now).to_string();
    let (memo, snapshot) = db.with(|s| {
        let memo = public_memo(s, &input)?;
        input.selected |= s.selected(&input.id)?;
        Ok((memo, s.policy(&date)?))
    })?;
    let day = match memo.reference.as_deref() {
        Some(saved) if !input.reference.is_empty() && input.reference != saved => {
            return Err("stale_revision".into());
        }
        Some(saved) => reference(saved, now)?,
        None => reference(&input.reference, now)?,
    };
    if memo.plain.chars().count() > LIMIT {
        return Ok(Review::notice("原文已保存。请另选 2000 字以内的片段整理。"));
    }
    // A second click while processing shares the whole result, including undo.
    let key = format!(
        "{}:{}:{}:{}:{}:{}",
        memo.id, memo.rev, input.trigger, day, input.selected, snapshot.epoch
    );
    let shared = {
        let mut map = db.analyst.active.lock().map_err(|_| "unavailable")?;
        map.retain(|_, v| v.strong_count() > 0);
        let shared = map.get(&key).and_then(Weak::upgrade).unwrap_or_default();
        map.insert(key, Arc::downgrade(&shared));
        shared
    };
    shared
        .get_or_init(|| {
            let local = interpret::local(&memo.plain, day, now, input.selected);
            let policy = &snapshot.policy;
            let mut notice = "本地识别".to_string();
            let mut remote = false;
            let mut result = local;
            let manual = input.trigger == "organize";
            let allowed = manual && matches!(policy.mode.as_str(), "manual" | "hybrid")
                || input.trigger == "save" && !input.selected && policy.mode == "hybrid";
            if result.complex
                && allowed
                && memo.attachments.is_empty()
                && result.query_day.is_none()
            {
                if provider.model().is_none() || !provider.online() {
                    notice = "当前离线或未配置，已使用本地识别。".into();
                } else if snapshot.used >= policy.daily_limit {
                    notice = "今日可用次数已用完，已使用本地识别。".into();
                } else {
                    let job = Job {
                        db: db.clone(),
                        input: input.clone(),
                        day,
                        now,
                        epoch: snapshot.epoch,
                        timeout,
                    };
                    match job.run(provider)? {
                        Some(validated) => {
                            result = validated;
                            remote = true;
                            notice = "DeepSeek 建议，请核对原文。".into();
                        }
                        None => return Ok(Review::notice("还没整理好，原文已保留。可手动重试。")),
                    }
                }
            }
            db.with(|s| {
                public_memo(s, &input)?;
                if s.policy(&date)?.epoch != snapshot.epoch {
                    return Err("stale_revision".into());
                }
                let context = review::Context {
                    input: &input,
                    snapshot: &snapshot,
                    analyst: &db.analyst,
                    now,
                    remote,
                };
                let mut review = review::prepare(s, result, day, Some(context))?;
                if review.notice.is_empty() {
                    review.notice = notice;
                }
                Ok(review)
            })
        })
        .clone()
}

struct Job {
    db: MemoDb,
    input: Analysis,
    day: NaiveDate,
    now: i64,
    epoch: i64,
    timeout: Duration,
}
impl Job {
    fn run(self, provider: Arc<dyn Provider>) -> Result<Option<Interpretation>, String> {
        let start = Instant::now();
        let date = today(self.now).to_string();
        let (tx, rx) = mpsc::sync_channel(1);
        let db = self.db.clone();
        let input = self.input.clone();
        let timeout = self.timeout;
        let epoch = self.epoch;
        let day = date.clone();
        std::thread::Builder::new()
            .name("analysis".into())
            .spawn(move || {
                // No DB guard is held over HTTP. A queued worker must recheck the actual row and consent.
                let material = db.with(|s| {
                    let memo = public_memo(s, &input)?;
                    if start.elapsed() >= timeout || !provider.online() {
                        return Err("offline".into());
                    }
                    let call = Call {
                        action: &input.action_id,
                        day: &day,
                        trigger: &input.trigger,
                        model: provider.model().ok_or("configuration")?,
                        epoch,
                        id: &input.id,
                        rev: input.rev,
                    };
                    if !s.reserve_call(call)? {
                        return Err("denied".into());
                    }
                    Ok(memo.plain)
                });
                let reply = material.map(|text| provider.request(&text));
                let _ = tx.send(reply);
            })
            .map_err(|_| "unavailable")?;
        let received = match rx.recv_timeout(timeout) {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => return Ok(None),
            Err(_) => Err("timeout"),
        };
        self.db.with(|s| {
            let usage = received.as_ref().ok().and_then(|r| r.usage);
            let elapsed = start.elapsed().as_millis() as i64;
            let finish = |code| s.finish_call(&self.input.action_id, code, elapsed, usage);
            let memo = public_memo(s, &self.input);
            if memo.is_err() || s.policy(&date)?.epoch != self.epoch {
                finish("discarded")?;
                return Err("stale_revision".into());
            }
            let content = match received {
                Ok(r) => r.content,
                Err(code) => {
                    finish(code)?;
                    return Ok(None);
                }
            };
            let result = interpret::validate(&content, &memo?.plain, self.day, self.now);
            match result {
                Ok(result) if !result.items.is_empty() && result.query_day.is_none() => {
                    finish("ok")?;
                    Ok(Some(result))
                }
                _ => {
                    finish("invalid_candidate")?;
                    Ok(None)
                }
            }
        })
    }
}

fn accept(db: &MemoDb, token: &str) -> Result<Receipt, String> {
    db.with(|s| {
        let ticket = db
            .analyst
            .tickets
            .lock()
            .map_err(|_| "unavailable")?
            .remove(token)
            .ok_or("stale_revision")?;
        if ticket.issued.elapsed() >= TTL || s.policy("")?.epoch != ticket.epoch {
            return Err("stale_revision".into());
        }
        s.confirm(Confirmation {
            source_id: ticket.id,
            source_rev: ticket.rev,
            proposal: ticket.value,
            target: ticket.target,
            automatic: false,
        })
    })
}
#[tauri::command]
pub(crate) async fn confirm_suggestion<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, MemoDb>,
    token: String,
) -> Result<Receipt, String> {
    let receipt = accept(&db, &token)?;
    let _ = window.emit("schedule-changed", ());
    Ok(receipt)
}
#[tauri::command]
pub(crate) async fn undo_suggestion<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, MemoDb>,
    undo_id: String,
) -> Result<(), String> {
    db.with(|s| s.undo(&undo_id))?;
    let _ = window.emit("schedule-changed", ());
    Ok(())
}
