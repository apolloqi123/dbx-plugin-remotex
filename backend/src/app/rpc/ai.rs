//! AI assistant RPC handlers (`ai/*`).
//!
//! The panel's chat loop lives in the frontend (the host AI channel is plain
//! `generateText`, no tool-calling); this arm is the only place a model
//! proposal becomes a process. Contract:
//!
//! - `ai/agents/detect` — local CLI agents (catalog + custom) with install
//!   commands and ACP handshake status.
//! - `ai/agents/verify` — run a fresh ACP `initialize` handshake for one agent.
//! - `ai/agents/custom/save|delete` — persist user-defined local agents.
//! - `ai/session/open` — resolve the workbench session into an exec target and
//!   report the connection's read-only flag.
//! - `ai/history/list|get|save|delete` — per-server conversation history
//!   (implemented in `rpc/ai/history.rs`).
//! - `ai/context/list|read` — browse/read one workbench file for `@` context.
//! - `ai/skills/list|read` — local `SKILL.md` discovery and body read.
//! - `ai/acp/commands` — slash commands advertised by the local ACP agent.
//! - `ai/tool/exec` — classify the command, gate it through the permission
//!   tier, then either run it, return `approval-required`, or return `denied`.
//! - `ai/tool/resolve` — land a human decision (approve/deny, optional edited
//!   command, optional remember) and run the approved command.
//!
//! Every decision writes one audit entry (`tool: "ai.run_command"`), so the
//! AI plane shows up in the existing audit log next to MCP/terminal actions.
//!
//! Trust boundary: the permission tier is a *user preference* sent by the
//! panel — the backend's own risk classification and approval gate are what
//! authorize a command, and the set of destructive patterns is the static
//! classifier in `mcp::safety` (obfuscated interpreter payloads are not
//! auto-detected and must be treated as ordinary `Unknown` commands).

mod acp;
mod agents;
mod context;
mod history;
mod skills;

use super::*;
use crate::core::time::unix_now_ms;
use crate::features::agent::approvals as agent_approvals;
use crate::features::ai_assistant::exec;
use crate::features::ai_assistant::gate::{self, Verdict};
use crate::features::ai_assistant::pending::PendingTool;
use crate::features::ai_assistant::protocol::{
    PermissionMode, Target, DEFAULT_TIMEOUT_SECS, MAX_COMMAND_BYTES, MAX_TIMEOUT_SECS,
    MIN_TIMEOUT_SECS,
};
use crate::features::mcp::safety::{self, CommandRisk};
use crate::features::security::audit::{
    self, ApprovalTrail, AuditEntry, EntryOutcome, ExecMode, GateOutcome,
};

/// Cap of the cwd string the model may pass.
const MAX_CWD_BYTES: usize = 4 * 1024;

impl Plugin {
    pub(super) fn handle_ai(
        &self,
        method: &str,
        params: Value,
        _emitter: &PluginEmitter,
    ) -> Result<Value, String> {
        if method.starts_with("ai/history/") {
            return self.ai_history_rpc(method, params);
        }
        if method.starts_with("ai/acp/") {
            return self.ai_acp_rpc(method, params);
        }
        if method.starts_with("ai/agents/") {
            return self.ai_agents_rpc(method, params);
        }
        if method.starts_with("ai/context/") {
            return self.ai_context_rpc(method, params);
        }
        if method.starts_with("ai/skills/") {
            return self.ai_skills_rpc(method, params);
        }
        match method {
            "ai/session/open" => self.runtime.block_on(self.ai_session_open(params)),
            "ai/tool/exec" => self.runtime.block_on(self.ai_tool_exec(params)),
            "ai/tool/resolve" => self.runtime.block_on(self.ai_tool_resolve(params)),
            _ => Err(format!("Method not found: {method}")),
        }
    }

    /// `ai/session/open`: target resolution + read-only probe. The frontend
    /// uses it to label the panel ("commands run on <host>"); enforcement
    /// happens again on every exec, so this is never a trust boundary.
    async fn ai_session_open(&self, params: Value) -> Result<Value, String> {
        let session_id = required_string(&params, "sessionId")?;
        let kind = required_string(&params, "target")?;
        let target = self.ai_target(session_id, kind).await?;
        Ok(json!({
            "target": if target.local { "local" } else { "ssh" },
            "sessionId": target.session_id,
            "connectionId": target.connection_id,
            "readOnly": target.read_only,
        }))
    }

    async fn ai_target(&self, session_id: &str, kind: &str) -> Result<Target, String> {
        match kind {
            "local" => Ok(Target {
                local: true,
                session_id: session_id.to_string(),
                connection_id: String::new(),
                read_only: false,
            }),
            "ssh" => {
                let connection_id = self.ssh.session_connection_id(session_id).await;
                if connection_id.is_empty() {
                    return Err("ai: the workbench session is no longer connected".to_string());
                }
                let read_only = self.ssh.completion_session_read_only(session_id).await?;
                Ok(Target {
                    local: false,
                    session_id: session_id.to_string(),
                    connection_id,
                    read_only,
                })
            }
            other => Err(format!("ai: unknown target '{other}'")),
        }
    }

    async fn ai_tool_exec(&self, params: Value) -> Result<Value, String> {
        let session_id = required_string(&params, "sessionId")?.to_string();
        let kind = required_string(&params, "target")?.to_string();
        let mode = PermissionMode::parse(required_string(&params, "mode")?)
            .ok_or_else(|| "ai: unknown permission mode".to_string())?;
        let tool = required_string(&params, "tool")?;
        if tool != "run_command" {
            return Err(format!("ai: unsupported tool '{tool}'"));
        }
        let command = parse_command(&params)?;
        let cwd = parse_cwd(&params)?;
        let timeout_secs = parse_timeout(&params);
        let target = self.ai_target(&session_id, &kind).await?;

        let risk = safety::assess_command(&command);
        let sensitive = matches!(risk, CommandRisk::ReadOnly) && touches_sensitive(&command);
        let remembered = !target.connection_id.is_empty()
            && agent_approvals::matches(
                &agent_approvals::load_store(&plugin_data_dir()),
                &target.connection_id,
                &command,
            );

        match gate::decide(mode, &risk, target.read_only, remembered, sensitive) {
            Verdict::Allow => {
                let approval = if remembered {
                    ApprovalTrail::Remembered
                } else {
                    ApprovalTrail::None
                };
                self.ai_execute(
                    &target,
                    &command,
                    cwd.as_deref(),
                    timeout_secs,
                    approval,
                    GateOutcome::Pass,
                    &risk,
                )
                .await
            }
            Verdict::Approve {
                rememberable,
                reason,
            } => {
                let challenge_id = format!("ai-approval-{}", uuid::Uuid::new_v4());
                // Only non-destructive approvals on a named SSH connection can
                // be remembered: local targets have no store key.
                let can_remember =
                    rememberable && !target.local && !target.connection_id.is_empty();
                self.ai.pending.insert(PendingTool {
                    challenge_id: challenge_id.clone(),
                    session_id: session_id.clone(),
                    target: target.clone(),
                    command: command.clone(),
                    cwd: cwd.clone(),
                    timeout_secs,
                    persist_remember: can_remember,
                    created_ms: unix_now_ms(),
                })?;
                self.ai_audit(
                    &target,
                    &command,
                    GateOutcome::Pass,
                    ApprovalTrail::Prompt,
                    EntryOutcome::Ok,
                    None,
                    0,
                    None,
                    None,
                );
                Ok(json!({
                    "status": "approval-required",
                    "challengeId": challenge_id,
                    "sessionId": session_id,
                    "command": command,
                    "risk": risk_name(&risk),
                    "mode": mode.name(),
                    "reason": reason,
                    "rememberable": can_remember,
                }))
            }
            Verdict::Deny { code, reason } => {
                self.ai_audit(
                    &target,
                    &command,
                    denial_gate(code),
                    ApprovalTrail::Denied,
                    EntryOutcome::Error,
                    None,
                    0,
                    None,
                    Some(&reason),
                );
                Ok(json!({
                    "status": "denied",
                    "code": code,
                    "reason": reason,
                    "risk": risk_name(&risk),
                }))
            }
        }
    }

    async fn ai_tool_resolve(&self, params: Value) -> Result<Value, String> {
        let challenge_id = required_string(&params, "challengeId")?;
        let session_id = required_string(&params, "sessionId")?;
        let decision = required_string(&params, "decision")?;
        let Some(pending) = self.ai.pending.take(challenge_id, session_id) else {
            return Err(
                "ai: this approval expired or belongs to another session; ask again".to_string(),
            );
        };
        let edited = params
            .get("command")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string);
        if decision == "deny" {
            let command = edited.unwrap_or_else(|| pending.command.clone());
            self.ai_audit(
                &pending.target,
                &command,
                GateOutcome::Pass,
                ApprovalTrail::Denied,
                EntryOutcome::Error,
                None,
                0,
                None,
                Some("denied by the user"),
            );
            return Ok(
                json!({ "status": "denied", "code": "denied-by-user", "reason": "denied by the user" }),
            );
        }
        if decision != "approve" {
            // Unknown verdicts must not run anything; the prompt is already
            // consumed (single use) and the model is told to retry.
            return Err("ai: decision must be 'approve' or 'deny'".to_string());
        }

        let command = match edited {
            Some(command) => {
                let owned = json!({ "command": command });
                parse_command(&owned)?
            }
            None => pending.command.clone(),
        };
        let risk = safety::assess_command(&command);
        if pending.target.read_only && !matches!(risk, CommandRisk::ReadOnly) {
            let reason =
                "the connection is read-only; only inspection commands may run".to_string();
            self.ai_audit(
                &pending.target,
                &command,
                GateOutcome::ReadOnlyServer,
                ApprovalTrail::Denied,
                EntryOutcome::Error,
                None,
                0,
                None,
                Some(&reason),
            );
            return Ok(json!({ "status": "denied", "code": "read-only-mode", "reason": reason }));
        }

        let mut approval = ApprovalTrail::Approved;
        if params
            .get("remember")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            && pending.persist_remember
            && !pending.target.connection_id.is_empty()
            && remember_is_safe(&command)
        {
            let data_dir = plugin_data_dir();
            let mut store = agent_approvals::load_store(&data_dir);
            match agent_approvals::remember(&mut store, &pending.target.connection_id, &command) {
                Ok(_) => match agent_approvals::save_store(&data_dir, &store) {
                    Ok(()) => approval = ApprovalTrail::Remembered,
                    Err(error) => eprintln!("[ai] failed to persist remembered approval: {error}"),
                },
                Err(error) => eprintln!("[ai] approval not remembered: {error}"),
            }
        }
        self.ai_execute(
            &pending.target,
            &command,
            pending.cwd.as_deref(),
            pending.timeout_secs,
            approval,
            GateOutcome::Pass,
            &risk,
        )
        .await
    }

    /// Runs one approved command and records the result. Sudo commands are
    /// routed through Quick Sudo (`exec(sudo = true)`) so the sidecar injects
    /// the stored password instead of leaving a remote password prompt open
    /// until the timeout; the connection's sudo allowlist gates the text
    /// first and a refusal becomes a `denied` result the model can read.
    #[allow(clippy::too_many_arguments)]
    async fn ai_execute(
        &self,
        target: &Target,
        command: &str,
        cwd: Option<&str>,
        timeout_secs: u64,
        approval: ApprovalTrail,
        gate_outcome: GateOutcome,
        risk: &CommandRisk,
    ) -> Result<Value, String> {
        let sudo = !target.local && safety::runs_under_sudo(command);
        let staged = if target.local {
            command.to_string()
        } else {
            match self
                .ssh
                .ensure_sudo_allowed(&target.session_id, command)
                .await
            {
                Ok(rebuilt) => rebuilt,
                Err(reason) => {
                    self.ai_audit(
                        target,
                        command,
                        GateOutcome::SudoAllowlistDenied,
                        approval,
                        EntryOutcome::Error,
                        None,
                        0,
                        None,
                        Some(&reason),
                    );
                    return Ok(json!({
                        "status": "denied",
                        "code": "sudo-allowlist",
                        "reason": reason,
                        "risk": risk_name(risk),
                    }));
                }
            }
        };
        match exec::run(self.ssh.as_ref(), target, &staged, cwd, timeout_secs, sudo).await {
            Ok(outcome) => {
                self.ai_audit(
                    target,
                    command,
                    gate_outcome,
                    approval,
                    EntryOutcome::Ok,
                    outcome.exit_code.map(i64::from),
                    outcome.duration_ms,
                    Some(&outcome.stdout),
                    None,
                );
                Ok(outcome.to_json())
            }
            Err(error) => {
                self.ai_audit(
                    target,
                    command,
                    gate_outcome,
                    approval,
                    EntryOutcome::Error,
                    None,
                    0,
                    None,
                    Some(&error),
                );
                Err(error)
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn ai_audit(
        &self,
        target: &Target,
        command: &str,
        gate: GateOutcome,
        approval: ApprovalTrail,
        outcome: EntryOutcome,
        exit_code: Option<i64>,
        duration_ms: u64,
        output: Option<&str>,
        error: Option<&str>,
    ) {
        let entry = AuditEntry {
            ts_ms: unix_now_ms(),
            tool: "ai.run_command".to_string(),
            connection_id: target.connection_id.clone(),
            gate,
            approval,
            outcome,
            exit_code,
            duration_ms,
            mode: ExecMode::Ai,
            command: Some(command.to_string()),
            output: output.map(str::to_string),
            error: error.map(str::to_string),
        };
        if let Err(error) = audit::append(&plugin_data_dir(), &entry) {
            eprintln!("[ai] failed to append audit entry: {error}");
        }
    }
}

/// Model-authored command: trimmed, non-empty, NUL-free, bounded.
fn parse_command(params: &Value) -> Result<String, String> {
    let command = required_string(params, "command")?.trim().to_string();
    if command.is_empty() {
        return Err("ai: command is empty".to_string());
    }
    if command.len() > MAX_COMMAND_BYTES {
        return Err(format!("ai: command exceeds {MAX_COMMAND_BYTES} bytes"));
    }
    if command.contains('\0') {
        return Err("ai: command contains a NUL byte".to_string());
    }
    Ok(command)
}

fn parse_cwd(params: &Value) -> Result<Option<String>, String> {
    let Some(cwd) = params
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
    else {
        return Ok(None);
    };
    if cwd.len() > MAX_CWD_BYTES || cwd.contains('\0') {
        return Err("ai: invalid cwd".to_string());
    }
    Ok(Some(cwd.to_string()))
}

fn parse_timeout(params: &Value) -> u64 {
    params
        .get("timeoutSecs")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_TIMEOUT_SECS)
        .clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS)
}

/// Remembered approvals match with the `sudo_allowlist` semantics, where a
/// bare `*` token is a wildcard. An AI-approved command containing one must
/// not be persisted, or it would bless unrelated future commands.
fn remember_is_safe(command: &str) -> bool {
    !command
        .split_whitespace()
        .any(|token| token.trim_matches(|character: char| "\"'`;,".contains(character)) == "*")
}

/// True when any whitespace/punctuation-separated token looks like a
/// credential path (`~/.ssh/id_rsa`, `/etc/shadow`, `*.pem`, …). Coarse by
/// design: it only *restricts* read-only inspection, never grants anything.
fn touches_sensitive(command: &str) -> bool {
    command
        .split(|character: char| {
            character.is_whitespace()
                || matches!(
                    character,
                    ';' | '|' | '&' | '(' | ')' | '<' | '>' | '"' | '\'' | '`' | '=' | ','
                )
        })
        .filter(|token| !token.is_empty())
        .any(safety::is_sensitive_path)
}

fn risk_name(risk: &CommandRisk) -> &'static str {
    match risk {
        CommandRisk::ReadOnly => "readonly",
        CommandRisk::Unknown => "unknown",
        CommandRisk::Destructive(_) => "destructive",
    }
}

fn denial_gate(code: &str) -> GateOutcome {
    match code {
        "read-only-sensitive-path" => GateOutcome::SensitivePath,
        "read-only-mode" => GateOutcome::WriteDenied,
        _ => GateOutcome::WriteDenied,
    }
}

#[cfg(test)]
mod tests;
