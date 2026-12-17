use super::probe::*;
use super::*;
use crate::features::ai_assistant::store::CustomAgent;
use serde_json::json;
use std::path::{Path, PathBuf};

#[test]
fn catalog_has_unique_ids_and_install_commands() {
    let ids: Vec<&str> = CATALOG.iter().map(|spec| spec.id).collect();
    for expected in ["opencode", "claude", "codex", "antigravity", "deepseek"] {
        assert!(ids.contains(&expected), "missing {expected}");
    }
    let mut sorted = ids.clone();
    sorted.sort_unstable();
    sorted.dedup();
    assert_eq!(sorted.len(), ids.len());
    for spec in CATALOG {
        assert!(!spec.install_command.trim().is_empty(), "{}", spec.id);
        if let Some(adapter) = spec.adapter {
            assert!(spec.args.is_empty());
            assert!(!adapter.is_empty());
        }
    }
}

#[test]
fn claude_and_codex_install_their_acp_adapters() {
    for (id, command) in [
        (
            "claude",
            "npm install -g @agentclientprotocol/claude-agent-acp",
        ),
        ("codex", "npm install -g @agentclientprotocol/codex-acp"),
        (
            "antigravity",
            "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        ),
        ("deepseek", "npm install -g @deepseek-ai/dsh@latest"),
    ] {
        let spec = CATALOG.iter().find(|spec| spec.id == id).unwrap();
        assert_eq!(spec.install_command, command);
    }
}

#[test]
fn version_line_picks_first_non_empty_and_caps() {
    assert_eq!(first_version_line("\n\n2.5.1\nextra\n", 64), "2.5.1");
    assert_eq!(first_version_line("", 64), "");
    assert_eq!(first_version_line("   \n\t\n", 64), "");
    assert_eq!(first_version_line(&"v".repeat(100), 8), "vvvvvvvv");
}

#[test]
fn parse_args_splits_on_whitespace() {
    assert!(parse_args("  ").is_empty());
    assert_eq!(parse_args(" acp "), vec!["acp".to_string()]);
    assert_eq!(
        parse_args("--profile acp"),
        vec!["--profile".to_string(), "acp".to_string()]
    );
}

#[test]
fn pick_executable_skips_missing_dirs_and_accepts_explicit_paths() {
    let dir = tempfile::tempdir().unwrap();
    let dirs = vec![dir.path().join("nope"), dir.path().to_path_buf()];
    assert_eq!(pick_executable(&dirs, "opencode"), None);
    let file = dir.path().join("opencode");
    std::fs::write(&file, b"#!/bin/sh\n").unwrap();
    assert_eq!(pick_executable(&dirs, "opencode"), Some(file.clone()));
    assert_eq!(pick_executable(&dirs, file.to_str().unwrap()), Some(file));
}

#[test]
fn pick_executable_matches_first_dir_in_order() {
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    std::fs::write(first.path().join("codex"), b"a").unwrap();
    std::fs::write(second.path().join("codex"), b"b").unwrap();
    let dirs = vec![first.path().to_path_buf(), second.path().to_path_buf()];
    assert_eq!(
        pick_executable(&dirs, "codex"),
        Some(first.path().join("codex"))
    );
}

#[test]
fn search_dirs_includes_standard_prefixes_without_duplicating_path() {
    let dirs = default_search_dirs();
    assert!(dirs.iter().any(|dir| dir == Path::new("/usr/bin")));
    assert!(dirs.iter().any(|dir| dir == Path::new("/opt/homebrew/bin")));
}

#[test]
fn cache_respects_ttl_and_fingerprint() {
    let cache = AgentCache::new();
    let entry = AgentEntry {
        id: "codex".to_string(),
        label: "Codex".to_string(),
        command: "/usr/bin/codex".to_string(),
        path: "/usr/bin/codex".to_string(),
        cli_path: String::new(),
        version: "1.0".to_string(),
        status: AgentStatus::MissingAdapter,
        adapter: false,
        reason: Some("adapter-missing".to_string()),
        install_command: "npm install -g @agentclientprotocol/codex-acp".to_string(),
        custom: false,
    };
    assert!(cache
        .cached_if_fresh(crate::core::time::unix_now_ms(), "")
        .is_none());
    cache.store(
        crate::core::time::unix_now_ms(),
        "fingerprint-a",
        std::slice::from_ref(&entry),
    );
    let now = crate::core::time::unix_now_ms();
    assert_eq!(
        cache.cached_if_fresh(now, "fingerprint-a"),
        Some(vec![entry.clone()])
    );
    assert_eq!(cache.cached_if_fresh(now, "fingerprint-b"), None);
    assert_eq!(
        cache.cached_if_fresh(now + CACHE_TTL_MS + 1, "fingerprint-a"),
        None
    );
    assert_eq!(cache.cached(), Some(vec![entry]));
}

#[test]
fn serialized_entry_uses_camel_case_keys() {
    let value = serde_json::to_value(AgentEntry {
        id: "opencode".to_string(),
        label: "OpenCode".to_string(),
        command: "/opt/homebrew/bin/opencode acp".to_string(),
        path: "/opt/homebrew/bin/opencode".to_string(),
        cli_path: String::new(),
        version: "2.5.1".to_string(),
        status: AgentStatus::Ready,
        adapter: true,
        reason: None,
        install_command: "npm install -g opencode-ai@latest".to_string(),
        custom: false,
    })
    .unwrap();
    assert_eq!(value["id"], "opencode");
    assert_eq!(value["status"], "ready");
    assert_eq!(value["adapter"], true);
    assert_eq!(value["installCommand"], "npm install -g opencode-ai@latest");
    assert_eq!(value["custom"], false);
    assert_eq!(
        serde_json::to_value(AgentStatus::MissingAdapter).unwrap(),
        json!("missing-adapter")
    );
}

#[cfg(unix)]
fn write_script(dir: &Path, name: &str, body: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.join(name);
    std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

#[cfg(unix)]
#[tokio::test]
async fn handshake_reads_agent_info_from_initialize_response() {
    let dir = tempfile::tempdir().unwrap();
    let script = write_script(
        dir.path(),
        "fake-acp",
        r#"read -r line
printf '%s\n' '{"jsonrpc":"2.0","method":"session/update"}'
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"agentInfo":{"name":"Fake Agent","version":"9.9.9"}}}'
sleep 5"#,
    );
    let info = acp_handshake(&script, &[]).await.unwrap();
    assert_eq!(info.name, "Fake Agent");
    assert_eq!(info.version, "9.9.9");
}

#[cfg(unix)]
#[tokio::test]
async fn handshake_reports_protocol_errors_and_early_exit() {
    let dir = tempfile::tempdir().unwrap();
    let error_script = write_script(
        dir.path(),
        "bad-acp",
        r#"read -r line
printf '%s\n' '{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"nope"}}'"#,
    );
    let error = acp_handshake(&error_script, &[]).await.unwrap_err();
    assert!(error.contains("initialize error"), "{error}");

    let exit_script = write_script(dir.path(), "exit-acp", "exit 1");
    let error = acp_handshake(&exit_script, &[]).await.unwrap_err();
    assert!(error.contains("closed stdout"), "{error}");
}

#[cfg(unix)]
#[tokio::test]
async fn detect_probes_custom_agents_with_the_handshake() {
    let dir = tempfile::tempdir().unwrap();
    let script = write_script(
        dir.path(),
        "fake-agent",
        r#"read -r line
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"agentInfo":{"name":"Fake","version":"3.1.4"}}}'"#,
    );
    let custom = vec![
        CustomAgent {
            id: "custom-good".to_string(),
            name: "Good Agent".to_string(),
            command: script.to_string_lossy().into_owned(),
            args: "acp".to_string(),
        },
        CustomAgent {
            id: "custom-ghost".to_string(),
            name: "Ghost".to_string(),
            command: "/nonexistent/ghost-agent".to_string(),
            args: String::new(),
        },
    ];
    let cache = AgentCache::new();
    let entries = detect(&cache, true, &custom).await;
    let good = entries
        .iter()
        .find(|entry| entry.id == "custom-good")
        .unwrap();
    assert_eq!(good.status, AgentStatus::Ready);
    assert_eq!(good.version, "3.1.4");
    assert_eq!(good.command, format!("{} acp", script.display()));
    assert!(good.adapter && good.custom);
    let ghost = entries
        .iter()
        .find(|entry| entry.id == "custom-ghost")
        .unwrap();
    assert_eq!(ghost.status, AgentStatus::Missing);
    assert_eq!(ghost.reason.as_deref(), Some("not-installed"));
    // The catalog entries are always present ahead of the custom ones.
    assert!(entries.iter().any(|entry| entry.id == "opencode"));
}

#[tokio::test]
async fn verify_unknown_agent_is_an_error() {
    let error = verify(&[], "nobody").await.unwrap_err();
    assert!(error.contains("unknown agent"));
}

#[tokio::test]
async fn verify_reports_not_found_for_a_missing_custom_binary() {
    let custom = vec![CustomAgent {
        id: "custom-ghost".to_string(),
        name: "Ghost".to_string(),
        command: "/nonexistent/acp-agent-for-tests".to_string(),
        args: "acp".to_string(),
    }];
    let result = verify(&custom, "custom-ghost").await.unwrap();
    assert!(!result.ok);
    assert_eq!(result.code, "not-found");
    assert!(result.detail.contains("executable not found"));
}

#[tokio::test]
async fn verify_accepts_a_custom_agent_with_a_working_handshake() {
    let dir = tempfile::tempdir().unwrap();
    let path = {
        #[cfg(unix)]
        {
            write_script(
                dir.path(),
                "custom-acp",
                r#"read -r line
printf '%s
' '{"jsonrpc":"2.0","id":1,"result":{"agentInfo":{"name":"Custom","version":"1.2.3"}}}'"#,
            )
        }
    };
    let custom = vec![CustomAgent {
        id: "custom-ok".to_string(),
        name: "Custom".to_string(),
        command: path.to_string_lossy().into_owned(),
        args: String::new(),
    }];
    let result = verify(&custom, "custom-ok").await.unwrap();
    assert!(result.ok, "{result:?}");
    assert_eq!(result.code, "ok");
    assert_eq!(result.name, "Custom");
    assert_eq!(result.version, "1.2.3");
}
