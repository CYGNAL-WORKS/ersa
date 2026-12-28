//! The CLI's sessions as Core lists them, with a stand-in whose first list
//! takes as long as the recorded one.

use std::path::Path;
use std::sync::Arc;

use ersa_adapter_antigravity::AntigravityAdapter;
use serde_json::{Value, json};

use crate::support::{self, backend_only, start_with_adapters, tempdir};
use crate::{common, install_with};

/// How long the first list of a process took in fixture 03, in milliseconds.
fn recorded_wait() -> u64 {
    let recording = common::fixture("03-history-and-list");
    let asked = recording
        .iter()
        .find(|m| m.message["method"] == "session/list")
        .unwrap();
    // The two processes number their requests alike, so the answer is the
    // first of that id after it.
    let answered = recording
        .iter()
        .find(|m| m.from_server && m.at > asked.at && m.message["id"] == asked.message["id"])
        .unwrap();
    answered.at - asked.at
}

/// Has the stand-in installed in `folder` hold `sessions`.
fn hold(folder: &Path, sessions: &Value) {
    let store = folder.join("home").join(".fake-agy");
    std::fs::create_dir_all(&store).unwrap();
    std::fs::write(store.join("sessions.json"), sessions.to_string()).unwrap();
}

/// `path` as the server's list spells it.
fn listed_as(path: &str) -> String {
    let path = path.replace('\\', "/");
    if path.starts_with('/') {
        path
    } else {
        format!("/{path}")
    }
}

/// The Resume list offers what the CLI holds for both projects' folders, all
/// read in time, and one brought in shows in the rail as the CLI has it now.
// verifies: PROTO-ANTIGRAVITY-ACP-R26
// verifies: PROTO-ANTIGRAVITY-ACP-R28
#[tokio::test(flavor = "multi_thread")]
async fn sessions_started_in_the_cli_are_offered_and_listed_in_time() {
    let wait = recorded_wait();
    assert_eq!(wait, 1352);
    let cli = tempdir();
    let program = install_with(cli.path(), "FAKE_AGY_LIST_MS", &wait.to_string());
    let adapter = AntigravityAdapter::with_program(program.to_string_lossy());
    let core = start_with_adapters(tempdir(), |_| {}, vec![Arc::new(adapter)]).await;
    let mut client = core.client().await;
    let mut roots = Vec::new();
    for name in ["farm", "mill"] {
        let folder = core.dir.path().join(name);
        std::fs::create_dir(&folder).unwrap();
        let project = support::project(&mut client, &folder).await;
        let workspaces = backend_only::workspaces(&mut client, &project["id"]).await;
        roots.push(workspaces[0].clone());
    }
    let entry = |id: &str, root: &Value, title: &str, at: &str| {
        let cwd = listed_as(&backend_only::path(root));
        json!({ "sessionId": id, "cwd": cwd, "title": title, "updatedAt": at })
    };
    let [farm, mill] = &roots[..] else {
        unreachable!()
    };
    let turnips = entry("one", farm, "Count the turnips", "2026-12-20T10:00:00Z");
    let flour = entry("two", mill, "Grind the flour", "2026-12-21T10:00:00Z");
    hold(cli.path(), &json!([turnips, flour]));

    let answer = client.result("session.list_outside", json!({})).await;

    assert_eq!(answer.get("incomplete"), None, "{answer:#}");
    let mut offered: Vec<_> = answer["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            let text = |field: &str| s[field].as_str().unwrap_or_default().to_string();
            [
                text("backend_session_id"),
                text("workspace_id"),
                text("title"),
                text("last_activity_at"),
            ]
        })
        .collect();
    offered.sort();
    let row = |id: &str, root: &Value, title: &str, at: &str| {
        [id, root["id"].as_str().unwrap(), title, at].map(String::from)
    };
    assert_eq!(
        offered,
        [
            row("one", farm, "Count the turnips", "2026-12-20T10:00:00Z"),
            row("two", mill, "Grind the flour", "2026-12-21T10:00:00Z"),
        ]
    );

    let params = json!({
        "backend": "antigravity",
        "backend_session_id": "one",
        "workspace_id": farm["id"],
    });
    let brought_in = client.result("session.bring_in", params).await;
    assert_eq!(brought_in["title"], "Count the turnips", "{brought_in:#}");

    // A turn taken in the CLI since.
    let counted = entry("one", farm, "Turnips counted", "2026-12-22T10:00:00Z");
    hold(cli.path(), &json!([counted, flour]));
    let id = brought_in["id"].as_str().unwrap();
    let session = support::listed(&mut client, id).await.unwrap();

    assert_eq!(session["title"], "Turnips counted", "{session:#}");
    assert_eq!(session["last_activity_at"], "2026-12-22T10:00:00Z");
}
