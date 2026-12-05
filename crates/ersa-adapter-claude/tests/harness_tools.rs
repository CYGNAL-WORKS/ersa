//! The harness tools server's traffic over the control channel
//! (PROTO-CLAUDE-CODE-STREAM, `mcp_message`): the driver declares the
//! server when the session's sink offers one, answers each `mcp_message`
//! with the server's answer, and never answers a call the CLI cancelled.
//! The CLI's lines are the 2.1.330 recordings', played in their recorded
//! order by stub CLIs on the fake transport; the server is the test's own.

mod common;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use common::{RecordingSink, fixture};
use ersa_adapter::fake::FakeTransport;
use ersa_adapter::{
    Adapter, AdapterSink, ForkOf, HarnessTools, SessionConfig, Transport, async_trait,
};
use ersa_adapter_claude::ClaudeAdapter;
use serde_json::{Value, json};
use tokio::sync::Notify;

const WAIT: Duration = Duration::from_secs(30);

/// Ids the CLI takes as its own (UUIDs).
const SESSION_ID: &str = "c97cb49c-c500-41c8-815a-86810426848d";
const OTHER_ID: &str = "3a1f8e2c-5b7d-4c9e-8f10-2d3c4b5a6e7f";

fn parse(line: &str) -> Value {
    serde_json::from_str(line).unwrap_or_else(|e| panic!("{e}: {line}"))
}

/// A stub check that the next stdin line is a control request of
/// `subtype`, or, for `mcp`, an answer to an `mcp_message`.
fn is(kind: &'static str) -> impl Fn(&str) -> Result<(), String> + Send + Sync + 'static {
    move |line| {
        let v = parse(line);
        let found = if v.pointer("/response/response/mcp_response").is_some() {
            Some("mcp")
        } else {
            v["request"]["subtype"].as_str()
        };
        if found == Some(kind) {
            Ok(())
        } else {
            Err(format!("expected {kind}, got {line}"))
        }
    }
}

/// The test's server: it keeps every message it is given, answers each
/// request at once, except a call of `slow`, which waits until the server
/// has been called with `release` and records whether it was dropped first.
#[derive(Default)]
struct Server {
    messages: std::sync::Mutex<Vec<Value>>,
    slow_reached: AtomicBool,
    slow_dropped: AtomicBool,
    release: Notify,
}

/// Raises a flag when dropped: a call's future let go before it finished.
struct Dropped<'a>(&'a AtomicBool);

impl Drop for Dropped<'_> {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

#[async_trait]
impl HarnessTools for Server {
    async fn message(&self, message: Value) -> Option<Value> {
        self.messages.lock().unwrap().push(message.clone());
        let id = message.get("id")?.clone();
        match message.pointer("/params/name").and_then(Value::as_str) {
            Some("slow") => {
                self.slow_reached.store(true, Ordering::SeqCst);
                let dropped = Dropped(&self.slow_dropped);
                self.release.notified().await;
                std::mem::forget(dropped);
            }
            Some("release") => self.release.notify_waiters(),
            _ => {}
        }
        Some(json!({ "jsonrpc": "2.0", "id": id, "result": { "answered": message["method"] } }))
    }
}

impl Server {
    fn methods(&self) -> Vec<String> {
        self.messages
            .lock()
            .unwrap()
            .iter()
            .map(|m| m["method"].as_str().unwrap().to_string())
            .collect()
    }
}

fn adapter() -> ClaudeAdapter {
    ClaudeAdapter::new()
        .with_handshake_timeout(WAIT)
        .with_stop_grace(Duration::from_millis(200))
}

fn config() -> SessionConfig {
    SessionConfig {
        cwd: "C:/work".into(),
        permission_mode: "default".into(),
        backend_session_id: Some(SESSION_ID.into()),
        ..SessionConfig::default()
    }
}

/// The stdout lines of a 2.1.330 recording.
fn recorded(name: &str) -> Vec<String> {
    fixture(&format!("2.1.330/{name}")).stdout
}

/// The CLI's `mcp_message` requests among `lines`, in order.
fn mcp_requests(lines: &[String]) -> Vec<Value> {
    lines
        .iter()
        .map(|l| parse(l))
        .filter(|v| v["request"]["subtype"] == "mcp_message")
        .collect()
}

/// The host's answer to the `mcp_message` request `request_id` among the
/// lines written to the CLI, if any.
fn answer_to(stdin: &[String], request_id: &str) -> Option<Value> {
    stdin
        .iter()
        .map(|l| parse(l))
        .find(|v| v["type"] == "control_response" && v["response"]["request_id"] == request_id)
}

/// Waits until the CLI has been written a line `wanted` holds for.
async fn written(transport: &FakeTransport, wanted: impl Fn(&[String]) -> bool) -> Vec<String> {
    let deadline = tokio::time::Instant::now() + WAIT;
    loop {
        let lines = transport.stdin_lines();
        if wanted(&lines) {
            return lines;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "not written: {lines:#?}; stub: {:?}",
            transport.stub_failures()
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// The server's start as 2.1.330 recorded it (fixture
/// `09-mcp-server-start`): the MCP `initialize` before the CLI answers the
/// host's, then `notifications/initialized` and `tools/list` after it. Each
/// is answered under the CLI's own `request_id` with the server's answer,
/// and the notification with the fixed one.
// verifies: PROTO-CLAUDE-CODE-STREAM-R98
#[tokio::test(flavor = "multi_thread")]
async fn the_server_is_declared_and_its_start_answered_in_the_recorded_order() {
    let lines = recorded("09-mcp-server-start");
    let transport = FakeTransport::new(Vec::<String>::new())
        .wait_for_stdin(is("initialize"))
        .then_stdout(&lines[..1])
        .wait_for_stdin(is("mcp"))
        .then_stdout(&lines[1..2])
        .wait_for_stdin(is("get_context_usage"))
        .then_stdout(&lines[2..4])
        .wait_for_stdin(is("mcp"))
        .then_stdout(&lines[4..6])
        .wait_for_stdin(is("mcp"))
        .then_stdout(&lines[6..])
        .hold_open();
    let server = Arc::new(Server::default());
    let sink = Arc::new(RecordingSink::serving(server.clone()));
    let session = adapter()
        .start(Arc::new(transport.clone()), config(), sink)
        .await
        .expect("started");

    let requests = mcp_requests(&lines);
    assert_eq!(requests.len(), 3);
    let last_id = requests[2]["request_id"].as_str().unwrap().to_string();
    let stdin = written(&transport, |s| answer_to(s, &last_id).is_some()).await;

    let initialize = parse(&stdin[0]);
    assert_eq!(initialize["request"]["subtype"], "initialize");
    assert_eq!(initialize["request"]["sdkMcpServers"], json!(["ersa"]));

    assert_eq!(
        server.methods(),
        ["initialize", "notifications/initialized", "tools/list"]
    );
    let answers: Vec<Value> = requests
        .iter()
        .map(|r| answer_to(&stdin, r["request_id"].as_str().unwrap()).expect("answered"))
        .collect();
    for (request, answer) in requests.iter().zip(&answers) {
        let id = &request["request_id"];
        let expected = match request["request"]["message"].get("id") {
            Some(rpc_id) => json!({ "jsonrpc": "2.0", "id": rpc_id,
                "result": { "answered": request["request"]["message"]["method"] } }),
            None => json!({ "jsonrpc": "2.0", "id": 0, "result": {} }),
        };
        assert_eq!(
            *answer,
            json!({ "type": "control_response", "response": { "subtype": "success",
                "request_id": id, "response": { "mcp_response": expected } } }),
        );
    }
    drop(session);
}

/// A started, a resumed and a forked session each declare the server when
/// the sink offers one; a process whose sink offers none declares nothing.
// verifies: PROTO-CLAUDE-CODE-STREAM-R98
#[tokio::test(flavor = "multi_thread")]
async fn every_session_declares_the_server_it_is_offered() {
    let resumed = SessionConfig {
        resume: Some(OTHER_ID.into()),
        backend_session_id: None,
        ..config()
    };
    let forked = SessionConfig {
        fork_of: Some(ForkOf {
            original: OTHER_ID.into(),
            name: None,
        }),
        ..config()
    };
    let init_answer = recorded("09-mcp-server-start")[1].clone();
    let server: Arc<dyn HarnessTools> = Arc::new(Server::default());
    let cases = [
        (config(), Some(server.clone()), Some(json!(["ersa"]))),
        (resumed, Some(server.clone()), Some(json!(["ersa"]))),
        (forked, Some(server), Some(json!(["ersa"]))),
        (config(), None, None),
    ];
    for (n, (config, offered, declared)) in cases.into_iter().enumerate() {
        let transport = FakeTransport::new(Vec::<String>::new())
            .wait_for_stdin(is("initialize"))
            .then_stdout([init_answer.clone()])
            .hold_open();
        let sink: Arc<dyn AdapterSink> = Arc::new(match offered {
            Some(server) => RecordingSink::serving(server),
            None => RecordingSink::new(),
        });
        let as_transport: Arc<dyn Transport> = Arc::new(transport.clone());
        let session = adapter()
            .start(as_transport, config, sink)
            .await
            .unwrap_or_else(|e| panic!("case {n}: {e}"));
        let initialize = parse(&transport.stdin_lines()[0]);
        assert_eq!(
            initialize["request"].get("sdkMcpServers").cloned(),
            declared,
            "case {n}"
        );
        drop(session);
    }
}

/// A call the CLI cancels while the server works on it (fixture
/// `11-mcp-slow-call`, its third call, JSON-RPC id 4) is dropped and never
/// answered, however late the server would have answered; the cancel is
/// answered as a notification and never reaches the server; a call after
/// it is answered as usual.
// verifies: PROTO-CLAUDE-CODE-STREAM-R99
#[tokio::test(flavor = "multi_thread")]
async fn a_cancelled_call_is_dropped_and_never_answered() {
    let lines = recorded("11-mcp-slow-call");
    let requests = mcp_requests(&lines);
    let call = |rpc_id: u64| -> Value {
        requests
            .iter()
            .find(|r| r["request"]["message"]["id"] == rpc_id)
            .unwrap_or_else(|| panic!("no call {rpc_id}"))
            .clone()
    };
    let mut slow = call(4);
    slow["request"]["message"]["params"]["name"] = json!("slow");
    let cancel = requests
        .iter()
        .find(|r| r["request"]["message"]["method"] == "notifications/cancelled")
        .unwrap()
        .clone();
    assert_eq!(cancel["request"]["message"]["params"]["requestId"], 4);
    // A later call, which lets any call still waiting answer.
    let mut later = call(4);
    later["request_id"] = json!("a-later-call");
    later["request"]["message"]["id"] = json!(5);
    later["request"]["message"]["params"]["name"] = json!("release");

    let init_answer = recorded("09-mcp-server-start")[1].clone();
    let transport = FakeTransport::new(Vec::<String>::new())
        .wait_for_stdin(is("initialize"))
        .then_stdout([init_answer])
        .wait_for_stdin(is("get_context_usage"))
        .then_stdout([slow.to_string(), cancel.to_string()])
        .wait_for_stdin(is("mcp"))
        .then_stdout([later.to_string()])
        .wait_for_stdin(is("mcp"))
        .hold_open();
    let server = Arc::new(Server::default());
    let sink = Arc::new(RecordingSink::serving(server.clone()));
    let session = adapter()
        .start(Arc::new(transport.clone()), config(), sink)
        .await
        .expect("started");

    let stdin = written(&transport, |s| answer_to(s, "a-later-call").is_some()).await;
    let cancel_id = cancel["request_id"].as_str().unwrap();
    assert_eq!(
        answer_to(&stdin, cancel_id).unwrap()["response"]["response"]["mcp_response"],
        json!({ "jsonrpc": "2.0", "id": 0, "result": {} })
    );
    // The call never reached the server, or was dropped there: it is not
    // still waiting to answer.
    assert!(
        !server.slow_reached.load(Ordering::SeqCst) || server.slow_dropped.load(Ordering::SeqCst),
        "the cancelled call is still running"
    );
    assert!(
        !server
            .methods()
            .contains(&"notifications/cancelled".to_string())
    );
    let slow_id = slow["request_id"].as_str().unwrap();
    assert_eq!(answer_to(&stdin, slow_id), None, "{stdin:#?}");
    drop(session);
}
