#![cfg(unix)]

use std::{os::unix::process::CommandExt, process::Command};

fn rejected(executable: &str, args: &[&str]) -> String {
    let result = Command::new(env!("CARGO_BIN_EXE_meridian"))
        .arg0(executable)
        .args(args)
        .env_clear()
        .env("MERIDIAN_CONFIG_FILE", "/dev/null/missing-server-config")
        .output()
        .unwrap();
    assert!(!result.status.success());
    String::from_utf8(result.stderr).unwrap().trim().to_owned()
}

#[test]
fn only_server_role_needs_server_config() {
    assert_eq!(rejected("meridian", &["serve"]), "invalid configuration");
    let args = [
        "http://127.0.0.1:6622",
        "/dev/null/missing-token",
        "projects.json",
    ];
    for message in [
        rejected("meridian", &[&["agent"][..], &args[..2]].concat()),
        rejected("meridian", &[&["agent"][..], &args].concat()),
        rejected("/opt/bin/meridian-agent", &args),
    ] {
        assert_eq!(message, "cannot read agent token file");
    }
}

#[test]
fn both_agent_entry_points_reject_insecure_remote_urls() {
    let args = ["http://example.invalid", "token-file", "projects.json"];
    assert_eq!(rejected("meridian-agent", &args), "HTTPS required");
    assert_eq!(
        rejected("meridian", &[&["agent"][..], &args].concat()),
        "HTTPS required"
    );
    assert!(rejected("meridian", &["agent"]).starts_with("usage: meridian agent "));
}
