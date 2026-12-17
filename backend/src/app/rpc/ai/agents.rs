//! Local CLI agent catalog RPCs (`ai/agents/*`): detection on the DBX host,
//! connection verification, and custom agent add/remove. Local agents power
//! the chat from this machine; their tool calls execute in the current
//! workbench session through `ai/tool/exec`.

use super::*;
use crate::features::ai_assistant::agents;
use crate::features::ai_assistant::store::{self, CustomAgentInput};

impl Plugin {
    pub(super) fn ai_agents_rpc(&self, method: &str, params: Value) -> Result<Value, String> {
        match method {
            "ai/agents/detect" => {
                let force = params
                    .get("refresh")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let custom = store::load(&plugin_data_dir());
                let list = self
                    .runtime
                    .block_on(agents::detect(&self.ai.agents, force, &custom));
                Ok(json!({ "agents": list }))
            }
            "ai/agents/verify" => {
                let id = required_string(&params, "id")?;
                let custom = store::load(&plugin_data_dir());
                let result = self.runtime.block_on(agents::verify(&custom, id))?;
                Ok(json!(result))
            }
            "ai/agents/custom/save" => {
                let input = CustomAgentInput {
                    id: params.get("id").and_then(Value::as_str).map(str::to_string),
                    name: required_string(&params, "name")?.to_string(),
                    command: required_string(&params, "command")?.to_string(),
                    args: params
                        .get("args")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                };
                store::save(&plugin_data_dir(), input)?;
                let custom = store::load(&plugin_data_dir());
                let list = self
                    .runtime
                    .block_on(agents::detect(&self.ai.agents, true, &custom));
                Ok(json!({ "agents": list }))
            }
            "ai/agents/custom/delete" => {
                let id = required_string(&params, "id")?;
                store::delete(&plugin_data_dir(), id)?;
                let custom = store::load(&plugin_data_dir());
                let list = self
                    .runtime
                    .block_on(agents::detect(&self.ai.agents, true, &custom));
                Ok(json!({ "agents": list }))
            }
            _ => Err(format!("Method not found: {method}")),
        }
    }
}
