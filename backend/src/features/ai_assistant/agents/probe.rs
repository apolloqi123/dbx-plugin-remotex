//! Process probing for the local agent catalog: PATH search, ACP `initialize`
//! handshake and version parsing. Split from `agents/mod.rs` to keep each file
//! within the repository source line budget.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use super::super::store::CustomAgent;
use super::{AgentEntry, AgentSpec, AgentStatus};

/// ACP `initialize` handshake budget.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(4);
/// Version-call timeout.
const VERSION_TIMEOUT: Duration = Duration::from_secs(3);
/// Cap of the version line we echo back to the UI.
const MAX_VERSION_CHARS: usize = 64;
pub(super) async fn probe_spec(spec: &AgentSpec, dirs: Vec<PathBuf>) -> AgentEntry {
    let cli_path = pick_executable(&dirs, spec.cli);
    let adapter_path = spec
        .adapter
        .and_then(|adapter| pick_executable(&dirs, adapter));
    let args: Vec<String> = spec.args.iter().map(|arg| (*arg).to_string()).collect();
    let launch_program = match spec.adapter {
        Some(_) => adapter_path.clone(),
        None => cli_path.clone(),
    };
    let cli_display = cli_path
        .as_ref()
        .map(|path| path_to_string(path))
        .unwrap_or_default();
    let command = match (&launch_program, spec.adapter) {
        (Some(program), _) => format_command(program, &args),
        (None, Some(adapter)) => format_command(Path::new(adapter), &[]),
        (None, None) => format_command(Path::new(spec.cli), &args),
    };
    let base = AgentEntry {
        id: spec.id.to_string(),
        label: spec.label.to_string(),
        command,
        path: String::new(),
        cli_path: String::new(),
        version: String::new(),
        status: AgentStatus::Missing,
        adapter: false,
        reason: Some("not-installed".to_string()),
        install_command: spec.install_command.to_string(),
        custom: false,
    };

    if let Some(program) = launch_program {
        match acp_handshake(&program, &args).await {
            Ok(info) => {
                let version = if info.version.is_empty() {
                    probe_version(&program).await
                } else {
                    info.version
                };
                return AgentEntry {
                    command: format_command(&program, &args),
                    path: path_to_string(&program),
                    cli_path: cli_display,
                    version,
                    status: AgentStatus::Ready,
                    adapter: true,
                    reason: None,
                    ..base
                };
            }
            Err(_error) => {
                let version = probe_version(&program).await;
                return AgentEntry {
                    path: path_to_string(&program),
                    cli_path: if cli_display.is_empty() {
                        path_to_string(&program)
                    } else {
                        cli_display
                    },
                    version,
                    status: AgentStatus::MissingAdapter,
                    adapter: false,
                    reason: Some("adapter-missing".to_string()),
                    ..base
                };
            }
        }
    }

    if let Some(cli) = cli_path {
        // Base CLI is installed but the separate ACP adapter binary is not.
        let version = probe_version(&cli).await;
        return AgentEntry {
            command: format_command(&cli, &args),
            path: path_to_string(&cli),
            cli_path: path_to_string(&cli),
            version,
            status: AgentStatus::MissingAdapter,
            adapter: false,
            reason: Some("adapter-missing".to_string()),
            ..base
        };
    }

    base
}

pub(super) async fn probe_custom(record: &CustomAgent, dirs: Vec<PathBuf>) -> AgentEntry {
    let args = parse_args(&record.args);
    let base = AgentEntry {
        id: record.id.clone(),
        label: record.name.clone(),
        command: format_command(Path::new(&record.command), &args),
        path: String::new(),
        cli_path: String::new(),
        version: String::new(),
        status: AgentStatus::Missing,
        adapter: false,
        reason: Some("not-installed".to_string()),
        install_command: String::new(),
        custom: true,
    };
    let Some(program) = resolve_custom_command(&record.command, &dirs) else {
        return base;
    };
    let command = format_command(&program, &args);
    match acp_handshake(&program, &args).await {
        Ok(info) => {
            let version = if info.version.is_empty() {
                probe_version(&program).await
            } else {
                info.version
            };
            AgentEntry {
                command,
                path: path_to_string(&program),
                version,
                status: AgentStatus::Ready,
                adapter: true,
                reason: None,
                ..base
            }
        }
        Err(_error) => {
            let version = probe_version(&program).await;
            AgentEntry {
                command,
                path: path_to_string(&program),
                version,
                status: AgentStatus::MissingAdapter,
                adapter: false,
                reason: Some("adapter-missing".to_string()),
                ..base
            }
        }
    }
}

/// `PATH` first (the user's real install), then the usual GUI-app blind
/// spots: Homebrew (Apple Silicon + Intel), user-local bin, and each agent's
/// own installer prefix.
pub(crate) fn default_search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            if !dir.as_os_str().is_empty() {
                dirs.push(dir);
            }
        }
    }
    for extra in [
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
    ] {
        dirs.push(PathBuf::from(extra));
    }
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        for extra in [
            ".local/bin",
            ".opencode/bin",
            ".claude/local",
            ".bun/bin",
            ".npm-global/bin",
            ".cargo/bin",
        ] {
            dirs.push(home.join(extra));
        }
    }
    if let Some(home) = std::env::var_os("USERPROFILE").map(PathBuf::from) {
        dirs.push(home.join(".local").join("bin"));
    }
    dirs
}

/// First executable hit for `name` (Windows also tries `.exe` / `.cmd`).
pub(super) fn pick_executable(dirs: &[PathBuf], name: &str) -> Option<PathBuf> {
    if name.contains('/') || name.contains('\\') {
        let direct = PathBuf::from(name);
        return direct.is_file().then_some(direct);
    }
    let mut names = vec![name.to_string()];
    if cfg!(windows) {
        names.push(format!("{name}.exe"));
        names.push(format!("{name}.cmd"));
    }
    for dir in dirs {
        for candidate in &names {
            let path = dir.join(candidate);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    None
}

/// Custom agent command: an explicit path when it contains a separator,
/// otherwise a `PATH` lookup like the catalog.
pub(super) fn resolve_custom_command(command: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return None;
    }
    pick_executable(dirs, trimmed)
}

pub(super) fn parse_args(raw: &str) -> Vec<String> {
    raw.split_whitespace().map(str::to_string).collect()
}

pub(super) fn path_to_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

pub(super) fn format_command(program: &Path, args: &[String]) -> String {
    let mut parts = vec![path_to_string(program)];
    parts.extend(args.iter().cloned());
    parts.join(" ")
}

pub(super) fn clip_text(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let head: String = trimmed.chars().take(max_chars).collect();
    format!("{head}…")
}

pub(super) fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

#[derive(Debug)]
pub(super) struct HandshakeInfo {
    pub(super) name: String,
    pub(super) version: String,
}

/// Sends ACP `initialize` over stdio and waits for the matching JSON-RPC
/// response. Any failure (spawn error, early exit, protocol error, timeout)
/// returns `Err` with a short human-readable reason.
pub(super) async fn acp_handshake(
    program: &Path,
    args: &[String],
) -> Result<HandshakeInfo, String> {
    let mut command = tokio::process::Command::new(program);
    command
        .args(args)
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
        .map_err(|error| format!("failed to start: {error}"))?;
    #[cfg(unix)]
    let pgid = child.id().map(|id| id as i32);
    let Some(stdin) = child.stdin.take() else {
        return Err("no stdin pipe".to_string());
    };
    let Some(stdout) = child.stdout.take() else {
        return Err("no stdout pipe".to_string());
    };
    let exchange = async move {
        let mut stdin = stdin;
        let request = json!({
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
        let line = format!("{request}\n");
        stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|error| format!("write failed: {error}"))?;
        stdin
            .flush()
            .await
            .map_err(|error| format!("flush failed: {error}"))?;
        let mut lines = BufReader::new(stdout).lines();
        for _ in 0..256 {
            let Some(line) = lines
                .next_line()
                .await
                .map_err(|error| format!("read failed: {error}"))?
            else {
                return Err("agent closed stdout before replying".to_string());
            };
            if line.len() > 64 * 1024 {
                return Err("agent message exceeds the 64 KiB line cap".to_string());
            }
            let Ok(value) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if value.get("id") != Some(&json!(1)) {
                continue;
            }
            if let Some(error) = value.get("error") {
                return Err(format!(
                    "initialize error: {}",
                    clip_text(&error.to_string(), 160)
                ));
            }
            let result = value.get("result").cloned().unwrap_or(Value::Null);
            let info = result.get("agentInfo");
            return Ok(HandshakeInfo {
                name: info
                    .and_then(|entry| entry.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                version: info
                    .and_then(|entry| entry.get("version"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            });
        }
        Err("too many messages before the initialize reply".to_string())
    };
    let outcome = match tokio::time::timeout(HANDSHAKE_TIMEOUT, exchange).await {
        Ok(result) => result,
        Err(_elapsed) => Err("initialize timed out".to_string()),
    };
    // Always reap the probe process: the ACP server stays alive after the
    // handshake and may spawn helper children (OpenCode's `serve --stdio`).
    // Kill the whole process group, not just the direct child.
    #[cfg(unix)]
    if let Some(pgid) = pgid {
        // Negative pid signals the group; ignore ESRCH.
        unsafe {
            libc::kill(-pgid, libc::SIGKILL);
        }
    }
    let _ = child.start_kill();
    let _ = child.wait().await;
    outcome
}

/// Runs `<agent> --version` and keeps the first non-empty line. Any failure
/// degrades to an empty version (the menu still lists the agent).
pub(super) async fn probe_version(path: &Path) -> String {
    let mut command = tokio::process::Command::new(path);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let Ok(Ok(output)) = tokio::time::timeout(VERSION_TIMEOUT, command.output()).await else {
        return String::new();
    };
    let text = if output.stdout.is_empty() {
        String::from_utf8_lossy(&output.stderr).into_owned()
    } else {
        String::from_utf8_lossy(&output.stdout).into_owned()
    };
    first_version_line(&text, MAX_VERSION_CHARS)
}

/// First non-empty line, trimmed and capped (version banners are noisy:
/// OpenCode prints several lines, Claude prints one).
pub(super) fn first_version_line(text: &str, cap: usize) -> String {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| line.chars().take(cap).collect())
        .unwrap_or_default()
}
