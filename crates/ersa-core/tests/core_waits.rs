//! How long Core waits on a session's backend and on its record before it
//! gives up (PROTO-CORE-API, Sessions): each default read from the
//! configuration, and each limit let run out on a short setting, so no test
//! waits Core's own 30 seconds.

mod support;

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use ersa_core::sessions::SessionError;
use ersa_core::{Adapter, CoreConfig, Gate, Point};
use serde_json::{Value, json};
use support::fake::{self, FakeAdapter};
use support::{
    Client, LetGo, TestCore, kind, listed, reached, shut_down, start_with_adapters, tempdir,
    wait_for_state, workspace,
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
// verifies: PROTO-CORE-API-R183
// verifies: PROTO-CORE-API-R184
#[test]
fn a_stop_and_a_record_read_are_each_given_30_seconds() {
    let config = CoreConfig::new(std::env::temp_dir()).unwrap();
    assert_eq!(config.stop_limit, Duration::from_secs(30));
    assert_eq!(config.record_read_limit, Duration::from_secs(30));
}

/// Core waits a quarter second before a removal's first retry: the default
/// the removal tests shorten.
// verifies: PROTO-CORE-API-R185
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
// verifies: PROTO-CORE-API-R183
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
/// nothing: `session.start`, `session.resume`, `session.send`,
/// `session.remove` and `session.set_title`, each asked after
/// `session.ended` was sent.
// verifies: PROTO-CORE-API-R183
#[tokio::test(flavor = "multi_thread")]
async fn a_request_behind_a_run_still_winding_down_gives_up_after_the_limit() {
    let fake = Arc::new(FakeAdapter::new(1));
    let wind_down = Arc::new(Gate::default());
    let (core, mut client) = start(&fake, |config| {
        config.stop_limit = LIMIT;
        config.holds.set(Point::WindDown, Arc::clone(&wind_down));
    })
    .await;
    // Held until the test ends: the run is winding down throughout.
    let _wound_down = LetGo(Arc::clone(&wind_down));
    let id = idle_session(core.dir.path(), &mut client).await;
    client
        .result("session.send", json!({ "id": id, "text": "exit" }))
        .await;
    client.events_until("session.ended").await;
    reached(&wind_down).await;

    for (method, params) in [
        ("session.start", json!({ "id": id })),
        ("session.resume", json!({ "id": id })),
        ("session.send", json!({ "id": id, "text": "again" })),
        ("session.remove", json!({ "id": id })),
        ("session.set_title", json!({ "id": id, "title": "Renamed" })),
    ] {
        let began = Instant::now();
        let error = client.error(method, params).await;
        ran_out(began.elapsed(), LIMIT);
        assert_eq!(kind(&error), "internal", "{method}: {error:#}");
        let message = error["message"].as_str().unwrap();
        assert!(message.contains("has ended"), "{method}: {message}");
    }
    // Nothing started again, removed or renamed.
    assert_eq!(fake.stats.starts.load(Ordering::SeqCst), 1);
    let row = listed(&mut client, &id).await.expect("still listed");
    assert_ne!(row["title"], "Renamed", "{row:#}");
}

/// Where a send finds a session whose backend could not be started.
#[derive(Clone, Copy, Debug)]
enum SendMeets {
    /// The start is still under way: the send waits for the backend.
    TheStart,
    /// The start has failed and `session.ended` is sent: the send waits
    /// for the run to wind down.
    TheWindDown,
}

/// A send to a session whose backend could not be started is answered as
/// R88 says (`invalid_state`, the backend's reason, no `reason`) once that
/// run has ended, or once the limit runs out while it winds down, and then
/// starts nothing. It meets the failed start in either order: while the
/// backend is starting, or after `session.ended`. The test fixes the order
/// with the fake's start gate and the `session.ended` event, and whether
/// the wait runs out with the limit: a short one beside a run held far
/// past it, or Core's own 30 seconds, which no machine reaches.
// verifies: PROTO-CORE-API-R183
// verifies: PROTO-CORE-API-R88
#[tokio::test(flavor = "multi_thread")]
async fn a_send_to_a_failed_start_is_answered_once_the_run_ends_or_after_the_limit() {
    for meets in [SendMeets::TheStart, SendMeets::TheWindDown] {
        for runs_out in [false, true] {
            send_to_a_failed_start(meets, runs_out).await;
        }
    }
}

/// One case of the test above.
async fn send_to_a_failed_start(meets: SendMeets, runs_out: bool) {
    let case = format!("{meets:?}, runs out: {runs_out}");
    let fake = Arc::new(FakeAdapter::failing());
    let wind_down = Arc::new(Gate::default());
    let (core, mut client) = start(&fake, |config| {
        if runs_out {
            config.stop_limit = LIMIT;
            config.holds.set(Point::WindDown, Arc::clone(&wind_down));
        }
    })
    .await;
    // Held until the test ends: the run is winding down throughout the
    // send.
    let _wound_down = LetGo(Arc::clone(&wind_down));
    let stop_limit = if runs_out {
        LIMIT
    } else {
        CoreConfig::new(std::env::temp_dir()).unwrap().stop_limit
    };
    // Held from before the session exists, so its start cannot fail before
    // the test lets it.
    let start_gate = Arc::clone(&fake.start_gate);
    let held = start_gate.lock().await;
    let id = new_session(&core, &mut client).await;

    let (answer, took) = match meets {
        SendMeets::TheStart => {
            let send = client
                .request("session.send", json!({ "id": id, "text": "hello" }))
                .await;
            // The send is waiting for the backend: the run is the start's.
            client
                .notification_where(|n| {
                    n["method"] == "session.send_progress"
                        && n["params"]["session_id"] == id.as_str()
                        && n["params"]["phase"] == "starting"
                })
                .await;
            let began = Instant::now();
            drop(held);
            let answer = client.response(send).await;
            (answer, began.elapsed())
        }
        SendMeets::TheWindDown => {
            client
                .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
                .await;
            drop(held);
            // From here the run is winding down until Core lets go of it.
            client.events_until("session.ended").await;
            if runs_out {
                reached(&wind_down).await;
            }
            let began = Instant::now();
            let answer = client
                .call("session.send", json!({ "id": id, "text": "hello" }))
                .await;
            (answer, began.elapsed())
        }
    };

    let error = &answer["error"];
    assert_eq!(kind(error), "invalid_state", "{case}: {answer:#}");
    let message = error["message"].as_str().unwrap();
    assert!(
        message.contains("the backend could not be started"),
        "{case}: {message}"
    );
    assert!(error["data"]["reason"].is_null(), "{case}: {answer:#}");
    let state = listed(&mut client, &id).await.unwrap()["state"].clone();
    assert_eq!(state, "error", "{case}");
    if runs_out {
        // Answered at the limit, the run still winding down, and nothing
        // started again.
        ran_out(took, stop_limit);
        assert_eq!(fake.stats.starts.load(Ordering::SeqCst), 1, "{case}");
    } else {
        // Answered once the run ended, before a limit no machine reaches.
        assert!(took < stop_limit, "{case}: answered after {took:?}");
    }
}

/// A session of the fake's in a new workspace of the project in `core`'s
/// folder, created but not subscribed.
async fn new_session(core: &TestCore, client: &mut Client) -> String {
    let workspace_id = workspace(client, core.dir.path()).await;
    client
        .result(
            "session.create",
            json!({ "workspace_id": workspace_id, "backend": fake::BACKEND }),
        )
        .await["id"]
        .as_str()
        .unwrap()
        .to_string()
}

/// A send looks at the run twice: as Core receives it, to know whether it
/// may have to start the backend again, and once more as the send itself
/// begins. A send that found the session starting, then meets its failed
/// start's run winding down past the limit at the second look, is answered
/// the same way as the test above. No request can be held between the two
/// looks, so the test asks the session manager as Core does once the first
/// look found the session running: with nothing to start it again with.
// verifies: PROTO-CORE-API-R183
#[tokio::test(flavor = "multi_thread")]
async fn a_send_that_found_the_start_under_way_is_answered_the_same_after_the_limit() {
    let fake = Arc::new(FakeAdapter::failing());
    let wind_down = Arc::new(Gate::default());
    let (core, mut client) = start(&fake, |config| {
        config.stop_limit = LIMIT;
        config.holds.set(Point::WindDown, Arc::clone(&wind_down));
    })
    .await;
    // Held until the test ends: the run is winding down throughout.
    let _wound_down = LetGo(Arc::clone(&wind_down));
    let id = new_session(&core, &mut client).await;
    client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    client.events_until("session.ended").await;
    reached(&wind_down).await;

    let began = Instant::now();
    let answer = core
        .core()
        .sessions
        .send(&id, "hello".into(), Vec::new(), || {}, None)
        .await;
    let took = began.elapsed();
    match answer {
        Err(SessionError::InvalidState(message)) => assert!(
            message.contains("the backend could not be started"),
            "{message}"
        ),
        other => panic!("{other:?}"),
    }
    ran_out(took, LIMIT);
    assert_eq!(fake.stats.starts.load(Ordering::SeqCst), 1);
}

/// `core.shutdown` gives the running sessions the limit together, not one
/// each, and then goes on shutting down.
// verifies: PROTO-CORE-API-R183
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
    // One limit each would take two; the rest of the shutdown has all the
    // time short of that.
    assert!(took < limit * 2, "shut down after {took:?}");
}

/// After a stop interrupts a backend's start, Core gives the half-started
/// process 10 seconds to report its exit: the default the tests below
/// shorten.
// verifies: PROTO-CORE-API-R193
#[test]
fn a_cancelled_start_is_given_10_seconds_to_exit() {
    let config = CoreConfig::new(std::env::temp_dir()).unwrap();
    assert_eq!(config.cancelled_start_grace, Duration::from_secs(10));
}

/// A stop that interrupts a start ends the session once the half-started
/// process reports its exit, and, for one that never reports it, once the
/// grace has run out.
// verifies: PROTO-CORE-API-R193
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_during_a_start_waits_for_its_exit_up_to_the_grace() {
    for withholds in [false, true] {
        let fake = Arc::new(if withholds {
            FakeAdapter::withholding_exit()
        } else {
            FakeAdapter::new(1)
        });
        // Past the stop limit for a backend that reports its exit, so a
        // stop that waited for the grace would fail.
        let grace = if withholds { LIMIT } else { LIMIT * 60 };
        let (core, mut client) = start(&fake, |config| config.cancelled_start_grace = grace).await;
        // Every start waits part way until the test has stopped it.
        let held = fake.start_gate.lock().await;
        let id = new_session(&core, &mut client).await;
        fake.stats.started(1).await;

        let began = Instant::now();
        let stopped = client.result("session.stop", json!({ "id": id })).await;
        let took = began.elapsed();
        assert_eq!(stopped["state"], "ended", "{stopped:#}");
        if withholds {
            // The configured grace, well short of the default 10 seconds.
            assert!(took >= LIMIT, "stopped after {took:?}");
            assert!(took < LIMIT * 8, "stopped after {took:?}");
        } else {
            assert!(took < LIMIT * 10, "stopped after {took:?}");
        }
        drop(held);
    }
}

/// A stop that lands before the backend's start has begun waits for no
/// exit: no process was started to report one.
// verifies: PROTO-CORE-API-R193
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_before_the_backends_start_began_waits_for_no_exit() {
    let fake = Arc::new(FakeAdapter::withholding_exit());
    let backend_start = Arc::new(Gate::default());
    let stop_asked = Arc::new(Gate::default());
    let (core, mut client) = start(&fake, |config| {
        // Past the stop limit, so a stop that waited for it would fail.
        config.cancelled_start_grace = LIMIT * 60;
        config
            .holds
            .set(Point::BackendStart, Arc::clone(&backend_start));
        config.holds.set(Point::StopAsked, Arc::clone(&stop_asked));
    })
    .await;
    // The start stays held: the stop drops it there, before it began.
    let _asked = LetGo(Arc::clone(&stop_asked));
    let id = new_session(&core, &mut client).await;
    reached(&backend_start).await;
    let stop = client.request("session.stop", json!({ "id": id })).await;
    reached(&stop_asked).await;

    let began = Instant::now();
    stop_asked.open();
    let stopped = client.response(stop).await;
    let took = began.elapsed();
    assert_eq!(stopped["result"]["state"], "ended", "{stopped:#}");
    assert!(took < LIMIT * 10, "stopped after {took:?}");
    assert_eq!(
        fake.stats.starts.load(Ordering::SeqCst),
        0,
        "the adapter ran"
    );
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
// verifies: PROTO-CORE-API-R184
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
