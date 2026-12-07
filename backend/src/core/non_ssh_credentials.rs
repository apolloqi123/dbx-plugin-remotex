//! 非 SSH 连接（telnet/vnc/rdp/serial）的协议与已存凭据暂存。
//!
//! 宿主把连接表单的密码字段（manifest `binding: "password"`）落在 lifecycle
//! `connection.password`，随 `connection/connect` 投递给 sidecar；但这几个协
//! 议的会话由前端 `telnet/start` / `vnc/start` / `rdp/start` 驱动，请求只带
//! `connectionId` 与连接参数、不带凭据（webview context 是无密钥白名单形状，
//! 前端永远拿不到）。这里按 connectionId 暂存 username + password，start 时
//! 请求未携带凭据才合并——用户在连接表单存了密码，就是"自动登录/免密认证"
//! 的意图；没存则维持旧行为（回落各自的连接弹窗）。
//!
//! 协议（`rdp`/`vnc`/`telnet`/`serial`）与凭据的生命周期不同：密码可以为空
//! （用户在 RDP/VNC 弹窗里手输），但协议必须一直保留，否则 webview 路由查询
//! `connection/protocol` 会得到空串并回落到 SSH 拨号（issue #1：RDP 连接被当
//! 成 SSH 反复重试）。因此空密码只清凭据、不清协议；`connection/disconnect`
//! 仍整条清除（协议可能已被改掉/连接已删除，断开后继续回答旧协议会误路由）。
//! 条目只存活在进程内存、容量封顶、Debug 不回显密码。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use zeroize::Zeroizing;

/// 封顶防泄漏：正常使用远达不到；超出时挤掉最旧的一条（插入序）。
const MAX_ENTRIES: usize = 256;

struct Entry {
    username: String,
    password: Zeroizing<String>,
    /// Connection host at the time the form was submitted. Used to avoid
    /// merging stale credentials when the VNC dialog targets another host.
    host: String,
    /// lifecycle `connection.external_config.protocol`（"rdp"/"telnet"/…），
    /// 供 webview 路由前向 sidecar 查询权威协议（宿主推给 webview 的
    /// connection 上下文不带该字段，见 App.vue connection 计算属性注释）。
    protocol: String,
    _inserted_at: std::time::Instant,
}

#[derive(Clone, Default)]
pub struct NonSshCredentials {
    entries: Arc<Mutex<HashMap<String, Entry>>>,
}

impl NonSshCredentials {
    pub fn new() -> Self {
        Self::default()
    }

    /// `connection/connect`（非 SSH 分支）：暂存该连接的协议与表单凭据。
    /// 空密码视为"清除已存凭据"，但协议必须保留（见模块注释）：连接表单
    /// 不存密码是常态，协议丢失会让 webview 把 RDP/VNC 连接当 SSH 拨号。
    /// 空协议不会覆盖已有协议（宿主旧推送缺字段时保持上一次的权威值）。
    /// Production always has a host; tests use this host-less convenience.
    #[cfg(test)]
    pub fn store(&self, connection_id: &str, username: &str, password: &str, protocol: &str) {
        self.store_with_host(connection_id, "", username, password, protocol);
    }

    /// Same as [`store`], additionally remembering the connection host so
    /// protocol start merges can reject stale credentials after a host edit.
    pub fn store_with_host(
        &self,
        connection_id: &str,
        host: &str,
        username: &str,
        password: &str,
        protocol: &str,
    ) {
        if connection_id.is_empty() {
            return;
        }
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let previous_protocol = entries
            .get(connection_id)
            .map(|entry| entry.protocol.clone())
            .unwrap_or_default();
        let protocol = if protocol.is_empty() {
            previous_protocol
        } else {
            protocol.to_string()
        };
        // 既无凭据也无协议：没有可保留的信息，直接清掉。
        if password.is_empty() && protocol.is_empty() {
            entries.remove(connection_id);
            return;
        }
        if entries.len() >= MAX_ENTRIES && !entries.contains_key(connection_id) {
            if let Some(oldest) = entries
                .iter()
                .min_by_key(|(_, entry)| entry._inserted_at)
                .map(|(id, _)| id.clone())
            {
                entries.remove(&oldest);
            }
        }
        entries.insert(
            connection_id.to_string(),
            Entry {
                // 空密码时凭据整体清空：协议条目不是"已存密码"的证据。
                username: if password.is_empty() {
                    String::new()
                } else {
                    username.to_string()
                },
                password: Zeroizing::new(if password.is_empty() {
                    String::new()
                } else {
                    password.to_string()
                }),
                host: host.to_string(),
                protocol,
                _inserted_at: std::time::Instant::now(),
            },
        );
    }

    /// `connection/disconnect`：连接关闭即清凭据与协议，不留进程内存活副本。
    /// 协议不跨断开保留：同一 id 可能被改成别的协议或删除，断开后继续回答旧
    /// 协议会让下一次 webview 路由到错误的会话族；重开连接时宿主会重新推送
    /// `connection/connect`（空密码也会重新登记协议，见 `store`）。
    pub fn drop_connection(&self, connection_id: &str) {
        if connection_id.is_empty() {
            return;
        }
        self.entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .remove(connection_id);
    }

    /// 连接改为 SSH（或本地 Shell）后丢弃非 SSH 协议：同一 connectionId
    /// 从 RDP 改成 SSH 时，残留的旧协议会让 `connection/protocol` 继续回答
    /// `rdp`，把 SSH 连接路由到错误的会话族。
    pub fn clear_protocol(&self, connection_id: &str) {
        if connection_id.is_empty() {
            return;
        }
        self.entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .remove(connection_id);
    }

    /// VNC start merge: only return credentials remembered for the same host,
    /// so a dialog pointed at another server cannot inherit them.
    pub fn get_for_host(&self, connection_id: &str, host: &str) -> Option<(String, String)> {
        let entries = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        entries.get(connection_id).and_then(|entry| {
            let host_matches = host.is_empty() || entry.host.is_empty() || entry.host == host;
            (!entry.password.is_empty() && host_matches)
                .then(|| (entry.username.clone(), entry.password.as_str().to_string()))
        })
    }

    /// start 合并时取凭据（owned 拷贝，锁内即释放）。空密码条目只承载
    /// 协议，不返回凭据（否则会向认证层合并空用户名/空密码）。
    pub fn get(&self, connection_id: &str) -> Option<(String, String)> {
        let entries = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        entries
            .get(connection_id)
            .filter(|entry| !entry.password.is_empty())
            .map(|entry| (entry.username.clone(), entry.password.as_str().to_string()))
    }

    /// webview 路由前查询权威协议（"rdp"/"telnet"/…；未暂存返回 None，
    /// 意味着宿主尚未推送该连接的 lifecycle——调用方按推送协议/ssh 处理）。
    pub fn protocol_of(&self, connection_id: &str) -> Option<String> {
        let entries = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        entries
            .get(connection_id)
            .map(|entry| entry.protocol.clone())
            .filter(|protocol| !protocol.is_empty())
    }
}

impl std::fmt::Debug for NonSshCredentials {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let entries = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        formatter
            .debug_struct("NonSshCredentials")
            .field("connection_ids", &entries.keys().collect::<Vec<_>>())
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_scoped_credentials_do_not_leak_across_hosts() {
        let registry = NonSshCredentials::new();
        registry.store_with_host("conn-1", "10.0.0.7", "ops", "s3cret", "vnc");
        assert_eq!(
            registry.get_for_host("conn-1", "10.0.0.7"),
            Some(("ops".to_string(), "s3cret".to_string()))
        );
        assert_eq!(registry.get_for_host("conn-1", "10.0.0.8"), None);
        // Hosts omitted by older hosts keep the previous behaviour.
        registry.store("conn-2", "ops", "s3cret", "vnc");
        assert_eq!(
            registry.get_for_host("conn-2", "anything"),
            Some(("ops".to_string(), "s3cret".to_string()))
        );
    }

    #[test]
    fn store_round_trips_username_and_password() {
        let registry = NonSshCredentials::new();
        registry.store("conn-1", "ops", "s3cret", "rdp");
        assert_eq!(
            registry.get("conn-1"),
            Some(("ops".to_string(), "s3cret".to_string()))
        );
        assert_eq!(registry.get("other"), None);
        // 协议随条目暂存，供 webview 路由前查询；未暂存返回 None。
        assert_eq!(registry.protocol_of("conn-1"), Some("rdp".to_string()));
        assert_eq!(registry.protocol_of("other"), None);
    }

    #[test]
    fn empty_password_clears_credentials_but_keeps_protocol() {
        let registry = NonSshCredentials::new();
        registry.store("conn-1", "ops", "s3cret", "rdp");
        registry.store("conn-1", "ops", "", "rdp");
        assert_eq!(
            registry.get("conn-1"),
            None,
            "cleared password must not linger"
        );
        // issue #1：空密码的连接（用户在 RDP 弹窗里手输）仍必须保留协议，
        // 否则 connection/protocol 返回空串，webview 会回落 SSH 拨号。
        assert_eq!(registry.protocol_of("conn-1"), Some("rdp".to_string()));
    }

    #[test]
    fn protocol_is_recorded_even_without_a_saved_password() {
        let registry = NonSshCredentials::new();
        registry.store("conn-1", "admin", "", "rdp");
        assert_eq!(registry.get("conn-1"), None);
        assert_eq!(registry.protocol_of("conn-1"), Some("rdp".to_string()));
    }

    #[test]
    fn empty_protocol_does_not_clobber_the_stored_one() {
        let registry = NonSshCredentials::new();
        registry.store("conn-1", "", "", "vnc");
        registry.store("conn-1", "ops", "s3cret", "");
        assert_eq!(registry.protocol_of("conn-1"), Some("vnc".to_string()));
        assert_eq!(
            registry.get("conn-1"),
            Some(("ops".to_string(), "s3cret".to_string()))
        );
    }

    #[test]
    fn drop_connection_removes_credentials_and_protocol() {
        let registry = NonSshCredentials::new();
        registry.store("conn-1", "", "s3cret", "telnet");
        registry.drop_connection("conn-1");
        assert_eq!(registry.get("conn-1"), None);
        assert_eq!(registry.protocol_of("conn-1"), None);
        registry.drop_connection("missing");
    }

    #[test]
    fn clear_protocol_removes_the_whole_entry() {
        let registry = NonSshCredentials::new();
        registry.store("conn-1", "", "", "rdp");
        registry.clear_protocol("conn-1");
        assert_eq!(registry.protocol_of("conn-1"), None);
        registry.clear_protocol("missing");
    }

    #[test]
    fn blank_connection_id_is_ignored() {
        let registry = NonSshCredentials::new();
        registry.store("", "ops", "s3cret", "rdp");
        assert_eq!(registry.get(""), None);
    }

    #[test]
    fn registry_is_capped_and_never_debug_prints_password() {
        let registry = NonSshCredentials::new();
        for index in 0..(MAX_ENTRIES + 8) {
            registry.store(&format!("conn-{index}"), "", "s3cret", "vnc");
        }
        let entries = registry
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        assert!(
            entries.len() <= MAX_ENTRIES,
            "cap exceeded: {}",
            entries.len()
        );
        drop(entries);
        let rendered = format!("{registry:?}");
        assert!(
            !rendered.contains("s3cret"),
            "debug leaked a password: {rendered}"
        );
    }
}
