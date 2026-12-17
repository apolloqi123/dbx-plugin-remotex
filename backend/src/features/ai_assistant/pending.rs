//! Pending approvals of model-proposed commands.
//!
//! `ai/tool/exec` returns `approval-required` synchronously (no event channel:
//! the assistant loop is a request/response conversation, so a pending map is
//! enough and cannot collide with the terminal/MCP `ssh/agent/prompt` flow).
//! The entry carries everything needed to execute later, so the decision RPC
//! never trusts client-supplied command text beyond the explicit edit.
//!
//! Entries are single-use, bound to the requesting session, pruned by TTL on
//! every insert, and capped so a misbehaving loop cannot grow the table.

use std::collections::HashMap;
use std::sync::Mutex;

use super::protocol::{Target, APPROVAL_TTL_MS, MAX_PENDING_APPROVALS};

/// One gated tool call waiting for the human.
#[derive(Debug, Clone)]
pub(crate) struct PendingTool {
    pub(crate) challenge_id: String,
    pub(crate) session_id: String,
    pub(crate) target: Target,
    pub(crate) command: String,
    pub(crate) cwd: Option<String>,
    pub(crate) timeout_secs: u64,
    /// Whether approving with `remember` may persist to the shared store.
    pub(crate) persist_remember: bool,
    pub(crate) created_ms: u64,
}

#[derive(Default)]
pub(crate) struct PendingApprovals {
    inner: Mutex<HashMap<String, PendingTool>>,
}

impl PendingApprovals {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .len()
    }

    /// Stores one prompt, pruning expired entries first and evicting the
    /// oldest live entry when the table is full.
    pub(crate) fn insert(&self, tool: PendingTool) -> Result<(), String> {
        let mut table = self
            .inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let now = crate::core::time::unix_now_ms();
        table.retain(|_, entry| now.saturating_sub(entry.created_ms) < APPROVAL_TTL_MS);
        // Capacity is per session: one workbench cannot evict another
        // workbench's pending prompt. A session at its own cap evicts its own
        // oldest entry; a table full of other sessions rejects the insert.
        while table.len() >= MAX_PENDING_APPROVALS {
            let oldest_own = table
                .values()
                .filter(|entry| entry.session_id == tool.session_id)
                .min_by_key(|entry| entry.created_ms)
                .map(|entry| entry.challenge_id.clone());
            match oldest_own {
                Some(oldest) => {
                    table.remove(&oldest);
                }
                None => {
                    return Err(
                        "ai: too many pending approvals; resolve one before asking again"
                            .to_string(),
                    );
                }
            }
        }
        if table.contains_key(&tool.challenge_id) {
            return Err("ai: approval id already in use".to_string());
        }
        table.insert(tool.challenge_id.clone(), tool);
        Ok(())
    }

    /// Removes and returns the prompt, but only for the session that created
    /// it and only while it is still within the TTL (expired prompts are
    /// treated exactly like an unanswered one: refused).
    pub(crate) fn take(&self, challenge_id: &str, session_id: &str) -> Option<PendingTool> {
        let mut table = self
            .inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let now = crate::core::time::unix_now_ms();
        let entry = table.remove(challenge_id)?;
        if entry.session_id != session_id {
            // Put it back: a mismatched session must not be able to burn or
            // steal another workbench's prompt.
            table.insert(entry.challenge_id.clone(), entry);
            return None;
        }
        if now.saturating_sub(entry.created_ms) >= APPROVAL_TTL_MS {
            return None;
        }
        Some(entry)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tool(id: &str, session: &str, created_ms: u64) -> PendingTool {
        PendingTool {
            challenge_id: id.to_string(),
            session_id: session.to_string(),
            target: Target {
                local: true,
                session_id: session.to_string(),
                connection_id: String::new(),
                read_only: false,
            },
            command: "mkdir -p /tmp/x".to_string(),
            cwd: None,
            timeout_secs: 30,
            persist_remember: true,
            created_ms,
        }
    }

    #[test]
    fn insert_then_take_round_trips() {
        let table = PendingApprovals::new();
        table
            .insert(tool("c1", "s1", crate::core::time::unix_now_ms()))
            .unwrap();
        assert_eq!(table.len(), 1);
        let entry = table.take("c1", "s1").expect("pending entry");
        assert_eq!(entry.command, "mkdir -p /tmp/x");
        assert_eq!(table.len(), 0);
    }

    #[test]
    fn entries_are_single_use() {
        let table = PendingApprovals::new();
        table
            .insert(tool("c1", "s1", crate::core::time::unix_now_ms()))
            .unwrap();
        assert!(table.take("c1", "s1").is_some());
        assert!(table.take("c1", "s1").is_none());
    }

    #[test]
    fn another_session_cannot_resolve_the_prompt() {
        let table = PendingApprovals::new();
        table
            .insert(tool("c1", "s1", crate::core::time::unix_now_ms()))
            .unwrap();
        assert!(table.take("c1", "s2").is_none());
        // …and the prompt is still available to its owner.
        assert!(table.take("c1", "s1").is_some());
    }

    #[test]
    fn expired_prompts_are_refused_and_pruned() {
        let table = PendingApprovals::new();
        let stale = crate::core::time::unix_now_ms() - APPROVAL_TTL_MS - 1;
        table.insert(tool("old", "s1", stale)).unwrap();
        assert!(table.take("old", "s1").is_none());
        // The next insert prunes whatever is left.
        table
            .insert(tool("new", "s1", crate::core::time::unix_now_ms()))
            .unwrap();
        assert_eq!(table.len(), 1);
        assert!(table.take("new", "s1").is_some());
    }

    #[test]
    fn table_is_capped_and_evicts_the_oldest() {
        let table = PendingApprovals::new();
        let now = crate::core::time::unix_now_ms();
        for index in 0..MAX_PENDING_APPROVALS + 2 {
            table
                .insert(tool(&format!("c{index}"), "s1", now + index as u64))
                .unwrap();
        }
        assert_eq!(table.len(), MAX_PENDING_APPROVALS);
        assert!(table.take("c0", "s1").is_none());
        assert!(table.take("c1", "s1").is_none());
        assert!(table.take("c2", "s1").is_some());
    }

    #[test]
    fn another_session_cannot_evict_this_sessions_prompt() {
        let table = PendingApprovals::new();
        let now = crate::core::time::unix_now_ms();
        for index in 0..MAX_PENDING_APPROVALS {
            table
                .insert(tool(&format!("a{index}"), "s1", now + index as u64))
                .unwrap();
        }
        // A second session gets rejected while the table is full, and every
        // prompt of the first session stays resolvable.
        assert!(table.insert(tool("b0", "s2", now + 100)).is_err());
        assert_eq!(table.len(), MAX_PENDING_APPROVALS);
        for index in 0..MAX_PENDING_APPROVALS {
            assert!(table.take(&format!("a{index}"), "s1").is_some());
        }
    }
}
