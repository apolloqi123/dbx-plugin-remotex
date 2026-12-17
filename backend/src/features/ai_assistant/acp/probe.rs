//! Short-lived ACP probes for model and slash-command discovery.

use std::time::Duration;

use serde_json::Value;

use super::super::protocol::PermissionMode;
use super::live::{LiveSession, SessionConfig};
use super::{AcpAgentCommands, AcpAgentModels, AcpCommand, AcpTarget};

/// Overall budget for a short-lived probe (handshake + notification wait).
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_COMMAND_NAME_CHARS: usize = 64;
const MAX_COMMAND_DESCRIPTION_CHARS: usize = 400;

/// Agent-declared command names become UI entries and prompt text, so keep
/// them to a conservative slug alphabet and reject anything else.
fn sanitize_command_name(name: &str) -> Option<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_COMMAND_NAME_CHARS {
        return None;
    }
    if !trimmed.starts_with(|c: char| c.is_ascii_alphanumeric())
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn sanitize_command_description(text: &str) -> String {
    text.trim()
        .chars()
        .take(MAX_COMMAND_DESCRIPTION_CHARS)
        .collect()
}

/// Starts a short-lived ACP session just to read the agent's config options
/// (models), then shuts the process group down.
pub(super) async fn probe_models(target: AcpTarget, cwd: &str) -> Result<AcpAgentModels, String> {
    let config = SessionConfig {
        agent_label: "Agent".to_string(),
    };
    let (mut session, _lines) = tokio::time::timeout(
        PROBE_TIMEOUT,
        LiveSession::start(&config, &target, cwd, PermissionMode::Restricted, None),
    )
    .await
    .map_err(|_| "ai: the agent did not finish its handshake in time".to_string())??;
    let result = AcpAgentModels {
        current: session.current_model.clone(),
        models: session.model_options.clone(),
    };
    session.shutdown().await;
    Ok(result)
}

/// Starts a short-lived ACP session and waits briefly for the agent's
/// `available_commands_update` notification.
pub(super) async fn probe_commands(
    target: AcpTarget,
    cwd: &str,
) -> Result<AcpAgentCommands, String> {
    let config = SessionConfig {
        agent_label: "Agent".to_string(),
    };
    let started = tokio::time::Instant::now();
    let (mut session, mut lines) = tokio::time::timeout(
        PROBE_TIMEOUT,
        LiveSession::start(&config, &target, cwd, PermissionMode::Restricted, None),
    )
    .await
    .map_err(|_| "ai: the agent did not finish its handshake in time".to_string())??;
    let mut commands = Vec::new();
    // The notification may have arrived while the handshake was waiting for
    // set_config_option's response; read_response collected it for us.
    let found_early = session
        .pending_notifications
        .iter()
        .any(|value| apply_commands_update(value, &mut commands));
    let outcome = if found_early {
        Ok(AcpAgentCommands { commands })
    } else {
        // Handshake + notification wait share the same overall budget.
        let remaining = PROBE_TIMEOUT
            .saturating_sub(started.elapsed())
            .min(Duration::from_secs(4));
        let deadline = tokio::time::Instant::now() + remaining;
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                break Err("ai: the agent did not report its commands in time".to_string());
            }
            let line = match tokio::time::timeout(remaining, lines.next_line()).await {
                Ok(Ok(Some(line))) => line,
                Ok(Ok(None)) | Ok(Err(_)) => {
                    break Err("ai: the agent closed its command channel".to_string());
                }
                Err(_) => {
                    break Err("ai: the agent did not report its commands in time".to_string());
                }
            };
            let Ok(value) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if apply_commands_update(&value, &mut commands) {
                break Ok(AcpAgentCommands { commands });
            }
        }
    };
    session.shutdown().await;
    outcome
}

/// Applies one `available_commands_update` notification, returning true when
/// the notification matched (even if it carried no commands).
fn apply_commands_update(value: &Value, commands: &mut Vec<AcpCommand>) -> bool {
    let Some(update) = value.pointer("/params/update") else {
        return false;
    };
    if update.get("sessionUpdate").and_then(Value::as_str) != Some("available_commands_update") {
        return false;
    }
    if let Some(entries) = update.get("availableCommands").and_then(Value::as_array) {
        for entry in entries {
            let Some(name) = entry
                .get("name")
                .and_then(Value::as_str)
                .and_then(sanitize_command_name)
            else {
                continue;
            };
            if commands.iter().any(|command| command.name == name) {
                continue;
            }
            commands.push(AcpCommand {
                name,
                description: sanitize_command_description(
                    entry
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or(""),
                ),
            });
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn command_names_are_restricted_to_a_slug_alphabet() {
        assert_eq!(
            sanitize_command_name(" review "),
            Some("review".to_string())
        );
        assert_eq!(
            sanitize_command_name("build.release_v2"),
            Some("build.release_v2".to_string())
        );
        for invalid in [
            "",
            " ",
            "/clear",
            "two words",
            "line\nbreak",
            "emoji🙂",
            "-flag",
        ] {
            assert_eq!(sanitize_command_name(invalid), None, "{invalid:?}");
        }
        assert_eq!(sanitize_command_name(&"a".repeat(65)), None);
    }

    #[test]
    fn commands_update_accepts_valid_entries_and_skips_invalid_ones() {
        let value = json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {"update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [
                    {"name": "review", "description": "Review changes"},
                    {"name": "bad name", "description": "dropped"},
                    {"name": "review", "description": "duplicate"}
                ]
            }}
        });
        let mut commands = Vec::new();
        assert!(apply_commands_update(&value, &mut commands));
        assert_eq!(commands.len(), 1);
        assert_eq!(commands[0].name, "review");
        assert_eq!(commands[0].description, "Review changes");
        let unrelated = json!({"params": {"update": {"sessionUpdate": "agent_message_chunk"}}});
        assert!(!apply_commands_update(&unrelated, &mut commands));
    }
}
