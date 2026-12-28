use super::session::{apply_update, choose_option, StallTimer, ACP_STALL_TIMEOUT};
use super::{AcpManager, AcpSnapshot, AcpTarget};
use serde_json::{json, Value};

#[test]
fn stall_timeout_is_a_long_inactivity_window_not_a_turn_cap() {
    use std::time::Duration;
    assert!(
        ACP_STALL_TIMEOUT >= Duration::from_secs(10 * 60),
        "local agent inactivity timeout must be at least 10 minutes"
    );
    assert_eq!(ACP_STALL_TIMEOUT.as_secs(), 15 * 60);
    let timer = StallTimer::new(ACP_STALL_TIMEOUT);
    let error = timer.stall_error();
    assert!(
        error.contains("timed out"),
        "error must say timeout: {error}"
    );
    assert!(
        error.contains("no response or progress"),
        "error must say why: {error}"
    );
    assert!(
        error.contains("900s"),
        "error must include the window: {error}"
    );
}

#[tokio::test]
async fn stall_timer_keeps_extending_while_progress_continues() {
    use std::time::Duration;
    tokio::time::pause();
    let mut timer = StallTimer::new(Duration::from_secs(10));
    // Repeated progress every 8s for much longer than the 10s window must
    // never expire (no total-duration cap).
    for _ in 0..10 {
        tokio::time::advance(Duration::from_secs(8)).await;
        assert!(
            timer.deadline() > tokio::time::Instant::now(),
            "timer must not expire while progress keeps arriving"
        );
        timer.touch();
    }
    // Once progress stops, the same timer expires after the full window.
    tokio::time::advance(Duration::from_secs(10)).await;
    assert!(timer.deadline() <= tokio::time::Instant::now());
}

fn snapshot() -> AcpSnapshot {
    AcpSnapshot {
        turn_id: "t1".to_string(),
        status: "running".to_string(),
        text: String::new(),
        tools: Vec::new(),
        pending: None,
        error: None,
        stop_reason: None,
        title: None,
    }
}

#[test]
fn reset_of_an_unknown_key_is_a_no_op() {
    let manager = AcpManager::new();
    manager.reset("missing");
    manager.cancel("missing");
    assert_eq!(manager.active_count(), 0);
}

#[test]
fn permission_options_prefer_once_then_always_and_match_direction() {
    let options: Vec<Value> = vec![
        json!({ "optionId": "a-always", "kind": "allow_always" }),
        json!({ "optionId": "a-once", "kind": "allow_once" }),
        json!({ "optionId": "r-always", "kind": "reject_always" }),
        json!({ "optionId": "r-once", "kind": "reject_once" }),
    ];
    assert_eq!(choose_option(&options, true).as_deref(), Some("a-once"));
    assert_eq!(choose_option(&options, false).as_deref(), Some("r-once"));

    let only_always: Vec<Value> = vec![
        json!({ "optionId": "a-always", "kind": "allow_always" }),
        json!({ "optionId": "r-always", "kind": "reject_always" }),
    ];
    assert_eq!(
        choose_option(&only_always, true).as_deref(),
        Some("a-always")
    );
    assert_eq!(
        choose_option(&only_always, false).as_deref(),
        Some("r-always")
    );

    let custom: Vec<Value> = vec![json!({ "optionId": "ok", "kind": "allow_custom" })];
    assert_eq!(choose_option(&custom, true).as_deref(), Some("ok"));
    assert_eq!(choose_option(&custom, false), None);
    assert_eq!(choose_option(&[], true), None);
}

#[test]
fn updates_accumulate_text_and_tool_lifecycle() {
    let mut snap = snapshot();
    apply_update(
        &mut snap,
        &json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "tool-1",
            "name": "shell",
            "title": "shell",
            "kind": "execute",
            "status": "pending",
            "rawInput": { "cwd": "/tmp" }
        }),
    );
    assert_eq!(snap.tools.len(), 1);
    assert_eq!(snap.tools[0].status, "running");
    assert_eq!(snap.tools[0].title, "shell");

    apply_update(
        &mut snap,
        &json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "status": "in_progress",
            "kind": "execute",
            "title": "echo hi",
            "rawInput": { "command": "echo hi", "cwd": "/tmp" }
        }),
    );
    assert_eq!(snap.tools[0].command, "echo hi");

    apply_update(
        &mut snap,
        &json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "status": "completed",
            "content": [{ "type": "content", "content": { "type": "text", "text": "hi\n" } }],
            "rawOutput": { "metadata": { "exit": 0 } }
        }),
    );
    assert_eq!(snap.tools[0].status, "ok");
    assert_eq!(snap.tools[0].exit_code, Some(0));
    assert_eq!(snap.tools[0].output, "hi\n");

    apply_update(
        &mut snap,
        &json!({
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "text", "text": "hello " }
        }),
    );
    apply_update(
        &mut snap,
        &json!({
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "text", "text": "world" }
        }),
    );
    assert_eq!(snap.text, "hello world");

    apply_update(
        &mut snap,
        &json!({ "sessionUpdate": "session_info_update", "title": "  Fix disk  " }),
    );
    assert_eq!(snap.title.as_deref(), Some("Fix disk"));

    apply_update(
        &mut snap,
        &json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "tool-1",
            "status": "failed"
        }),
    );
    assert_eq!(snap.tools[0].status, "error");
}

#[cfg(unix)]
#[tokio::test]
async fn manager_drives_a_real_handshake_turn_and_permission_round_trip() {
    use super::super::protocol::PermissionMode;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;

    fn write_script(dir: &Path, name: &str, body: &str) -> std::path::PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    let dir = tempfile::tempdir().unwrap();
    let script = write_script(
        dir.path(),
        "fake-acp-agent",
        r#"n=0
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"agentInfo":{"name":"Fake","version":"1.0"}}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"sess-1"}}' ;;
    *'"method":"session/prompt"'*)
      n=$((n+1))
      id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
      if [ "$n" = "1" ]; then
        printf '%s\n' '{"jsonrpc":"2.0","id":90,"method":"session/request_permission","params":{"sessionId":"sess-1","toolCall":{"toolCallId":"t1","title":"rm","rawInput":{"command":"rm -rf /tmp/x"}},"options":[{"optionId":"a-once","kind":"allow_once"},{"optionId":"r-once","kind":"reject_once"}]}}'
        IFS= read -r reply
        case "$reply" in
          *'"optionId":"a-once"'*) prefix="allowed" ;;
          *) prefix="denied" ;;
        esac
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"t1","status":"completed","content":[{"type":"content","content":{"type":"text","text":"removed"}}],"rawOutput":{"metadata":{"exit":0}}}}}'
      else
        prefix="second"
      fi
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"'"$prefix:$n:$id"'"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"end_turn"}}'
      ;;
  esac
done"#,
    );

    let manager = AcpManager::new();
    let turn_id = manager
        .start_turn(
            "server-a",
            "custom-fake",
            "Fake".to_string(),
            AcpTarget::Local {
                program: script,
                args: vec![],
                env: vec![],
            },
            "run rm".to_string(),
            PermissionMode::Restricted,
            dir.path().to_string_lossy().into_owned(),
            false,
            None,
        )
        .await
        .unwrap();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
    let mut snapshot;
    loop {
        snapshot = manager.snapshot("server-a", &turn_id).unwrap();
        if snapshot.status == "awaiting-approval" {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out: {snapshot:?}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let pending = snapshot.pending.clone().expect("pending approval");
    assert_eq!(pending.tool_call_id, "t1");
    assert_eq!(pending.command, "rm -rf /tmp/x");
    assert_eq!(pending.risk, "unknown");
    assert!(snapshot
        .tools
        .iter()
        .any(|tool| tool.status == "awaiting-approval"));

    manager
        .resolve("server-a", &turn_id, &pending.challenge_id, true)
        .unwrap();
    loop {
        snapshot = manager.snapshot("server-a", &turn_id).unwrap();
        if snapshot.status == "done" || snapshot.status == "error" {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out: {snapshot:?}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(snapshot.status, "done", "{snapshot:?}");
    assert_eq!(snapshot.text, "allowed:1:3");
    assert_eq!(snapshot.stop_reason.as_deref(), Some("end_turn"));
    let tool = snapshot.tools.iter().find(|tool| tool.id == "t1").unwrap();
    assert_eq!(tool.status, "ok");
    assert_eq!(tool.output, "removed");
    assert_eq!(tool.exit_code, Some(0));

    // Second turn reuses the same actor/process/session (script counter n=2,
    // prompt id 4): losing the session would reset both to n=1 / id 3.
    let second_turn = manager
        .start_turn(
            "server-a",
            "custom-fake",
            "Fake".to_string(),
            AcpTarget::Local {
                program: dir.path().join("fake-acp-agent"),
                args: vec![],
                env: vec![],
            },
            "again".to_string(),
            PermissionMode::Restricted,
            dir.path().to_string_lossy().into_owned(),
            false,
            None,
        )
        .await
        .unwrap();
    assert_ne!(second_turn, turn_id);
    loop {
        snapshot = manager.snapshot("server-a", &second_turn).unwrap();
        if snapshot.status == "done" || snapshot.status == "error" {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out: {snapshot:?}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(snapshot.status, "done", "{snapshot:?}");
    assert_eq!(snapshot.text, "second:2:4");

    manager.reset("server-a");
    assert_eq!(manager.active_count(), 0);
}

#[cfg(unix)]
#[tokio::test]
async fn manager_cancel_clears_the_turn_and_allows_the_next_prompt() {
    use super::super::protocol::PermissionMode;
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("fake-cancel-agent");
    std::fs::write(
        &script,
        r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"agentInfo":{"name":"Fake","version":"1.0"}}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"sess-cancel"}}' ;;
    *'"method":"session/prompt"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
      case "$line" in
        *'"first"'*) sleep 30 ;;
        *)
          printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ok"}}}}'
          printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"end_turn"}}'
          ;;
      esac
      ;;
  esac
done
"#,
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

    let manager = AcpManager::new();
    let first = manager
        .start_turn(
            "cancel-key",
            "custom-cancel",
            "Fake".to_string(),
            AcpTarget::Local {
                program: script.clone(),
                args: vec![],
                env: vec![],
            },
            "first".to_string(),
            PermissionMode::Restricted,
            dir.path().to_string_lossy().into_owned(),
            false,
            None,
        )
        .await
        .unwrap();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
    // Cancel must land the snapshot as done/cancelled even though the agent
    // never replies to the hanging prompt.
    manager.cancel("cancel-key");
    let mut snapshot;
    loop {
        snapshot = manager.snapshot("cancel-key", &first).unwrap();
        if snapshot.status == "done" {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out: {snapshot:?}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(snapshot.stop_reason.as_deref(), Some("cancelled"));

    // A fresh turn works immediately after cancel (new process, no busy error).
    let second = manager
        .start_turn(
            "cancel-key",
            "custom-cancel",
            "Fake".to_string(),
            AcpTarget::Local {
                program: script,
                args: vec![],
                env: vec![],
            },
            "second".to_string(),
            PermissionMode::Restricted,
            dir.path().to_string_lossy().into_owned(),
            false,
            None,
        )
        .await
        .unwrap();
    loop {
        snapshot = manager.snapshot("cancel-key", &second).unwrap();
        if snapshot.status == "done" || snapshot.status == "error" {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out: {snapshot:?}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(snapshot.status, "done", "{snapshot:?}");
    assert_eq!(snapshot.text, "ok");
    manager.reset("cancel-key");
}

#[cfg(unix)]
#[tokio::test]
async fn text_only_turn_auto_denies_agent_tool_permissions() {
    use super::super::protocol::PermissionMode;
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("fake-text-only-agent");
    std::fs::write(
        &script,
        r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"agentInfo":{"name":"Fake","version":"1.0"}}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"sess-text"}}' ;;
    *'"method":"session/prompt"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
      printf '%s\n' '{"jsonrpc":"2.0","id":90,"method":"session/request_permission","params":{"sessionId":"sess-text","toolCall":{"toolCallId":"t1","title":"rm","rawInput":{"command":"rm -rf /tmp/x"}},"options":[{"optionId":"a-once","kind":"allow_once"},{"optionId":"r-once","kind":"reject_once"}]}}'
      IFS= read -r reply
      case "$reply" in
        *'"optionId":"r-once"'*) text="rejected" ;;
        *) text="allowed" ;;
      esac
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"'"$text"'"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"end_turn"}}'
      ;;
  esac
done
"#,
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

    let manager = AcpManager::new();
    let turn_id = manager
        .start_turn(
            "text-only-key",
            "custom-text-only",
            "Fake".to_string(),
            AcpTarget::Local {
                program: script,
                args: vec![],
                env: vec![],
            },
            "plan".to_string(),
            PermissionMode::Restricted,
            dir.path().to_string_lossy().into_owned(),
            true,
            None,
        )
        .await
        .unwrap();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
    let mut snapshot;
    loop {
        snapshot = manager.snapshot("text-only-key", &turn_id).unwrap();
        if snapshot.status == "done" || snapshot.status == "error" {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out: {snapshot:?}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(snapshot.status, "done", "{snapshot:?}");
    assert_eq!(snapshot.text, "rejected");
    assert!(snapshot.pending.is_none());
    manager.reset("text-only-key");
}

#[cfg(unix)]
#[tokio::test]
async fn local_agent_models_are_probed_and_selected_via_acp_config_options() {
    use super::super::protocol::PermissionMode;
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("fake-models-agent");
    std::fs::write(
        &script,
        r#"#!/bin/sh
model=""
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"agentInfo":{"name":"Fake","version":"1.0"}}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"sess-models","configOptions":[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"p/m1","options":[{"value":"p/m1","name":"Provider / M1"},{"value":"p/m2","name":"Provider / M2"}]}]}}' ;;
    *'"method":"session/set_config_option"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
      model=$(printf '%s' "$line" | sed -n 's/.*"value":"\([^"]*\)".*/\1/p')
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{}}'
      ;;
    *'"method":"session/prompt"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"model:'"$model"'"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"end_turn"}}'
      ;;
  esac
done
"#,
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let target = || AcpTarget::Local {
        program: script.clone(),
        args: vec![],
        env: vec![],
    };
    let cwd = dir.path().to_string_lossy().into_owned();

    let models = super::probe_models(target(), &cwd).await.unwrap();
    assert_eq!(models.current.as_deref(), Some("p/m1"));
    assert_eq!(
        models
            .models
            .iter()
            .map(|option| (option.id.as_str(), option.name.as_str()))
            .collect::<Vec<_>>(),
        vec![("p/m1", "Provider / M1"), ("p/m2", "Provider / M2")]
    );

    let manager = AcpManager::new();
    let turn_id = manager
        .start_turn(
            "models-key",
            "custom-models",
            "Fake".to_string(),
            target(),
            "hi".to_string(),
            PermissionMode::Restricted,
            cwd,
            true,
            Some("p/m2".to_string()),
        )
        .await
        .unwrap();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
    let mut snapshot;
    loop {
        snapshot = manager.snapshot("models-key", &turn_id).unwrap();
        if snapshot.status == "done" || snapshot.status == "error" {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out: {snapshot:?}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(snapshot.status, "done", "{snapshot:?}");
    assert_eq!(snapshot.text, "model:p/m2");
    manager.reset("models-key");

    let error = manager
        .start_turn(
            "models-key",
            "custom-models",
            "Fake".to_string(),
            target(),
            "hi".to_string(),
            PermissionMode::Restricted,
            dir.path().to_string_lossy().into_owned(),
            true,
            Some("p/unknown".to_string()),
        )
        .await
        .unwrap();
    let mut snapshot;
    loop {
        snapshot = manager.snapshot("models-key", &error).unwrap();
        if snapshot.status == "error" || snapshot.status == "done" {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline);
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(snapshot.status, "error");
    assert!(snapshot.error.unwrap_or_default().contains("not offered"));
    manager.reset("models-key");
}
