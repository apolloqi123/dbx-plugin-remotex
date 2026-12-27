//! ACP session actor: owns one local agent session, drives prompt turns,
//! translates `session/update` notifications into the shared snapshot, and
//! answers/reports `session/request_permission` per the permission tier.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::mpsc;

use super::super::protocol::PermissionMode;
pub(super) use super::live::choose_option;
use super::live::{respond_permission, send_prompt, set_error, spawn_reader, LiveSession};
pub(super) use super::update::{apply_update, upsert_tool};
use super::{AcpPendingApproval, AcpSnapshot};
use crate::features::mcp::safety::{self, CommandRisk};

/// 无进展（stall）超时阈值：与前端 `ACP_STALL_TIMEOUT_MS` 对齐（15 分钟）。
///
/// 这不是整轮总时长上限：只要期间有 agent 输出（`session/update` 流式文本、
/// 工具状态变化、权限请求等）或用户决策，看门狗就重新计时；只有连续这么久
/// 完全没有任何消息/进展才判定超时并结束本轮。已存在的旧常量为 300s 且一
/// 到点就砍掉整轮，经过慢路由时正常长回复会被误判超时。
pub(super) const ACP_STALL_TIMEOUT: Duration = Duration::from_secs(15 * 60);

/// 单轮的无进展看门狗（可单测）。
pub(super) struct StallTimer {
    stall: Duration,
    deadline: tokio::time::Instant,
}

impl StallTimer {
    pub(super) fn new(stall: Duration) -> Self {
        Self {
            stall,
            deadline: tokio::time::Instant::now() + stall,
        }
    }

    /// 任意 agent 消息（或用户决策/取消）都算进展：把截止时间往后推。
    pub(super) fn touch(&mut self) {
        self.deadline = tokio::time::Instant::now() + self.stall;
    }

    pub(super) fn deadline(&self) -> tokio::time::Instant {
        self.deadline
    }

    /// 超时错误必须明确说明“超时”，并带上无进展秒数，便于前端直接展示。
    pub(super) fn stall_error(&self) -> String {
        format!(
            "ai: the local agent timed out (no response or progress for {}s)",
            self.stall.as_secs()
        )
    }
}

pub(super) use super::live::{SessionCommand, SessionConfig};

struct InternalPending {
    challenge_id: String,
    request_id: Value,
    options: Vec<Value>,
    tool_call_id: String,
}

struct ActiveTurn {
    prompt_id: u64,
    state: Arc<Mutex<AcpSnapshot>>,
    mode: PermissionMode,
    pending: Option<InternalPending>,
    /// Text-only planner mode (local agent as model): auto-deny any tool
    /// permission request; real commands run via the host tool gate.
    text_only: bool,
}

struct ModeWait {
    request_id: u64,
    state: Arc<Mutex<AcpSnapshot>>,
    text: String,
    mode: PermissionMode,
    target_mode: String,
}

/// Actor entry point. Owns the agent child process until shutdown/drop.
pub(super) async fn run_actor(
    config: SessionConfig,
    mut rx: mpsc::UnboundedReceiver<SessionCommand>,
    sender: mpsc::UnboundedSender<SessionCommand>,
) {
    let mut live: Option<LiveSession> = None;
    let mut reader: Option<tokio::task::JoinHandle<()>> = None;
    let mut active: Option<ActiveTurn> = None;
    let mut mode_wait: Option<ModeWait> = None;
    let mut stall = StallTimer::new(ACP_STALL_TIMEOUT);
    loop {
        let turn_active = active.is_some() || mode_wait.is_some();
        let command = tokio::select! {
            command = rx.recv() => {
                let Some(command) = command else { break; };
                // Any command/message is activity: reset the inactivity timer.
                stall.touch();
                command
            }
            _ = tokio::time::sleep_until(stall.deadline()), if turn_active => {
                let message = stall.stall_error();
                if let Some(turn) = active.take() {
                    set_error(&turn.state, message.clone());
                }
                if let Some(wait) = mode_wait.take() {
                    set_error(&wait.state, message);
                }
                teardown(&mut live, &mut reader).await;
                stall.touch();
                continue;
            }
        };
        match command {
            SessionCommand::Shutdown => break,
            SessionCommand::AgentEof => {
                teardown(&mut live, &mut reader).await;
                if let Some(turn) = active.take() {
                    set_error(
                        &turn.state,
                        "the agent process exited unexpectedly".to_string(),
                    );
                }
                if let Some(wait) = mode_wait.take() {
                    set_error(
                        &wait.state,
                        "the agent process exited unexpectedly".to_string(),
                    );
                }
            }
            SessionCommand::AgentMessage(value) => {
                handle_message(value, &mut active, &mut live, &mut reader, &mut mode_wait).await;
            }
            SessionCommand::Prompt {
                state,
                text,
                mode,
                cwd,
                target,
                text_only,
                model,
            } => {
                if active.is_some() || mode_wait.is_some() {
                    set_error(
                        &state,
                        "ai: the agent is still running a previous request".to_string(),
                    );
                    continue;
                }
                if live.is_none() {
                    let start_mode = if text_only {
                        PermissionMode::Restricted
                    } else {
                        mode
                    };
                    match LiveSession::start(&config, &target, &cwd, start_mode, model).await {
                        Ok((session, lines)) => {
                            reader = Some(spawn_reader(lines, sender.clone()));
                            live = Some(session);
                        }
                        Err(error) => {
                            set_error(&state, error);
                            continue;
                        }
                    }
                }
                let Some(session) = live.as_mut() else {
                    continue;
                };
                if !text_only && mode == PermissionMode::ReadOnly && !session.supports_plan {
                    set_error(
                        &state,
                        "ai: this agent does not support a read-only mode".to_string(),
                    );
                    continue;
                }
                if !text_only {
                    if let Some(target_mode) = session.desired_mode(mode) {
                        if session.current_mode.as_deref() != Some(target_mode.as_str()) {
                            let request_id = session.next_id;
                            session.next_id += 1;
                            let request = json!({
                                "jsonrpc": "2.0",
                                "id": request_id,
                                "method": "session/set_config_option",
                                "params": { "sessionId": session.session_id, "configId": "mode", "value": target_mode }
                            });
                            if let Err(error) = session.send_json(&request).await {
                                set_error(&state, error);
                                teardown(&mut live, &mut reader).await;
                                continue;
                            }
                            if let Ok(mut snapshot) = state.lock() {
                                snapshot.status = "running".to_string();
                            }
                            mode_wait = Some(ModeWait {
                                request_id,
                                state,
                                text,
                                mode,
                                target_mode,
                            });
                            continue;
                        }
                    }
                }
                match send_prompt(session, state.clone(), text, mode).await {
                    Ok(prompt_id) => {
                        active = Some(ActiveTurn {
                            prompt_id,
                            state,
                            mode,
                            pending: None,
                            text_only,
                        });
                    }
                    Err(error) => {
                        set_error(&state, error);
                        teardown(&mut live, &mut reader).await;
                    }
                }
            }
            SessionCommand::Resolve {
                challenge_id,
                approve,
            } => {
                resolve_pending(&challenge_id, approve, &mut active, &mut live).await;
            }
            SessionCommand::Cancel => {
                if let Some(session) = live.as_mut() {
                    let notification = json!({
                        "jsonrpc": "2.0",
                        "method": "session/cancel",
                        "params": { "sessionId": session.session_id }
                    });
                    let _ = session.send_json(&notification).await;
                }
                if let Some(turn) = active.take() {
                    if let Ok(mut snapshot) = turn.state.lock() {
                        snapshot.pending = None;
                        snapshot.status = "done".to_string();
                        snapshot.stop_reason = Some("cancelled".to_string());
                    }
                }
                if let Some(wait) = mode_wait.take() {
                    set_error(&wait.state, "ai: cancelled".to_string());
                }
                // Close the transport so a stuck agent cannot block the next prompt.
                teardown(&mut live, &mut reader).await;
            }
        }
    }
    teardown(&mut live, &mut reader).await;
}

/// Aborts the reader task first (dropping the read half closes SSH channels),
/// then shuts the session down (kills/reaps local children, sends EOF).
async fn teardown(
    live: &mut Option<LiveSession>,
    reader: &mut Option<tokio::task::JoinHandle<()>>,
) {
    if let Some(handle) = reader.take() {
        handle.abort();
        let _ = handle.await;
    }
    if let Some(mut session) = live.take() {
        session.shutdown().await;
    }
}

async fn handle_message(
    value: Value,
    active: &mut Option<ActiveTurn>,
    live: &mut Option<LiveSession>,
    reader: &mut Option<tokio::task::JoinHandle<()>>,
    mode_wait: &mut Option<ModeWait>,
) {
    if let Some(wait) = mode_wait.as_ref() {
        if value.get("id") == Some(&json!(wait.request_id)) {
            let wait = mode_wait.take().expect("checked above");
            let failed = value.get("error").is_some();
            if let Some(error) = value.get("error") {
                if wait.mode == PermissionMode::ReadOnly {
                    set_error(
                        &wait.state,
                        format!("ai: could not switch the local agent to read-only mode: {error}"),
                    );
                    return;
                }
            }
            let Some(session) = live.as_mut() else {
                set_error(&wait.state, "ai: the agent session ended".to_string());
                return;
            };
            if !failed {
                session.current_mode = Some(wait.target_mode.clone());
            }
            match send_prompt(session, wait.state.clone(), wait.text, wait.mode).await {
                Ok(prompt_id) => {
                    *active = Some(ActiveTurn {
                        prompt_id,
                        state: wait.state,
                        mode: wait.mode,
                        pending: None,
                        text_only: false,
                    });
                }
                Err(error) => {
                    set_error(&wait.state, error);
                    teardown(live, reader).await;
                }
            }
            return;
        }
    }

    if value.get("method").is_some() {
        if value.get("id").is_some() {
            if let Some(session) = live.as_mut() {
                handle_server_request(&value, active, session).await;
            }
            return;
        }
        let Some(method) = value.get("method").and_then(Value::as_str) else {
            return;
        };
        if method == "session/update" {
            let update = value
                .get("params")
                .and_then(|params| params.get("update"))
                .cloned();
            if let (Some(update), Some(state)) =
                (update, active.as_ref().map(|turn| turn.state.clone()))
            {
                if let Ok(mut snapshot) = state.lock() {
                    apply_update(&mut snapshot, &update);
                }
            }
        }
        return;
    }

    let Some(id) = value.get("id").and_then(Value::as_u64) else {
        return;
    };
    let Some(state) = active
        .as_ref()
        .filter(|turn| turn.prompt_id == id)
        .map(|turn| turn.state.clone())
    else {
        return;
    };
    if let Ok(mut snapshot) = state.lock() {
        snapshot.pending = None;
        if let Some(error) = value.get("error") {
            snapshot.status = "error".to_string();
            snapshot.error = Some(error.to_string());
        } else {
            let stop_reason = value
                .get("result")
                .and_then(|result| result.get("stopReason"))
                .and_then(Value::as_str)
                .unwrap_or("end_turn")
                .to_string();
            snapshot.stop_reason = Some(stop_reason);
            snapshot.status = "done".to_string();
        }
    }
    *active = None;
}

async fn handle_server_request(
    value: &Value,
    active: &mut Option<ActiveTurn>,
    session: &mut LiveSession,
) {
    let request_id = value.get("id").cloned().unwrap_or(Value::Null);
    let method = value.get("method").and_then(Value::as_str).unwrap_or("");
    if method != "session/request_permission" {
        let response = json!({
            "jsonrpc": "2.0",
            "id": request_id,
            "error": { "code": -32601, "message": format!("client method not supported: {method}") }
        });
        let _ = session.send_json(&response).await;
        return;
    }
    if active.as_ref().map(|turn| turn.text_only).unwrap_or(false) {
        let options = value
            .get("params")
            .and_then(|params| params.get("options"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        respond_permission(session, request_id, &options, false).await;
        return;
    }
    let params = value.get("params").cloned().unwrap_or(Value::Null);
    let tool_call = params.get("toolCall").cloned().unwrap_or(Value::Null);
    let tool_call_id = tool_call
        .get("toolCallId")
        .and_then(Value::as_str)
        .unwrap_or("tool")
        .to_string();
    let title = tool_call
        .get("title")
        .and_then(Value::as_str)
        .or_else(|| tool_call.get("name").and_then(Value::as_str))
        .unwrap_or("tool")
        .to_string();
    let raw_input = tool_call.get("rawInput");
    let command = ["command", "cmd", "commandLine", "script"]
        .iter()
        .find_map(|key| {
            raw_input
                .and_then(|input| input.get(*key))
                .and_then(Value::as_str)
        })
        .unwrap_or("")
        .to_string();
    let options = params
        .get("options")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let risk = if command.trim().is_empty() {
        CommandRisk::Unknown
    } else {
        safety::assess_command(&command)
    };
    let destructive = matches!(risk, CommandRisk::Destructive(_));

    if let Some(state) = active.as_ref().map(|turn| turn.state.clone()) {
        if let Ok(mut snapshot) = state.lock() {
            upsert_tool(
                &mut snapshot.tools,
                &tool_call_id,
                &title,
                &command,
                "running",
                None,
                "",
                "",
            );
        }
    }

    let mode = active
        .as_ref()
        .map(|turn| turn.mode)
        .unwrap_or(PermissionMode::Restricted);
    if mode == PermissionMode::ReadOnly {
        respond_permission(session, request_id, &options, false).await;
        if let Some(state) = active.as_ref().map(|turn| turn.state.clone()) {
            if let Ok(mut snapshot) = state.lock() {
                if let Some(tool) = snapshot
                    .tools
                    .iter_mut()
                    .find(|tool| tool.id == tool_call_id)
                {
                    tool.status = "denied".to_string();
                }
            }
        }
        return;
    }
    if mode == PermissionMode::Full && !destructive {
        respond_permission(session, request_id, &options, true).await;
        return;
    }

    let challenge_id = format!("acp-{}", uuid::Uuid::new_v4());
    let risk_name = match risk {
        CommandRisk::ReadOnly => "readonly",
        CommandRisk::Unknown => "unknown",
        CommandRisk::Destructive(_) => "destructive",
    };
    let reason = match &risk {
        CommandRisk::Destructive(reason) => (*reason).to_string(),
        _ => "This tool call needs your approval.".to_string(),
    };
    if let Some(turn) = active.as_mut() {
        turn.pending = Some(InternalPending {
            challenge_id: challenge_id.clone(),
            request_id,
            options,
            tool_call_id: tool_call_id.clone(),
        });
        if let Ok(mut snapshot) = turn.state.lock() {
            snapshot.status = "awaiting-approval".to_string();
            snapshot.pending = Some(AcpPendingApproval {
                challenge_id,
                tool_call_id: tool_call_id.clone(),
                command: command.clone(),
                title: title.clone(),
                risk: risk_name.to_string(),
                reason,
                rememberable: false,
            });
            if let Some(tool) = snapshot
                .tools
                .iter_mut()
                .find(|tool| tool.id == tool_call_id)
            {
                tool.status = "awaiting-approval".to_string();
            }
        }
    } else {
        respond_permission(session, request_id, &options, false).await;
    }
}

async fn resolve_pending(
    challenge_id: &str,
    approve: bool,
    active: &mut Option<ActiveTurn>,
    live: &mut Option<LiveSession>,
) {
    let Some(pending) = active
        .as_ref()
        .and_then(|turn| turn.pending.as_ref())
        .filter(|pending| pending.challenge_id == challenge_id)
        .map(|pending| {
            (
                pending.request_id.clone(),
                pending.tool_call_id.clone(),
                pending.options.clone(),
            )
        })
    else {
        return;
    };
    let (request_id, tool_call_id, options) = pending;
    let Some(session) = live.as_mut() else {
        return;
    };
    let response = match choose_option(&options, approve) {
        Some(option_id) => json!({
            "jsonrpc": "2.0",
            "id": request_id,
            "result": { "outcome": { "outcome": "selected", "optionId": option_id } }
        }),
        None => json!({
            "jsonrpc": "2.0",
            "id": request_id,
            "result": { "outcome": { "outcome": "cancelled" } }
        }),
    };
    let _ = session.send_json(&response).await;
    if let Some(turn) = active.as_mut() {
        turn.pending = None;
        if let Ok(mut snapshot) = turn.state.lock() {
            snapshot.pending = None;
            snapshot.status = "running".to_string();
            if let Some(tool) = snapshot
                .tools
                .iter_mut()
                .find(|tool| tool.id == tool_call_id)
            {
                tool.status = if approve { "running" } else { "denied" }.to_string();
            }
        }
    }
}
