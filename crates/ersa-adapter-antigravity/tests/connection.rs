//! The JSON-RPC connection against a stand-in server
//! (PROTO-ANTIGRAVITY-ACP, Transport and framing).

mod common;

use std::sync::Arc;
use std::time::Duration;

use common::{RecordingSink, answer, refusal, sent};
use ersa_adapter::fake::FakeTransport;
use ersa_adapter::{AdapterError, ProcessSpec, Transport};
use ersa_adapter_antigravity::connection::{Connection, RequestError};
use serde_json::{Value, json};

/// Long enough that only a request that is never answered reaches it.
const LIMIT: Duration = Duration::from_secs(20);

/// A stand-in that has written nothing yet.
fn server() -> FakeTransport {
    FakeTransport::new(Vec::<String>::new())
}

async fn open(
    server: &FakeTransport,
    serves: &'static [&'static str],
) -> (Connection, Arc<RecordingSink>) {
    let sink = Arc::new(RecordingSink::default());
    let process = server.spawn(ProcessSpec::default()).await.unwrap();
    let connection = Connection::open(process, sink.clone(), serves, |_, _| None).unwrap();
    (connection, sink)
}

/// Waits until the server has been sent `count` lines, and returns them.
async fn sent_at_least(server: &FakeTransport, count: usize) -> Vec<Value> {
    tokio::time::timeout(LIMIT, async {
        while server.stdin_lines().len() < count {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("the lines are sent");
    sent(server)
}

#[tokio::test]
async fn answers_out_of_order_reach_the_requests_they_belong_to() {
    let server = server()
        .wait_for_stdin(|_| Ok(()))
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([answer(2, json!("second")), answer(1, json!("first"))])
        .hold_open();
    let (connection, _) = open(&server, &[]).await;

    let (first, second) = tokio::join!(
        connection.request("a", json!({ "n": 1 }), LIMIT),
        connection.request("b", json!({}), LIMIT),
    );

    assert_eq!(first, Ok(json!("first")));
    assert_eq!(second, Ok(json!("second")));
    assert_eq!(
        sent(&server)[0],
        json!({ "jsonrpc": "2.0", "id": 1, "method": "a", "params": { "n": 1 } })
    );
}

/// The server's ids are strings that count over the same numbers as ours, so
/// a message with id "1" is never the answer to request 1.
#[tokio::test]
async fn a_string_id_does_not_answer_a_request_with_that_number() {
    let stray = json!({ "jsonrpc": "2.0", "id": "1", "result": "stray" }).to_string();
    let server = server()
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([stray, answer(1, json!("ours"))])
        .hold_open();
    let (connection, _) = open(&server, &[]).await;

    let result = connection.request("a", json!({}), LIMIT).await;

    assert_eq!(result, Ok(json!("ours")));
}

// verifies: PROTO-ANTIGRAVITY-ACP-R33
#[tokio::test]
async fn a_request_the_adapter_does_not_serve_is_refused_at_once() {
    let request = json!({ "jsonrpc": "2.0", "id": "7", "method": "_vendor/new", "params": {} });
    let server = server().then_stdout([request.to_string()]).hold_open();
    let (_connection, sink) = open(&server, &["session/request_permission"]).await;

    let refused = sent_at_least(&server, 1).await;

    assert_eq!(
        refused,
        [json!({
            "jsonrpc": "2.0",
            "id": "7",
            "error": { "code": -32601, "message": "Method not found" },
        })]
    );
    assert_eq!(sink.server_lines(), [request.to_string()]);
}

/// Nobody else can answer it then.
// verifies: PROTO-ANTIGRAVITY-ACP-R20
#[tokio::test]
async fn a_request_answered_at_once_is_not_left_pending() {
    let request =
        json!({ "jsonrpc": "2.0", "id": "1", "method": "elicitation/create", "params": {} });
    let server = server().then_stdout([request.to_string()]).hold_open();
    let sink = Arc::new(RecordingSink::default());
    let process = server.spawn(ProcessSpec::default()).await.unwrap();
    let serves = &["elicitation/create"];
    let cancel = |_: &str, _: &Value| Some(json!({ "action": "cancel" }));
    let connection = Connection::open(process, sink, serves, cancel).unwrap();

    let answered = sent_at_least(&server, 1).await;

    assert_eq!(
        answered,
        [json!({ "jsonrpc": "2.0", "id": "1", "result": { "action": "cancel" } })]
    );
    assert_eq!(connection.asked("1"), None);
}

#[tokio::test]
async fn a_served_request_waits_for_its_owner_and_is_answered_once() {
    let request = json!({ "jsonrpc": "2.0", "id": "1", "method": "session/request_permission", "params": {} });
    let server = server().then_stdout([request.to_string()]).hold_open();
    let (connection, sink) = open(&server, &["session/request_permission"]).await;
    tokio::time::timeout(LIMIT, async {
        while sink.server_lines().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("the request arrives");

    connection
        .answer("1", json!({ "ok": true }))
        .await
        .expect("the request is waiting");
    let again = connection.answer("1", json!({})).await;

    assert!(matches!(again, Err(AdapterError::UnknownRequest(id)) if id == "1"));
    assert_eq!(
        sent(&server),
        [json!({ "jsonrpc": "2.0", "id": "1", "result": { "ok": true } })]
    );
}

#[tokio::test]
async fn a_line_that_is_not_json_is_recorded_and_disturbs_nothing() {
    let server = server()
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([
            "warning: not JSON".to_string(),
            answer(1, json!("still here")),
        ])
        .hold_open();
    let (connection, sink) = open(&server, &[]).await;

    let result = connection.request("a", json!({}), LIMIT).await;

    assert_eq!(result, Ok(json!("still here")));
    assert_eq!(sink.server_lines()[0], "warning: not JSON");
}

#[tokio::test]
async fn an_exit_part_way_ends_the_request_and_every_later_one() {
    // Not held open: it ends once it has read the request.
    let server = server().wait_for_stdin(|_| Ok(())).with_exit_code(3);
    let (connection, sink) = open(&server, &[]).await;

    let first = connection.request("a", json!({}), LIMIT).await;
    let later = connection.request("b", json!({}), LIMIT).await;
    connection.close(LIMIT).await;

    assert_eq!(first, Err(RequestError::Ended { method: "a" }));
    assert_eq!(later, Err(RequestError::Ended { method: "b" }));
    assert_eq!(*sink.exits.lock().unwrap(), [Some(3)]);
}

#[tokio::test(start_paused = true)]
async fn a_request_gives_up_at_its_limit_and_the_connection_goes_on() {
    let server = server()
        .wait_for_stdin(|_| Ok(()))
        .wait_for_stdin(|_| Ok(()))
        // The first answer comes after all, too late.
        .then_stdout([answer(1, json!("late")), answer(2, json!("in time"))])
        .hold_open();
    let (connection, _) = open(&server, &[]).await;

    let began = tokio::time::Instant::now();
    let silent = connection.request("a", json!({}), LIMIT).await;
    assert_eq!(silent, Err(RequestError::NoAnswer { method: "a" }));
    assert_eq!(began.elapsed(), LIMIT);

    let next = connection.request("b", json!({}), LIMIT).await;
    assert_eq!(next, Ok(json!("in time")));
}

#[tokio::test]
async fn a_refusal_carries_the_servers_code_and_words() {
    let server = server()
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([refusal(1, -32002, "Session not found")])
        .hold_open();
    let (connection, _) = open(&server, &[]).await;

    let refused = connection.request("session/load", json!({}), LIMIT).await;

    let error = refused.unwrap_err();
    assert_eq!(
        error,
        RequestError::Refused {
            method: "session/load",
            code: -32002,
            message: "Session not found".into(),
        }
    );
    assert_eq!(
        error.to_string(),
        "agy refused session/load: Session not found (-32002)"
    );
}

#[tokio::test]
async fn a_notification_has_no_id() {
    let server = server().hold_open();
    let (connection, _) = open(&server, &[]).await;

    let params = json!({ "sessionId": "s" });
    connection
        .notify("session/cancel", params.clone())
        .await
        .unwrap();

    assert_eq!(
        sent(&server),
        [json!({ "jsonrpc": "2.0", "method": "session/cancel", "params": params })]
    );
}

#[tokio::test]
async fn closing_ends_the_server_through_its_stdin() {
    let server = server().hold_open();
    let (connection, sink) = open(&server, &[]).await;

    connection.close(LIMIT).await;

    // Its own exit code: it was not killed, which leaves none.
    assert_eq!(*sink.exits.lock().unwrap(), [Some(0)]);
}

/// A server that stopped reading holds the write, and with it stdin, so only
/// a kill ends it.
#[tokio::test(start_paused = true)]
async fn closing_kills_a_server_that_does_not_end() {
    let server = server().wedge_stdin_after(0).hold_open();
    let (connection, sink) = open(&server, &[]).await;
    let grace = Duration::from_secs(3);

    let close = async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        connection.close(grace).await;
    };
    let both = async { tokio::join!(connection.request("a", json!({}), LIMIT), close) };
    let (stuck, ()) = tokio::time::timeout(2 * LIMIT, both)
        .await
        .expect("it is killed");

    assert_eq!(stuck, Err(RequestError::Ended { method: "a" }));
    assert_eq!(*sink.exits.lock().unwrap(), [None]);
}
