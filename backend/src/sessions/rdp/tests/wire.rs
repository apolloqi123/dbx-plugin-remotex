//! RDP 线制请求的解析与脱敏（B6）：start 请求的 Debug 不得带出凭据，
//! 交互式登录开关按缺省/显式值解析。从 `tests.rs` 拆出（结构守卫行数预算）。

use super::*;

#[test]
fn start_request_debug_redacts_the_password() {
    let request: RdpStartRequest = serde_json::from_value(serde_json::json!({
        "workbenchId": "w1", "host": "rdp.local", "username": "admin",
        "password": "hunter2"
    }))
    .expect("parse");
    let rendered = format!("{request:?}");
    assert!(rendered.contains("<set>"), "{rendered}");
    assert!(!rendered.contains("hunter2"), "{rendered}");
    let request: RdpStartRequest = serde_json::from_value(serde_json::json!({
        "workbenchId": "w1", "host": "rdp.local", "username": "admin"
    }))
    .expect("parse");
    assert!(format!("{request:?}").contains("None"));
}

#[test]
fn start_request_reads_the_autologon_switch() {
    // issue #6：卡在「请稍等」时改走交互式登录（Windows 登录界面手动输入）。
    // 请求缺省 = 交给 sidecar 的 true；显式 false 必须原样解析进来。
    let omitted: RdpStartRequest = serde_json::from_value(serde_json::json!({
        "workbenchId": "w1", "host": "rdp.local", "username": "admin"
    }))
    .expect("parse");
    assert_eq!(omitted.autologon, None);
    let disabled: RdpStartRequest = serde_json::from_value(serde_json::json!({
        "workbenchId": "w1", "host": "rdp.local", "username": "admin",
        "autologon": false
    }))
    .expect("parse");
    assert_eq!(disabled.autologon, Some(false));
}

#[test]
fn autologon_defaults_on_and_the_switch_is_honoured() {
    // 默认落点是 true（历史行为）：写成 unwrap_or(false) 会让所有连接突然
    // 变成「停在登录界面」。RPC 与运行时共用这一个解析函数。
    assert!(resolve_autologon(None));
    assert!(resolve_autologon(Some(true)));
    assert!(!resolve_autologon(Some(false)));
}

#[test]
fn form_password_is_not_merged_for_interactive_logon() {
    // issue #6：交互式登录不合并表单里保存的密码（前端也不下发密码），凭据只在
    // Windows 登录界面由用户输入；缺省/显式 true 维持原有合并语义。
    assert!(merges_form_password(None));
    assert!(merges_form_password(Some(true)));
    assert!(!merges_form_password(Some(false)));
}
