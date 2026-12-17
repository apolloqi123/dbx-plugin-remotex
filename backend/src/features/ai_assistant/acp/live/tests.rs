use super::*;
use std::ffi::OsStr;

#[test]
fn config_env_keys_are_stripped_but_api_keys_are_kept() {
    for key in [
        "OPENCODE_CONFIG",
        "OPENCODE_CONFIG_DIR",
        "OPENCODE_CONFIG_CONTENT",
        "OPENCODE_CONFIG_PROJECT_DISABLE",
        "OPENCODE_CLI_CONFIG_CONTENT",
    ] {
        assert!(is_config_env_key(OsStr::new(key)), "{key}");
    }
    for key in [
        "OPENCODE_API_KEY",
        "OPENCODE_DISABLE_AUTOUPDATE",
        "HOME",
        "PATH",
    ] {
        assert!(!is_config_env_key(OsStr::new(key)), "{key}");
    }
}
