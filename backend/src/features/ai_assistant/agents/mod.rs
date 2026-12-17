//! Local CLI agent catalog + ACP handshake probe.
//!
//! The Local Agent configuration dialog (and the Agent menu) is backed by
//! this catalog: every entry carries its install command so a missing ACP
//! adapter can be installed manually from the dialog's copyable command. A
//! binary is reported `ready` only after a real ACP `initialize` handshake
//! over stdio succeeds; a detected CLI without a working adapter is
//! `missing-adapter`, and nothing found is `missing`.
//!
//! Reasoning for the built-in assistant still runs on the host AI provider
//! (`host.ai.generateText`) — DBX does not hand plugins provider credentials,
//! so the probe and "verify connection" only authenticate the local agent
//! installation. Custom agents are persisted in `ai-agents.json` (see
//! [`super::store`]) and probed with the same handshake.
//!
//! Probes run in parallel with per-process timeouts (4s handshake, 3s
//! version) and kill-on-drop; results are cached for [`CACHE_TTL_MS`] keyed
//! by the custom-agent fingerprint so the dialog re-opens instantly while
//! "re-detect" forces a fresh pass.

mod probe;
#[cfg(test)]
mod tests;

pub(crate) use probe::default_search_dirs;

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Instant;

use serde::Serialize;

use super::store::CustomAgent;
use probe::{
    acp_handshake, clip_text, elapsed_ms, parse_args, pick_executable, probe_custom, probe_spec,
    resolve_custom_command,
};

/// Cache lifetime of a probe result.
pub(crate) const CACHE_TTL_MS: u64 = 30_000;
/// Cap of an error detail surfaced by `verify`.
const MAX_DETAIL_CHARS: usize = 200;
/// Installation state of one local agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum AgentStatus {
    /// ACP `initialize` handshake succeeded.
    Ready,
    /// A CLI/binary exists but its ACP adapter is missing or broken.
    MissingAdapter,
    /// Nothing expected was found on disk / PATH.
    Missing,
}

/// One local agent entry (catalog or custom).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentEntry {
    pub(crate) id: String,
    pub(crate) label: String,
    /// Display launch command: `/opt/homebrew/bin/opencode acp`.
    pub(crate) command: String,
    /// Executable path actually probed (empty when nothing was found).
    pub(crate) path: String,
    /// Detected base CLI path when it differs from the adapter (claude/codex).
    pub(crate) cli_path: String,
    pub(crate) version: String,
    pub(crate) status: AgentStatus,
    /// True only when the ACP handshake succeeded.
    pub(crate) adapter: bool,
    pub(crate) reason: Option<String>,
    /// Manual installation command shown in the configuration dialog.
    pub(crate) install_command: String,
    pub(crate) custom: bool,
}

/// Static catalog entry. `cli` is the base CLI probed for "installed but
/// adapter missing"; `adapter` is the separate ACP adapter executable when
/// the CLI itself does not speak ACP.
struct AgentSpec {
    id: &'static str,
    label: &'static str,
    cli: &'static str,
    adapter: Option<&'static str>,
    args: &'static [&'static str],
    install_command: &'static str,
}

const CATALOG: &[AgentSpec] = &[
    AgentSpec {
        id: "opencode",
        label: "OpenCode",
        cli: "opencode",
        adapter: None,
        args: &["acp"],
        install_command: "npm install -g opencode-ai@latest",
    },
    AgentSpec {
        id: "claude",
        label: "Claude Code",
        cli: "claude",
        adapter: Some("claude-agent-acp"),
        args: &[],
        install_command: "npm install -g @agentclientprotocol/claude-agent-acp",
    },
    AgentSpec {
        id: "codex",
        label: "Codex",
        cli: "codex",
        adapter: Some("codex-acp"),
        args: &[],
        install_command: "npm install -g @agentclientprotocol/codex-acp",
    },
    AgentSpec {
        id: "antigravity",
        label: "Antigravity CLI",
        cli: "agy",
        adapter: None,
        args: &["acp"],
        install_command: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    },
    AgentSpec {
        id: "deepseek",
        label: "DeepSeek Harness",
        cli: "dsh",
        adapter: None,
        args: &["--profile", "acp"],
        install_command: "npm install -g @deepseek-ai/dsh@latest",
    },
];

/// Probe cache: `(captured_at_ms, custom_fingerprint, entries)`.
#[derive(Default)]
pub(crate) struct AgentCache {
    inner: Mutex<Option<(u64, String, Vec<AgentEntry>)>>,
}

impl AgentCache {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// Cached entries regardless of age (test/diagnostic seam).
    #[cfg(test)]
    pub(crate) fn cached(&self) -> Option<Vec<AgentEntry>> {
        self.inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .as_ref()
            .map(|(_, _, entries)| entries.clone())
    }

    fn cached_if_fresh(&self, now_ms: u64, fingerprint: &str) -> Option<Vec<AgentEntry>> {
        self.inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .as_ref()
            .filter(|(at, print, _)| {
                now_ms.saturating_sub(*at) < CACHE_TTL_MS && print == fingerprint
            })
            .map(|(_, _, entries)| entries.clone())
    }

    fn store(&self, now_ms: u64, fingerprint: &str, entries: &[AgentEntry]) {
        *self
            .inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner()) =
            Some((now_ms, fingerprint.to_string(), entries.to_vec()));
    }

    /// Test seam: a cache pre-filled as if just probed.
    #[cfg(test)]
    pub(crate) fn with_entries(entries: Vec<AgentEntry>) -> Self {
        let cache = Self::new();
        cache.store(crate::core::time::unix_now_ms(), "", &entries);
        cache
    }
}

/// Result of `ai/agents/verify` (explicit "verify connection" click).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VerifyResult {
    pub(crate) ok: bool,
    /// `ok` | `not-found` | `handshake-failed`.
    pub(crate) code: String,
    pub(crate) detail: String,
    pub(crate) name: String,
    pub(crate) version: String,
    pub(crate) latency_ms: u64,
}

fn custom_fingerprint(custom: &[CustomAgent]) -> String {
    custom
        .iter()
        .map(|agent| format!("{}|{}|{}", agent.id, agent.command, agent.args))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Probes every built-in catalog agent plus the configured custom agents.
/// `force` bypasses the cache ("re-detect" / after adding a custom agent).
pub(crate) async fn detect(
    cache: &AgentCache,
    force: bool,
    custom: &[CustomAgent],
) -> Vec<AgentEntry> {
    let now = crate::core::time::unix_now_ms();
    let fingerprint = custom_fingerprint(custom);
    if !force {
        if let Some(entries) = cache.cached_if_fresh(now, &fingerprint) {
            return entries;
        }
    }
    let dirs = default_search_dirs();
    let mut set = tokio::task::JoinSet::new();
    let mut order = 0usize;
    for spec in CATALOG {
        let dirs = dirs.clone();
        let slot = order;
        order += 1;
        set.spawn(async move { (slot, probe_spec(spec, dirs).await) });
    }
    for record in custom {
        let dirs = dirs.clone();
        let record = record.clone();
        let slot = order;
        order += 1;
        set.spawn(async move { (slot, probe_custom(&record, dirs).await) });
    }
    let mut slots: Vec<Option<AgentEntry>> = (0..order).map(|_| None).collect();
    while let Some(joined) = set.join_next().await {
        if let Ok((slot, entry)) = joined {
            if let Some(cell) = slots.get_mut(slot) {
                *cell = Some(entry);
            }
        }
    }
    let entries: Vec<AgentEntry> = slots.into_iter().flatten().collect();
    cache.store(now, &fingerprint, &entries);
    entries
}

/// Resolves one agent id (catalog or custom) to its ACP launch command.
/// Used by the ACP chat sessions when the ACP engine is selected.
pub(crate) fn resolve_launch(
    id: &str,
    custom: &[CustomAgent],
) -> Result<(String, PathBuf, Vec<String>), String> {
    let dirs = default_search_dirs();
    if let Some(spec) = CATALOG.iter().find(|spec| spec.id == id) {
        let args: Vec<String> = spec.args.iter().map(|arg| (*arg).to_string()).collect();
        let program = match spec.adapter {
            Some(adapter) => pick_executable(&dirs, adapter).ok_or_else(|| {
                format!("ai: {adapter} is not installed; install it in Local Agent settings")
            })?,
            None => pick_executable(&dirs, spec.cli)
                .ok_or_else(|| format!("ai: {} is not installed", spec.cli))?,
        };
        return Ok((spec.label.to_string(), program, args));
    }
    if let Some(record) = custom.iter().find(|agent| agent.id == id) {
        let program = resolve_custom_command(&record.command, &dirs)
            .ok_or_else(|| format!("ai: executable not found: {}", record.command))?;
        return Ok((record.name.clone(), program, parse_args(&record.args)));
    }
    Err("ai: unknown agent".to_string())
}

/// Verifies one agent by running a fresh ACP `initialize` handshake.
pub(crate) async fn verify(custom: &[CustomAgent], id: &str) -> Result<VerifyResult, String> {
    let dirs = default_search_dirs();
    let (label, program, args, missing) =
        if let Some(spec) = CATALOG.iter().find(|spec| spec.id == id) {
            let args = spec.args.iter().map(|arg| (*arg).to_string()).collect();
            let missing = spec.adapter.unwrap_or(spec.cli).to_string();
            let cli = pick_executable(&dirs, spec.cli);
            let program = match spec.adapter {
                Some(adapter) => pick_executable(&dirs, adapter),
                None => cli,
            };
            (spec.label.to_string(), program, args, missing)
        } else if let Some(record) = custom.iter().find(|agent| agent.id == id) {
            let args = parse_args(&record.args);
            let missing = record.command.clone();
            let program = resolve_custom_command(&record.command, &dirs);
            (record.name.clone(), program, args, missing)
        } else {
            return Err("ai: unknown agent".to_string());
        };

    let Some(program) = program else {
        return Ok(VerifyResult {
            ok: false,
            code: "not-found".to_string(),
            detail: format!("executable not found: {missing}"),
            name: label,
            version: String::new(),
            latency_ms: 0,
        });
    };
    let started = Instant::now();
    match acp_handshake(&program, &args).await {
        Ok(info) => Ok(VerifyResult {
            ok: true,
            code: "ok".to_string(),
            detail: String::new(),
            name: if info.name.is_empty() {
                label
            } else {
                info.name
            },
            version: info.version,
            latency_ms: elapsed_ms(started),
        }),
        Err(error) => Ok(VerifyResult {
            ok: false,
            code: "handshake-failed".to_string(),
            detail: clip_text(&error, MAX_DETAIL_CHARS),
            name: label,
            version: String::new(),
            latency_ms: elapsed_ms(started),
        }),
    }
}
