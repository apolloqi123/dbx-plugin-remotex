//! Remote Desktop RPC handlers.

use super::*;
use crate::platform::diagnostics::*;

impl Plugin {
    pub(super) fn handle_remote_desktop(
        &self,
        method: &str,
        params: Value,
        emitter: &PluginEmitter,
    ) -> Result<Value, String> {
        match method {
            // VNC 远程桌面会话（RFB 6143 客户端，nyaterm-parity P2 2d）：入口在
            // SSH 工作台工具栏，用户显式点击才会创建。引擎为上游 vnc-rs 0.6
            // （尽调见 docs/plans/SPIKE_VNC_SESSION.zh-CN.md）；仅声明 ZRLE+Raw 编码，
            // 帧缓冲上限 3840x2160；帧以 44 字节 patch 头（RGBA）走
            // `vnc/frame/{id}` 二进制通道，生命周期事件 `vnc/session/state`，
            // 远端剪贴板更新走 `vnc/clipboard` 事件。classic VNC-Auth 密码
            // ≤8 字节，仅建议在可信网络使用（None 认证为明文协议）。
            "vnc/start" => {
                let mut request: crate::sessions::vnc::VncStartRequest = parse(params)?;
                let explicit_password = request
                    .password
                    .as_deref()
                    .map(|password| !password.is_empty())
                    .unwrap_or(false);
                // 表单凭据合并：仅在目标 host 与连接记录一致时回填，避免弹窗
                // 改 host 后把上一台机器的账号/密码发给新服务器；请求已带值
                // 时不覆盖。
                if request.use_stored_credentials.unwrap_or(true) {
                    if let Some((username, password)) = self.non_ssh_creds.get_for_host(
                        request.connection_id.as_deref().unwrap_or_default(),
                        request.host.trim(),
                    ) {
                        let request_user = request.username.as_deref().unwrap_or("").trim();
                        let stored_user = username.trim();
                        let same_user = request_user.is_empty()
                            || stored_user.is_empty()
                            || request_user == stored_user;
                        if !explicit_password
                            && same_user
                            && request
                                .password
                                .as_deref()
                                .map(str::is_empty)
                                .unwrap_or(true)
                        {
                            request.password = Some(password);
                        }
                        if !explicit_password && request_user.is_empty() && !stored_user.is_empty()
                        {
                            request.username = Some(username.clone());
                        }
                    }
                }
                // 连接配置里已经填过凭据时，lifecycle `connection/connect`
                // 可能比 webview 路由晚到几十毫秒：短暂等待并重试合并，避免
                // 已保存的密码被误判为“未填写”而再次弹框。
                let mut waited = 0u32;
                while !explicit_password
                    && request.use_stored_credentials.unwrap_or(true)
                    && request
                        .password
                        .as_deref()
                        .map(str::is_empty)
                        .unwrap_or(true)
                    && request.connection_id.is_some()
                    && waited < 6
                {
                    std::thread::sleep(std::time::Duration::from_millis(120));
                    waited += 1;
                    if let Some((username, password)) = self.non_ssh_creds.get_for_host(
                        request.connection_id.as_deref().unwrap_or_default(),
                        request.host.trim(),
                    ) {
                        let request_user = request.username.as_deref().unwrap_or("").trim();
                        let stored_user = username.trim();
                        let same_user = request_user.is_empty()
                            || stored_user.is_empty()
                            || request_user == stored_user;
                        if same_user {
                            request.password = Some(password);
                        }
                        if request_user.is_empty() && !stored_user.is_empty() {
                            request.username = Some(username);
                        }
                    }
                }
                // 生命周期凭据优先；vault 只补缺失项。连接表单可能只有密码
                // （没有 macOS 账号），因此账号也从上一次成功登录的 vault
                // 条目恢复，direct-start 才能直接走 ARD。
                if request.use_stored_credentials.unwrap_or(true) && !explicit_password {
                    let host = request.host.trim();
                    let port = request.port.unwrap_or(5900);
                    let current_user = request.username.as_deref().map(str::trim).unwrap_or("");
                    let mut saved = crate::sessions::vnc::vnc_credential_key(Some(current_user));
                    if let Some((user, password)) =
                        load_vnc_credential(&self.ssh.data_dir, host, port, &saved).or_else(|| {
                            saved = crate::sessions::vnc::vnc_credential_key(None);
                            load_vnc_credential(&self.ssh.data_dir, host, port, &saved)
                        })
                    {
                        let same_user = current_user.is_empty()
                            || user.as_deref().map(str::is_empty).unwrap_or(true)
                            || user.as_deref() == Some(current_user);
                        if same_user {
                            if request
                                .username
                                .as_deref()
                                .map(str::trim)
                                .map(str::is_empty)
                                .unwrap_or(true)
                            {
                                request.username = user;
                            }
                            if request
                                .password
                                .as_deref()
                                .map(str::is_empty)
                                .unwrap_or(true)
                            {
                                request.password = Some(password);
                            }
                        }
                    }
                }
                // No remembered/typed password: ask for credentials up front
                // instead of authenticating once, failing, and flashing an
                // error before the dialog opens. Only when an account is set
                // (ARD); a passwordless classic VNC server still direct-starts.
                if request.use_stored_credentials.unwrap_or(true)
                    && request.accept_needs_credentials == Some(true)
                    && request
                        .username
                        .as_deref()
                        .map(str::trim)
                        .map(|username| !username.is_empty())
                        .unwrap_or(false)
                    && request
                        .password
                        .as_deref()
                        .map(str::is_empty)
                        .unwrap_or(true)
                {
                    return Ok(json!({
                        "needsCredentials": true,
                        "host": request.host.trim(),
                        "port": request.port.unwrap_or(5900),
                        "username": request.username,
                    }));
                }
                self.runtime.block_on(self.vnc.start_with_credentials(
                    request,
                    emitter.clone(),
                    Some(self.ssh.data_dir.clone()),
                ))
            }

            // 键盘/指针事件转发（keysym 由前端映射后传入）；`vnc/write` 为
            // 同语义别名。
            "vnc/input" | "vnc/write" => {
                let request: crate::sessions::vnc::VncInputRequest = parse(params)?;
                self.runtime
                    .block_on(self.vnc.input(&request.session_id, request.event))?;
                Ok(json!({ "success": true }))
            }

            // 会话内动态分辨率：RFB SetDesktopSize（ExtendedDesktopSize），
            // 服务端确认后替换保留桌面并整幅刷新，不换代。
            "vnc/resize" => {
                let request: crate::sessions::vnc::VncResizeRequest = parse(params)?;
                self.runtime.block_on(self.vnc.resize(
                    &request.session_id,
                    request.width,
                    request.height,
                    request.request_id,
                ))
            }

            // 只读（仅查看）模式开关：后端边界丢弃输入（ReleaseAll 除外）。
            "vnc/set-read-only" => {
                let request: crate::sessions::vnc::VncSetReadOnlyRequest = parse(params)?;
                self.runtime.block_on(
                    self.vnc
                        .set_read_only(&request.session_id, request.read_only),
                )
            }

            // 手动重连：generation 计数防串话，保留帧缓冲做整幅重绘。
            "vnc/reconnect" => {
                let session_id = required_string(&params, "sessionId")?;
                self.runtime
                    .block_on(self.vnc.reconnect(session_id, emitter.clone()))
            }

            // 本地剪贴板 → 远端（Latin-1、≤1MiB）。
            "vnc/set-clipboard" => {
                let session_id = required_string(&params, "sessionId")?;
                let text = required_string(&params, "text")?.to_string();
                self.runtime
                    .block_on(self.vnc.set_clipboard(session_id, text))?;
                Ok(json!({ "success": true }))
            }

            "vnc/close" => {
                let session_id = required_string(&params, "sessionId")?;
                self.runtime.block_on(self.vnc.close(session_id))?;
                Ok(json!({ "success": true }))
            }

            "vnc/replay" => {
                let session_id = required_string(&params, "sessionId")?;
                let batch_frames = params
                    .get("batchFrames")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                self.runtime
                    .block_on(self.vnc.replay(session_id, batch_frames, emitter))
            }

            "vnc/list" => Ok(self.runtime.block_on(self.vnc.list())),

            // RDP 远程桌面会话（RDP-2，nyaterm-parity P3-4）：引擎为 RDP-1
            // vendored IronRDP 链（0.17 lockstep）。范围（评审定案，见
            // docs/reviews/RDP_CREDSSP_REVIEW_CHECKLIST.zh-CN.md）：密码/NLA（CredSSP）
            // + TLS + 文本剪贴板 + 断线重连；不做音频/驱动器重定向/网关/UDP/
            // Kerberos。桌面帧以 44 字节 patch 头走 `rdp/frame/{id}`（与
            // vnc/frame 同族），生命周期事件 `rdp/session/state`，远端剪贴板
            // 更新走 `rdp/clipboard` 事件。安全红线：密码以 Zeroizing 持有、
            // 不进日志/审计/错误；证书策略 fail-closed（prompt 默认、120s
            // 确认窗、remember 记入 rdp-known-certs.json）；剪贴板 text-only
            // + 16 MiB 上限；认证类失败不自动重连。
            "rdp/start" => {
                let mut request: crate::sessions::rdp::RdpStartRequest = parse(params)?;
                // A saved RDP connection is explicit opt-in: the user created an
                // RDP card/profile, so its staged protocol lets `rdp/start`
                // bypass the dialog-only enable gate. Ad-hoc dialog sessions
                // still require the setting.
                let saved_rdp = request
                    .connection_id
                    .as_deref()
                    .and_then(|id| self.non_ssh_creds.protocol_of(id))
                    .as_deref()
                    == Some("rdp");
                if !saved_rdp {
                    rdp_start_gate(&plugin_data_dir())?;
                }
                // 表单密码/用户名合并：请求已带密码（弹窗路径）时不覆盖；
                // 用户名只在请求留空时补（连接表单 username 对 telnet/rdp 可见）。
                // 交互式登录（autologon=false，issue #6）只跳过密码合并：该模式的
                // 全部意义就是不向目标机预交凭据，由用户在 Windows 登录界面自己
                // 输入；用户名不是机密，照常补齐，否则表单留空的连接会直接失败。
                let interactive_logon =
                    !crate::sessions::rdp::wire::merges_form_password(request.autologon);
                let wants_form_password = !interactive_logon
                    && request
                        .password
                        .as_deref()
                        .map(str::is_empty)
                        .unwrap_or(true);
                let wants_form_username = request.username.trim().is_empty();
                if wants_form_password || wants_form_username {
                    let merge_id = request
                        .connection_id
                        .as_deref()
                        .unwrap_or_default()
                        .to_string();
                    if let Some((username, password)) = self
                        .non_ssh_creds
                        .get(request.connection_id.as_deref().unwrap_or_default())
                    {
                        log_rdp_debug(format!(
                            "rdp/start merge id={merge_id}: staged credentials (password merged: {wants_form_password})"
                        ));
                        if wants_form_password {
                            request.password = Some(password);
                        }
                        if wants_form_username && !username.is_empty() {
                            request.username = username;
                        }
                    } else {
                        log_rdp_debug(format!(
                            "rdp/start merge id={merge_id}: no staged credentials (password stays empty)"
                        ));
                    }
                }
                self.runtime
                    .block_on(self.rdp.start(request, emitter.clone(), &plugin_data_dir()))
            }

            // 键盘/指针事件转发（scancode + extended 位，映射同 NyaTerm）；
            // `rdp/write` 为同语义别名。
            "rdp/input" | "rdp/write" => {
                let request: crate::sessions::rdp::RdpInputRequest = parse(params)?;
                self.runtime
                    .block_on(self.rdp.input(&request.session_id, request.input))?;
                Ok(json!({ "success": true }))
            }

            // 会话内动态分辨率：MS-RDPEDISP Monitor Layout → 服务端
            // Deactivate-Reactivation；不再换代重连（见 resize 文档）。
            "rdp/resize" => {
                let request: crate::sessions::rdp::RdpResizeRequest = parse(params)?;
                self.runtime.block_on(self.rdp.resize(
                    &request.session_id,
                    request.width,
                    request.height,
                    request.scale_factor,
                ))
            }

            // 本地剪贴板 → 远端（text-only，16 MiB 上限）。
            "rdp/set-clipboard" => {
                let session_id = required_string(&params, "sessionId")?;
                let text = required_string(&params, "text")?.to_string();
                self.runtime
                    .block_on(self.rdp.set_clipboard(session_id, text))?;
                Ok(json!({ "success": true }))
            }

            // 手动重连：generation 计数防串话。
            "rdp/reconnect" => {
                let session_id = required_string(&params, "sessionId")?;
                self.runtime
                    .block_on(self.rdp.reconnect(session_id, emitter.clone()))
            }

            // 证书确认应答（`connection/challenge` kind=rdp-certificate）。
            // 缺省 accept=false：超时/取消一律拒绝（fail-closed）。
            "rdp/certificate/resolve" => {
                let challenge_id = required_string(&params, "challengeId")?;
                let accept = params
                    .get("accept")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let remember = params
                    .get("remember")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                self.rdp
                    .resolve_certificate(challenge_id, accept, remember)?;
                Ok(json!({ "success": true }))
            }

            // 文件/文件夹剪贴板（CLIPRDR 文件传输，双向）。出站：begin → chunk(1 MiB)
            // → commit；commit 只在远端协商了 STREAM_FILECLIP_ENABLED 后入队。
            // 入站：远端复制文件后自动下载并打包为 zip，前端按 read 流式取回。
            "rdp/clipboard-files/begin" => {
                let request: crate::sessions::rdp::wire::ClipboardFilesBeginRequest =
                    parse(params)?;
                self.runtime.block_on(
                    self.rdp
                        .clipboard_files_begin(&request.session_id, &request.files),
                )
            }
            "rdp/clipboard-files/chunk" => {
                let request: crate::sessions::rdp::wire::ClipboardFilesChunkRequest =
                    parse(params)?;
                self.runtime.block_on(self.rdp.clipboard_files_chunk(
                    &request.session_id,
                    &request.upload_id,
                    request.index,
                    request.offset,
                    &request.data_base64,
                ))
            }
            "rdp/clipboard-files/commit" => {
                let request: crate::sessions::rdp::wire::ClipboardFilesUploadRequest =
                    parse(params)?;
                self.runtime.block_on(
                    self.rdp
                        .clipboard_files_commit(&request.session_id, &request.upload_id),
                )
            }
            "rdp/clipboard-files/abort" => {
                let request: crate::sessions::rdp::wire::ClipboardFilesUploadRequest =
                    parse(params)?;
                self.runtime.block_on(
                    self.rdp
                        .clipboard_files_abort(&request.session_id, &request.upload_id),
                )
            }
            "rdp/clipboard-files/read" => {
                let request: crate::sessions::rdp::wire::ClipboardFilesReadRequest = parse(params)?;
                self.runtime.block_on(self.rdp.clipboard_files_read(
                    &request.session_id,
                    request.offset,
                    request.length,
                ))
            }
            "rdp/clipboard-files/archive" => {
                let session_id = required_string(&params, "sessionId")?;
                self.runtime
                    .block_on(self.rdp.clipboard_files_archive(session_id))
            }
            "rdp/clipboard-files/download" => {
                let session_id = required_string(&params, "sessionId")?;
                self.runtime
                    .block_on(self.rdp.clipboard_files_download(session_id))
            }
            "rdp/clipboard-files/clear" => {
                let session_id = required_string(&params, "sessionId")?;
                self.runtime
                    .block_on(self.rdp.clipboard_files_clear(session_id))
            }
            "rdp/clipboard-files/status" => {
                let session_id = required_string(&params, "sessionId")?;
                self.runtime
                    .block_on(self.rdp.clipboard_files_status(session_id))
            }

            "rdp/close" => {
                let session_id = required_string(&params, "sessionId")?;
                self.runtime.block_on(self.rdp.close(session_id))?;
                Ok(json!({ "success": true }))
            }

            "rdp/replay" => {
                let session_id = required_string(&params, "sessionId")?;
                let compress_frames = params
                    .get("compressFrames")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                self.runtime
                    .block_on(self.rdp.replay(session_id, compress_frames, emitter))
            }

            "rdp/list" => Ok(self.runtime.block_on(self.rdp.list())),
            _ => Err(format!("Method not found: {method}")),
        }
    }
}

/// Parses a saved VNC credential: JSON `{username,password}` (current) or a
/// legacy plain password. Returns `(account, password)`.
fn load_vnc_credential(
    dir: &std::path::Path,
    host: &str,
    port: u16,
    key: &str,
) -> Option<(Option<String>, String)> {
    let raw = crate::features::remote_files::credentials::load(dir, host, port, key)?;
    match serde_json::from_str::<serde_json::Value>(&raw) {
        Ok(serde_json::Value::Object(map)) => {
            let password = map.get("password").and_then(serde_json::Value::as_str)?;
            if password.is_empty() {
                return None;
            }
            let username = map
                .get("username")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(str::to_string);
            Some((username, password.to_string()))
        }
        // Legacy entries are the raw password; even a numeric PIN may parse as
        // a JSON scalar, so only objects take the structured path.
        _ => (!raw.is_empty()).then_some((None, raw)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved(dir: &std::path::Path, key: &str, raw: &str) {
        crate::features::remote_files::credentials::save(dir, "10.0.0.7", 5900, key, raw)
            .expect("save credential");
    }

    #[test]
    fn parses_structured_and_legacy_vnc_credentials() {
        let dir = tempfile::tempdir().expect("tempdir");
        let key = crate::sessions::vnc::vnc_credential_key(Some("111"));
        saved(dir.path(), &key, r#"{"username":"111","password":"1111"}"#);
        assert_eq!(
            load_vnc_credential(dir.path(), "10.0.0.7", 5900, &key),
            Some((Some("111".to_string()), "1111".to_string()))
        );

        // Legacy plain password, including a numeric PIN that is valid JSON.
        for raw in ["hunter2", "1234"] {
            let legacy = crate::sessions::vnc::vnc_credential_key(None);
            saved(dir.path(), &legacy, raw);
            assert_eq!(
                load_vnc_credential(dir.path(), "10.0.0.7", 5900, &legacy),
                Some((None, raw.to_string()))
            );
        }
    }
}
