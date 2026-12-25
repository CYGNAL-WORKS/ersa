//! An Antigravity session through Core's API: created, sent to and stopped,
//! against the stand-in CLI.

use std::path::Path;
use std::sync::Arc;

use ersa_adapter_antigravity::AntigravityAdapter;
use serde_json::{Value, json};

use crate::install;
use crate::support::{Client, TestCore, detecting, git_repo, start_with_adapters, tempdir};

/// A Core whose Antigravity CLI is the stand-in, kept in `cli`.
async fn core_with(cli: &Path) -> TestCore {
    let program = install(cli, "");
    let adapter = AntigravityAdapter::with_program(program.to_string_lossy());
    start_with_adapters(tempdir(), detecting, vec![Arc::new(adapter)]).await
}

/// A workspace of a project the person trusts, or does not.
pub(crate) async fn workspace(client: &mut Client, core: &TestCore, trusted: bool) -> Value {
    let repo = core.dir.path().join("repo");
    git_repo(&repo);
    let path = repo.display().to_string();
    let params = json!({ "host_id": "local", "path": path, "trusted": trusted });
    let project = client.result("project.add", params).await;
    let params = json!({ "project_id": project["id"] });
    client.result("workspace.create", params).await
}

/// What the stand-in noted of each process and message.
pub(crate) fn noted(cli: &Path) -> Vec<Value> {
    let log = std::fs::read_to_string(cli.join("home/.fake-agy/log.jsonl")).unwrap_or_default();
    log.lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

fn servers_started(cli: &Path) -> usize {
    let noted = noted(cli);
    noted.iter().filter(|n| n["args"] == json!(["acp"])).count()
}

// verifies: PROTO-ANTIGRAVITY-ACP-R02
// verifies: PROTO-ANTIGRAVITY-ACP-R04
// verifies: PROTO-ANTIGRAVITY-ACP-R07
// verifies: PROTO-ANTIGRAVITY-ACP-R15
// verifies: PROTO-ANTIGRAVITY-ACP-R34
#[tokio::test(flavor = "multi_thread")]
async fn a_session_is_created_sent_to_and_stopped() {
    let cli = tempdir();
    let core = core_with(cli.path()).await;
    let mut client = core.client().await;
    let workspace = workspace(&mut client, &core, true).await;

    let session = client
        .result(
            "session.create",
            json!({
                "workspace_id": workspace["id"],
                "backend": "antigravity",
                "model": "gemini-flash",
                "effort": "low",
                "permission_mode": "plan",
            }),
        )
        .await;
    let id = session["id"].clone();
    let subscribe = json!({ "id": id, "from_seq": 0 });
    client.result("session.subscribe", subscribe).await;
    let send = json!({ "id": id, "text": "Say hello" });
    let sent = client.result("session.send", send).await;
    assert_eq!(sent["turn"], 1);

    let mut events = client.events_until("turn.completed").await;
    events.extend(client.events_until("session.state").await);
    let event = |kind: &str| {
        let event = events.iter().rev().find(|e| e["event"]["type"] == kind);
        event.unwrap_or_else(|| panic!("no {kind}"))["event"].clone()
    };
    let started = event("session.started");
    assert_eq!(started["backend_version"], "9.8.7");
    assert_eq!(started["cwd"], workspace["path"]);
    assert_eq!(event("user.message")["text"], "Say hello");
    assert_eq!(event("assistant.text")["text"], "hello");
    assert_eq!(event("assistant.text")["final"], true);
    assert_eq!(event("turn.completed")["outcome"], "success");
    assert_eq!(event("session.state")["state"], "idle");

    let row = client.result("session.list", json!({})).await[0].clone();
    assert_eq!(row["state"], "idle");
    assert_eq!(row["title"], "Say hello");
    assert_eq!(row["tile"]["context_tokens"], 100);

    let stopped = client.result("session.stop", json!({ "id": id })).await;
    assert_eq!(stopped["state"], "ended");
    let ended = client.events_until("session.ended").await.pop().unwrap();
    assert_eq!(ended["event"]["reason"], "user_stopped");
    assert_eq!(ended["event"]["exit_code"], 0);

    // What the server was asked for, in the session it announced.
    let noted = noted(cli.path());
    let backend_id = &started["backend_session_id"];
    let of_session = noted
        .iter()
        .filter(|n| n["params"]["sessionId"] == *backend_id);
    let asked: Vec<(&str, &Value)> = of_session
        .map(|n| {
            let params = &n["params"];
            let value = params.get("value").or(params.get("modeId"));
            (n["method"].as_str().unwrap(), value.unwrap_or(&Value::Null))
        })
        .collect();
    assert_eq!(
        asked,
        [
            ("session/set_config_option", &json!("gemini-flash")),
            ("session/set_config_option", &json!("low")),
            ("session/set_mode", &json!("plan")),
            ("session/prompt", &Value::Null),
        ]
    );
}

/// The person reads the reason straight after Core's own words.
#[tokio::test(flavor = "multi_thread")]
async fn a_session_in_a_project_that_is_not_trusted_says_why_it_did_not_start() {
    let cli = tempdir();
    let core = core_with(cli.path()).await;
    let mut client = core.client().await;
    let workspace = workspace(&mut client, &core, false).await;
    // Core probes the backend's models on a server of its own.
    client
        .result("backend.list", json!({ "host_id": "local" }))
        .await;
    let before = servers_started(cli.path());

    let create = json!({ "workspace_id": workspace["id"], "backend": "antigravity" });
    let session = client.result("session.create", create).await;
    let subscribe = json!({ "id": session["id"], "from_seq": 0 });
    client.result("session.subscribe", subscribe).await;

    let events = client.events_until("session.ended").await;
    let error = events.iter().find(|e| e["event"]["type"] == "error");
    assert_eq!(
        error.expect("the failure is shown")["event"]["message"],
        "the backend could not be started: Antigravity runs a folder's own hooks, \
         so it needs a project you trust."
    );
    assert_eq!(servers_started(cli.path()), before);
}

/// Sends `attachment` and returns why Core refused it.
async fn refused(client: &mut Client, id: &Value, attachment: Value) -> String {
    let params = json!({ "id": id, "text": "Look", "attachments": [attachment] });
    let error = client.error("session.send", params).await;
    assert_eq!(error["data"]["kind"], "attachment_refused", "{error:#}");
    error["message"].as_str().unwrap().to_string()
}

// verifies: PROTO-ANTIGRAVITY-ACP-R25
#[tokio::test(flavor = "multi_thread")]
async fn an_image_antigravity_does_not_take_is_refused_before_it_is_sent() {
    let cli = tempdir();
    let core = core_with(cli.path()).await;
    let mut client = core.client().await;
    let workspace = workspace(&mut client, &core, true).await;
    let params = json!({ "workspace_id": workspace["id"], "backend": "antigravity" });
    let id = client.result("session.create", params).await["id"].clone();

    let bitmap = cli.path().join("picture.bmp");
    std::fs::write(&bitmap, b"BM0000000000000000").unwrap();
    let attachment = json!({ "kind": "image", "path": bitmap.display().to_string() });
    let why = refused(&mut client, &id, attachment).await;
    assert!(
        why.contains("is not an image this session's backend takes"),
        "{why}"
    );

    let prompts = noted(cli.path());
    assert!(
        prompts.iter().all(|n| n["method"] != "session/prompt"),
        "{prompts:?}"
    );
}

// verifies: PROTO-ANTIGRAVITY-ACP-R25
// verifies: PROTO-ANTIGRAVITY-ACP-R39
#[tokio::test(flavor = "multi_thread")]
async fn files_and_folders_reach_the_server_by_addresses_that_find_them() {
    let cli = tempdir();
    let core = core_with(cli.path()).await;
    let mut client = core.client().await;
    let workspace = workspace(&mut client, &core, true).await;
    let params = json!({ "workspace_id": workspace["id"], "backend": "antigravity" });
    let id = client.result("session.create", params).await["id"].clone();
    let subscribe = json!({ "id": id, "from_seq": 0 });
    client.result("session.subscribe", subscribe).await;

    let repo = Path::new(workspace["path"].as_str().unwrap());
    std::fs::create_dir(repo.join("old notes")).unwrap();
    std::fs::write(repo.join("old notes/caf\u{e9} 100%.md"), "x").unwrap();
    let path = |inside: &str| repo.join(inside).display().to_string();
    let attachments = json!([
        { "kind": "file", "path": path("old notes/caf\u{e9} 100%.md") },
        { "kind": "folder", "path": path("old notes") },
    ]);
    let send = json!({ "id": id, "text": "Look", "attachments": attachments });
    client.result("session.send", send).await;
    let events = client.events_until("turn.completed").await;

    let message = events.iter().find(|e| e["event"]["type"] == "user.message");
    assert_eq!(
        message.unwrap()["event"]["attachments"],
        json!([
            { "kind": "file", "path": "old notes/caf\u{e9} 100%.md" },
            { "kind": "folder", "path": "old notes" },
        ])
    );
    let noted = noted(cli.path());
    let found: Vec<&Value> = noted.iter().filter(|n| n.get("link").is_some()).collect();
    assert_eq!(found.len(), 2, "{noted:?}");
    assert!(found.iter().all(|n| n["exists"] == true), "{found:?}");
}
