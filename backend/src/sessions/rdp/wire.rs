//! RDP RPC 线制类型（rdp/start、rdp/input、rdp/resize 的请求形状）与
//! 请求调试脱敏（Debug impl 只出 `<set>`/`None`，凭据不落日志）。
use serde::Deserialize;

/// Wire identity bounds (B6/F6, rdp-security-review): DNS hostname cap plus
/// reasonable identity caps. Rejected at start, never truncated.
pub(crate) const MAX_HOST_LEN: usize = 255;
pub(crate) const MAX_USERNAME_LEN: usize = 128;
pub(crate) const MAX_DOMAIN_LEN: usize = 128;
/// Unicode text input bound per `rdp/input` command (E5a,
/// rdp-security-review): each character expands into a press+release
/// operation pair, so unbounded text would materialize an unbounded
/// operation list. Rejected whole, never truncated.
pub(crate) const MAX_UNICODE_TEXT_CHARS: usize = 4096;

/// `Debug` is manual and redacts the password (`<set>`/`None`, the
/// `ImportedAuth` precedent): sessions can legitimately end up in derived
/// `Debug` output, and a future log or panic message must never be able to
/// carry a credential (B6, rdp-security-review).
impl std::fmt::Debug for RdpStartRequest {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("RdpStartRequest")
            .field("workbench_id", &self.workbench_id)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("username", &self.username)
            .field("password", &redacted_secret_flag(&self.password))
            .field("domain", &self.domain)
            .field("width", &self.width)
            .field("height", &self.height)
            .field("scale_factor", &self.scale_factor)
            .field("use_nla", &self.use_nla)
            .field("autologon", &self.autologon)
            .field("certificate_policy", &self.certificate_policy)
            .field("clipboard", &self.clipboard)
            .field("reconnect_attempts", &self.reconnect_attempts)
            .finish()
    }
}

/// `<set>`/`None` instead of the secret itself (mirrors the redaction style
/// of `connection_import::redacted_secret_flag`).
fn redacted_secret_flag(value: &Option<String>) -> &'static str {
    if value.is_some() {
        "<set>"
    } else {
        "None"
    }
}

/// `rdp/start` 是否应把连接表单里保存的密码合并进请求（issue #6）。
///
/// 交互式登录（`autologon: Some(false)`）的整个意义就是不向目标机预交凭据：
/// 用户在 Windows 登录界面自己输入。此时既不合并已存密码，前端也不下发密码，
/// Client Info 里因此没有密码可泄漏（关 NLA 后密码只受 TLS 保护）。
pub(crate) fn merges_form_password(autologon: Option<bool>) -> bool {
    autologon != Some(false)
}

/// 会话条目的自动登录开关默认值（`rdp/start` 缺省 = true，历史行为）。
/// 抽成纯函数，避免默认值在 RPC/运行时两处各写一遍后漂移。
pub(crate) fn resolve_autologon(request: Option<bool>) -> bool {
    request.unwrap_or(true)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RdpStartRequest {
    pub workbench_id: String,
    /// Owning plugin connection (lifecycle identity). The start merge uses it
    /// to pull the connection form's saved password — the webview never sees
    /// credentials, so it cannot pass them here itself.
    pub connection_id: Option<String>,
    pub host: String,
    /// Defaults to 3389.
    pub port: Option<u16>,
    pub username: String,
    /// Password for NLA/CredSSP (or the legacy TLS logon screen). Held in
    /// `Zeroizing`, never logged, never echoed into errors or events. The
    /// plaintext window is one request-handling cycle only (wire parse →
    /// `Zeroizing`), see rdp-security-review B6.
    pub password: Option<String>,
    /// Optional Windows domain (empty = local account).
    pub domain: Option<String>,
    /// Initial desktop size; defaults to 1280x800.
    pub width: Option<u16>,
    pub height: Option<u16>,
    /// TS_UD_CS_CORE DesktopScaleFactor (100 = 1:1, 100..=500; default 100).
    pub scale_factor: Option<u32>,
    /// NLA (CredSSP) on/off; default true via preferences.
    pub use_nla: Option<bool>,
    /// 是否让服务端自动登录（Client Info 的 INFO_AUTOLOGON）；默认 true。
    ///
    /// 关掉后 Windows 会在登录界面等待用户输入，而不是用本次连接带的凭据
    /// 静默登录。思路接近 mstsc 关掉 CredSSP 后手动登录 / 以「其他用户」登录
    /// 那类绕过，但不完全等价，且要求目标机允许非 NLA 连接（见 `merges_form_password`）。
    pub autologon: Option<bool>,
    /// prompt (default) / strict / accept-temporarily, via preferences.
    pub certificate_policy: Option<String>,
    /// Text clipboard redirection; default true.
    pub clipboard: Option<bool>,
    /// Automatic reconnects after transport failures (default 5, max 10).
    pub reconnect_attempts: Option<u32>,
    /// Frontend capability: inflate zlib-compressed single patch frames.
    #[serde(default)]
    pub compress_frames: Option<bool>,
}

/// `rdp/input` payload (alias `rdp/write`). Shape follows NyaTerm's
/// `RdpInputEvent`: scancodes (with the extended flag), mouse, wheel in
/// browser delta units, and a Unicode text path for IME-ish injection.
/// Field names are snake_case; the camelCase forms the frontend sends
/// (`scanCode`/`deltaX`/`deltaY`) are accepted as aliases (NyaTerm wire
/// compatibility).
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind")]
pub enum RdpWireInput {
    #[serde(rename = "key-down")]
    KeyDown {
        /// The protocol scancode space is u8: serde rejects values > 0xFF
        /// outright instead of silently truncating them (E5b,
        /// rdp-security-review).
        #[serde(alias = "scanCode")]
        scan_code: u8,
        #[serde(default)]
        extended: bool,
    },
    #[serde(rename = "key-up")]
    KeyUp {
        #[serde(alias = "scanCode")]
        scan_code: u8,
        #[serde(default)]
        extended: bool,
    },
    #[serde(rename = "mouse-move")]
    MouseMove { x: u32, y: u32 },
    #[serde(rename = "mouse-button")]
    MouseButton {
        button: String,
        pressed: bool,
        x: u32,
        y: u32,
    },
    #[serde(rename = "mouse-wheel")]
    MouseWheel {
        #[serde(alias = "deltaX")]
        delta_x: f64,
        #[serde(alias = "deltaY")]
        delta_y: f64,
        x: u32,
        y: u32,
    },
    #[serde(rename = "unicode")]
    Unicode { text: String },
    #[serde(rename = "release-all")]
    ReleaseAll,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RdpInputRequest {
    pub session_id: String,
    #[serde(flatten)]
    pub input: RdpWireInput,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RdpResizeRequest {
    pub session_id: String,
    pub width: u16,
    pub height: u16,
    /// Optional new DesktopScaleFactor; omitted keeps the session's current one.
    pub scale_factor: Option<u32>,
}

/// Default DesktopScaleFactor when a request omits it (1:1 pixels).
pub(crate) fn resolve_scale_factor(request: Option<u32>) -> u32 {
    request.unwrap_or(100)
}

// —— 文件/文件夹剪贴板（rdp/clipboard-files/*） ——

/// One regular file offered to the remote (`begin` manifest entry).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardFileEntry {
    pub name: String,
    pub relative_path: Option<String>,
    pub size: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardFilesBeginRequest {
    pub session_id: String,
    pub files: Vec<ClipboardFileEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardFilesChunkRequest {
    pub session_id: String,
    pub upload_id: String,
    pub index: usize,
    pub offset: u64,
    pub data_base64: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardFilesUploadRequest {
    pub session_id: String,
    pub upload_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardFilesReadRequest {
    pub session_id: String,
    pub offset: u64,
    pub length: Option<u64>,
}
