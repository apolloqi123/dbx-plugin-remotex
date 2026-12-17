//! AI assistant execution plane (workbench side panel).
//!
//! The panel's reasoning runs on the host AI channel (`host.ai.generateText`,
//! credentials stay with DBX); this module is the only place a model-proposed
//! command can become a real process. It deliberately re-uses the existing
//! safety machinery instead of inventing a second policy language:
//!
//! - [`crate::features::mcp::safety::assess_command`] classifies every command
//!   as `ReadOnly` / `Unknown` / `Destructive`;
//! - [`gate`] maps that classification through the user's permission mode
//!   (`readonly` / `restricted` / `full`) into an allow / approve / deny
//!   verdict — the mode is user intent, never a client trust decision;
//! - [`crate::features::agent::approvals`] is the same remembered-command
//!   store the terminal/MCP approvals use, so "remember this command" is one
//!   list across the plugin;
//! - [`crate::features::security::audit`] records every decided call.
//!
//! Execution targets the current workbench session: an SSH session runs
//! through `SshRuntime::exec` (the hidden stdio channel), a local shell
//! session through a short-lived platform shell process.

pub(crate) mod acp;
pub(crate) mod agents;
pub(crate) mod context;
pub(crate) mod exec;
pub(crate) mod gate;
pub(crate) mod history;
pub(crate) mod pending;
pub(crate) mod protocol;
pub(crate) mod skills;
pub(crate) mod store;

use std::sync::Arc;

/// Process-wide state for the assistant: pending approvals plus the cached
/// local-agent probe (both are cheap, purely in-memory, and reset with the
/// sidecar).
pub(crate) struct AiAssistantRuntime {
    pub(crate) pending: pending::PendingApprovals,
    pub(crate) agents: agents::AgentCache,
    pub(crate) acp: acp::AcpManager,
}

impl AiAssistantRuntime {
    pub(crate) fn new() -> Self {
        Self {
            pending: pending::PendingApprovals::new(),
            agents: agents::AgentCache::new(),
            acp: acp::AcpManager::new(),
        }
    }

    /// Shared handle stored on the plugin shell (see `app/mod.rs`).
    pub(crate) fn shared() -> Arc<Self> {
        Arc::new(Self::new())
    }

    /// Test-only seam: an empty runtime with an injected agent list so the
    /// RPC tests never spawn a real agent binary.
    #[cfg(test)]
    pub(crate) fn with_agents(entries: Vec<agents::AgentEntry>) -> Arc<Self> {
        Arc::new(Self {
            pending: pending::PendingApprovals::new(),
            agents: agents::AgentCache::with_entries(entries),
            acp: acp::AcpManager::new(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_table_starts_empty() {
        let runtime = AiAssistantRuntime::new();
        assert_eq!(runtime.pending.len(), 0);
    }

    #[test]
    fn cache_seed_is_visible_to_the_runtime() {
        let runtime = AiAssistantRuntime::with_agents(vec![agents::AgentEntry {
            id: "opencode".to_string(),
            label: "OpenCode".to_string(),
            command: "/opt/homebrew/bin/opencode acp".to_string(),
            path: "/opt/homebrew/bin/opencode".to_string(),
            cli_path: String::new(),
            version: "2.5.1".to_string(),
            status: agents::AgentStatus::Ready,
            adapter: true,
            reason: None,
            install_command: "npm install -g opencode-ai@latest".to_string(),
            custom: false,
        }]);
        let cached = runtime.agents.cached().expect("seeded cache");
        assert_eq!(cached.len(), 1);
        assert_eq!(cached[0].id, "opencode");
    }

    /// Guard: the runtime must stay `Send + Sync` (held on the plugin shell
    /// behind an `Arc` and touched from the RPC thread).
    #[test]
    fn runtime_is_send_and_sync() {
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<AiAssistantRuntime>();
    }
}
