//! The harness tools server reaches every session Core starts, resumes or
//! forks (PROTO-HARNESS-TOOLS, Parties), through the Core API with the fake
//! adapter (`support/fake.rs`), which keeps the server each start's sink
//! offered it.

mod support;

use std::sync::Arc;

use ersa_core::Adapter;
use serde_json::{Value, json};
use support::fake::{self, FakeAdapter};
use support::log::Log;
use support::{Client, TestCore, start_with_adapters, tempdir, wait_for_state, workspace};

/// A new session of the fake's that has taken a turn and is idle.
async fn idle_session(core: &TestCore, client: &mut Client) -> String {
    let workspace_id = workspace(client, core.dir.path()).await;
    let session = client
        .result(
            "session.create",
            json!({ "workspace_id": workspace_id, "backend": fake::BACKEND }),
        )
        .await;
    let id = session["id"].as_str().unwrap().to_string();
    client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    client.events_until("session.started").await;
    client
        .result("session.send", json!({ "id": id, "text": "idle" }))
        .await;
    wait_for_state(client, &id, "idle").await;
    id
}

/// One JSON-RPC request to the server start `n` (from 0) was offered.
async fn ask(fake: &FakeAdapter, n: usize, request: Value) -> Value {
    let served = fake.stats.harness_tools.lock().unwrap()[n].clone();
    let server = served
        .0
        .unwrap_or_else(|| panic!("start {n} was offered no harness tools server"));
    server.message(request).await.expect("an answer")
}

/// The tools start `n`'s server lists, by name.
async fn listed(fake: &FakeAdapter, n: usize) -> Vec<String> {
    let answer = ask(
        fake,
        n,
        json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
    )
    .await;
    answer["result"]["tools"]
        .as_array()
        .unwrap_or_else(|| panic!("{answer:#}"))
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_string())
        .collect()
}

/// Calls `start_session` through start `n`'s server, with an empty title,
/// which it refuses before starting anything.
async fn call(fake: &FakeAdapter, n: usize) {
    let answer = ask(
        fake,
        n,
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call",
                "params": { "name": "start_session",
                            "arguments": { "title": "", "message": "Help." } } }),
    )
    .await;
    assert_eq!(answer["result"]["isError"], true, "{answer:#}");
}

/// How many calls the log says session `id` made.
fn calls_by(log: &Log, id: &str) -> usize {
    log.count(
        "INFO",
        "a session called a harness tool",
        &format!("session={id}"),
    )
}

/// A new session, its fork and the session resumed each get a server of
/// their own: `tools/list` lists `start_session` on each, and a call on
/// each is answered as that session, the fork's as the fork and not as
/// the session it was forked from.
// verifies: PROTO-HARNESS-TOOLS-R01
#[tokio::test(flavor = "multi_thread")]
async fn every_session_started_resumed_or_forked_is_served_as_itself() {
    let log = Log::installed();
    let fake = Arc::new(FakeAdapter::new(1));
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&fake) as Arc<dyn Adapter>];
    let core = start_with_adapters(tempdir(), support::detecting, adapters).await;
    let mut client = core.client().await;

    // Started.
    let original = idle_session(&core, &mut client).await;
    // Forked.
    let fork = client
        .result("session.fork", json!({ "id": original }))
        .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    fake.stats.started(2).await;
    // Resumed.
    client
        .result("session.stop", json!({ "id": original }))
        .await;
    client
        .result("session.resume", json!({ "id": original }))
        .await;
    let configs = fake.stats.started(3).await;
    assert!(configs[1].fork_of.is_some(), "{configs:#?}");
    assert!(configs[2].resume.is_some(), "{configs:#?}");

    for n in 0..3 {
        assert_eq!(listed(&fake, n).await, ["start_session"], "start {n}");
    }

    call(&fake, 0).await;
    assert_eq!(calls_by(&log, &original), 1);
    call(&fake, 1).await;
    assert_eq!(calls_by(&log, &fork), 1);
    assert_eq!(
        calls_by(&log, &original),
        1,
        "the fork's call is the fork's"
    );
    call(&fake, 2).await;
    assert_eq!(calls_by(&log, &original), 2);
    assert_eq!(calls_by(&log, &fork), 1);
}
