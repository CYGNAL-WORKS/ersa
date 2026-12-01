//! How long Core waits on a session's backend and on its record before it
//! gives up (PROTO-CORE-API, Sessions): each default read from the
//! configuration, and each limit let run out on a short setting, so no test
//! waits Core's own 30 seconds.

mod support;

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use ersa_core::{Adapter, CoreConfig};
use serde_json::{Value, json};
use support::fake::{self, FakeAdapter};
use support::{
    Client, TestCore, kind, listed, shut_down, start_with_adapters, tempdir, wait_for_state,
    workspace,
};

/// The short limit these tests let run out. Every other step they take is
/// in memory or one git call, far quicker; the upper bounds leave ten times
/// the limit for a busy machine.
const LIMIT: Duration = Duration::from_secs(1);

/// A Core with `fake` as its backend, `configure` applied, and a client.
async fn start(
    fake: &Arc<FakeAdapter>,
    configure: impl FnOnce(&mut CoreConfig),
) -> (TestCore, Client) {
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(fake) as Arc<dyn Adapter>];
    let core = start_with_adapters(tempdir(), configure, adapters).await;
    let client = core.client().await;
    (core, client)
}

/// A session of the fake's in a new workspace of a project in `dir`,
/// subscribed, started and idle after a first turn.
async fn idle_session(dir: &std::path::Path, client: &mut Client) -> String {
    std::fs::create_dir_all(dir).unwrap();
    let workspace_id = workspace(client, dir).await;
    let id = client
        .result(
            "session.create",
            json!({ "workspace_id": workspace_id, "backend": fake::BACKEND }),
        )
        .await["id"]
        .as_str()
        .unwrap()
        .to_string();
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

/// Asserts `took` is at least `at_least` and well short of Core's own
/// 30 seconds, so the configured limit is the one that ran out.
fn ran_out(took: Duration, at_least: Duration) {
    assert!(
        took >= at_least,
        "answered after {took:?}, before {at_least:?}"
    );
    assert!(took < at_least + LIMIT * 10, "answered after {took:?}");
}

/// Core gives a backend 30 seconds to stop, and a record 30 seconds to be
/// read: the defaults the tests below shorten.
// verifies: PROTO-CORE-API-R173
// verifies: PROTO-CORE-API-R174
// verifies: PROTO-CORE-API-R175
// verifies: PROTO-CORE-API-R176
// verifies: PROTO-CORE-API-R177
// verifies: PROTO-CORE-API-R178
// verifies: PROTO-CORE-API-R179
// verifies: PROTO-CORE-API-R180
#[test]
fn a_stop_and_a_record_read_are_each_given_30_seconds() {
    let config = CoreConfig::new(std::env::temp_dir()).unwrap();
    assert_eq!(config.stop_limit, Duration::from_secs(30));
    assert_eq!(config.record_read_limit, Duration::from_secs(30));
}

/// Core waits a quarter second before a removal's first retry: the default
/// the removal tests shorten.
// verifies: PROTO-CORE-API-R181
// verifies: PROTO-CORE-API-R182
#[test]
fn a_removal_retries_after_a_quarter_second() {
    let config = CoreConfig::new(std::env::temp_dir()).unwrap();
    assert_eq!(config.removal_first_wait, Duration::from_millis(250));
}

/// A stop whose backend never ends answers `internal` once the limit has
/// run out from its turn on the session, and changes nothing: a second stop
/// behind the first waits for its turn, then its own limit. Archiving
/// stops first, and archives nothing. (The delete's stop is
/// `session_delete`'s `a_stop_that_times_out_ends_the_delete`.)
// verifies: PROTO-CORE-API-R173
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_that_runs_out_answers_internal_and_archives_nothing() {
    let fake = Arc::new(FakeAdapter::unstoppable());
    let (core, mut client) = start(&fake, |config| config.stop_limit = LIMIT).await;
    let id = idle_session(core.dir.path(), &mut client).await;

    let mut second = core.client().await;
    let began = Instant::now();
    let first = client.request("session.stop", json!({ "id": id })).await;
    let behind = second.request("session.stop", json!({ "id": id })).await;
    let answer = client.response(first).await;
    let first_took = began.elapsed();
    let behind = second.response(behind).await;
    let behind_took = began.elapsed();
    for answer in [&answer, &behind] {
        assert_eq!(kind(&answer["error"]), "internal", "{answer:#}");
        let message = answer["error"]["message"].as_str().unwrap();
        assert!(message.contains("did not stop"), "{message}");
    }
    ran_out(first_took, LIMIT);
    // The second's limit began with its turn, once the first had answered.
    ran_out(behind_took, LIMIT * 2);

    let began = Instant::now();
    let error = client
        .error(
            "session.set_archived",
            json!({ "id": id, "archived": true }),
        )
        .await;
    ran_out(began.elapsed(), LIMIT);
    assert_eq!(kind(&error), "internal", "{error:#}");
    let row = listed(&mut client, &id).await.expect("still listed");
    assert_ne!(row["archived"], true, "{row:#}");
    assert!(row.get("deleting").is_none(), "{row:#}");
    assert_eq!(fake.stats.record_deletes.load(Ordering::SeqCst), 0);
}

/// A request that waits for an ended run to be let go of gives up once the
/// run has been winding down for the limit, answers `internal`, and changes
/// nothing: `session.start`, `session.resume`, `session.send` and
/// `session.remove`, each asked after `session.ended` was sent.
// verifies: PROTO-CORE-API-R174
#[tokio::test(flavor = "multi_thread")]
async fn a_request_behind_a_run_still_winding_down_gives_up_after_the_limit() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake, |config| {
        config.stop_limit = LIMIT;
        // Far past every request below: the run is winding down throughout.
        config.wind_down_pause = LIMIT * 60;
    })
    .await;
    let id = idle_session(core.dir.path(), &mut client).await;
    client
        .result("session.send", json!({ "id": id, "text": "exit" }))
        .await;
    client.events_until("session.ended").await;

    for (method, params) in [
        ("session.start", json!({ "id": id })),
        ("session.resume", json!({ "id": id })),
        ("session.send", json!({ "id": id, "text": "again" })),
        ("session.remove", json!({ "id": id })),
    ] {
        let began = Instant::now();
        let error = client.error(method, params).await;
        ran_out(began.elapsed(), LIMIT);
        assert_eq!(kind(&error), "internal", "{method}: {error:#}");
        let message = error["message"].as_str().unwrap();
        assert!(message.contains("has ended"), "{method}: {message}");
    }
    // Nothing started again, and nothing was removed.
    assert_eq!(fake.stats.starts.load(Ordering::SeqCst), 1);
    assert!(listed(&mut client, &id).await.is_some());
}

/// A send to a session whose backend could not be started is answered once
/// that run has ended, or after the limit while it winds down.
// verifies: PROTO-CORE-API-R175
#[tokio::test(flavor = "multi_thread")]
async fn a_send_to_a_failed_start_is_answered_once_the_run_ends_or_after_the_limit() {
    for winding_down in [false, true] {
        let fake = Arc::new(FakeAdapter::failing());
        let (core, mut client) = start(&fake, |config| {
            config.stop_limit = LIMIT;
            if winding_down {
                config.wind_down_pause = LIMIT * 60;
            }
        })
        .await;
        let workspace_id = workspace(&mut client, core.dir.path()).await;
        let id = client
            .result(
                "session.create",
                json!({ "workspace_id": workspace_id, "backend": fake::BACKEND }),
            )
            .await["id"]
            .as_str()
            .unwrap()
            .to_string();
        let began = Instant::now();
        let error = client
            .error("session.send", json!({ "id": id, "text": "hello" }))
            .await;
        let took = began.elapsed();
        assert_eq!(kind(&error), "invalid_state", "{error:#}");
        let message = error["message"].as_str().unwrap();
        assert!(
            message.contains("the backend could not be started"),
            "{message}"
        );
        let state = listed(&mut client, &id).await.unwrap()["state"].clone();
        // The failed start reads `error` either way.
        assert_eq!(state, "error");
        if winding_down {
            // Answered at the limit, the run still winding down.
            ran_out(took, LIMIT);
        } else {
            // Answered once the run ended, well before the limit.
            assert!(took < LIMIT, "answered after {took:?}");
        }
    }
}

/// `core.shutdown` gives the running sessions the limit together, not one
/// each, and then goes on shutting down.
// verifies: PROTO-CORE-API-R176
#[tokio::test(flavor = "multi_thread")]
async fn shutdown_gives_running_sessions_the_limit_together_then_goes_on() {
    // Long enough that two limits one after another stand well apart from
    // one, on a busy machine.
    let limit = LIMIT * 3;
    let fake = Arc::new(FakeAdapter::unstoppable());
    let (core, mut client) = start(&fake, |config| config.stop_limit = limit).await;
    idle_session(&core.dir.path().join("a"), &mut client).await;
    idle_session(&core.dir.path().join("b"), &mut client).await;

    let began = Instant::now();
    client.result("core.shutdown", json!({})).await;
    let TestCore { task, .. } = core;
    let ended = tokio::time::timeout(limit * 10, task).await;
    let took = began.elapsed();
    assert!(matches!(ended, Ok(Ok(Ok(())))), "{ended:?}");
    assert!(took >= limit, "shut down after {took:?}");
    assert!(took < limit * 2 - LIMIT, "shut down after {took:?}");
}

/// The record events a fresh view of the stopped session `id` opens with,
/// up to its `session.ended`.
async fn opened(client: &mut Client, id: &str) -> Vec<Value> {
    client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    client.events_until("session.ended").await
}

/// A stopped session's record that cannot be read in the limit, or whose
/// read fails, opens the session with a recoverable `transport` error
/// saying its history could not be read; the subscription is not refused.
// verifies: PROTO-CORE-API-R177
#[tokio::test(flavor = "multi_thread")]
async fn a_record_that_is_not_read_in_time_or_fails_opens_with_a_transport_error() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake, |_| {}).await;
    let id = idle_session(core.dir.path(), &mut client).await;
    client.result("session.stop", json!({ "id": id })).await;
    drop(client);
    let dir = shut_down(core).await;

    // A Core started again over the same data, so the view is fresh and
    // the record is read.
    let again = Arc::new(FakeAdapter::with_records(Arc::clone(&fake.records)));
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&again) as Arc<dyn Adapter>];
    let core = start_with_adapters(dir, |config| config.record_read_limit = LIMIT, adapters).await;
    let mut client = core.client().await;
    let held = again.read_gate.lock().await;
    let began = Instant::now();
    let events = opened(&mut client, &id).await;
    ran_out(began.elapsed(), LIMIT);
    unreadable(&events);
    drop(held);

    let dir = shut_down(core).await;
    let failing = Arc::new(FakeAdapter::with_records(Arc::clone(&fake.records)));
    failing.reads_fail.store(true, Ordering::SeqCst);
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&failing) as Arc<dyn Adapter>];
    let core = start_with_adapters(dir, |_| {}, adapters).await;
    let mut client = core.client().await;
    unreadable(&opened(&mut client, &id).await);
}

/// Asserts `events` hold the error for a history that could not be read.
fn unreadable(events: &[Value]) {
    let error = events
        .iter()
        .map(|e| &e["event"])
        .find(|e| e["type"] == "error")
        .unwrap_or_else(|| panic!("no error event: {events:#?}"));
    assert_eq!(error["code"], "transport", "{error:#}");
    assert_eq!(error["recoverable"], true, "{error:#}");
    let message = error["message"].as_str().unwrap();
    assert!(
        message.contains("the session's history could not be read"),
        "{message}"
    );
}
