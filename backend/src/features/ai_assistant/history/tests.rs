use super::*;
use serde_json::json;

fn session(id: &str, text: &str, updated_at: u64) -> Value {
    json!({
        "id": id,
        "title": "",
        "createdAt": updated_at.saturating_sub(10),
        "updatedAt": updated_at,
        "messages": [
            { "id": "m1", "role": "user", "text": text, "at": updated_at },
            { "id": "m2", "role": "assistant", "text": "done", "at": updated_at }
        ]
    })
}

#[test]
fn save_list_get_delete_round_trip_is_scoped_per_server() {
    let dir = tempfile::tempdir().unwrap();
    assert!(list(dir.path(), "server-a").unwrap().is_empty());
    let saved = save(
        dir.path(),
        "server-a",
        session("s1", "check the   disk usage", 1_000),
    )
    .unwrap();
    assert_eq!(saved.title, "check the disk usage");
    save(dir.path(), "server-a", session("s2", "restart api", 2_000)).unwrap();
    save(dir.path(), "server-b", session("s3", "list ports", 1_500)).unwrap();

    let list_a = list(dir.path(), "server-a").unwrap();
    assert_eq!(
        list_a
            .iter()
            .map(|meta| meta.id.as_str())
            .collect::<Vec<_>>(),
        vec!["s2", "s1"]
    );
    assert_eq!(list_a[1].preview, "check the disk usage");
    assert_eq!(list_a[1].message_count, 2);

    let list_b = list(dir.path(), "server-b").unwrap();
    assert_eq!(list_b.len(), 1);
    assert_eq!(list_b[0].id, "s3");

    let loaded = get(dir.path(), "server-a", "s1").unwrap().expect("session");
    assert_eq!(loaded.messages.len(), 2);
    assert!(get(dir.path(), "server-b", "s1").unwrap().is_none());

    assert!(delete(dir.path(), "server-a", "s1").unwrap());
    assert!(!delete(dir.path(), "server-a", "s1").unwrap());
    assert!(get(dir.path(), "server-a", "s1").unwrap().is_none());
}

#[test]
fn upsert_by_id_replaces_messages_and_keeps_order_on_list() {
    let dir = tempfile::tempdir().unwrap();
    save(dir.path(), "local", session("s1", "first", 1_000)).unwrap();
    save(dir.path(), "local", session("s2", "second", 2_000)).unwrap();
    let updated = json!({
        "id": "s1",
        "title": "Renamed",
        "createdAt": 990,
        "updatedAt": 3_000,
        "messages": [{ "id": "m1", "role": "user", "text": "first", "at": 1 }]
    });
    let saved = save(dir.path(), "local", updated).unwrap();
    assert_eq!(saved.title, "Renamed");
    let listed = list(dir.path(), "local").unwrap();
    assert_eq!(
        listed
            .iter()
            .map(|meta| meta.id.as_str())
            .collect::<Vec<_>>(),
        vec!["s1", "s2"]
    );
    assert_eq!(listed[0].message_count, 1);
}

#[test]
fn validation_rejects_bad_payloads_and_keys() {
    let dir = tempfile::tempdir().unwrap();
    assert!(save(dir.path(), "   ", session("s1", "x", 1)).is_err());
    assert!(save(dir.path(), "bad\nkey", session("s1", "x", 1)).is_err());
    assert!(save(
        dir.path(),
        "local",
        json!({ "title": "no id", "messages": [] })
    )
    .is_err());
    assert!(save(dir.path(), "local", json!({ "id": "", "messages": [] })).is_err());
    assert!(save(
        dir.path(),
        "local",
        json!({ "id": "s1", "title": "x", "messages": "nope" })
    )
    .is_err());
    let too_many = json!({
        "id": "s1",
        "title": "",
        "messages": vec![json!({ "role": "user", "text": "x" }); MAX_MESSAGES_PER_SESSION + 1]
    });
    assert!(save(dir.path(), "local", too_many).is_err());
    let huge = json!({
        "id": "s1",
        "title": "",
        "messages": [{ "role": "user", "text": "x".repeat(MAX_SESSION_BYTES + 1) }]
    });
    assert!(save(dir.path(), "local", huge).is_err());
    assert!(list(dir.path(), "").is_err());
    assert!(get(dir.path(), "local", " ").is_err());
}

#[test]
fn per_server_cap_evicts_the_oldest_conversations() {
    let dir = tempfile::tempdir().unwrap();
    for index in 0..(MAX_SESSIONS_PER_SERVER + 5) {
        save(
            dir.path(),
            "local",
            session(&format!("s{index}"), "hello", 1_000 + index as u64),
        )
        .unwrap();
    }
    let listed = list(dir.path(), "local").unwrap();
    assert_eq!(listed.len(), MAX_SESSIONS_PER_SERVER);
    assert!(listed.iter().all(|meta| meta.id != "s0"));
    assert!(listed
        .iter()
        .any(|meta| meta.id == format!("s{}", MAX_SESSIONS_PER_SERVER + 4)));
}

#[test]
fn global_caps_bound_servers_and_total_sessions() {
    let dir = tempfile::tempdir().unwrap();
    for server_index in 0..(MAX_SERVERS + 3) {
        save(
            dir.path(),
            &format!("server-{server_index}"),
            session("s1", "hello", 1_000 + server_index as u64),
        )
        .unwrap();
    }
    let store = load_store(dir.path());
    assert!(store.servers.len() <= MAX_SERVERS);
    assert!(store
        .servers
        .contains_key(&format!("server-{}", MAX_SERVERS + 2)));

    // Fill one server beyond the global session cap across many servers.
    let dir = tempfile::tempdir().unwrap();
    for server_index in 0..20 {
        for session_index in 0..MAX_SESSIONS_PER_SERVER {
            let updated = 1_000 + (server_index * MAX_SESSIONS_PER_SERVER + session_index) as u64;
            save(
                dir.path(),
                &format!("s{server_index}"),
                session(&format!("c{session_index}"), "hello", updated),
            )
            .unwrap();
        }
    }
    let store = load_store(dir.path());
    let total: usize = store.servers.values().map(Vec::len).sum();
    assert!(total <= MAX_TOTAL_SESSIONS);
}

#[test]
fn client_timestamps_cannot_evict_or_skew_the_list() {
    let dir = tempfile::tempdir().unwrap();
    // A save with a backdated updatedAt still lands on top (server clock wins).
    save(
        dir.path(),
        "local",
        json!({
            "id": "old-client-clock",
            "title": "first",
            "createdAt": 1,
            "updatedAt": 1,
            "messages": [{ "id": "m1", "role": "user", "text": "first", "at": 1 }]
        }),
    )
    .unwrap();
    save(dir.path(), "local", session("second", "second", 2)).unwrap();
    let listed = list(dir.path(), "local").unwrap();
    assert_eq!(listed[0].id, "second");
    assert!(get(dir.path(), "local", "old-client-clock")
        .unwrap()
        .is_some());

    // A future client timestamp is clamped to the server-owned value.
    let saved = save(
        dir.path(),
        "local",
        json!({
            "id": "future",
            "title": "",
            "createdAt": u64::MAX,
            "updatedAt": u64::MAX,
            "messages": [{ "id": "m1", "role": "user", "text": "future", "at": 1 }]
        }),
    )
    .unwrap();
    assert!(saved.created_at <= saved.updated_at);
    assert!(saved.updated_at < u64::MAX / 2);
    assert_eq!(list(dir.path(), "local").unwrap()[0].id, "future");
}

#[test]
fn per_server_prune_never_evicts_the_just_saved_conversation() {
    let mut store = StoreFile::default();
    let mut sessions: Vec<Conversation> = (0..MAX_SESSIONS_PER_SERVER + 4)
        .map(|index| Conversation {
            id: format!("s{index}"),
            title: String::new(),
            created_at: 1,
            updated_at: 1_000 + index as u64,
            messages: Vec::new(),
        })
        .collect();
    // keep_id is the oldest by timestamp in a full server bucket; it must survive.
    sessions[0].id = "keep".to_string();
    store.servers.insert("local".to_string(), sessions);
    prune_store(&mut store, "local", "keep");
    let kept = store.servers.get("local").unwrap();
    assert_eq!(kept.len(), MAX_SESSIONS_PER_SERVER);
    assert!(kept.iter().any(|session| session.id == "keep"));
}

#[test]
fn corrupt_store_degrades_to_empty_and_preview_falls_back() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(STORE_FILE), "{not json").unwrap();
    assert!(list(dir.path(), "local").unwrap().is_empty());
    assert!(dir.path().join("ai-history.json.corrupt").exists());

    let only_assistant = json!({
        "id": "s1",
        "title": "",
        "messages": [{ "id": "m1", "role": "assistant", "text": "I checked   the disk", "at": 1 }]
    });
    let saved = save(dir.path(), "local", only_assistant).unwrap();
    assert_eq!(saved.title, "I checked the disk");
    let listed = list(dir.path(), "local").unwrap();
    assert_eq!(listed[0].preview, "I checked the disk");
}
