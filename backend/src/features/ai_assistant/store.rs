//! Persistence for user-defined local agents (the "custom CLI" row of the
//! Local Agent configuration dialog).
//!
//! Stored as one JSON document in the plugin data dir
//! (`ai-agents.json`, atomic tmp+rename). Validation is deliberately strict
//! because these entries are later spawned as processes by the probe: no
//! control characters, bounded lengths, bounded count, and only `custom-*`
//! ids can be edited or deleted (built-in catalog entries are code).

use std::path::Path;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

const STORE_FILE: &str = "ai-agents.json";
/// Serialises read-modify-write passes from concurrent RPC calls.
static STORE_LOCK: Mutex<()> = Mutex::new(());
const STORE_VERSION: u32 = 1;
pub(crate) const MAX_CUSTOM_AGENTS: usize = 20;
pub(crate) const MAX_NAME_CHARS: usize = 64;
pub(crate) const MAX_COMMAND_CHARS: usize = 512;
pub(crate) const MAX_ARGS_CHARS: usize = 256;

/// One persisted custom agent. `command` is an executable name (resolved on
/// `PATH`) or an absolute path; `args` is split on whitespace at probe time
/// and is never passed through a shell.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CustomAgent {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) command: String,
    #[serde(default)]
    pub(crate) args: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct StoreFile {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    agents: Vec<CustomAgent>,
}

/// Fields accepted from `ai/agents/custom/save`.
pub(crate) struct CustomAgentInput {
    pub(crate) id: Option<String>,
    pub(crate) name: String,
    pub(crate) command: String,
    pub(crate) args: String,
}

/// Reads the store; missing or corrupt files degrade to an empty list so a
/// bad edit can never lock the user out of the configuration dialog.
pub(crate) fn load(data_dir: &Path) -> Vec<CustomAgent> {
    let Ok(text) = std::fs::read_to_string(data_dir.join(STORE_FILE)) else {
        return Vec::new();
    };
    let Ok(file) = serde_json::from_str::<StoreFile>(&text) else {
        return Vec::new();
    };
    file.agents
        .into_iter()
        .filter(|agent| {
            is_custom_id(&agent.id)
                && valid_text(&agent.name, MAX_NAME_CHARS)
                && valid_text(&agent.command, MAX_COMMAND_CHARS)
                && (agent.args.trim().is_empty() || valid_text(&agent.args, MAX_ARGS_CHARS))
        })
        .take(MAX_CUSTOM_AGENTS)
        .collect()
}

/// Creates a new custom agent or updates an existing one, returning the
/// stored list.
pub(crate) fn save(data_dir: &Path, input: CustomAgentInput) -> Result<Vec<CustomAgent>, String> {
    let _guard = STORE_LOCK
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    let name = validate_field("name", &input.name, MAX_NAME_CHARS)?;
    let command = validate_field("command", &input.command, MAX_COMMAND_CHARS)?;
    let args = if input.args.trim().is_empty() {
        String::new()
    } else {
        validate_field("args", &input.args, MAX_ARGS_CHARS)?
    };
    let mut agents = load(data_dir);
    match input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        Some(id) => {
            if !is_custom_id(id) {
                return Err("ai: the built-in catalog cannot be edited".to_string());
            }
            let Some(existing) = agents.iter_mut().find(|agent| agent.id == id) else {
                return Err("ai: custom agent not found".to_string());
            };
            existing.name = name;
            existing.command = command;
            existing.args = args;
        }
        None => {
            if agents.len() >= MAX_CUSTOM_AGENTS {
                return Err(format!(
                    "ai: at most {MAX_CUSTOM_AGENTS} custom agents can be configured"
                ));
            }
            agents.push(CustomAgent {
                id: format!("custom-{}", uuid::Uuid::new_v4()),
                name,
                command,
                args,
            });
        }
    }
    write_store(data_dir, &agents)?;
    Ok(agents)
}

/// Removes a custom agent by id, returning the remaining list.
pub(crate) fn delete(data_dir: &Path, id: &str) -> Result<Vec<CustomAgent>, String> {
    let _guard = STORE_LOCK
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    let id = id.trim();
    if !is_custom_id(id) {
        return Err("ai: the built-in catalog cannot be deleted".to_string());
    }
    let mut agents = load(data_dir);
    let before = agents.len();
    agents.retain(|agent| agent.id != id);
    if agents.len() == before {
        return Err("ai: custom agent not found".to_string());
    }
    write_store(data_dir, &agents)?;
    Ok(agents)
}

fn validate_field(field: &str, raw: &str, max_chars: usize) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty() {
        return Err(format!("ai: {field} is required"));
    }
    if value.chars().count() > max_chars {
        return Err(format!("ai: {field} exceeds {max_chars} characters"));
    }
    if value.chars().any(char::is_control) {
        return Err(format!("ai: {field} contains a control character"));
    }
    Ok(value.to_string())
}

fn valid_text(value: &str, max_chars: usize) -> bool {
    let trimmed = value.trim();
    !trimmed.is_empty()
        && trimmed.chars().count() <= max_chars
        && !trimmed.chars().any(char::is_control)
}

fn is_custom_id(id: &str) -> bool {
    id.starts_with("custom-")
        && id.len() > "custom-".len()
        && id.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '-' || character == '_'
        })
}

fn write_store(data_dir: &Path, agents: &[CustomAgent]) -> Result<(), String> {
    std::fs::create_dir_all(data_dir)
        .map_err(|error| format!("ai: failed to create data dir: {error}"))?;
    let file = StoreFile {
        version: STORE_VERSION,
        agents: agents.to_vec(),
    };
    let text = serde_json::to_string_pretty(&file)
        .map_err(|error| format!("ai: failed to encode custom agents: {error}"))?;
    let path = data_dir.join(STORE_FILE);
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text)
        .map_err(|error| format!("ai: failed to write {}: {error}", tmp.display()))?;
    std::fs::rename(&tmp, &path)
        .map_err(|error| format!("ai: failed to save {}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(name: &str, command: &str, args: &str) -> CustomAgentInput {
        CustomAgentInput {
            id: None,
            name: name.to_string(),
            command: command.to_string(),
            args: args.to_string(),
        }
    }

    #[test]
    fn save_load_update_delete_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        assert!(load(dir.path()).is_empty());
        let saved = save(
            dir.path(),
            input(" My Agent ", " my-agent ", " acp --flag "),
        )
        .unwrap();
        assert_eq!(saved.len(), 1);
        let id = saved[0].id.clone();
        assert!(id.starts_with("custom-"));
        assert_eq!(saved[0].name, "My Agent");
        assert_eq!(saved[0].command, "my-agent");
        assert_eq!(saved[0].args, "acp --flag");
        assert_eq!(load(dir.path()), saved);

        let updated = save(
            dir.path(),
            CustomAgentInput {
                id: Some(id.clone()),
                name: "Renamed".to_string(),
                command: "/usr/local/bin/agent".to_string(),
                args: String::new(),
            },
        )
        .unwrap();
        assert_eq!(updated.len(), 1);
        assert_eq!(updated[0].id, id);
        assert_eq!(updated[0].name, "Renamed");
        assert_eq!(updated[0].command, "/usr/local/bin/agent");

        let remaining = delete(dir.path(), &id).unwrap();
        assert!(remaining.is_empty());
        assert!(load(dir.path()).is_empty());
    }

    #[test]
    fn validation_refuses_empty_oversized_and_control_characters() {
        let dir = tempfile::tempdir().unwrap();
        assert!(save(dir.path(), input("", "cmd", "")).is_err());
        assert!(save(dir.path(), input("name", "  ", "")).is_err());
        assert!(save(dir.path(), input("name", "cmd\nrm -rf /", "")).is_err());
        assert!(save(dir.path(), input("name", "cmd", "arg\u{0}")).is_err());
        assert!(save(dir.path(), input(&"n".repeat(65), "cmd", "")).is_err());
        assert!(save(dir.path(), input("name", &"c".repeat(513), "")).is_err());
        assert!(save(dir.path(), input("name", "cmd", &"a".repeat(257))).is_err());
    }

    #[test]
    fn builtin_ids_cannot_be_edited_or_deleted() {
        let dir = tempfile::tempdir().unwrap();
        assert!(save(
            dir.path(),
            CustomAgentInput {
                id: Some("opencode".to_string()),
                name: "Hijack".to_string(),
                command: "cmd".to_string(),
                args: String::new(),
            }
        )
        .is_err());
        assert!(delete(dir.path(), "opencode").is_err());
        assert!(delete(dir.path(), "custom-missing").is_err());
    }

    #[test]
    fn corrupt_store_degrades_to_empty_and_cap_is_enforced() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(STORE_FILE), "{not json").unwrap();
        assert!(load(dir.path()).is_empty());
        for index in 0..MAX_CUSTOM_AGENTS {
            save(dir.path(), input(&format!("Agent {index}"), "cmd", "")).unwrap();
        }
        assert!(save(dir.path(), input("One too many", "cmd", "")).is_err());
        assert_eq!(load(dir.path()).len(), MAX_CUSTOM_AGENTS);
    }
}
