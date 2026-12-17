//! Local ACP agent chat RPCs (`ai/acp/*`): start/poll a turn, resolve a
//! permission request, cancel, and reset the per-key agent session.
//!
//! Local agents act as a text-only planner for the assistant loop: their tool
//! calls are ignored/denied, and real commands execute in the current
//! workbench session through the host permission gate (`ai/tool/exec`).

use super::*;
use crate::features::ai_assistant::acp::{self, AcpTarget, MAX_PROMPT_BYTES};
use crate::features::ai_assistant::agents;
use crate::features::ai_assistant::protocol::PermissionMode;
use crate::features::ai_assistant::store;

/// Tools disabled for the OpenCode planner process (local side effects must
/// never happen; commands go through the host gate on the workbench session).
const OPENCODE_DISABLED_TOOLS: &[&str] = &[
    "bash",
    "read",
    "edit",
    "write",
    "glob",
    "grep",
    "list",
    "webfetch",
    "websearch",
    "task",
    "todowrite",
    "todoread",
    "skill",
    "lsp",
    "apply_patch",
    "question",
    "execute",
    "patch",
    "multiedit",
    "batch",
];

impl Plugin {
    pub(super) fn ai_acp_rpc(&self, method: &str, params: Value) -> Result<Value, String> {
        match method {
            "ai/acp/prompt" => self.runtime.block_on(self.ai_acp_prompt(params)),
            "ai/acp/models" => self.runtime.block_on(self.ai_acp_models(params)),
            "ai/acp/commands" => self.runtime.block_on(self.ai_acp_commands(params)),
            "ai/acp/poll" => {
                let key = required_string(&params, "key")?;
                let turn_id = required_string(&params, "turnId")?;
                let snapshot = self.ai.acp.snapshot(key, turn_id)?;
                Ok(json!(snapshot))
            }
            "ai/acp/resolve" => {
                let key = required_string(&params, "key")?;
                let turn_id = required_string(&params, "turnId")?;
                let challenge_id = required_string(&params, "challengeId")?;
                let decision = required_string(&params, "decision")?;
                if decision != "approve" && decision != "deny" {
                    return Err("ai: decision must be 'approve' or 'deny'".to_string());
                }
                self.ai
                    .acp
                    .resolve(key, turn_id, challenge_id, decision == "approve")?;
                Ok(json!({ "ok": true }))
            }
            "ai/acp/cancel" => {
                let key = required_string(&params, "key")?;
                self.ai.acp.cancel(key);
                Ok(json!({ "ok": true }))
            }
            "ai/acp/reset" => {
                let key = required_string(&params, "key")?;
                self.ai.acp.reset(key);
                Ok(json!({ "ok": true }))
            }
            _ => Err(format!("Method not found: {method}")),
        }
    }

    async fn ai_acp_prompt(&self, params: Value) -> Result<Value, String> {
        let key = required_string(&params, "key")?;
        let agent_id = required_string(&params, "agentId")?;
        let text = required_string(&params, "text")?;
        if text.trim().is_empty() || text.len() > MAX_PROMPT_BYTES {
            return Err("ai: prompt is empty or too large".to_string());
        }
        let mode = PermissionMode::parse(required_string(&params, "mode")?)
            .ok_or_else(|| "ai: unknown permission mode".to_string())?;
        let model = params
            .get("model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|model| !model.is_empty())
            .map(str::to_string);
        let custom = store::load(&plugin_data_dir());
        let (label, target, workspace) = self.prepare_local_planner(agent_id, &custom)?;

        let turn_id = self
            .ai
            .acp
            .start_turn(
                key,
                agent_id,
                label,
                target,
                text.to_string(),
                mode,
                workspace.project_dir,
                true,
                model,
            )
            .await?;
        Ok(json!({ "turnId": turn_id }))
    }

    async fn ai_acp_models(&self, params: Value) -> Result<Value, String> {
        let agent_id = required_string(&params, "agentId")?;
        let custom = store::load(&plugin_data_dir());
        let (_label, target, workspace) = self.prepare_local_planner(agent_id, &custom)?;
        let models = acp::probe_models(target, &workspace.project_dir).await?;
        Ok(json!(models))
    }

    async fn ai_acp_commands(&self, params: Value) -> Result<Value, String> {
        let agent_id = required_string(&params, "agentId")?;
        let custom = store::load(&plugin_data_dir());
        let (_label, target, workspace) = self.prepare_local_planner(agent_id, &custom)?;
        let commands = acp::probe_commands(target, &workspace.project_dir).await?;
        Ok(json!(commands))
    }

    /// Resolves a local planner agent into an isolated launch target. Only
    /// OpenCode is supported for now because its config can fully disable tools.
    fn prepare_local_planner(
        &self,
        agent_id: &str,
        custom: &[store::CustomAgent],
    ) -> Result<(String, AcpTarget, OpencodeWorkspace), String> {
        if agent_id != "opencode" {
            return Err(
                "ai: only OpenCode is supported as a local planner right now; choose OpenCode or the built-in agent"
                    .to_string(),
            );
        }
        // OpenCode discovers its global config under $XDG_CONFIG_HOME/opencode.
        // Point XDG_CONFIG_HOME at a dedicated workspace containing only a
        // provider/model config (no MCP servers, plugins, instructions or custom
        // agents) and run in an empty project dir with every built-in tool
        // denied, so the process is a pure text planner with no local tools.
        let workspace = self.prepare_opencode_workspace()?;
        let (label, program, args) = agents::resolve_launch(agent_id, custom)?;
        let target = AcpTarget::Local {
            program,
            args,
            env: vec![
                ("XDG_CONFIG_HOME".to_string(), workspace.config_home.clone()),
                (
                    "OPENCODE_DISABLE_PROJECT_CONFIG".to_string(),
                    "1".to_string(),
                ),
            ],
        };
        Ok((label, target, workspace))
    }

    /// Creates/reuses the isolated OpenCode planner workspace and config.
    fn prepare_opencode_workspace(&self) -> Result<OpencodeWorkspace, String> {
        let root = plugin_data_dir().join("ai-opencode-workspace");
        let config_home = root.join("config");
        let config_dir = config_home.join("opencode");
        let project_dir = root.join("project");
        for dir in [&config_dir, &project_dir] {
            std::fs::create_dir_all(dir)
                .map_err(|error| format!("ai: failed to create agent workspace: {error}"))?;
        }
        let base = read_user_opencode_config();
        let config = opencode_planner_config(&base);
        let path = config_dir.join("opencode.json");
        let text = serde_json::to_string_pretty(&config)
            .map_err(|error| format!("ai: failed to encode agent config: {error}"))?;
        let unchanged = std::fs::read_to_string(&path)
            .map(|current| current == text)
            .unwrap_or(false);
        if !unchanged {
            std::fs::write(&path, text)
                .map_err(|error| format!("ai: failed to write agent config: {error}"))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
            }
        }
        Ok(OpencodeWorkspace {
            config_home: config_home.to_string_lossy().into_owned(),
            project_dir: project_dir.to_string_lossy().into_owned(),
        })
    }
}

struct OpencodeWorkspace {
    config_home: String,
    project_dir: String,
}

/// Reads the user's global OpenCode config (provider/model definitions) without
/// letting MCP servers, plugins, instructions paths or custom agents leak in.
fn read_user_opencode_config() -> Value {
    if let Some(path) = std::env::var_os("OPENCODE_CONFIG") {
        if let Ok(text) = std::fs::read_to_string(std::path::PathBuf::from(path)) {
            if let Some(value) = parse_json_config(&text) {
                return value;
            }
        }
    }
    if let Some(text) = std::env::var_os("OPENCODE_CONFIG_CONTENT") {
        if let Some(text) = text.to_str() {
            if let Some(value) = parse_json_config(text) {
                return value;
            }
        }
    }
    let base_dir = std::env::var_os("OPENCODE_CONFIG_DIR")
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::var_os("XDG_CONFIG_HOME")
                .map(|dir| std::path::PathBuf::from(dir).join("opencode"))
        })
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(|home| {
                    std::path::PathBuf::from(home)
                        .join(".config")
                        .join("opencode")
                })
        });
    let Some(base_dir) = base_dir else {
        return Value::Null;
    };
    for name in ["opencode.json", "config.json", "opencode.jsonc"] {
        let path = base_dir.join(name);
        if let Ok(text) = std::fs::read_to_string(path) {
            if let Some(value) = parse_json_config(&text) {
                return value;
            }
        }
    }
    Value::Null
}

/// Parses plain JSON or JSONC (comments + trailing commas) used by `opencode.jsonc`.
fn parse_json_config(text: &str) -> Option<Value> {
    let text = text.trim_start_matches('\u{feff}');
    if let Ok(value) = serde_json::from_str::<Value>(text) {
        return Some(value);
    }
    let stripped = strip_jsonc(text);
    serde_json::from_str::<Value>(&stripped).ok()
}

fn strip_jsonc(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut no_comments = String::with_capacity(input.len());
    let mut i = 0;
    let mut in_string = false;
    let mut escape = false;
    while i < chars.len() {
        let ch = chars[i];
        if in_string {
            no_comments.push(ch);
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            no_comments.push(ch);
            i += 1;
            continue;
        }
        if ch == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            i += 2;
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if ch == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(chars.len());
            continue;
        }
        no_comments.push(ch);
        i += 1;
    }
    let chars: Vec<char> = no_comments.chars().collect();
    let mut out = String::with_capacity(no_comments.len());
    let mut in_string = false;
    let mut escape = false;
    for (index, ch) in chars.iter().copied().enumerate() {
        if in_string {
            out.push(ch);
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        if ch == '"' {
            in_string = true;
            out.push(ch);
            continue;
        }
        if ch == ',' {
            let mut next = index + 1;
            while next < chars.len() && chars[next].is_whitespace() {
                next += 1;
            }
            if next < chars.len() && (chars[next] == '}' || chars[next] == ']') {
                continue;
            }
        }
        out.push(ch);
    }
    out
}

/// Builds the planner config: keep only provider/model settings, deny every
/// built-in tool on both primary agents, and drop MCP/plugins/custom agents.
fn opencode_planner_config(base: &Value) -> Value {
    let mut config = serde_json::Map::new();
    config.insert(
        "$schema".to_string(),
        json!("https://opencode.ai/config.json"),
    );
    for key in ["providers", "provider", "model", "small_model"] {
        if let Some(value) = base.get(key).filter(|value| !value.is_null()) {
            config.insert(key.to_string(), value.clone());
        }
    }
    let mut tools = serde_json::Map::new();
    for tool in OPENCODE_DISABLED_TOOLS {
        tools.insert((*tool).to_string(), Value::Bool(false));
    }
    let agent_tools = Value::Object(tools);
    config.insert(
        "agent".to_string(),
        json!({
            "build": { "tools": agent_tools },
            "plan": { "tools": agent_tools },
        }),
    );
    Value::Object(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opencode_planner_config_isolates_tools_mcp_and_plugins() {
        let base = json!({
            "providers": { "magpie": { "name": "magpie" } },
            "provider": { "legacy": { "name": "Legacy" } },
            "model": "magpie/free",
            "mcp": { "servers": { "computer-use": { "type": "local", "command": ["x"] } } },
            "plugins": ["evil-plugin"],
            "instructions": ["/etc/passwd"],
            "agents": { "custom": { "mode": "primary" } },
            "default_agent": "custom"
        });
        let config = opencode_planner_config(&base);
        assert_eq!(config["providers"]["magpie"]["name"], "magpie");
        assert_eq!(config["model"], "magpie/free");
        assert!(config.get("instructions").is_none());
        assert!(config.get("agents").is_none());
        assert!(config.get("default_agent").is_none());
        assert!(config.get("mcp").is_none());
        assert!(config.get("plugins").is_none());
        assert!(config.get("plugin").is_none());
        assert_eq!(config["provider"]["legacy"]["name"], "Legacy");
        for agent in ["build", "plan"] {
            assert_eq!(config["agent"][agent]["tools"]["bash"], false);
            assert_eq!(config["agent"][agent]["tools"]["read"], false);
            assert_eq!(config["agent"][agent]["tools"]["edit"], false);
            assert_eq!(config["agent"][agent]["tools"]["question"], false);
        }
    }

    #[test]
    fn jsonc_config_supports_comments_and_trailing_commas() {
        let text = r#"{
            // provider list
            "providers": { "magpie": { "name": "http://not-a-comment" } },
            /* block
               comment */
            "model": "magpie/free",
            "plugins": ["x",],
        }"#;
        let value = parse_json_config(text).expect("jsonc parses");
        assert_eq!(value["providers"]["magpie"]["name"], "http://not-a-comment");
        assert_eq!(value["model"], "magpie/free");
        assert_eq!(value["plugins"][0], "x");
        let config = opencode_planner_config(&value);
        assert!(config.get("plugins").is_none());
    }
}
