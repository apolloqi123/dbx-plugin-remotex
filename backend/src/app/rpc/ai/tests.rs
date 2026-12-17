use super::*;

#[test]
fn parse_command_trims_and_rejects_bad_shapes() {
    let parsed = parse_command(&json!({ "command": "  ls -la  " })).unwrap();
    assert_eq!(parsed, "ls -la");
    assert!(parse_command(&json!({ "command": "   " })).is_err());
    assert!(parse_command(&json!({})).is_err());
    assert!(parse_command(&json!({ "command": "a\0b" })).is_err());
    let too_long = "x".repeat(MAX_COMMAND_BYTES + 1);
    assert!(parse_command(&json!({ "command": too_long })).is_err());
}

#[test]
fn parse_cwd_is_optional_and_bounded() {
    assert_eq!(parse_cwd(&json!({})).unwrap(), None);
    assert_eq!(parse_cwd(&json!({ "cwd": "  " })).unwrap(), None);
    assert_eq!(
        parse_cwd(&json!({ "cwd": " /srv/app " })).unwrap(),
        Some("/srv/app".to_string())
    );
    let long = "d".repeat(MAX_CWD_BYTES + 1);
    assert!(parse_cwd(&json!({ "cwd": long })).is_err());
    assert!(parse_cwd(&json!({ "cwd": "a\0b" })).is_err());
}

#[test]
fn parse_timeout_defaults_and_clamps() {
    assert_eq!(parse_timeout(&json!({})), DEFAULT_TIMEOUT_SECS);
    assert_eq!(
        parse_timeout(&json!({ "timeoutSecs": 1 })),
        MIN_TIMEOUT_SECS
    );
    assert_eq!(
        parse_timeout(&json!({ "timeoutSecs": 9999 })),
        MAX_TIMEOUT_SECS
    );
    assert_eq!(parse_timeout(&json!({ "timeoutSecs": 45 })), 45);
}

#[test]
fn sensitive_tokens_are_detected_through_punctuation() {
    assert!(touches_sensitive("cat ~/.ssh/id_rsa"));
    assert!(touches_sensitive("grep -r x /etc/shadow"));
    assert!(touches_sensitive("cat /tmp/cert.pem"));
    assert!(touches_sensitive("ls;cat $HOME/.aws/credentials"));
    assert!(!touches_sensitive("ls -la /srv/app"));
    assert!(!touches_sensitive("df -h"));
}

#[test]
fn remember_rejects_bare_wildcards() {
    assert!(remember_is_safe("systemctl restart api"));
    assert!(remember_is_safe("ls -la /srv/*.log"));
    assert!(!remember_is_safe("rm -rf *"));
    assert!(!remember_is_safe("docker restart ' * '"));
    assert!(!remember_is_safe("systemctl restart *"));
}

#[test]
fn risk_names_are_stable() {
    assert_eq!(risk_name(&CommandRisk::ReadOnly), "readonly");
    assert_eq!(risk_name(&CommandRisk::Unknown), "unknown");
    assert_eq!(risk_name(&CommandRisk::Destructive("x")), "destructive");
}
