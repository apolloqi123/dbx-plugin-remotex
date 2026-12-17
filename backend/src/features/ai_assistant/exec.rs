//! Command execution for approved tool calls.
//!
//! Two channels, one contract: an SSH target reuses the hidden stdio channel
//! (`SshRuntime::exec`, merged stdout+stderr, no PTY) and a local target runs
//! a short-lived platform shell process — never the interactive local PTY, so
//! the AI can not disturb the user's shell session.
//!
//! Output is capped per stream at [`MAX_OUTPUT_BYTES`]: a run that hits the
//! cap is killed and reported as `truncated` (the model gets the head of the
//! output, not a hung sidecar). Timeouts kill the process and cancel the SSH
//! exec, mirroring the completion host's decision D3.

use std::process::Stdio;
use std::time::{Duration, Instant};

use tokio::io::AsyncReadExt;

use super::protocol::{ExecOutcome, Target, MAX_OUTPUT_BYTES};
use crate::features::completion::security::truncate_utf8;
use crate::sessions::ssh::SshRuntime;

/// Runs one already-approved command on the target session.
pub(crate) async fn run(
    ssh: &SshRuntime,
    target: &Target,
    command: &str,
    cwd: Option<&str>,
    timeout_secs: u64,
    sudo: bool,
) -> Result<ExecOutcome, String> {
    let started = Instant::now();
    if target.local {
        run_local(command, cwd, timeout_secs, started).await
    } else {
        run_remote(ssh, target, command, cwd, timeout_secs, sudo, started).await
    }
}

/// Builds the remote command line: an explicit `cwd` is prefixed as a quoted
/// `cd` so the model's command runs where it expects (the exec channel has no
/// working-directory concept of its own).
pub(crate) fn remote_command_line(command: &str, cwd: Option<&str>) -> String {
    match cwd.map(str::trim).filter(|dir| !dir.is_empty()) {
        Some(dir) => format!(
            "cd {} && {}",
            crate::core::shell_quote::shell_quote(dir),
            command
        ),
        None => command.to_string(),
    }
}

async fn run_remote(
    ssh: &SshRuntime,
    target: &Target,
    command: &str,
    cwd: Option<&str>,
    timeout_secs: u64,
    sudo: bool,
    started: Instant,
) -> Result<ExecOutcome, String> {
    let line = remote_command_line(command, cwd);
    let exec_id = format!("ai-{}", uuid::Uuid::new_v4());
    // Two seconds of transport slack over the remote-side timeout so a clean
    // remote timeout wins; this race only catches a wedged channel.
    let budget = Duration::from_secs(timeout_secs.saturating_add(2));
    let exec = ssh.exec(
        &target.session_id,
        Some(&exec_id),
        &line,
        sudo,
        Some(timeout_secs),
    );
    match tokio::time::timeout(budget, exec).await {
        Ok(Ok(value)) => {
            let output = value
                .get("output")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let exit_code = value
                .get("exitCode")
                .and_then(serde_json::Value::as_i64)
                .and_then(|code| i32::try_from(code).ok());
            let (stdout, truncated) = truncate_utf8(output, MAX_OUTPUT_BYTES);
            Ok(ExecOutcome {
                exit_code,
                stdout,
                // The exec channel merges both streams; stderr is empty by
                // contract (same mapping as the completion SSH executor).
                stderr: String::new(),
                truncated,
                timed_out: false,
                duration_ms: elapsed_ms(started),
            })
        }
        Ok(Err(error)) => Err(format!("ai: {error}")),
        Err(_elapsed) => {
            let _ = ssh.cancel_exec(&exec_id);
            Ok(ExecOutcome::timed_out(elapsed_ms(started)))
        }
    }
}

async fn run_local(
    command: &str,
    cwd: Option<&str>,
    timeout_secs: u64,
    started: Instant,
) -> Result<ExecOutcome, String> {
    let mut builder = local_shell(command);
    builder
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // Put the shell in its own process group so cap/timeout teardown also
    // reaches grandchildren that inherited the pipes (Linux dash does not
    // always exec the final command, leaving `yes`/`sleep` holding stderr open).
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        builder.as_std_mut().process_group(0);
    }
    if let Some(dir) = cwd.map(str::trim).filter(|dir| !dir.is_empty()) {
        builder.current_dir(dir);
    }
    // A GUI-launched sidecar inherits a minimal PATH; give the shell the usual
    // prefixes so `git`/`docker`/Homebrew tools resolve like in the terminal.
    if let Some(path) = local_path() {
        builder.env("PATH", path);
    }
    let mut child = builder
        .spawn()
        .map_err(|error| format!("ai: failed to start the local shell: {error}"))?;
    let run = collect_bounded(&mut child, MAX_OUTPUT_BYTES);
    match tokio::time::timeout(Duration::from_secs(timeout_secs.max(1)), run).await {
        Ok((out, err, truncated, Ok(status))) => Ok(ExecOutcome {
            exit_code: status.code(),
            stdout: String::from_utf8_lossy(&out).into_owned(),
            stderr: String::from_utf8_lossy(&err).into_owned(),
            truncated,
            timed_out: false,
            duration_ms: elapsed_ms(started),
        }),
        Ok((_, _, _, Err(error))) => Err(format!("ai: local process failed: {error}")),
        Err(_elapsed) => {
            kill_local_child(&mut child);
            let _ = child.wait().await;
            Ok(ExecOutcome::timed_out(elapsed_ms(started)))
        }
    }
}

/// Kills the local child and, on Unix, its whole process group (the spawn
/// created one). Reaping stays with the caller.
fn kill_local_child(child: &mut tokio::process::Child) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        // SAFETY: killpg only signals the process group led by `pid`; a gone
        // group fails with ESRCH, ignored here.
        unsafe {
            libc::killpg(pid as libc::pid_t, libc::SIGKILL);
        }
    }
    let _ = child.start_kill();
}

fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

#[cfg(unix)]
fn local_shell(command: &str) -> tokio::process::Command {
    let mut builder = tokio::process::Command::new("sh");
    builder.arg("-c").arg(command);
    builder
}

#[cfg(windows)]
fn local_shell(command: &str) -> tokio::process::Command {
    let mut builder = tokio::process::Command::new("cmd");
    builder.arg("/C").arg(command);
    builder
}

/// `PATH` for the local shell: the sidecar's own PATH plus the probe's usual
/// prefixes (deduplicated, order preserved).
fn local_path() -> Option<std::ffi::OsString> {
    let mut seen = std::collections::HashSet::new();
    let mut dirs = Vec::new();
    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            if !dir.as_os_str().is_empty() && seen.insert(dir.clone()) {
                dirs.push(dir);
            }
        }
    }
    for dir in super::agents::default_search_dirs() {
        if seen.insert(dir.clone()) {
            dirs.push(dir);
        }
    }
    if dirs.is_empty() {
        return None;
    }
    std::env::join_paths(dirs).ok()
}

/// Reads both pipes concurrently until EOF or the cap; hitting the cap kills
/// the child (its writes would otherwise block forever and the waiter would
/// hang until the timeout).
async fn collect_bounded(
    child: &mut tokio::process::Child,
    cap: usize,
) -> (
    Vec<u8>,
    Vec<u8>,
    bool,
    std::io::Result<std::process::ExitStatus>,
) {
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let mut out_buf = Vec::new();
    let mut err_buf = Vec::new();
    let mut out_chunk = [0u8; 8192];
    let mut err_chunk = [0u8; 8192];
    let mut out_open = stdout.is_some();
    let mut err_open = stderr.is_some();
    let mut truncated = false;
    while out_open || err_open {
        tokio::select! {
            read = read_step(stdout.as_mut(), &mut out_chunk), if out_open => {
                match read {
                    Ok(0) => out_open = false,
                    Ok(n) => {
                        if !append_capped(&mut out_buf, &out_chunk[..n], cap) {
                            out_open = false;
                            err_open = false;
                            truncated = true;
                            kill_local_child(child);
                        }
                    }
                    Err(_) => out_open = false,
                }
            }
            read = read_step(stderr.as_mut(), &mut err_chunk), if err_open => {
                match read {
                    Ok(0) => err_open = false,
                    Ok(n) => {
                        if !append_capped(&mut err_buf, &err_chunk[..n], cap) {
                            out_open = false;
                            err_open = false;
                            truncated = true;
                            kill_local_child(child);
                        }
                    }
                    Err(_) => err_open = false,
                }
            }
        }
    }
    let status = child.wait().await;
    (out_buf, err_buf, truncated, status)
}

async fn read_step<R>(reader: Option<&mut R>, chunk: &mut [u8]) -> std::io::Result<usize>
where
    R: tokio::io::AsyncRead + Unpin + ?Sized,
{
    match reader {
        Some(reader) => reader.read(chunk).await,
        None => Ok(0),
    }
}

/// Appends at most up to `cap`; false means the stream is full.
fn append_capped(buffer: &mut Vec<u8>, data: &[u8], cap: usize) -> bool {
    let room = cap.saturating_sub(buffer.len());
    if data.len() > room {
        buffer.extend_from_slice(&data[..room]);
        return false;
    }
    buffer.extend_from_slice(data);
    buffer.len() < cap
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn local_target(session: &str) -> Target {
        Target {
            local: true,
            session_id: session.to_string(),
            connection_id: String::new(),
            read_only: false,
        }
    }

    #[test]
    fn remote_cwd_is_shell_quoted() {
        assert_eq!(remote_command_line("ls -la", None), "ls -la");
        assert_eq!(remote_command_line("ls", Some("  ")), "ls");
        assert_eq!(
            remote_command_line("ls", Some("/srv/it's here")),
            "cd '/srv/it'\\''s here' && ls"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn ssh_runtime_is_unused_for_local_targets() {
        // Local execution must not touch the SSH runtime; a runtime pointing
        // at a scratch data dir is enough to prove the branch selection.
        let dir = tempfile::tempdir().unwrap();
        let runtime = crate::sessions::ssh::SshRuntime::new(dir.path().to_path_buf());
        let out = run(
            &runtime,
            &local_target("s1"),
            "printf hello",
            None,
            5,
            false,
        )
        .await
        .unwrap();
        assert_eq!(out.exit_code, Some(0));
        assert_eq!(out.stdout, "hello");
        assert_eq!(out.stderr, "");
        assert!(!out.truncated && !out.timed_out);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn local_nonzero_exit_and_stderr_are_captured() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = crate::sessions::ssh::SshRuntime::new(dir.path().to_path_buf());
        let out = run(
            &runtime,
            &local_target("s1"),
            "echo boom >&2; exit 3",
            None,
            5,
            false,
        )
        .await
        .unwrap();
        assert_eq!(out.exit_code, Some(3));
        assert_eq!(out.stderr.trim(), "boom");
        assert!(!out.timed_out);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn local_cwd_is_honoured() {
        let dir = tempfile::tempdir().unwrap();
        let target_dir = dir.path().join("work");
        std::fs::create_dir(&target_dir).unwrap();
        let runtime = crate::sessions::ssh::SshRuntime::new(dir.path().to_path_buf());
        let out = run(
            &runtime,
            &local_target("s1"),
            "pwd",
            target_dir.to_str(),
            5,
            false,
        )
        .await
        .unwrap();
        let expected = std::fs::canonicalize(&target_dir).unwrap();
        assert_eq!(std::path::Path::new(out.stdout.trim()), expected.as_path());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn local_timeout_kills_the_process() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = crate::sessions::ssh::SshRuntime::new(dir.path().to_path_buf());
        let started = Instant::now();
        let out = run(&runtime, &local_target("s1"), "sleep 5", None, 1, false)
            .await
            .unwrap();
        assert!(out.timed_out);
        assert_eq!(out.exit_code, None);
        assert_eq!(out.stdout, "");
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn local_output_cap_truncates_and_kills() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = crate::sessions::ssh::SshRuntime::new(dir.path().to_path_buf());
        // Nested shell reproduces the fork case where a grandchild keeps the
        // stderr pipe open after the shell is killed.
        let out = run(
            &runtime,
            &local_target("s1"),
            "sh -c 'yes x'",
            None,
            5,
            false,
        )
        .await
        .unwrap();
        assert!(out.truncated);
        assert_eq!(out.stdout.len(), MAX_OUTPUT_BYTES);
        assert!(!out.timed_out);
    }

    #[test]
    fn append_capped_stops_at_the_limit() {
        let mut buffer = Vec::new();
        assert!(append_capped(&mut buffer, b"abc", 5));
        assert!(!append_capped(&mut buffer, b"def", 5));
        assert_eq!(buffer, b"abcde");
    }
}
