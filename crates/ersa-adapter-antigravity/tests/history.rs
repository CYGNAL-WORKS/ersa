//! A stopped session's history, read from stand-ins that load it as the
//! recorded server did (PROTO-ANTIGRAVITY-ACP, Session record, History).
//!
//! When a change to the history is intended, rewrite the golden files with
//! `ERSA_BLESS=1 cargo test -p ersa-adapter-antigravity --test history` and
//! review the diff like code.

mod common;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::{Recorded, answer, fixture, refusal, result_of, sent};
use ersa_adapter::fake::FakeTransport;
use ersa_adapter::{Adapter, AdapterError, RecordEvent};
use ersa_adapter_antigravity::AntigravityAdapter;
use ersa_protocol::schema::validate_event;
use serde_json::{Value, json};

const FOLDER: &str = r"C:\work";

/// A server that answers the handshake, then the list with `sessions`.
fn lists(sessions: &[&str]) -> FakeTransport {
    let handshake = result_of(&fixture("00-probe"), |m| m["method"] == "initialize");
    let entries: Vec<Value> = sessions
        .iter()
        .map(
            |id| json!({ "sessionId": id, "cwd": "/C:/work", "updatedAt": "2026-12-22T01:45:41Z" }),
        )
        .collect();
    FakeTransport::new(Vec::<String>::new())
        .hold_open()
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([answer(1, handshake)])
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([answer(2, json!({ "sessions": entries }))])
}

async fn read(
    server: &FakeTransport,
    session: &str,
    trusted: bool,
) -> Result<Arc<Vec<RecordEvent>>, AdapterError> {
    AntigravityAdapter::with_program("stand-in")
        .read_record(Arc::new(server.clone()), FOLDER, session, trusted)
        .await
}

/// The load of `recording`: its session, what the server wrote until the
/// answer, that answer's result, and what it wrote after.
fn recorded_load(recording: &[Recorded]) -> (String, Vec<String>, Value, Vec<String>) {
    let at = recording
        .iter()
        .position(|m| m.message["method"] == "session/load")
        .unwrap();
    let load = &recording[at];
    let after: Vec<&Recorded> = recording[at + 1..]
        .iter()
        .filter(|m| m.from_server && m.process == load.process)
        .collect();
    let answered = after
        .iter()
        .position(|m| m.message.get("method").is_none() && m.message["id"] == load.message["id"])
        .unwrap();
    let lines = |of: &[&Recorded]| of.iter().map(|m| m.message.to_string()).collect();
    (
        load.message["params"]["sessionId"].as_str().unwrap().into(),
        lines(&after[..answered]),
        after[answered].message["result"].clone(),
        // The answers among them are to requests a read does not make.
        lines(&after[answered + 1..]),
    )
}

/// Reads the history of the session `name` loads, from a server that writes
/// what the recorded one did.
async fn recorded_history(name: &str) -> Arc<Vec<RecordEvent>> {
    let (session, before, result, after) = recorded_load(&fixture(name));
    let server = lists(&["another", &session])
        .wait_for_stdin(|_| Ok(()))
        .then_stdout(before)
        .then_stdout([answer(3, result)])
        .then_stdout(after);

    let history = read(&server, &session, true).await.unwrap();

    let asked = sent(&server);
    assert_eq!(asked.len(), 3, "{asked:?}");
    assert_eq!(asked[2]["method"], "session/load");
    assert_eq!(
        asked[2]["params"],
        json!({ "sessionId": session, "cwd": FOLDER, "mcpServers": [] })
    );
    // A process of its own, and not in the session's folder, which may be
    // put away.
    assert_eq!(server.spawned().len(), 1);
    assert_ne!(server.spawned()[0].cwd.as_deref(), Some(FOLDER));
    history
}

/// Fixture 03: a command. Fixture 02: one message. Fixture 15: a picture, a
/// question, a denied command, a message during a turn and two canceled
/// turns.
// verifies: PROTO-ANTIGRAVITY-ACP-R29
#[tokio::test]
async fn each_recorded_load_reads_as_its_golden_file() {
    let bless = std::env::var("ERSA_BLESS").is_ok_and(|v| v == "1");
    for name in [
        "02-open-elsewhere",
        "03-history-and-list",
        "15-history-shapes",
    ] {
        let mut text = String::new();
        for one in recorded_history(name).await.iter() {
            // The record gives neither, so none is made up.
            assert_eq!((&one.ts, &one.backend_version), (&None, &None));
            let event = json!(one.event);
            validate_event(&event).unwrap_or_else(|e| panic!("{e:?}\n{event}"));
            let line = json!({ "message_id": one.message_id, "event": event });
            text.push_str(&format!("{line}\n"));
        }
        let file = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(format!("tests/golden/1.5.31/{name}.history.jsonl"));
        if bless {
            std::fs::write(&file, &text).unwrap();
        }
        let expected = std::fs::read_to_string(&file).unwrap_or_default();
        assert_eq!(text, expected.replace("\r\n", "\n"), "{name}");
    }
}

/// The message the person sent during fixture 15's second turn, and every
/// other, once and in its place.
// verifies: PROTO-ANTIGRAVITY-ACP-R29
#[tokio::test]
async fn each_message_is_in_the_history_once_and_in_order() {
    let history = recorded_history("15-history-shapes").await;

    let mut seen: Vec<String> = Vec::new();
    for one in history.iter() {
        let event = json!(one.event);
        let start = |field: &str| {
            let text = event[field].as_str().unwrap().to_string();
            text.chars().take(14).collect::<String>()
        };
        seen.push(match event["type"].as_str().unwrap() {
            "user.message" => format!("person: {}", start("text")),
            "assistant.text" => format!("agent: {}", start("text")),
            "tool.requested" => format!("call: {}", event["name"].as_str().unwrap()),
            "tool.result" => format!("failed: {}", event["is_error"]),
            other => panic!("{other}"),
        });
    }
    assert_eq!(
        seen,
        [
            "person: Here is a pict",
            "call: ask_question",
            "failed: false",
            "call: run_command",
            "failed: true",
            "person: Count from 1 t",
            "agent: 1 apple\n2 ball",
            "person: Stop, and coun",
            "person: Count from 1 t",
            "agent: 1 apple\n2 ball",
        ]
    );
}

// verifies: PROTO-ANTIGRAVITY-ACP-R30
#[tokio::test]
async fn a_session_the_list_does_not_hold_is_not_loaded_and_has_no_history() {
    let server = lists(&["another"]);

    let history = read(&server, "gone", true).await.unwrap();

    assert_eq!(*history, []);
    let asked = sent(&server);
    assert_eq!(asked.len(), 2, "{asked:?}");
    assert_eq!(asked[1]["method"], "session/list");
}

/// Its process would run the hooks of the project's folder.
// verifies: PROTO-ANTIGRAVITY-ACP-R08
#[tokio::test]
async fn no_history_is_read_in_a_project_that_is_not_trusted() {
    let server = lists(&["one"]);

    let error = read(&server, "one", false).await.unwrap_err();

    assert_eq!(
        error.to_string(),
        "Antigravity runs a folder's own hooks, so it needs a project you trust."
    );
    assert!(server.spawned().is_empty());
}

/// The limit is on the whole read, the list included.
// verifies: PROTO-ANTIGRAVITY-ACP-R32
#[tokio::test(start_paused = true)]
async fn a_history_not_read_in_30_seconds_fails_and_its_process_is_ended() {
    let handshake = result_of(&fixture("00-probe"), |m| m["method"] == "initialize");
    // Its list takes 12 seconds, and its load is never answered.
    let server = FakeTransport::new(Vec::<String>::new())
        .hold_open()
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([answer(1, handshake)])
        .wait_for_stdin(|_| Ok(()))
        .then_pause(Duration::from_secs(12))
        .then_stdout([answer(2, json!({ "sessions": [{ "sessionId": "one" }] }))]);
    let began = tokio::time::Instant::now();

    let error = read(&server, "one", true).await.unwrap_err();

    assert_eq!(began.elapsed(), Duration::from_secs(30));
    assert_eq!(
        error.to_string(),
        "protocol error: agy did not answer session/load in time"
    );
    // Its folder goes only once the process has ended.
    let folder = server.spawned()[0].cwd.clone().unwrap();
    let gone = async {
        while Path::new(&folder).exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    let waited = tokio::time::timeout(Duration::from_secs(60), gone).await;
    assert!(waited.is_ok(), "{folder} is left");
}

/// A conversation that can't be read is never shown as an empty one.
// verifies: PROTO-ANTIGRAVITY-ACP-R29
#[tokio::test]
async fn a_load_the_server_refuses_is_an_error_with_its_words() {
    let server = lists(&["one"])
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([refusal(3, -32002, "Session not found: one")]);

    let error = read(&server, "one", true).await.unwrap_err();

    assert_eq!(
        error.to_string(),
        "protocol error: agy refused session/load: Session not found: one (-32002)"
    );
}
