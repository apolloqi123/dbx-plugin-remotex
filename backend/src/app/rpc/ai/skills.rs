//! Local skill RPCs (`ai/skills/*`): list SKILL.md files on the DBX host and
//! read one selected skill body for prompt injection.

use super::*;
use crate::features::ai_assistant::{context, skills};
use std::path::PathBuf;

impl Plugin {
    pub(super) fn ai_skills_rpc(&self, method: &str, params: Value) -> Result<Value, String> {
        match method {
            "ai/skills/list" => {
                let home = context::home_dir()
                    .ok_or_else(|| "ai: could not resolve the home directory".to_string())?;
                let project = params
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(PathBuf::from)
                    .filter(|path| path.is_absolute() && path.is_dir());
                Ok(skills::scan(&home, project.as_deref()))
            }
            "ai/skills/read" => {
                let home = context::home_dir()
                    .ok_or_else(|| "ai: could not resolve the home directory".to_string())?;
                let project = params
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(PathBuf::from)
                    .filter(|path| path.is_absolute() && path.is_dir());
                let path = required_string(&params, "path")?;
                skills::read(&home, project.as_deref(), path)
            }
            _ => Err(format!("Method not found: {method}")),
        }
    }
}
