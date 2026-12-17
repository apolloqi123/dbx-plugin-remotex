//! Permission gate: risk classification × user tier → verdict.
//!
//! Pure and synchronous so the whole matrix is unit-tested without a session.
//! The RPC layer resolves the inputs (connection read-only flag, remembered
//! command hit, sensitive-path touch) and acts on the verdict.
//!
//! Contract recap (user-selected behaviour):
//! - `readonly` never asks: anything not provably read-only is *denied* so the
//!   model gets a reason and can pick an inspection command instead;
//! - `restricted` (default) runs read-only commands and asks before anything
//!   else;
//! - `full` runs changes unattended, but catastrophic commands still ask once
//!   (the disaster confirmation is never fully waived).
//!
//! A read-only *connection* overrides the tier: the panel degrades to
//! `readonly` regardless of what the UI says.

use crate::features::mcp::safety::CommandRisk;

use super::protocol::PermissionMode;

/// What the RPC layer should do with one proposed command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Verdict {
    /// Safe to run now.
    Allow,
    /// Ask the human; `rememberable` is false for catastrophic commands.
    Approve { rememberable: bool, reason: String },
    /// Refuse outright and tell the model why (never prompts).
    Deny { code: &'static str, reason: String },
}

/// Classifies `risk` under `mode`.
///
/// `remembered` only ever short-circuits the *approval* step for non
/// destructive commands (a stored line must never bless a catastrophic one).
/// `sensitive_touch` keeps credential/key reads out of silent execution: the
/// read-only tier refuses them, the other tiers ask once without "remember".
pub(crate) fn decide(
    mode: PermissionMode,
    risk: &CommandRisk,
    read_only_connection: bool,
    remembered: bool,
    sensitive_touch: bool,
) -> Verdict {
    let mode = if read_only_connection {
        PermissionMode::ReadOnly
    } else {
        mode
    };
    match risk {
        CommandRisk::ReadOnly => {
            if !sensitive_touch {
                Verdict::Allow
            } else {
                // Credential material is never handed to the model silently:
                // a read-only tier refuses it, every other tier asks once.
                match mode {
                    PermissionMode::ReadOnly => Verdict::Deny {
                        code: "read-only-sensitive-path",
                        reason:
                            "reading credential or key material is not allowed in read-only mode"
                                .to_string(),
                    },
                    PermissionMode::Restricted | PermissionMode::Full => Verdict::Approve {
                        rememberable: false,
                        reason: "reading credential or key material needs your approval"
                            .to_string(),
                    },
                }
            }
        }
        CommandRisk::Unknown => match mode {
            PermissionMode::ReadOnly => Verdict::Deny {
                code: "read-only-mode",
                reason: "read-only mode only allows inspection commands; switch the permission \
                         tier to run changes"
                    .to_string(),
            },
            PermissionMode::Restricted => {
                if remembered {
                    Verdict::Allow
                } else {
                    Verdict::Approve {
                        rememberable: true,
                        reason: "this command changes state and needs your approval".to_string(),
                    }
                }
            }
            PermissionMode::Full => Verdict::Allow,
        },
        CommandRisk::Destructive(reason) => match mode {
            PermissionMode::ReadOnly => Verdict::Deny {
                code: "read-only-mode",
                reason: format!("destructive command refused in read-only mode: {reason}"),
            },
            PermissionMode::Restricted => Verdict::Approve {
                rememberable: false,
                reason: (*reason).to_string(),
            },
            PermissionMode::Full => Verdict::Approve {
                // The disaster confirmation is never waived away: no "remember"
                // option in any tier (the panel shows no checkbox).
                rememberable: false,
                reason: (*reason).to_string(),
            },
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DESTRUCTIVE: CommandRisk = CommandRisk::Destructive("rm -rf on the root filesystem");

    fn verdict(
        mode: PermissionMode,
        risk: &CommandRisk,
        read_only: bool,
        remembered: bool,
        sensitive: bool,
    ) -> &'static str {
        match decide(mode, risk, read_only, remembered, sensitive) {
            Verdict::Allow => "allow",
            Verdict::Approve { .. } => "approve",
            Verdict::Deny { .. } => "deny",
        }
    }

    #[test]
    fn read_only_commands_run_in_every_tier() {
        for mode in [
            PermissionMode::ReadOnly,
            PermissionMode::Restricted,
            PermissionMode::Full,
        ] {
            assert_eq!(
                verdict(mode, &CommandRisk::ReadOnly, false, false, false),
                "allow"
            );
        }
    }

    #[test]
    fn read_only_tier_denies_unknown_and_destructive() {
        assert_eq!(
            verdict(
                PermissionMode::ReadOnly,
                &CommandRisk::Unknown,
                false,
                false,
                false
            ),
            "deny"
        );
        assert_eq!(
            verdict(PermissionMode::ReadOnly, &DESTRUCTIVE, false, false, false),
            "deny"
        );
        // Remembering never unlocks a non-inspection command in this tier.
        assert_eq!(
            verdict(
                PermissionMode::ReadOnly,
                &CommandRisk::Unknown,
                false,
                true,
                false
            ),
            "deny"
        );
    }

    #[test]
    fn restricted_tier_asks_for_changes() {
        assert_eq!(
            verdict(
                PermissionMode::Restricted,
                &CommandRisk::Unknown,
                false,
                false,
                false
            ),
            "approve"
        );
        assert_eq!(
            verdict(
                PermissionMode::Restricted,
                &DESTRUCTIVE,
                false,
                false,
                false
            ),
            "approve"
        );
    }

    #[test]
    fn restricted_tier_honours_remembered_commands_only_for_changes() {
        assert_eq!(
            verdict(
                PermissionMode::Restricted,
                &CommandRisk::Unknown,
                false,
                true,
                false
            ),
            "allow"
        );
        // A remembered line must not bless a destructive command.
        assert_eq!(
            verdict(PermissionMode::Restricted, &DESTRUCTIVE, false, true, false),
            "approve"
        );
    }

    #[test]
    fn full_tier_runs_changes_but_still_confirms_catastrophes() {
        assert_eq!(
            verdict(
                PermissionMode::Full,
                &CommandRisk::Unknown,
                false,
                false,
                false
            ),
            "allow"
        );
        match decide(PermissionMode::Full, &DESTRUCTIVE, false, false, false) {
            // Never rememberable: the disaster gate always stays in force.
            Verdict::Approve { rememberable, .. } => assert!(!rememberable),
            other => panic!("expected approval, got {other:?}"),
        }
    }

    #[test]
    fn destructive_is_never_rememberable_in_restricted() {
        match decide(
            PermissionMode::Restricted,
            &DESTRUCTIVE,
            false,
            false,
            false,
        ) {
            Verdict::Approve { rememberable, .. } => assert!(!rememberable),
            other => panic!("expected approval, got {other:?}"),
        }
    }

    #[test]
    fn read_only_connection_overrides_every_tier() {
        assert_eq!(
            verdict(
                PermissionMode::Full,
                &CommandRisk::Unknown,
                true,
                false,
                false
            ),
            "deny"
        );
        assert_eq!(
            verdict(
                PermissionMode::Restricted,
                &CommandRisk::Unknown,
                true,
                true,
                false
            ),
            "deny"
        );
        assert_eq!(
            verdict(
                PermissionMode::Full,
                &CommandRisk::ReadOnly,
                true,
                false,
                false
            ),
            "allow"
        );
    }

    #[test]
    fn sensitive_paths_are_refused_in_read_only_tier() {
        assert_eq!(
            verdict(
                PermissionMode::ReadOnly,
                &CommandRisk::ReadOnly,
                false,
                false,
                true
            ),
            "deny"
        );
        // Inspecting credentials is never silent: every other tier asks once
        // and the approval is not rememberable.
        assert_eq!(
            verdict(
                PermissionMode::Restricted,
                &CommandRisk::ReadOnly,
                false,
                false,
                true
            ),
            "approve"
        );
        assert_eq!(
            verdict(
                PermissionMode::Full,
                &CommandRisk::ReadOnly,
                false,
                false,
                true
            ),
            "approve"
        );
        match decide(
            PermissionMode::Restricted,
            &CommandRisk::ReadOnly,
            false,
            true,
            true,
        ) {
            Verdict::Approve { rememberable, .. } => assert!(!rememberable),
            other => panic!("expected approval, got {other:?}"),
        }
        // A read-only *connection* still refuses it.
        assert_eq!(
            verdict(
                PermissionMode::Restricted,
                &CommandRisk::ReadOnly,
                true,
                false,
                true
            ),
            "deny"
        );
    }

    #[test]
    fn denial_codes_are_stable() {
        match decide(
            PermissionMode::ReadOnly,
            &CommandRisk::Unknown,
            false,
            false,
            false,
        ) {
            Verdict::Deny { code, .. } => assert_eq!(code, "read-only-mode"),
            other => panic!("expected deny, got {other:?}"),
        }
        match decide(
            PermissionMode::ReadOnly,
            &CommandRisk::ReadOnly,
            false,
            false,
            true,
        ) {
            Verdict::Deny { code, .. } => assert_eq!(code, "read-only-sensitive-path"),
            other => panic!("expected deny, got {other:?}"),
        }
    }
}
