//! Antigravity as `backend.list` shows it: Core over its real socket, the
//! real adapter, and a stand-in CLI run as a process, never the installed
//! `agy` (`scripts/fixtures/fake-agy-acp.mjs`).
//!
//! These tests live with the adapter, so Core passes its own with no adapter
//! present (ARCH-CORE-R13).

// Core's own test harness, shared by including its file.
#[path = "../../../ersa-core/tests/support/mod.rs"]
mod support;

#[path = "../common/mod.rs"]
mod common;
mod controls;
mod delete;
mod interrupt;
mod listing;
mod permissions;
mod questions;
mod resume;
mod session;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use ersa_adapter_antigravity::AntigravityAdapter;
use serde_json::{Value, json};
use support::{detecting, start_with_adapters, tempdir};

/// [`install_with`], misbehaving as `misbehave` says.
fn install(folder: &Path, misbehave: &str) -> PathBuf {
    install_with(folder, "FAKE_AGY_MISBEHAVE", misbehave)
}

/// Writes a command into `folder` that runs the stand-in with a home of its
/// own there, and with `variable`, one of those it reads, set to `value`. A
/// path rather than a name, so Core never looks along the search path.
fn install_with(folder: &Path, variable: &str, value: &str) -> PathBuf {
    let standin = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/fixtures/fake-agy-acp.mjs")
        .canonicalize()
        .unwrap();
    // Node takes no `\\?\` path, which is what Windows canonicalizes to.
    let standin = standin.to_string_lossy().replace(r"\\?\", "");
    let home = folder.join("home");
    std::fs::create_dir(&home).unwrap();
    let home = home.display();
    if cfg!(windows) {
        let file = folder.join("standin.cmd");
        let script = format!(
            "@echo off\r\nset \"USERPROFILE={home}\"\r\nset \"{variable}={value}\"\r\nnode \"{standin}\" %*\r\n"
        );
        std::fs::write(&file, script).unwrap();
        file
    } else {
        let file = folder.join("standin");
        let script = format!(
            "#!/bin/sh\nexport HOME='{home}' {variable}='{value}'\nexec node '{standin}' \"$@\"\n"
        );
        std::fs::write(&file, script).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        file
    }
}

/// What `backend.list` says of Antigravity when its CLI is `program`.
async fn listed(program: &Path) -> Value {
    let adapter = AntigravityAdapter::with_program(program.to_string_lossy());
    let core = start_with_adapters(tempdir(), detecting, vec![Arc::new(adapter)]).await;
    let mut client = core.client().await;
    let backends = client
        .result("backend.list", json!({ "host_id": "local" }))
        .await;
    assert_eq!(backends.as_array().unwrap().len(), 1, "{backends}");
    backends[0].clone()
}

async fn listed_misbehaving(misbehave: &str) -> Value {
    let folder = tempdir();
    listed(&install(folder.path(), misbehave)).await
}

fn ids(choices: &Value) -> Vec<&str> {
    let choices = choices.as_array().unwrap();
    choices.iter().map(|c| c["id"].as_str().unwrap()).collect()
}

fn defaults(choices: &Value) -> Vec<&str> {
    let choices = choices.as_array().unwrap();
    let marked = choices.iter().filter(|c| c["default"] == true);
    marked.map(|c| c["id"].as_str().unwrap()).collect()
}

// verifies: PROTO-ANTIGRAVITY-ACP-R21
// verifies: PROTO-ANTIGRAVITY-ACP-R22
// verifies: PROTO-ANTIGRAVITY-ACP-R46
#[tokio::test]
async fn an_installed_cli_is_listed_with_its_version_models_levels_and_modes() {
    let backend = listed_misbehaving("").await;

    assert_eq!(backend["name"], "antigravity");
    assert_eq!(backend["label"], "Antigravity");
    assert_eq!(backend["status"], "available", "{backend}");
    assert_eq!(backend["version"], "9.8.7");
    assert_eq!(
        backend["tested"],
        json!({ "min": "1.5.31", "max": "1.5.31" })
    );
    let models = &backend["models"];
    assert_eq!(
        ids(models),
        ["gemini-pro", "gemini-flash", "gemini-flash-lite"]
    );
    assert_eq!(defaults(models), ["gemini-pro"]);
    for model in models.as_array().unwrap() {
        assert_eq!(model["efforts"], json!(["high", "medium", "low"]));
    }
    assert_eq!(ids(&backend["efforts"]), ["low", "medium", "high", "xhigh"]);
    assert_eq!(defaults(&backend["efforts"]), ["high"]);
    let modes = &backend["permission_modes"];
    assert_eq!(ids(modes), ["default", "accept-edits", "auto", "plan"]);
    assert_eq!(defaults(modes), ["default"]);
    assert_eq!(backend["cannot"], json!(["rename"]));
}

#[tokio::test]
async fn a_cli_that_is_not_there_is_missing() {
    let folder = tempdir();

    let backend = listed(&folder.path().join("no-such-cli")).await;

    assert_eq!(backend["status"], "missing", "{backend}");
    assert_eq!(backend["models"], json!([]));
}

// verifies: PROTO-ANTIGRAVITY-ACP-R23
#[tokio::test]
async fn a_cli_with_no_sign_in_is_signed_out() {
    let backend = listed_misbehaving("signed-out").await;

    assert_eq!(backend["status"], "signed_out", "{backend}");
    assert_eq!(backend["version"], "9.8.7");
    assert_eq!(backend["models"], json!([]));
}

#[tokio::test]
async fn a_cli_that_lists_no_models_is_in_error_and_keeps_its_version() {
    let backend = listed_misbehaving("no-model").await;

    assert_eq!(backend["status"], "error", "{backend}");
    assert_eq!(backend["version"], "9.8.7");
    assert_eq!(backend["models"], json!([]));
}
