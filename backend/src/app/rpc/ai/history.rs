//! AI assistant conversation history RPCs (`ai/history/*`), stored per server
//! key by [`crate::features::ai_assistant::history`].

use super::*;
use crate::features::ai_assistant::history;

impl Plugin {
    pub(super) fn ai_history_rpc(&self, method: &str, params: Value) -> Result<Value, String> {
        match method {
            "ai/history/list" => {
                let server_key = required_string(&params, "serverKey")?;
                let sessions = history::list(&plugin_data_dir(), server_key)?;
                Ok(json!({ "sessions": sessions }))
            }
            "ai/history/get" => {
                let server_key = required_string(&params, "serverKey")?;
                let id = required_string(&params, "id")?;
                let session = history::get(&plugin_data_dir(), server_key, id)?;
                Ok(json!({ "session": session }))
            }
            "ai/history/save" => {
                let server_key = required_string(&params, "serverKey")?;
                let session = params
                    .get("session")
                    .cloned()
                    .ok_or_else(|| "ai: session is required".to_string())?;
                let saved = history::save(&plugin_data_dir(), server_key, session)?;
                Ok(json!({ "ok": true, "session": saved }))
            }
            "ai/history/delete" => {
                let server_key = required_string(&params, "serverKey")?;
                let id = required_string(&params, "id")?;
                let deleted = history::delete(&plugin_data_dir(), server_key, id)?;
                Ok(json!({ "deleted": deleted }))
            }
            _ => Err(format!("Method not found: {method}")),
        }
    }
}
