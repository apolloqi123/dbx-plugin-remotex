//! Plugin construction and the sidecar serve loop.

use super::diagnostics::{log_sidecar_exit, spawn_terminal_input_counter};
use super::*;
use crate::core::plugin_ids::PLUGIN_ID;
use crate::platform::paths::plugin_data_dir;

impl Plugin {
    fn new() -> Result<Self, String> {
        let data_dir = plugin_data_dir();
        let runtime =
            Runtime::new().map_err(|error| format!("Failed to create async runtime: {error}"))?;
        crate::core::otp_store::init_data_dir(&data_dir);
        crate::features::import::remove_legacy_store(&data_dir)?;
        // Sidecar 启动即同步 X11 快速标志（重启会丢进程内状态）。
        let prefs = crate::core::preferences::load_preferences(&data_dir);
        crate::features::forwarding::x11::set_enabled(
            prefs.get("x11_forwarding").and_then(Value::as_bool) == Some(true),
        );
        // 会话自动录制（M14）沿用 X11 快速标志模式：open_session 读进程内
        // 原子量，不重复解析 preferences.json。
        crate::features::recording::set_auto_record(
            prefs.get("auto_record").and_then(Value::as_bool) == Some(true),
        );
        let ssh = Arc::new(SshRuntime::new(data_dir));
        let remote_files = Arc::new(crate::features::remote_files::RemoteFilesRuntime::new(
            ssh.clone(),
        ));
        // The file transfer panel has no PTY/read loop, so nothing else can
        // notice that its webview went away. Sessions heartbeat through
        // `filetransfer/ping`; reap the ones that stopped (closed tab, killed
        // webview, abandoned connect) after three minutes.
        {
            let remote_files = remote_files.clone();
            let ssh = ssh.clone();
            runtime.handle().spawn(async move {
                let mut ticker = tokio::time::interval(std::time::Duration::from_secs(60));
                loop {
                    ticker.tick().await;
                    for session_id in
                        remote_files.take_stale_sessions(std::time::Duration::from_secs(180))
                    {
                        remote_files.cancel_session(&session_id);
                        let _ = ssh.close_session(&session_id).await;
                    }
                }
            });
        }
        let docker_streams = Arc::new(crate::features::docker::DockerStreams::new());
        let docker_terminals = Arc::new(crate::features::docker::DockerTerminals::new());
        let watcher = Arc::new(crate::filesystem::watch::WatchRuntime::new());
        // Container log streams and PTYs are tied to an SSH session, but their
        // runners clone the transport handle. Without this hook, any session
        // removal that does not go through the `ssh/session/close` RPC
        // (`workbench/close`, `connection/disconnect`, spontaneous transport
        // loss) would leave the channel — and the remote `docker logs -f` /
        // `docker exec` — running after the UI is gone.
        {
            let streams = docker_streams.clone();
            let terminals = docker_terminals.clone();
            ssh.on_session_end(Arc::new(move |session_id| {
                streams.cancel_session(session_id);
                terminals.cancel_session(session_id);
            }));
        }
        // External-editor watchers belong to the session too. `stop_session`
        // is async, so hop onto the plugin runtime; the hook itself stays
        // synchronous for close_session's lock/lease ordering.
        {
            let watcher = watcher.clone();
            let handle = runtime.handle().clone();
            ssh.on_session_end(Arc::new(move |session_id| {
                let watcher = watcher.clone();
                let session_id = session_id.to_string();
                drop(handle.spawn(async move {
                    watcher.stop_session(&session_id).await;
                }));
            }));
        }
        Ok(Self {
            runtime,
            mcp: Arc::new(crate::features::mcp::McpState::shared(ssh.clone())),
            ssh,
            local: Arc::new(crate::sessions::local::LocalTerminalRuntime::new()),
            telnet: Arc::new(crate::sessions::telnet::TelnetSessionRuntime::new()),
            serial: Arc::new(crate::sessions::serial::SerialSessionRuntime::new()),
            vnc: Arc::new(crate::sessions::vnc::VncSessionRuntime::new()),
            rdp: Arc::new(crate::sessions::rdp::RdpSessionRuntime::new()),
            remote_files,
            watcher,
            docker_streams,
            docker_terminals,
            docker_uploads: std::sync::Mutex::new(
                crate::features::docker::files::UploadRegistry::new(std::env::temp_dir()),
            ),
            connection_import: crate::features::import::ImportStream::default(),
            non_ssh_creds: crate::core::non_ssh_credentials::NonSshCredentials::new(),
            pending_ssh_disconnects: Arc::new(std::sync::Mutex::new(
                std::collections::HashMap::new(),
            )),
            pending_workbench_closes: Arc::new(std::sync::Mutex::new(
                std::collections::HashMap::new(),
            )),
            pending_ssh_session_closes: Arc::new(std::sync::Mutex::new(
                std::collections::HashMap::new(),
            )),
            ai: crate::features::ai_assistant::AiAssistantRuntime::shared(),
            lifecycle_grace_seq: AtomicU64::new(0),
            tasks: Arc::new(crate::features::automation::task_provider::TaskProvider::new()),
        })
    }
}

pub(crate) fn run() -> std::io::Result<()> {
    // MCP stdio mode: expose SSH/SFTP tools to MCP clients over JSON-RPC
    // instead of running the DBX plugin server.
    if std::env::args().any(|arg| arg == "--mcp") {
        return crate::features::mcp::run_mcp_stdio(plugin_data_dir());
    }
    // Kernel teardown net: every child (local-terminal ConPTY conhost + shell
    // trees included) dies with the process, so a crashed/killed sidecar can
    // no longer orphan shells that burn a core in their headless conhosts.
    // No-op outside Windows; best-effort by design (never blocks startup).
    #[cfg(windows)]
    crate::platform::job_object::setup_process_job();
    log_sidecar_exit("serve-start".to_string());
    spawn_terminal_input_counter();
    let plugin = Plugin::new().map_err(std::io::Error::other)?;
    let metadata = PluginMetadata::new(PLUGIN_ID, env!("CARGO_PKG_VERSION"))
        .with_capability("connections")
        .with_capability("events")
        .with_capability("binary")
        .with_capability("filesystem");
    let result = PluginServer::new(metadata, plugin)
        .transport(PluginTransport::Framed)
        .worker_threads(4)
        .serve();
    // serve() only returns when stdin reaches EOF (host closed the pipe) or a
    // read fails; everything else — SIGTERM/SIGKILL, a crash — ends the
    // process without any trace. #33/#71 debugging showed mid-session sidecar
    // exits that leave zero output in the host log, so the exit cause is
    // appended here to tell "host closed stdin" (line present) apart from
    // "host signalled the process" (no line).
    log_sidecar_exit(match &result {
        Ok(()) => "serve-ok stdin-eof".to_string(),
        Err(error) => format!("serve-err {error}"),
    });
    result
}
