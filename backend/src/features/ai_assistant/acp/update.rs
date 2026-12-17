//! Pure mapping of ACP `session/update` notifications into the panel snapshot
//! (streaming text, tool cards, titles). Split from the actor for file budget.

use serde_json::Value;

use super::{AcpSnapshot, AcpToolWire};

const MAX_TEXT_BYTES: usize = 128 * 1024;
const MAX_TOOL_OUTPUT_BYTES: usize = 32 * 1024;

pub(super) fn apply_update(snapshot: &mut AcpSnapshot, update: &Value) {
    match update
        .get("sessionUpdate")
        .and_then(Value::as_str)
        .unwrap_or("")
    {
        "agent_message_chunk" => {
            if let Some(text) = update.pointer("/content/text").and_then(Value::as_str) {
                let allowed = MAX_TEXT_BYTES.saturating_sub(snapshot.text.len());
                if allowed > 0 {
                    let mut end = text.len().min(allowed);
                    while end > 0 && !text.is_char_boundary(end) {
                        end -= 1;
                    }
                    snapshot.text.push_str(&text[..end]);
                }
            }
        }
        "session_info_update" => {
            if let Some(title) = update
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|title| !title.is_empty())
            {
                snapshot.title = Some(title.to_string());
            }
        }
        "tool_call" | "tool_call_update" => {
            let Some(id) = update.get("toolCallId").and_then(Value::as_str) else {
                return;
            };
            let existing = snapshot.tools.iter().find(|tool| tool.id == id).cloned();
            let title = update
                .get("title")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    update
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .or_else(|| existing.as_ref().map(|tool| tool.title.clone()))
                .unwrap_or_else(|| "tool".to_string());
            let command = update
                .pointer("/rawInput/command")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .map(str::to_string)
                .or_else(|| existing.as_ref().map(|tool| tool.command.clone()))
                .unwrap_or_default();
            let kind = update
                .get("kind")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| existing.as_ref().map(|tool| tool.kind.clone()))
                .unwrap_or_default();
            let status = match update.get("status").and_then(Value::as_str) {
                Some("pending") | Some("in_progress") => "running".to_string(),
                Some("completed") => "ok".to_string(),
                Some("failed") | Some("error") => "error".to_string(),
                _ => existing
                    .as_ref()
                    .map(|tool| tool.status.clone())
                    .unwrap_or_else(|| "running".to_string()),
            };
            let exit_code = update
                .pointer("/rawOutput/metadata/exit")
                .and_then(Value::as_i64)
                .and_then(|code| i32::try_from(code).ok());
            let content_text = content_text(update);
            let output = if content_text.is_empty() {
                existing
                    .as_ref()
                    .map(|tool| tool.output.clone())
                    .unwrap_or_default()
            } else {
                content_text
            };
            upsert_tool(
                &mut snapshot.tools,
                id,
                &title,
                &command,
                &status,
                exit_code,
                &output,
                &kind,
            );
        }
        _ => {}
    }
}

fn content_text(update: &Value) -> String {
    let Some(entries) = update.get("content").and_then(Value::as_array) else {
        return String::new();
    };
    let mut parts = Vec::new();
    for entry in entries {
        if let Some(text) = entry.pointer("/content/text").and_then(Value::as_str) {
            parts.push(text.to_string());
        } else if let Some(text) = entry.get("text").and_then(Value::as_str) {
            parts.push(text.to_string());
        }
    }
    clip_bytes(&parts.join(""), MAX_TOOL_OUTPUT_BYTES)
}

fn clip_bytes(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut end = max;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
}

#[allow(clippy::too_many_arguments)]
pub(super) fn upsert_tool(
    tools: &mut Vec<AcpToolWire>,
    id: &str,
    title: &str,
    command: &str,
    status: &str,
    exit_code: Option<i32>,
    output: &str,
    kind: &str,
) {
    if let Some(tool) = tools.iter_mut().find(|tool| tool.id == id) {
        tool.title = title.to_string();
        if !command.is_empty() {
            tool.command = command.to_string();
        }
        tool.status = status.to_string();
        if exit_code.is_some() {
            tool.exit_code = exit_code;
        }
        if !output.is_empty() {
            tool.output = clip_bytes(output, MAX_TOOL_OUTPUT_BYTES);
        }
        if !kind.is_empty() {
            tool.kind = kind.to_string();
        }
        return;
    }
    tools.push(AcpToolWire {
        id: id.to_string(),
        title: title.to_string(),
        command: command.to_string(),
        status: status.to_string(),
        exit_code,
        output: clip_bytes(output, MAX_TOOL_OUTPUT_BYTES),
        kind: kind.to_string(),
    });
}
