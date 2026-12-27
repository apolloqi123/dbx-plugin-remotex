//! Local ACP (Agent Client Protocol) chat sessions for ready local agents.
//!
//! Each workbench key (SSH connection id / `local`) owns one long-lived ACP
//! server process (e.g. `opencode acp`) so the agent keeps its own session
//! context between turns. Turns are driven by a small poll protocol because
//! tool-call permission requests may need a human decision mid-turn:
//!
//! - `start_turn` spawns/reuses the actor and returns a `turnId` immediately;
//! - the actor streams `agent_message_chunk` / `tool_call*` into a shared
//!   snapshot that `snapshot()` reads (`running` / `awaiting-approval` / `done`
//!   / `error`);
//! - permission requests are answered by the actor according to the tier
//!   (read-only rejects, full allows unless the command is catastrophic,
//!   restricted asks) and `resolve()` delivers the human decision.
//!
//! Processes are `kill_on_drop`, idle sessions are pruned, and the session cap
//! bounds process count. Local agents always run on the DBX host as a
//! text-only planner (`textOnly`): their proposed commands are executed in the
//! current workbench session by the host permission gate.

mod live;
mod probe;
mod session;
mod update;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::mpsc;

use super::protocol::PermissionMode;

/// Idle sessions are shut down after this long without a prompt/poll.
/// This is process garbage collection only — it never caps a running turn:
/// the frontend polls `snapshot()` every 160ms while a turn is active, which
/// refreshes `updated_ms`. Turn-duration limiting lives in `session.rs`
/// (`ACP_STALL_TIMEOUT`, inactivity-based).
pub(crate) const IDLE_TIMEOUT_MS: u64 = 30 * 60 * 1000;
const MAX_SESSIONS: usize = 16;
/// Shared prompt byte cap (frontend transcript is 48k chars; UTF-8 CJK up to 4 bytes).
pub(crate) const MAX_PROMPT_BYTES: usize = 256_000;

#[derive(Default)]
pub(crate) struct AcpManager {
    inner: Arc<Mutex<HashMap<String, AcpEntry>>>,
    sweeper_started: AtomicBool,
}

/// Launch parameters for a local ACP agent process (tools-disabled text planner
/// on the DBX host; real commands execute in the current workbench session).
#[derive(Clone)]
pub(crate) enum AcpTarget {
    Local {
        program: PathBuf,
        args: Vec<String>,
        env: Vec<(String, String)>,
    },
}

struct AcpEntry {
    agent_id: String,
    /// Agent + target + session/cwd fingerprint: reuse only when identical so a
    /// directory change or SSH reconnect starts a fresh agent session.
    context_key: String,
    sender: mpsc::UnboundedSender<session::SessionCommand>,
    turn_id: String,
    state: Arc<Mutex<AcpSnapshot>>,
    updated_ms: u64,
}

fn context_key(agent_id: &str, target: &AcpTarget, cwd: &str) -> String {
    match target {
        AcpTarget::Local { program, args, env } => format!(
            "{agent_id}|local|{}|{}|{}|{cwd}",
            program.display(),
            args.join("\u{1f}"),
            env.iter()
                .map(|(key, value)| format!("{key}={value}"))
                .collect::<Vec<_>>()
                .join("\u{1e}")
        ),
    }
}

/// Shared turn snapshot returned by `ai/acp/poll`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AcpSnapshot {
    pub(crate) turn_id: String,
    /// `running` | `awaiting-approval` | `done` | `error`.
    pub(crate) status: String,
    pub(crate) text: String,
    pub(crate) tools: Vec<AcpToolWire>,
    pub(crate) pending: Option<AcpPendingApproval>,
    pub(crate) error: Option<String>,
    pub(crate) stop_reason: Option<String>,
    pub(crate) title: Option<String>,
}

impl AcpSnapshot {
    fn new(turn_id: String) -> Self {
        Self {
            turn_id,
            status: "running".to_string(),
            text: String::new(),
            tools: Vec::new(),
            pending: None,
            error: None,
            stop_reason: None,
            title: None,
        }
    }
}

/// One tool call surfaced to the panel as a tool card.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AcpToolWire {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) command: String,
    /// `running` | `awaiting-approval` | `ok` | `error` | `denied`.
    pub(crate) status: String,
    pub(crate) exit_code: Option<i32>,
    pub(crate) output: String,
    pub(crate) kind: String,
}

/// One model offered by a local ACP agent's session config options.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AcpModelOption {
    pub(crate) id: String,
    pub(crate) name: String,
}

/// Model list returned by `ai/acp/models` (from the agent's ACP config options).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AcpAgentModels {
    pub(crate) current: Option<String>,
    pub(crate) models: Vec<AcpModelOption>,
}

/// One slash command advertised by the agent (`available_commands_update`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AcpCommand {
    pub(crate) name: String,
    pub(crate) description: String,
}

/// Command list returned by `ai/acp/commands`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AcpAgentCommands {
    pub(crate) commands: Vec<AcpCommand>,
}

/// Permission request waiting for the user's approve/deny.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AcpPendingApproval {
    pub(crate) challenge_id: String,
    pub(crate) tool_call_id: String,
    pub(crate) command: String,
    pub(crate) title: String,
    pub(crate) risk: String,
    pub(crate) reason: String,
    pub(crate) rememberable: bool,
}

/// Probes a local ACP agent for its selectable models without keeping it alive.
pub(crate) async fn probe_models(target: AcpTarget, cwd: &str) -> Result<AcpAgentModels, String> {
    probe::probe_models(target, cwd).await
}

/// Probes a local ACP agent for its slash commands.
pub(crate) async fn probe_commands(
    target: AcpTarget,
    cwd: &str,
) -> Result<AcpAgentCommands, String> {
    probe::probe_commands(target, cwd).await
}

/// Process-wide ACP session registry.
impl AcpManager {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// Starts one prompt turn, creating or reusing the key's ACP session.
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn start_turn(
        &self,
        key: &str,
        agent_id: &str,
        agent_label: String,
        target: AcpTarget,
        text: String,
        mode: PermissionMode,
        cwd: String,
        text_only: bool,
        model: Option<String>,
    ) -> Result<String, String> {
        let key = validate_key(key)?;
        if text.trim().is_empty() {
            return Err("ai: prompt is empty".to_string());
        }
        if text.len() > MAX_PROMPT_BYTES {
            return Err(format!("ai: prompt exceeds {MAX_PROMPT_BYTES} bytes"));
        }
        let now = crate::core::time::unix_now_ms();
        let turn_id = format!("acp-turn-{}", uuid::Uuid::new_v4());
        let state = Arc::new(Mutex::new(AcpSnapshot::new(turn_id.clone())));
        let context = format!(
            "{}|{}",
            context_key(agent_id, &target, &cwd),
            model.as_deref().unwrap_or("")
        );
        let config = session::SessionConfig { agent_label };

        self.ensure_sweeper();
        let mut table = self
            .inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        prune_idle(&mut table, now);

        let reuse = table
            .get(&key)
            .map(|entry| {
                entry.agent_id == agent_id
                    && entry.context_key == context
                    && !entry.sender.is_closed()
            })
            .unwrap_or(false);
        if reuse {
            if let Some(entry) = table.get(&key) {
                let busy = entry
                    .state
                    .lock()
                    .map(|snapshot| {
                        snapshot.status == "running" || snapshot.status == "awaiting-approval"
                    })
                    .unwrap_or(false);
                if busy {
                    return Err(
                        "ai: the local agent is still running a previous request".to_string()
                    );
                }
                // Reuse the long-lived actor/process: the ACP session keeps its
                // own conversation context across turns.
                if entry
                    .sender
                    .send(session::SessionCommand::Prompt {
                        state: state.clone(),
                        text,
                        mode,
                        cwd,
                        target,
                        text_only,
                        model,
                    })
                    .is_ok()
                {
                    if let Some(entry) = table.get_mut(&key) {
                        entry.turn_id = turn_id.clone();
                        entry.state = state;
                        entry.updated_ms = now;
                    }
                    return Ok(turn_id);
                }
            }
            // The actor died between the check and the send: drop it and ask
            // the caller to retry (a fresh session is created next time).
            table.remove(&key);
            return Err("ai: the local agent session ended; please retry".to_string());
        } else if let Some(entry) = table.get(&key) {
            let busy = !entry.sender.is_closed()
                && entry
                    .state
                    .lock()
                    .map(|snapshot| {
                        snapshot.status == "running" || snapshot.status == "awaiting-approval"
                    })
                    .unwrap_or(false);
            if busy {
                return Err("ai: the local agent is still running a previous request".to_string());
            }
            if let Some(entry) = table.remove(&key) {
                let _ = entry.sender.send(session::SessionCommand::Shutdown);
            }
        }
        while table.len() >= MAX_SESSIONS {
            let Some(oldest) = table
                .iter()
                .min_by_key(|(_, entry)| entry.updated_ms)
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            if let Some(entry) = table.remove(&oldest) {
                let _ = entry.sender.send(session::SessionCommand::Shutdown);
            }
        }

        let (sender, receiver) = mpsc::unbounded_channel();
        let actor_sender = sender.clone();
        tokio::spawn(async move {
            session::run_actor(config, receiver, actor_sender).await;
        });
        sender
            .send(session::SessionCommand::Prompt {
                state: state.clone(),
                text,
                mode,
                cwd,
                target,
                text_only,
                model,
            })
            .map_err(|_| "ai: failed to start the agent".to_string())?;
        table.insert(
            key,
            AcpEntry {
                agent_id: agent_id.to_string(),
                context_key: context,
                sender,
                turn_id: turn_id.clone(),
                state,
                updated_ms: now,
            },
        );
        Ok(turn_id)
    }

    /// Starts the idle-session sweeper once per manager (runs while runtime lives).
    fn ensure_sweeper(&self) {
        if self.sweeper_started.swap(true, Ordering::Relaxed) {
            return;
        }
        let inner = self.inner.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(60)).await;
                let now = crate::core::time::unix_now_ms();
                let mut table = inner.lock().unwrap_or_else(|poison| poison.into_inner());
                prune_idle(&mut table, now);
            }
        });
    }

    /// Reads the current turn snapshot (keeps the session alive).
    pub(crate) fn snapshot(&self, key: &str, turn_id: &str) -> Result<AcpSnapshot, String> {
        let key = validate_key(key)?;
        let mut table = self
            .inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let entry = table
            .get_mut(&key)
            .ok_or_else(|| "ai: the local agent session is no longer running".to_string())?;
        if entry.turn_id != turn_id {
            return Err("ai: this agent turn is no longer active".to_string());
        }
        entry.updated_ms = crate::core::time::unix_now_ms();
        let snapshot = entry
            .state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .clone();
        Ok(snapshot)
    }

    /// Delivers the human decision for one pending permission request.
    pub(crate) fn resolve(
        &self,
        key: &str,
        turn_id: &str,
        challenge_id: &str,
        approve: bool,
    ) -> Result<(), String> {
        let key = validate_key(key)?;
        let mut table = self
            .inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let entry = table
            .get_mut(&key)
            .ok_or_else(|| "ai: the local agent session is no longer running".to_string())?;
        if entry.turn_id != turn_id {
            return Err("ai: this agent turn is no longer active".to_string());
        }
        entry.updated_ms = crate::core::time::unix_now_ms();
        let state = entry.state.clone();
        entry
            .sender
            .send(session::SessionCommand::Resolve {
                challenge_id: challenge_id.to_string(),
                approve,
            })
            .map_err(|_| "ai: the local agent session has ended".to_string())?;
        // Land the decision in the shared snapshot immediately so an immediate
        // poll cannot observe the stale awaiting-approval snapshot again.
        if let Ok(mut snapshot) = state.lock() {
            let pending = snapshot.pending.take();
            if let Some(pending) = pending {
                snapshot.status = "running".to_string();
                if let Some(tool) = snapshot
                    .tools
                    .iter_mut()
                    .find(|tool| tool.id == pending.tool_call_id)
                {
                    tool.status = if approve { "running" } else { "denied" }.to_string();
                }
            }
        }
        Ok(())
    }

    /// Requests cancellation of the active turn (`session/cancel`).
    pub(crate) fn cancel(&self, key: &str) {
        let Ok(key) = validate_key(key) else {
            return;
        };
        let table = self
            .inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if let Some(entry) = table.get(&key) {
            let _ = entry.sender.send(session::SessionCommand::Cancel);
        }
    }

    /// Shuts down and forgets one key's ACP session (new chat / history load).
    pub(crate) fn reset(&self, key: &str) {
        let Ok(key) = validate_key(key) else {
            return;
        };
        let mut table = self
            .inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if let Some(entry) = table.remove(&key) {
            let _ = entry.sender.send(session::SessionCommand::Shutdown);
        }
    }

    #[cfg(test)]
    pub(crate) fn active_count(&self) -> usize {
        self.inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .len()
    }
}

fn validate_key(raw: &str) -> Result<String, String> {
    let key = raw.trim();
    if key.is_empty() || key.len() > 160 || key.chars().any(char::is_control) {
        return Err("ai: invalid session key".to_string());
    }
    Ok(key.to_string())
}

fn prune_idle(table: &mut HashMap<String, AcpEntry>, now_ms: u64) {
    let mut drop_keys = Vec::new();
    for (key, entry) in table.iter() {
        let fresh = now_ms.saturating_sub(entry.updated_ms) < IDLE_TIMEOUT_MS;
        if !fresh || entry.sender.is_closed() {
            drop_keys.push(key.clone());
        }
    }
    for key in drop_keys {
        if let Some(entry) = table.remove(&key) {
            let _ = entry.sender.send(session::SessionCommand::Shutdown);
        }
    }
}
