//! Per-server conversation history for the AI assistant panel.
//!
//! One atomic JSON document (`ai-history.json`) keyed by server key (the SSH
//! connection id, or `local` for the local shell workbench), so each server
//! lists and resumes only its own conversations. The frontend owns the
//! message schema; this module validates bounds (ids, titles, message count,
//! serialized size), computes list previews, and caps storage (per-server and
//! global session counts, plus server count) by evicting the oldest entries.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

const STORE_FILE: &str = "ai-history.json";
const STORE_VERSION: u32 = 1;
pub(crate) const MAX_SERVERS: usize = 64;
pub(crate) const MAX_SESSIONS_PER_SERVER: usize = 30;
pub(crate) const MAX_TOTAL_SESSIONS: usize = 240;
pub(crate) const MAX_MESSAGES_PER_SESSION: usize = 200;
pub(crate) const MAX_SESSION_BYTES: usize = 128 * 1024;
const MAX_TITLE_CHARS: usize = 200;
const MAX_PREVIEW_CHARS: usize = 120;
const MAX_ID_CHARS: usize = 128;
const MAX_SERVER_KEY_CHARS: usize = 128;

/// Serialises read-modify-write passes from concurrent RPC calls.
static STORE_LOCK: Mutex<()> = Mutex::new(());

/// One persisted conversation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Conversation {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) created_at: u64,
    pub(crate) updated_at: u64,
    pub(crate) messages: Vec<Value>,
}

/// List-row projection (no message bodies).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConversationMeta {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) preview: String,
    pub(crate) created_at: u64,
    pub(crate) updated_at: u64,
    pub(crate) message_count: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionInput {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    created_at: u64,
    messages: Vec<Value>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct StoreFile {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    servers: BTreeMap<String, Vec<Conversation>>,
}

/// Lists one server's conversations, newest first.
pub(crate) fn list(data_dir: &Path, server_key: &str) -> Result<Vec<ConversationMeta>, String> {
    let key = validate_server_key(server_key)?;
    let store = load_store(data_dir);
    let mut sessions = store.servers.get(&key).cloned().unwrap_or_default();
    sessions.sort_by(|left, right| {
        right
            .updated_at
            .cmp(&left.updated_at)
            .then_with(|| left.id.cmp(&right.id))
    });
    Ok(sessions
        .into_iter()
        .map(|session| ConversationMeta {
            id: session.id,
            title: session.title,
            preview: preview_of(&session.messages),
            created_at: session.created_at,
            updated_at: session.updated_at,
            message_count: session.messages.len(),
        })
        .collect())
}

/// Loads one conversation for a server.
pub(crate) fn get(
    data_dir: &Path,
    server_key: &str,
    id: &str,
) -> Result<Option<Conversation>, String> {
    let key = validate_server_key(server_key)?;
    let id = validate_id(id)?;
    let store = load_store(data_dir);
    Ok(store
        .servers
        .get(&key)
        .and_then(|sessions| sessions.iter().find(|session| session.id == id))
        .cloned())
}

/// Creates or updates one conversation (upsert by id), returning its
/// normalised stored form.
pub(crate) fn save(
    data_dir: &Path,
    server_key: &str,
    session: Value,
) -> Result<Conversation, String> {
    let _guard = STORE_LOCK
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    let key = validate_server_key(server_key)?;
    let input: SessionInput =
        serde_json::from_value(session).map_err(|_| "ai: invalid session payload".to_string())?;
    let id = validate_id(&input.id)?;
    if input.messages.len() > MAX_MESSAGES_PER_SESSION {
        return Err(format!(
            "ai: a conversation is limited to {MAX_MESSAGES_PER_SESSION} messages"
        ));
    }
    let messages_size = serde_json::to_vec(&input.messages)
        .map_err(|error| format!("ai: failed to encode messages: {error}"))?
        .len();
    if messages_size > MAX_SESSION_BYTES {
        return Err(format!(
            "ai: a conversation is limited to {MAX_SESSION_BYTES} bytes"
        ));
    }
    let mut store = load_store(data_dir);
    // Server-owned, monotonically increasing timestamps: a client clock that is
    // behind/ahead can neither evict its own save nor pin a conversation to the
    // top forever, and two saves in the same millisecond still order cleanly.
    let now = crate::core::time::unix_now_ms();
    let mut updated_at = now;
    for sessions in store.servers.values() {
        for session in sessions {
            updated_at = updated_at.max(session.updated_at.saturating_add(1));
        }
    }
    let created_at = if input.created_at > 0 && input.created_at <= updated_at {
        input.created_at
    } else {
        updated_at
    };
    let title = sanitize_title(&input.title, &input.messages);
    let conversation = Conversation {
        id: id.clone(),
        title,
        created_at,
        updated_at,
        messages: input.messages,
    };

    let entry = store.servers.entry(key.clone()).or_default();
    if let Some(existing) = entry.iter_mut().find(|item| item.id == id) {
        *existing = conversation.clone();
    } else {
        entry.push(conversation.clone());
    }
    prune_store(&mut store, &key, &id);
    write_store(data_dir, &store)?;
    Ok(conversation)
}

/// Deletes one conversation; returns false when it did not exist.
pub(crate) fn delete(data_dir: &Path, server_key: &str, id: &str) -> Result<bool, String> {
    let _guard = STORE_LOCK
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    let key = validate_server_key(server_key)?;
    let id = validate_id(id)?;
    let mut store = load_store(data_dir);
    let Some(sessions) = store.servers.get_mut(&key) else {
        return Ok(false);
    };
    let before = sessions.len();
    sessions.retain(|session| session.id != id);
    let removed = sessions.len() != before;
    if sessions.is_empty() {
        store.servers.remove(&key);
    }
    if removed {
        write_store(data_dir, &store)?;
    }
    Ok(removed)
}

fn validate_server_key(raw: &str) -> Result<String, String> {
    let key = raw.trim();
    if key.is_empty() {
        return Err("ai: serverKey is required".to_string());
    }
    if key.chars().count() > MAX_SERVER_KEY_CHARS || key.chars().any(char::is_control) {
        return Err("ai: invalid serverKey".to_string());
    }
    Ok(key.to_string())
}

fn validate_id(raw: &str) -> Result<String, String> {
    let id = raw.trim();
    if id.is_empty() || id.chars().count() > MAX_ID_CHARS || id.chars().any(char::is_control) {
        return Err("ai: invalid conversation id".to_string());
    }
    Ok(id.to_string())
}

fn sanitize_title(raw: &str, messages: &[Value]) -> String {
    let collapsed = collapse_ws(raw);
    if !collapsed.is_empty() {
        return clip_chars(&collapsed, MAX_TITLE_CHARS);
    }
    let derived = first_text(messages, "user")
        .or_else(|| first_text(messages, "assistant"))
        .unwrap_or_default();
    clip_chars(&collapse_ws(&derived), MAX_TITLE_CHARS)
}

fn preview_of(messages: &[Value]) -> String {
    let text = first_text(messages, "user")
        .or_else(|| first_text(messages, "assistant"))
        .unwrap_or_default();
    clip_chars(&collapse_ws(&text), MAX_PREVIEW_CHARS)
}

fn first_text(messages: &[Value], role: &str) -> Option<String> {
    messages.iter().find_map(|message| {
        if message.get("role").and_then(Value::as_str) != Some(role) {
            return None;
        }
        let text = message.get("text").and_then(Value::as_str)?.trim();
        (!text.is_empty()).then(|| text.to_string())
    })
}

fn collapse_ws(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clip_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

/// Bounds the store after an upsert: per-server cap, global session cap, and
/// server cap. The just-saved conversation is never evicted by this pass.
fn prune_store(store: &mut StoreFile, keep_server: &str, keep_id: &str) {
    for (server, sessions) in store.servers.iter_mut() {
        if sessions.len() <= MAX_SESSIONS_PER_SERVER {
            continue;
        }
        sessions.sort_by(|left, right| {
            right
                .updated_at
                .cmp(&left.updated_at)
                .then_with(|| left.id.cmp(&right.id))
        });
        let keep_id = (server == keep_server).then_some(keep_id);
        if let Some(keep) = keep_id {
            if let Some(index) = sessions.iter().position(|session| session.id == keep) {
                if index >= MAX_SESSIONS_PER_SERVER {
                    let kept = sessions.remove(index);
                    sessions.insert(MAX_SESSIONS_PER_SERVER - 1, kept);
                }
            }
        }
        sessions.truncate(MAX_SESSIONS_PER_SERVER);
    }

    let total_sessions =
        |store: &StoreFile| -> usize { store.servers.values().map(Vec::len).sum() };
    while total_sessions(store) > MAX_TOTAL_SESSIONS {
        let mut oldest: Option<(String, String, u64)> = None;
        for (server, sessions) in &store.servers {
            for session in sessions {
                if server == keep_server && session.id == keep_id {
                    continue;
                }
                let better = match &oldest {
                    Some((_, _, at)) => session.updated_at < *at,
                    None => true,
                };
                if better {
                    oldest = Some((server.clone(), session.id.clone(), session.updated_at));
                }
            }
        }
        let Some((server, id, _)) = oldest else {
            break;
        };
        if let Some(sessions) = store.servers.get_mut(&server) {
            sessions.retain(|session| session.id != id);
            if sessions.is_empty() && server != keep_server {
                store.servers.remove(&server);
            }
        }
    }

    while store.servers.len() > MAX_SERVERS {
        let Some(server) = store
            .servers
            .iter()
            .filter(|(server, _)| server.as_str() != keep_server)
            .min_by_key(|(_, sessions)| {
                sessions
                    .iter()
                    .map(|session| session.updated_at)
                    .max()
                    .unwrap_or(0)
            })
            .map(|(server, _)| server.clone())
        else {
            break;
        };
        store.servers.remove(&server);
    }
}

fn load_store(data_dir: &Path) -> StoreFile {
    let path = data_dir.join(STORE_FILE);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return StoreFile::default();
    };
    let Ok(mut store) = serde_json::from_str::<StoreFile>(&text) else {
        // Keep the broken document instead of silently overwriting it on the
        // next save (one bad byte must not erase every server's history).
        let corrupt = path.with_extension("json.corrupt");
        let _ = std::fs::rename(&path, corrupt);
        return StoreFile::default();
    };
    for sessions in store.servers.values_mut() {
        sessions.retain(|session| {
            !session.id.trim().is_empty()
                && session.id.chars().count() <= MAX_ID_CHARS
                && session.messages.len() <= MAX_MESSAGES_PER_SESSION
        });
    }
    store
}

#[derive(Serialize)]
struct StoreRef<'a> {
    version: u32,
    servers: &'a BTreeMap<String, Vec<Conversation>>,
}

fn write_store(data_dir: &Path, store: &StoreFile) -> Result<(), String> {
    std::fs::create_dir_all(data_dir)
        .map_err(|error| format!("ai: failed to create data dir: {error}"))?;
    let file = StoreRef {
        version: STORE_VERSION,
        servers: &store.servers,
    };
    let text = serde_json::to_string(&file)
        .map_err(|error| format!("ai: failed to encode history: {error}"))?;
    let path = data_dir.join(STORE_FILE);
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text)
        .map_err(|error| format!("ai: failed to write {}: {error}", tmp.display()))?;
    std::fs::rename(&tmp, &path)
        .map_err(|error| format!("ai: failed to save {}: {error}", path.display()))
}

#[cfg(test)]
mod tests;
