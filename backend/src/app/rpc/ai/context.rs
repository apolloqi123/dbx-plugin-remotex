//! AI context attachment RPCs (`ai/context/*`): browse and read one file from
//! the current workbench session (SSH) or the DBX host (local shell).

use super::*;
use crate::features::ai_assistant::context;

impl Plugin {
    pub(super) fn ai_context_rpc(&self, method: &str, params: Value) -> Result<Value, String> {
        match method {
            "ai/context/list" => self.ai_context_list(params),
            "ai/context/read" => self.ai_context_read(params),
            _ => Err(format!("Method not found: {method}")),
        }
    }

    fn ai_context_list(&self, params: Value) -> Result<Value, String> {
        let kind = required_string(&params, "target")?;
        let path = params
            .get("path")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty());
        match kind {
            "local" => {
                let cwd = params.get("cwd").and_then(Value::as_str);
                context::list_local_dir(path, cwd)
            }
            "ssh" => {
                let session_id = required_string(&params, "sessionId")?;
                let cwd = params
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| value.starts_with('/'))
                    .map(str::to_string);
                let home = self
                    .runtime
                    .block_on(self.ssh.sftp_home(session_id))
                    .unwrap_or_else(|_| "/".to_string());
                let encoding = self.resolve_sftp_encoding(session_id);
                // Start at the terminal's current directory (when known) so
                // opening `@` does not list a huge home directory first.
                let initial = path
                    .map(str::to_string)
                    .or(cwd)
                    .unwrap_or_else(|| home.clone());
                let (dir, entries) = match self.runtime.block_on(
                    self.ssh
                        .sftp_list_path(session_id, &initial, false, encoding),
                ) {
                    Ok(entries) => (initial, entries),
                    Err(_) if path.is_none() && initial != home => {
                        let entries = self.runtime.block_on(
                            self.ssh.sftp_list_path(session_id, &home, false, encoding),
                        )?;
                        (home.clone(), entries)
                    }
                    Err(error) => return Err(error),
                };
                let mut out = Vec::new();
                for entry in entries {
                    if entry.name == "." || entry.name == ".." {
                        continue;
                    }
                    if out.len() >= context::MAX_CONTEXT_ENTRIES {
                        break;
                    }
                    let is_dir = entry.kind == "directory";
                    // `uri` carries the wire path in latin-1 mode; joining the
                    // display name would lose the raw byte round-trip.
                    let path = entry
                        .uri
                        .strip_prefix("sftp:")
                        .map(str::to_string)
                        .unwrap_or_else(|| context::posix_join(&dir, &entry.name));
                    out.push(json!({
                        "name": entry.name,
                        "path": path,
                        "isDir": is_dir,
                        "size": if is_dir { None } else { entry.size },
                    }));
                }
                Ok(json!({
                    "path": dir,
                    "parent": context::posix_parent(&dir),
                    "home": home,
                    "entries": out,
                }))
            }
            other => Err(format!("ai: unknown target '{other}'")),
        }
    }

    fn ai_context_read(&self, params: Value) -> Result<Value, String> {
        let kind = required_string(&params, "target")?;
        let path = required_string(&params, "path")?;
        let max_bytes = params
            .get("maxBytes")
            .and_then(Value::as_u64)
            .map(|value| value as usize)
            .unwrap_or(context::DEFAULT_READ_BYTES)
            .clamp(1024, context::MAX_READ_BYTES);
        match kind {
            "local" => context::read_local_file(path, max_bytes),
            "ssh" => {
                let session_id = required_string(&params, "sessionId")?;
                let encoding = self.resolve_sftp_encoding(session_id);
                let data = if encoding == crate::filesystem::sftp::name::NameEncoding::Latin1 {
                    // Mirror `sftp/read`: the wire path is unescaped to raw
                    // bytes inside `raw_read_chunk`, so non-UTF-8 names work.
                    self.runtime.block_on(self.ssh.raw_read_chunk(
                        session_id,
                        path,
                        0,
                        max_bytes.saturating_add(1) as u32,
                    ))?
                } else {
                    self.runtime
                        .block_on(self.ssh.sftp_read_path(
                            session_id,
                            path,
                            0,
                            max_bytes.saturating_add(1),
                        ))?
                        .0
                };
                context::text_value(data, max_bytes)
            }
            other => Err(format!("ai: unknown target '{other}'")),
        }
    }
}
