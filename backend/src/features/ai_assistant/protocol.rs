//! Wire shapes and shared limits for the AI assistant execution plane.
//!
//! The camelCase JSON produced here is consumed by
//! `frontend/src/features/aiAssistant/lib/types.ts` — the two sides are
//! pinned by the unit tests at the bottom of this file (field names are the
//! contract, exactly like the completion protocol).

use serde_json::{json, Value};

/// Permission tier selected in the panel. Parsed from the raw RPC string and
/// never trusted for classification: [`super::gate`] derives the verdict from
/// the command's own risk assessment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PermissionMode {
    /// Inspection only. Everything not provably read-only is refused.
    ReadOnly,
    /// Read-only commands run; changes need a human approval.
    Restricted,
    /// Changes run unattended; catastrophic commands still ask once.
    Full,
}

impl PermissionMode {
    pub(crate) fn parse(value: &str) -> Option<Self> {
        match value {
            "readonly" => Some(Self::ReadOnly),
            "restricted" => Some(Self::Restricted),
            "full" => Some(Self::Full),
            _ => None,
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::ReadOnly => "readonly",
            Self::Restricted => "restricted",
            Self::Full => "full",
        }
    }
}

/// Where a tool call runs: the workbench session the panel is attached to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Target {
    /// True for the local-shell workbench (sidecar host), false for SSH.
    pub(crate) local: bool,
    pub(crate) session_id: String,
    /// Empty for local targets; the remembered-approval key for SSH.
    pub(crate) connection_id: String,
    /// The connection itself was opened read-only (DBX connection setting).
    pub(crate) read_only: bool,
}

/// One finished (or timed-out) command run.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ExecOutcome {
    pub(crate) exit_code: Option<i32>,
    pub(crate) stdout: String,
    pub(crate) stderr: String,
    pub(crate) truncated: bool,
    pub(crate) timed_out: bool,
    pub(crate) duration_ms: u64,
}

impl ExecOutcome {
    /// `status: "ok"` result shape returned by `ai/tool/exec|resolve`.
    pub(crate) fn to_json(&self) -> Value {
        json!({
            "status": "ok",
            "exitCode": self.exit_code,
            "stdout": self.stdout,
            "stderr": self.stderr,
            "truncated": self.truncated,
            "timedOut": self.timed_out,
            "durationMs": self.duration_ms,
        })
    }

    /// Timed-out run with the contract's empty payload.
    pub(crate) fn timed_out(duration_ms: u64) -> Self {
        Self {
            timed_out: true,
            duration_ms,
            ..Self::default()
        }
    }
}

/// Hard cap of one model-authored command line.
pub(crate) const MAX_COMMAND_BYTES: usize = 8 * 1024;
/// Per-stream output cap returned to the model (stdout and stderr each).
pub(crate) const MAX_OUTPUT_BYTES: usize = 16 * 1024;
/// Default and bounds of `timeoutSecs` (mirrors `ssh/exec`'s 5..=300 clamp,
/// tightened: an agent round should stay interactive).
pub(crate) const DEFAULT_TIMEOUT_SECS: u64 = 30;
pub(crate) const MIN_TIMEOUT_SECS: u64 = 5;
pub(crate) const MAX_TIMEOUT_SECS: u64 = 120;
/// Approval prompts alive at once (older ones are pruned on insert).
pub(crate) const MAX_PENDING_APPROVALS: usize = 8;
/// A prompt the user never answers expires after two minutes.
pub(crate) const APPROVAL_TTL_MS: u64 = 120_000;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_mode_round_trips() {
        for mode in [
            PermissionMode::ReadOnly,
            PermissionMode::Restricted,
            PermissionMode::Full,
        ] {
            assert_eq!(PermissionMode::parse(mode.name()), Some(mode));
        }
        assert_eq!(PermissionMode::parse(""), None);
        assert_eq!(PermissionMode::parse("FULL"), None);
        assert_eq!(PermissionMode::parse("admin"), None);
    }

    #[test]
    fn ok_outcome_wire_shape_is_camel_case() {
        let value = ExecOutcome {
            exit_code: Some(0),
            stdout: "hi\n".to_string(),
            stderr: String::new(),
            truncated: false,
            timed_out: false,
            duration_ms: 12,
        }
        .to_json();
        assert_eq!(value["status"], "ok");
        assert_eq!(value["exitCode"], 0);
        assert_eq!(value["stdout"], "hi\n");
        assert_eq!(value["stderr"], "");
        assert_eq!(value["truncated"], false);
        assert_eq!(value["timedOut"], false);
        assert_eq!(value["durationMs"], 12);
    }

    #[test]
    fn timed_out_outcome_keeps_nulls_and_marks_the_flag() {
        let value = ExecOutcome::timed_out(5).to_json();
        assert_eq!(value["status"], "ok");
        assert!(value["exitCode"].is_null());
        assert_eq!(value["timedOut"], true);
        assert_eq!(value["stdout"], "");
        assert_eq!(value["durationMs"], 5);
    }

    #[test]
    fn limit_bounds_are_sane() {
        const {
            assert!(MIN_TIMEOUT_SECS < DEFAULT_TIMEOUT_SECS);
            assert!(DEFAULT_TIMEOUT_SECS < MAX_TIMEOUT_SECS);
            assert!(MAX_OUTPUT_BYTES >= 1024);
            assert!(MAX_PENDING_APPROVALS >= 1);
            assert!(APPROVAL_TTL_MS >= 1_000);
        }
    }
}
