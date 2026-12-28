//! ACP server process handle + request/response helpers (spawn, handshake,
//! session/new, reader task, permission option selection).

use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, Command};
use tokio::sync::mpsc;

use super::super::protocol::PermissionMode;
use super::{AcpModelOption, AcpSnapshot, AcpTarget};

/// Local agent cold start (spawning a Node-based agent, initializing its
/// config) can be slow on busy hosts; 12s cut off legitimate starts.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(30);

pub(super) struct SessionConfig {
    pub(super) agent_label: String,
}

type BoxRead = Box<dyn AsyncRead + Unpin + Send>;
type BoxWrite = Box<dyn AsyncWrite + Unpin + Send>;
pub(super) type AgentLines = Lines<BufReader<BoxRead>>;

pub(super) enum SessionCommand {
    Prompt {
        state: Arc<Mutex<AcpSnapshot>>,
        text: String,
        mode: PermissionMode,
        cwd: String,
        target: AcpTarget,
        text_only: bool,
        model: Option<String>,
    },
    Resolve {
        challenge_id: String,
        approve: bool,
    },
    Cancel,
    Shutdown,
    AgentMessage(Value),
    AgentEof,
}

pub(super) struct LiveSession {
    child: Option<Child>,
    /// Process group id on Unix so shutdown also kills helper subprocesses
    /// (e.g. OpenCode's `serve --stdio` child), not just the launcher.
    pgid: Option<i32>,
    stdin: BoxWrite,
    pub(super) session_id: String,
    pub(super) next_id: u64,
    pub(super) supports_plan: bool,
    supports_build: bool,
    pub(super) current_mode: Option<String>,
    pub(super) current_model: Option<String>,
    pub(super) model_options: Vec<AcpModelOption>,
    /// Notifications received while waiting for handshake responses (for
    /// example `available_commands_update`) so probes can still read them.
    pub(super) pending_notifications: Vec<Value>,
}

impl LiveSession {
    /// Spawns the ACP agent, runs `initialize` + `session/new`, and applies the
    /// initial read-only mode (`plan`) when the agent advertises one.
    pub(super) async fn start(
        config: &SessionConfig,
        target: &AcpTarget,
        cwd: &str,
        mode: PermissionMode,
        model: Option<String>,
    ) -> Result<(Self, AgentLines), String> {
        let AcpTarget::Local { program, args, env } = target;
        let mut command = Command::new(program);
        // Inherited OPENCODE_CONFIG* env vars would re-introduce global plugins,
        // MCP servers or custom agents, bypassing the isolated XDG config.
        for (key, _) in std::env::vars_os() {
            if is_config_env_key(&key) {
                command.env_remove(key);
            }
        }
        command
            .args(args)
            .envs(
                env.iter()
                    .map(|(key, value)| (key.as_str(), value.as_str())),
            )
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.as_std_mut().process_group(0);
        }
        let mut child = command
            .spawn()
            .map_err(|error| format!("failed to start {}: {error}", config.agent_label))?;
        #[cfg(unix)]
        let pgid = child.id().map(|id| id as i32);
        #[cfg(not(unix))]
        let pgid: Option<i32> = None;
        let Some(stdin) = child.stdin.take() else {
            return Err("ai: no stdin pipe for the agent".to_string());
        };
        let Some(stdout) = child.stdout.take() else {
            return Err("ai: no stdout pipe for the agent".to_string());
        };
        let (child, stdin, stdout): (Option<Child>, BoxWrite, BoxRead) =
            (Some(child), Box::new(stdin), Box::new(stdout));
        let mut session = Self {
            child,
            pgid,
            stdin,
            session_id: String::new(),
            next_id: 1,
            supports_plan: false,
            supports_build: false,
            current_mode: None,
            current_model: None,
            model_options: Vec::new(),
            pending_notifications: Vec::new(),
        };
        let mut lines = BufReader::new(stdout).lines();

        let init = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": 1,
                "clientCapabilities": {
                    "fs": { "readTextFile": false, "writeTextFile": false },
                    "terminal": false
                }
            }
        });
        session.send_json(&init).await?;
        read_response(&mut lines, 1, &mut session.pending_notifications).await?;

        let new_session = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "session/new",
            "params": { "cwd": cwd, "mcpServers": [] }
        });
        session.send_json(&new_session).await?;
        let result = read_response(&mut lines, 2, &mut session.pending_notifications).await?;
        let session_id = result
            .get("sessionId")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| "ai: the local agent did not return a session id".to_string())?
            .to_string();
        session.session_id = session_id.clone();
        session.next_id = 3;
        parse_mode_options(&result, &mut session);
        if let Some(desired_model) = model.as_deref() {
            if session.current_model.as_deref() != Some(desired_model) {
                if !session.model_options.is_empty()
                    && !session
                        .model_options
                        .iter()
                        .any(|option| option.id == desired_model)
                {
                    return Err(
                        "ai: the selected model is not offered by this local agent".to_string()
                    );
                }
                let request_id = session.next_id;
                session.next_id += 1;
                let request = json!({
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "method": "session/set_config_option",
                    "params": { "sessionId": session_id, "configId": "model", "value": desired_model }
                });
                session.send_json(&request).await?;
                match read_response(&mut lines, request_id, &mut session.pending_notifications)
                    .await
                {
                    Ok(_) => session.current_model = Some(desired_model.to_string()),
                    Err(error) => {
                        return Err(format!(
                            "ai: could not select the local agent model: {error}"
                        ));
                    }
                }
            }
        }
        if mode == PermissionMode::ReadOnly && !session.supports_plan {
            return Err("ai: this local agent does not support a read-only mode".to_string());
        }
        let desired = session.desired_mode(mode);
        if let Some(value) = desired {
            if session.current_mode.as_deref() != Some(value.as_str()) {
                let request_id = session.next_id;
                session.next_id += 1;
                let request = json!({
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "method": "session/set_config_option",
                    "params": { "sessionId": session_id, "configId": "mode", "value": value }
                });
                session.send_json(&request).await?;
                match read_response(&mut lines, request_id, &mut session.pending_notifications)
                    .await
                {
                    Ok(_) => session.current_mode = Some(value),
                    Err(error) if mode == PermissionMode::ReadOnly => {
                        return Err(format!(
                            "ai: could not switch the local agent to read-only mode: {error}"
                        ));
                    }
                    Err(_) => {}
                }
            }
        }
        Ok((session, lines))
    }

    pub(super) fn desired_mode(&self, mode: PermissionMode) -> Option<String> {
        match mode {
            PermissionMode::ReadOnly => self.supports_plan.then(|| "plan".to_string()),
            _ => self.supports_build.then(|| "build".to_string()),
        }
    }

    /// Explicitly closes the transport: sends EOF/close on SSH channels, kills
    /// the local child process, and reaps the child when present.
    pub(super) async fn shutdown(&mut self) {
        let _ = self.stdin.shutdown().await;
        if let Some(mut child) = self.child.take() {
            kill_process_group(self.pgid.take());
            let _ = child.start_kill();
            let _ = child.wait().await;
        }
    }

    pub(super) async fn send_json(&mut self, value: &Value) -> Result<(), String> {
        let line = format!("{value}\n");
        self.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|error| format!("ai: agent write failed: {error}"))?;
        self.stdin
            .flush()
            .await
            .map_err(|error| format!("ai: agent flush failed: {error}"))
    }
}

fn is_config_env_key(key: &std::ffi::OsStr) -> bool {
    let key = key.to_string_lossy();
    key.starts_with("OPENCODE_CONFIG") || key == "OPENCODE_CLI_CONFIG_CONTENT"
}

fn kill_process_group(pgid: Option<i32>) {
    #[cfg(unix)]
    if let Some(pgid) = pgid {
        // Negative pid signals the whole process group; ignore ESRCH.
        unsafe {
            libc::kill(-pgid, libc::SIGKILL);
        }
    }
    #[cfg(not(unix))]
    let _ = pgid;
}

impl Drop for LiveSession {
    fn drop(&mut self) {
        kill_process_group(self.pgid.take());
    }
}

pub(super) fn parse_mode_options(result: &Value, session: &mut LiveSession) {
    let Some(options) = result.get("configOptions").and_then(Value::as_array) else {
        return;
    };
    for option in options {
        let id = option.get("id").and_then(Value::as_str);
        let category = option.get("category").and_then(Value::as_str);
        if id == Some("mode") || category == Some("mode") {
            session.current_mode = option
                .get("currentValue")
                .and_then(Value::as_str)
                .map(str::to_string);
            if let Some(values) = option.get("options").and_then(Value::as_array) {
                for value in values {
                    match value.get("value").and_then(Value::as_str) {
                        Some("plan") => session.supports_plan = true,
                        Some("build") => session.supports_build = true,
                        _ => {}
                    }
                }
            }
            continue;
        }
        if id == Some("model") || category == Some("model") {
            session.current_model = option
                .get("currentValue")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .map(str::to_string);
            let mut models = Vec::new();
            if let Some(values) = option.get("options").and_then(Value::as_array) {
                for value in values {
                    let Some(id) = value.get("value").and_then(Value::as_str) else {
                        continue;
                    };
                    if id.is_empty() {
                        continue;
                    }
                    let name = value
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|name| !name.is_empty())
                        .unwrap_or(id);
                    models.push(AcpModelOption {
                        id: id.to_string(),
                        name: name.to_string(),
                    });
                }
            }
            session.model_options = models;
        }
    }
}

pub(super) async fn read_response(
    lines: &mut AgentLines,
    wanted: u64,
    notifications: &mut Vec<Value>,
) -> Result<Value, String> {
    let deadline = tokio::time::Instant::now() + HANDSHAKE_TIMEOUT;
    let timeout_error = || {
        format!(
            "timed out waiting for the agent after {}s",
            HANDSHAKE_TIMEOUT.as_secs()
        )
    };
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return Err(timeout_error());
        }
        let line = match tokio::time::timeout(remaining, lines.next_line()).await {
            Ok(Ok(Some(line))) => line,
            Ok(Ok(None)) => return Err("the agent closed stdout".to_string()),
            Ok(Err(error)) => return Err(format!("agent read failed: {error}")),
            Err(_) => return Err(timeout_error()),
        };
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if value.get("id") != Some(&json!(wanted)) {
            if value.get("method").is_some() && notifications.len() < 64 {
                notifications.push(value);
            }
            continue;
        }
        if let Some(error) = value.get("error") {
            return Err(format!("agent error: {error}"));
        }
        return Ok(value.get("result").cloned().unwrap_or(Value::Null));
    }
}

pub(super) fn spawn_reader(
    lines: AgentLines,
    sender: mpsc::UnboundedSender<SessionCommand>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut lines = lines;
        loop {
            match lines.next_line().await {
                Ok(Some(line)) => {
                    if let Ok(value) = serde_json::from_str::<Value>(&line) {
                        if sender.send(SessionCommand::AgentMessage(value)).is_err() {
                            break;
                        }
                    }
                }
                Ok(None) | Err(_) => {
                    let _ = sender.send(SessionCommand::AgentEof);
                    break;
                }
            }
        }
    })
}

pub(super) async fn send_prompt(
    session: &mut LiveSession,
    state: Arc<Mutex<AcpSnapshot>>,
    text: String,
    _mode: PermissionMode,
) -> Result<u64, String> {
    let prompt_id = session.next_id;
    session.next_id += 1;
    let request = json!({
        "jsonrpc": "2.0",
        "id": prompt_id,
        "method": "session/prompt",
        "params": {
            "sessionId": session.session_id,
            "prompt": [{ "type": "text", "text": text }]
        }
    });
    session.send_json(&request).await?;
    if let Ok(mut snapshot) = state.lock() {
        snapshot.status = "running".to_string();
        snapshot.error = None;
    }
    Ok(prompt_id)
}

pub(super) async fn respond_permission(
    session: &mut LiveSession,
    request_id: Value,
    options: &[Value],
    approve: bool,
) {
    let response = match choose_option(options, approve) {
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
}

pub(super) fn choose_option(options: &[Value], approve: bool) -> Option<String> {
    let preference: [&str; 2] = if approve {
        ["allow_once", "allow_always"]
    } else {
        ["reject_once", "reject_always"]
    };
    for kind in preference {
        if let Some(id) = options
            .iter()
            .find(|option| option.get("kind").and_then(Value::as_str) == Some(kind))
            .and_then(|option| option.get("optionId").and_then(Value::as_str))
        {
            return Some(id.to_string());
        }
    }
    let prefix = if approve { "allow" } else { "reject" };
    options
        .iter()
        .find(|option| {
            option
                .get("kind")
                .and_then(Value::as_str)
                .map(|kind| kind.starts_with(prefix))
                .unwrap_or(false)
        })
        .and_then(|option| option.get("optionId").and_then(Value::as_str))
        .map(str::to_string)
}
pub(super) fn set_error(state: &Arc<Mutex<AcpSnapshot>>, error: String) {
    if let Ok(mut snapshot) = state.lock() {
        snapshot.status = "error".to_string();
        snapshot.error = Some(error);
        snapshot.pending = None;
    }
}

#[cfg(test)]
mod tests;
