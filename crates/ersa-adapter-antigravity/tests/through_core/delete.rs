//! An Antigravity session deleted through Core's API, with the stand-in CLI.

use std::path::Path;
use std::sync::Arc;

use ersa_adapter_antigravity::AntigravityAdapter;
use serde_json::{Value, json};
use tempfile::TempDir;

use crate::install_with;
use crate::session::{noted, workspace};
use crate::support::{Client, TestCore, detecting, listed, start_with_adapters, tempdir};

/// A session in an isolated workspace, idle after a turn for each of its
/// messages.
pub(crate) struct Started {
    pub(crate) cli: TempDir,
    _core: TestCore,
    pub(crate) client: Client,
    pub(crate) id: String,
    workspace: Value,
}

pub(crate) async fn started(messages: &[&str]) -> Started {
    let cli = tempdir();
    // Any variable but the one for misbehaving, which a file sets later.
    let program = install_with(cli.path(), "FAKE_AGY_LIST_MS", "0");
    let adapter = AntigravityAdapter::with_program(program.to_string_lossy());
    let core = start_with_adapters(tempdir(), detecting, vec![Arc::new(adapter)]).await;
    let mut client = core.client().await;
    let workspace = workspace(&mut client, &core, true).await;
    let params = json!({ "workspace_id": workspace["id"], "backend": "antigravity" });
    let session = client.result("session.create", params).await;
    let id = session["id"].as_str().unwrap().to_string();
    let subscribe = json!({ "id": id, "from_seq": 0 });
    client.result("session.subscribe", subscribe).await;
    client.events_until("session.started").await;
    for text in messages {
        let send = json!({ "id": id, "text": text });
        client.result("session.send", send).await;
        client.events_until("turn.completed").await;
        client.events_until("session.state").await;
    }
    Started {
        cli,
        _core: core,
        client,
        id,
        workspace,
    }
}

impl Started {
    /// Answers `session.delete` as the person who was just asked does.
    async fn delete(&mut self) -> Value {
        let asked = json!({ "id": self.workspace["id"] });
        let changes = self.client.result("workspace.changes", asked).await;
        let params = json!({ "id": self.id, "token": changes["token"] });
        self.client.call("session.delete", params).await
    }
}

/// The sessions the stand-in holds.
pub(crate) fn sessions(cli: &Path) -> Vec<Value> {
    let file = std::fs::read_to_string(cli.join("home/.fake-agy/sessions.json")).unwrap();
    serde_json::from_str(&file).unwrap()
}

/// Their ids.
fn held(cli: &Path) -> Vec<String> {
    let sessions = sessions(cli);
    let ids = sessions.iter().map(|s| s["sessionId"].as_str().unwrap());
    ids.map(String::from).collect()
}

// verifies: PROTO-ANTIGRAVITY-ACP-R43
// verifies: PROTO-ANTIGRAVITY-ACP-R44
#[tokio::test(flavor = "multi_thread")]
async fn a_deleted_session_leaves_the_cli_too() {
    let mut session = started(&["Say hello"]).await;
    let backend_id = held(session.cli.path());
    assert_eq!(backend_id.len(), 1);

    let answer = session.delete().await;

    assert_eq!(answer["result"]["workspace_deleted"], true, "{answer:#}");
    assert_eq!(listed(&mut session.client, &session.id).await, None);
    assert_eq!(held(session.cli.path()), Vec::<String>::new());
    // The session's own server among them, each server had ended when the
    // command started.
    let noted = noted(session.cli.path());
    let clean = json!(["conversations", "clean", "--yes", backend_id[0]]);
    let ran = noted.iter().position(|n| n["args"] == clean).unwrap();
    let before = &noted[..ran];
    let servers = before.iter().filter(|n| n["args"] == json!(["acp"]));
    for server in servers {
        let ended = before.iter().any(|n| n["ended"] == server["pid"]);
        assert!(ended, "{} was up", server["pid"]);
    }
}

/// Core has an id for it, whether or not the CLI keeps anything under it.
// verifies: PROTO-ANTIGRAVITY-ACP-R43
#[tokio::test(flavor = "multi_thread")]
async fn a_session_never_prompted_is_deleted() {
    for kept in [true, false] {
        let mut session = started(&[]).await;
        let stop = json!({ "id": session.id });
        session.client.result("session.stop", stop).await;
        if !kept {
            let store = session.cli.path().join("home/.fake-agy/sessions.json");
            std::fs::write(store, "[]").unwrap();
        }

        let answer = session.delete().await;

        assert!(answer.get("result").is_some(), "{answer:#}");
        assert_eq!(listed(&mut session.client, &session.id).await, None);
        assert_eq!(held(session.cli.path()), Vec::<String>::new());
        let ran = noted(session.cli.path());
        let ran = ran.iter().any(|n| n["args"][0] == "conversations");
        assert_eq!(ran, kept);
    }
}

/// The files are gone by then, so trying again deletes what is left.
// verifies: PROTO-ANTIGRAVITY-ACP-R44
#[tokio::test(flavor = "multi_thread")]
async fn a_deletion_the_command_fails_says_why_and_can_be_tried_again() {
    let mut session = started(&["Say hello"]).await;
    let misbehave = session.cli.path().join("home/.fake-agy/misbehave");
    std::fs::write(&misbehave, "clean-fails").unwrap();

    let answer = session.delete().await;

    let message = answer["error"]["message"].as_str().unwrap();
    assert!(
        message.contains("it exited 1 and said:")
            && message.contains("Could not delete the conversation."),
        "{message}"
    );
    let row = listed(&mut session.client, &session.id).await.unwrap();
    assert_eq!(row["deleting"], "failed");
    assert_eq!(held(session.cli.path()).len(), 1);

    std::fs::remove_file(&misbehave).unwrap();
    let answer = session.delete().await;

    assert!(answer.get("result").is_some(), "{answer:#}");
    assert_eq!(listed(&mut session.client, &session.id).await, None);
    assert_eq!(held(session.cli.path()), Vec::<String>::new());
}
