//! A stopped Antigravity session through Core's API: opened with its history
//! and resumed, against the stand-in CLI.

use std::path::Path;
use std::sync::Arc;

use ersa_adapter_antigravity::AntigravityAdapter;
use serde_json::{Value, json};

use crate::install;
use crate::session::{noted, workspace};
use crate::support::{Client, TestCore, detecting, shut_down, start_with_adapters, tempdir};

/// A session of a project the person trusts, stopped, after a Core that knows
/// it only from its store has taken the place of the one that ran it.
struct Stopped {
    cli: tempfile::TempDir,
    _core: TestCore,
    client: Client,
    id: Value,
    project: Value,
    /// The server's id for it.
    backend_id: Value,
}

/// Starts a session, sends it `messages`, a turn each, and stops it.
async fn stopped_after(messages: &[&str]) -> Stopped {
    stopped_in("auto", None, messages).await
}

/// As [`stopped_after`], started in `mode` and, once it has answered
/// `messages`, changed to `then`.
async fn stopped_in(mode: &str, then: Option<&str>, messages: &[&str]) -> Stopped {
    let cli = tempdir();
    let program = install(cli.path(), "");
    let adapter = || {
        let adapter = AntigravityAdapter::with_program(program.to_string_lossy());
        vec![Arc::new(adapter) as _]
    };
    let core = start_with_adapters(tempdir(), detecting, adapter()).await;
    let mut client = core.client().await;
    let workspace = workspace(&mut client, &core, true).await;
    let params = json!({
        "workspace_id": workspace["id"],
        "backend": "antigravity",
        "model": "gemini-flash",
        "effort": "low",
        "permission_mode": mode,
    });
    let id = client.result("session.create", params).await["id"].clone();
    let backend_id = open(&mut client, &id, "session.started").await.pop();
    let backend_id = backend_id.unwrap()["backend_session_id"].clone();
    for text in messages {
        say(&mut client, &id, text).await;
    }
    if let Some(then) = then {
        let change = json!({ "id": id, "permission_mode": then });
        client.result("session.set_permission_mode", change).await;
    }
    client.result("session.stop", json!({ "id": id })).await;
    client.events_until("session.ended").await;

    let dir = shut_down(core).await;
    let core = start_with_adapters(dir, detecting, adapter()).await;
    let client = core.client().await;
    let project = workspace["project_id"].clone();
    Stopped {
        cli,
        _core: core,
        client,
        id,
        project,
        backend_id,
    }
}

/// The session's events up to the first of `last`'s type, as a window that
/// opens it gets them.
async fn open(client: &mut Client, id: &Value, last: &str) -> Vec<Value> {
    let subscribe = json!({ "id": id, "from_seq": 0 });
    client.result("session.subscribe", subscribe).await;
    let events = client.events_until(last).await;
    events.into_iter().map(|e| e["event"].clone()).collect()
}

/// Sends `text` and gives the events until its turn is over.
async fn say(client: &mut Client, id: &Value, text: &str) -> Vec<Value> {
    let send = json!({ "id": id, "text": text });
    client.result("session.send", send).await;
    let events = client.events_until("turn.completed").await;
    events.into_iter().map(|e| e["event"].clone()).collect()
}

/// The conversation in `events`, in order: the person's words, the calls and
/// the finished replies.
fn conversation(events: &[Value]) -> Vec<String> {
    let text = |event: &Value, field: &str| event[field].as_str().unwrap().to_string();
    let line = |event: &Value| match event["type"].as_str().unwrap() {
        "user.message" => Some(format!("person: {}", text(event, "text"))),
        "tool.requested" => Some(format!("call: {}", text(event, "target"))),
        "tool.result" => Some("result".to_string()),
        "assistant.text" if event["final"] == true => {
            Some(format!("agent: {}", text(event, "text")))
        }
        _ => None,
    };
    events.iter().filter_map(line).collect()
}

fn times_asked(cli: &Path, method: &str) -> usize {
    let noted = noted(cli);
    noted.iter().filter(|n| n["method"] == method).count()
}

// verifies: PROTO-ANTIGRAVITY-ACP-R02
// verifies: PROTO-ANTIGRAVITY-ACP-R29
// verifies: PROTO-ANTIGRAVITY-ACP-R41
#[tokio::test(flavor = "multi_thread")]
async fn a_stopped_session_opens_with_its_history_and_goes_on_with_nothing_shown_twice() {
    let mut stopped = stopped_after(&["Run `echo ersa`", "Say hello"]).await;
    let (client, id) = (&mut stopped.client, &stopped.id);

    let mut events = open(client, id, "session.ended").await;
    let history = [
        "person: Run `echo ersa`",
        "call: echo ersa",
        "result",
        "agent: hello",
        "person: Say hello",
        "agent: hello",
    ];
    assert_eq!(conversation(&events), history);

    let before = noted(stopped.cli.path()).len();
    client.result("session.resume", json!({ "id": id })).await;
    events.extend(say(client, id, "Go on").await);

    let mut whole = history.to_vec();
    whole.extend(["person: Go on", "agent: hello"]);
    assert_eq!(conversation(&events), whole);
    let started: Vec<&Value> = events
        .iter()
        .filter(|e| e["type"] == "session.started")
        .collect();
    let last = started
        .last()
        .expect("the resumed session announces itself");
    assert_eq!(last["backend_session_id"], stopped.backend_id);
    // The server gives a resumed session its own model and level.
    let noted = &noted(stopped.cli.path())[before..];
    let set: Vec<&Value> = noted
        .iter()
        .filter(|n| {
            let method = n["method"].as_str().unwrap_or_default();
            method.starts_with("session/set") && n["params"]["sessionId"] == stopped.backend_id
        })
        .map(|n| n["params"].get("value").unwrap_or(&n["params"]["modeId"]))
        .collect();
    assert_eq!(set, ["gemini-flash", "low", "auto"]);
    let prompted = noted.iter().find(|n| n.get("prompted").is_some()).unwrap();
    assert_eq!(prompted["prompted"], stopped.backend_id);
}

/// The server resumes a session in its default mode, whatever it was left in
/// (fixture 21), so a mode chosen while it ran is Core's to give again.
// verifies: PROTO-ANTIGRAVITY-ACP-R02
// verifies: PROTO-CORE-API-R74
#[tokio::test(flavor = "multi_thread")]
async fn a_mode_changed_while_the_session_ran_holds_after_a_resume() {
    let mut stopped = stopped_in("default", Some("auto"), &["Say hello"]).await;
    let (client, id) = (&mut stopped.client, &stopped.id);

    open(client, id, "session.ended").await;
    client.result("session.resume", json!({ "id": id })).await;
    let events = say(client, id, "Run `echo ersa`").await;

    assert!(
        events.iter().all(|e| e["type"] != "permission.requested"),
        "{events:#?}"
    );
    let row = client.result("session.list", json!({})).await[0].clone();
    assert_eq!(row["permission_mode"], "auto");
}

/// The server forgets a session closed before its first message (fixture 00).
// verifies: PROTO-ANTIGRAVITY-ACP-R30
// verifies: PROTO-ANTIGRAVITY-ACP-R42
#[tokio::test(flavor = "multi_thread")]
async fn a_session_the_server_forgot_is_empty_and_goes_on_as_a_new_one() {
    let mut stopped = stopped_after(&[]).await;
    let store = stopped.cli.path().join("home/.fake-agy/sessions.json");
    std::fs::write(store, "[]").unwrap();
    let (client, id) = (&mut stopped.client, &stopped.id);

    let events = open(client, id, "session.ended").await;
    assert_eq!(conversation(&events), [""; 0]);
    assert!(events.iter().all(|e| e["type"] != "error"), "{events:#?}");
    client.result("session.resume", json!({ "id": id })).await;
    let events = say(client, id, "Say hello").await;

    assert_eq!(conversation(&events), ["person: Say hello", "agent: hello"]);
    let started = events.iter().find(|e| e["type"] == "session.started");
    let new = &started.expect("it announces itself")["backend_session_id"];
    assert_ne!(*new, stopped.backend_id);
    let row = client.result("session.list", json!({})).await[0].clone();
    assert_eq!(row["backend_session_id"], *new, "{row:#}");
    for method in ["session/load", "session/resume"] {
        assert_eq!(times_asked(stopped.cli.path(), method), 0, "{method}");
    }
}

/// The person took their trust back since: its history needs a server in its
/// folder's configuration too.
// verifies: PROTO-ANTIGRAVITY-ACP-R08
#[tokio::test(flavor = "multi_thread")]
async fn a_stopped_session_of_a_project_no_longer_trusted_says_why_it_shows_no_history() {
    let mut stopped = stopped_after(&["Say hello"]).await;
    let client = &mut stopped.client;
    let trust = json!({ "id": stopped.project, "trusted": false });
    client.result("project.set_trust", trust).await;

    let events = open(client, &stopped.id, "session.ended").await;

    assert_eq!(conversation(&events), [""; 0]);
    let error = events.iter().find(|e| e["type"] == "error");
    assert_eq!(
        error.expect("the reason is shown")["message"],
        "the session's history could not be read: Antigravity runs a folder's own hooks, \
         so it needs a project you trust."
    );
    assert_eq!(times_asked(stopped.cli.path(), "session/load"), 0);
}
