//! A session's model, effort and permission mode as `session.list` reports
//! them (PROTO-CORE-API-R71): the backend's newest report of each, from its
//! live stream, else its record's turns after Core's request, else that
//! request. The fake backend's record and stream stand in for Claude Code's
//! (support/fake.rs). A live session's values change through
//! `session.set_model`, `session.set_effort` and
//! `session.set_permission_mode` (R73, R74, R82).

mod support;

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use ersa_adapter::{Recorded, RecordedSettings, RelaunchSettings, SessionControl};
use ersa_core::Adapter;
use ersa_protocol::core_api::ModelChoice;
use serde_json::{Value, json};
use support::fake::{self, FakeAdapter, RecordedSettingsMap, Records};
use support::{Client, TestCore, start_with_adapters, tempdir, workspace};
use time::OffsetDateTime;

/// The record and its settings, which outlive any Core, as the backend's do.
#[derive(Default, Clone)]
struct Backend {
    records: Records,
    settings: RecordedSettingsMap,
}

impl Backend {
    fn adapter(&self) -> Arc<FakeAdapter> {
        Arc::new(FakeAdapter::with_record_settings(
            Arc::clone(&self.records),
            Arc::clone(&self.settings),
        ))
    }

    /// The record of the one session the backend has, saying each value
    /// was last used by a turn that began at `began`.
    fn record_says(&self, model: &str, effort: &str, mode: &str, began: Option<OffsetDateTime>) {
        let backend_id = self.records.lock().unwrap().keys().next().unwrap().clone();
        self.record_of_says(&backend_id, model, effort, mode, began);
    }

    /// [`Backend::record_says`], of the session the backend knows as
    /// `backend_id`.
    fn record_of_says(
        &self,
        backend_id: &str,
        model: &str,
        effort: &str,
        mode: &str,
        began: Option<OffsetDateTime>,
    ) {
        self.settings.lock().unwrap().insert(
            backend_id.to_string(),
            RelaunchSettings {
                latest: turn(model, effort, mode, began),
                first: RecordedSettings::default(),
            },
        );
    }

    /// The record of the one session the backend has, as a relaunch reads
    /// it: the latest values, and those of the first turn after Core's
    /// requests.
    fn record_relaunch(&self, latest: RecordedSettings, first: RecordedSettings) {
        let backend_id = self.records.lock().unwrap().keys().next().unwrap().clone();
        self.settings
            .lock()
            .unwrap()
            .insert(backend_id, RelaunchSettings { latest, first });
    }
}

/// A turn that began at `began` and ran with these values.
fn turn(model: &str, effort: &str, mode: &str, began: Option<OffsetDateTime>) -> RecordedSettings {
    let recorded = |value: &str| {
        Some(Recorded {
            value: value.into(),
            turn_began: began,
        })
    };
    RecordedSettings {
        model: recorded(model),
        effort: recorded(effort),
        permission_mode: recorded(mode),
    }
}

async fn start(backend: &Backend, dir: tempfile::TempDir) -> (TestCore, Arc<FakeAdapter>) {
    let fake = backend.adapter();
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&fake) as Arc<dyn Adapter>];
    // Detected, so the fake's models are offered and a session can name one.
    (
        start_with_adapters(dir, support::detecting, adapters).await,
        fake,
    )
}

/// A Core started again over the same data and the same backend, as after
/// the app was closed. The old one stops without stopping its sessions.
async fn restart(core: TestCore, backend: &Backend) -> (TestCore, Client) {
    let TestCore { dir, task, .. } = core;
    task.abort();
    let _ = task.await;
    let (core, _) = start(backend, dir).await;
    let client = core.client().await;
    (core, client)
}

/// A new session with `extra` as `session.create`'s choices, its backend
/// started; returns its id.
async fn started(core: &TestCore, client: &mut Client, extra: Value) -> String {
    let workspace_id = workspace(client, core.dir.path()).await;
    let mut params = json!({ "workspace_id": workspace_id, "backend": fake::BACKEND });
    params
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    let id = client.result("session.create", params).await["id"]
        .as_str()
        .unwrap()
        .to_string();
    client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    client.events_until("session.started").await;
    id
}

async fn row(client: &mut Client, id: &str) -> Value {
    let list = client.result("session.list", json!({})).await;
    list.as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .cloned()
        .unwrap()
}

/// The session's `(model, effort, permission_mode)` as `session.list` has it.
async fn values(client: &mut Client, id: &str) -> (Value, Value, Value) {
    let row = row(client, id).await;
    (
        row["model"].clone(),
        row["effort"].clone(),
        row["permission_mode"].clone(),
    )
}

/// Waits until `session.list` reports `expected` for the session.
async fn wait_for_values(client: &mut Client, id: &str, expected: (Value, Value, Value)) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let now = values(client, id).await;
        if now == expected {
            return;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "listed {now:?}, never {expected:?}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn three(model: &str, effort: &str, mode: &str) -> (Value, Value, Value) {
    (json!(model), json!(effort), json!(mode))
}

// verifies: PROTO-CORE-API-R71
#[tokio::test(flavor = "multi_thread")]
async fn a_request_stands_until_a_turn_after_it_ran_across_a_restart() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let before = OffsetDateTime::now_utc() - time::Duration::hours(1);
    let id = started(
        &core,
        &mut client,
        json!({ "model": "model-b", "effort": "low", "permission_mode": "auto" }),
    )
    .await;
    assert_eq!(
        values(&mut client, &id).await,
        three("model-b", "low", "auto")
    );
    let config = fake.stats.configs.lock().unwrap()[0].clone();
    assert_eq!(
        (
            config.model.as_deref(),
            config.effort.as_deref(),
            config.permission_mode.as_str()
        ),
        (Some("model-b"), Some("low"), "auto")
    );

    // The record's latest turn began before Core's request: the request is
    // newer, and a restarted Core still knows when it was made.
    backend.record_says("model-a", "high", "ask", Some(before));
    drop(client);
    let (core, mut client) = restart(core, &backend).await;
    assert_eq!(
        values(&mut client, &id).await,
        three("model-b", "low", "auto")
    );

    // A turn that began after the request ran with other values: the
    // record's are the backend's newest.
    backend.record_says("model-a", "high", "ask", Some(OffsetDateTime::now_utc()));
    drop(client);
    let (_core, mut client) = restart(core, &backend).await;
    assert_eq!(
        values(&mut client, &id).await,
        three("model-a", "high", "ask")
    );
}

/// A model or effort left out is a request for the backend's default, made
/// at the call: absent until a turn after the call ran, then the record's.
// verifies: PROTO-CORE-API-R71
// verifies: PROTO-CORE-API-R98
#[tokio::test(flavor = "multi_thread")]
async fn a_value_left_to_the_backend_is_absent_until_a_turn_after_the_call() {
    let backend = Backend::default();
    let (mut core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(&core, &mut client, json!({})).await;
    // Nothing named: the model and effort are the backend's to choose and
    // are absent until it says; the permission mode is always stated to the
    // backend, so it is the backend's default, requested now.
    assert_eq!(
        values(&mut client, &id).await,
        (Value::Null, Value::Null, json!("ask"))
    );
    let config = fake.stats.configs.lock().unwrap()[0].clone();
    assert_eq!(
        (config.model, config.effort, config.permission_mode.as_str()),
        (None, None, "ask")
    );

    // A turn of unknown start, or one that began before the call, is not
    // after it: the default stands.
    let before = OffsetDateTime::now_utc() - time::Duration::hours(1);
    for began in [None, Some(before)] {
        backend.record_says("model-b", "low", "auto", began);
        drop(client);
        let (again, mut next) = restart(core, &backend).await;
        assert_eq!(
            values(&mut next, &id).await,
            (Value::Null, Value::Null, json!("ask"))
        );
        (core, client) = (again, next);
    }

    // A turn after the call: the record's values.
    backend.record_says("model-b", "low", "auto", Some(OffsetDateTime::now_utc()));
    drop(client);
    let (_core, mut client) = restart(core, &backend).await;
    assert_eq!(
        values(&mut client, &id).await,
        three("model-b", "low", "auto")
    );
}

// verifies: PROTO-CORE-API-R71
#[tokio::test(flavor = "multi_thread")]
async fn a_live_session_lists_what_its_stream_reports_and_its_record_once_it_ends() {
    let backend = Backend::default();
    let (core, _) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(
        &core,
        &mut client,
        json!({ "model": "model-b", "effort": "low", "permission_mode": "auto" }),
    )
    .await;

    // The stream's report stands over Core's request at once; effort, which
    // the stream does not report, stays the request.
    client
        .result(
            "session.send",
            json!({ "id": id, "text": "report model-a plan" }),
        )
        .await;
    wait_for_values(&mut client, &id, three("model-a", "low", "plan")).await;

    // Once the run ends, the record says what the session last ran with.
    backend.record_says("model-b", "high", "ask", Some(OffsetDateTime::now_utc()));
    client.result("session.stop", json!({ "id": id })).await;
    wait_for_values(&mut client, &id, three("model-b", "high", "ask")).await;
}

/// The model and permission mode of the session's next tile.
async fn next_tile(client: &mut Client, id: &str) -> (Value, Value) {
    let tile = tokio::time::timeout(
        Duration::from_secs(10),
        client.notification_where(|n| {
            n["method"] == "session.tile" && n["params"]["session_id"] == id
        }),
    )
    .await
    .expect("a tile within 10 s");
    let params = &tile["params"];
    (params["model"].clone(), params["permission_mode"].clone())
}

/// A window reads the session list as a session starts, before its backend
/// says which model it runs on: the tiles tell it, the first time and
/// whenever the report changes (issue #1132).
// verifies: PROTO-CORE-API-R203
#[tokio::test(flavor = "multi_thread")]
async fn a_reported_model_or_permission_mode_is_sent_as_a_tile() {
    let backend = Backend::default();
    let (core, _) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    // Nothing asked for: the list names no model until the backend does.
    let id = started(&core, &mut client, json!({})).await;
    // The fake says it is running from its start, and idle after each
    // report. Idle already, and that tile taken, it has no state left to
    // change, so nothing but the report can call for each tile below.
    let mut window = core.client().await;
    client
        .result("session.send", json!({ "id": id, "text": "idle" }))
        .await;
    tokio::time::timeout(
        Duration::from_secs(10),
        window.notification_where(|n| {
            n["method"] == "session.tile"
                && n["params"]["session_id"] == id
                && n["params"]["tile"]["state"] == "idle"
        }),
    )
    .await
    .expect("the idle tile within 10 s");
    let first = row(&mut client, &id).await;
    assert_eq!(first["model"], Value::Null);

    // Each names one new value, or both.
    for (model, mode) in [
        ("model-x", "plan"),
        ("model-b-1", "plan"),
        ("model-b-1", "auto"),
    ] {
        client
            .result(
                "session.send",
                json!({ "id": id, "text": format!("report {model} {mode}") }),
            )
            .await;
        assert_eq!(
            next_tile(&mut window, &id).await,
            (json!(model), json!(mode))
        );
        let listed = row(&mut client, &id).await;
        assert_eq!(listed["model"], model);
        assert_eq!(listed["permission_mode"], mode);
    }
}

/// A tile sent for anything else carries both as `session.list` gives them:
/// Core's request while the backend has reported none.
// verifies: PROTO-CORE-API-R203
#[tokio::test(flavor = "multi_thread")]
async fn every_tile_carries_the_model_and_permission_mode_the_list_gives() {
    let backend = Backend::default();
    let (core, _) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let asked = started(
        &core,
        &mut client,
        json!({ "model": "model-b", "permission_mode": "auto" }),
    )
    .await;
    let mut window = core.client().await;
    client
        .result(
            "session.set_title",
            json!({ "id": asked, "title": "Named" }),
        )
        .await;
    let listed = row(&mut client, &asked).await;
    assert_eq!(
        next_tile(&mut window, &asked).await,
        (listed["model"].clone(), listed["permission_mode"].clone())
    );
    assert_eq!(listed["model"], "model-b");
    assert_eq!(listed["permission_mode"], "auto");
}

/// The session's model as the backend reports it and Core's request for it.
async fn model_and_request(client: &mut Client, id: &str) -> (Value, Value) {
    let row = row(client, id).await;
    (row["model"].clone(), row["model_request"].clone())
}

// verifies: PROTO-CORE-API-R102
#[tokio::test(flavor = "multi_thread")]
async fn session_list_carries_cores_model_request_beside_the_backends_report() {
    let backend = Backend::default();
    let (core, _) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    // `model-b` is an alias the backend resolves to `model-b-1`, as Claude
    // Code resolves `opus` to `claude-opus-5-5`.
    let id = started(&core, &mut client, json!({ "model": "model-b" })).await;
    assert_eq!(
        model_and_request(&mut client, &id).await,
        (json!("model-b"), json!("model-b"))
    );

    // The stream reports the resolved id: `model` is that report as given,
    // and the request stays beside it.
    client
        .result(
            "session.send",
            json!({ "id": id, "text": "report model-b-1 plan" }),
        )
        .await;
    wait_for_values(
        &mut client,
        &id,
        (json!("model-b-1"), Value::Null, json!("plan")),
    )
    .await;
    assert_eq!(
        model_and_request(&mut client, &id).await,
        (json!("model-b-1"), json!("model-b"))
    );

    // `session.set_model` makes a new request, which the list carries.
    client
        .result("session.set_model", json!({ "id": id, "model": "model-a" }))
        .await;
    assert_eq!(
        model_and_request(&mut client, &id).await.1,
        json!("model-a")
    );

    // A model left to the backend is no request.
    let workspace_id = row(&mut client, &id).await["workspace_id"].clone();
    let other = client
        .result(
            "session.create",
            json!({ "workspace_id": workspace_id, "backend": fake::BACKEND }),
        )
        .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(model_and_request(&mut client, &other).await.1, Value::Null);
}

/// A model list shaped like Claude Code's: the default `model-a` resolves
/// to `model-x`, which is also listed under its own id, as Default resolves
/// to `claude-fable-5-2`; `model-b` is an alias resolving to `model-b-1`.
/// Default takes only `low`, `model-x` only `high`.
fn default_resolving_to_a_listed_model(fake: &FakeAdapter) {
    let choice = |id: &str, default: bool, resolved: &str, effort: &str| ModelChoice {
        id: id.into(),
        label: id.to_uppercase(),
        default,
        resolved: Some(resolved.into()),
        efforts: Some(vec![effort.into()]),
    };
    *fake.models.lock().unwrap() = fake::ModelsAnswer::Listed(vec![
        choice("model-a", true, "model-x", "low"),
        choice("model-x", false, "model-x", "high"),
        choice("model-b", false, "model-b-1", "low"),
    ]);
}

/// A live session's turn reported `model` and `mode`; waits until it is idle.
async fn reported(client: &mut Client, id: &str, model: &str, mode: &str) {
    client
        .result(
            "session.send",
            json!({ "id": id, "text": format!("report {model} {mode}") }),
        )
        .await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while row(client, id).await["model"] != model || row(client, id).await["state"] != "idle" {
        assert!(
            tokio::time::Instant::now() < deadline,
            "never idle with {model}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

// verifies: PROTO-CORE-API-R104
#[tokio::test(flavor = "multi_thread")]
async fn a_fork_of_a_default_session_leaves_the_model_to_its_backend() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    default_resolving_to_a_listed_model(&fake);
    let mut client = core.client().await;
    // No request: the backend's default, which it reports as `model-x`.
    let id = started(&core, &mut client, json!({})).await;
    reported(&mut client, &id, "model-x", "ask").await;

    let fork = client.result("session.fork", json!({ "id": id })).await;

    assert_eq!(fork["model_request"], Value::Null);
    assert_eq!(fake.stats.started(2).await[1].model, None);
}

// verifies: PROTO-CORE-API-R104
#[tokio::test(flavor = "multi_thread")]
async fn a_fork_of_a_session_whose_model_changed_asks_for_the_model_reported() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    default_resolving_to_a_listed_model(&fake);
    let mut client = core.client().await;
    // Asked for the default by name, then the backend reported another
    // model, as one chosen in its own tools: the report as given.
    let id = started(&core, &mut client, json!({ "model": "model-a" })).await;
    reported(&mut client, &id, "model-b-1", "ask").await;

    let fork = client.result("session.fork", json!({ "id": id })).await;

    assert_eq!(fork["model_request"], json!("model-b-1"));
    assert_eq!(
        fake.stats.started(2).await[1].model.as_deref(),
        Some("model-b-1")
    );
}

/// The effort is checked against the session's model choice, the one the
/// session controls name: a session left at the default that reports
/// `model-x` is the default, which takes `low`, not the `model-x` choice.
// verifies: PROTO-CORE-API-R82
#[tokio::test(flavor = "multi_thread")]
async fn set_effort_checks_the_model_choice_not_a_choice_listed_under_the_report() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    default_resolving_to_a_listed_model(&fake);
    let mut client = core.client().await;
    let id = started(&core, &mut client, json!({})).await;
    reported(&mut client, &id, "model-x", "ask").await;
    let set = |effort: &str| json!({ "id": id, "effort": effort });

    refused(
        &mut client,
        "session.set_effort",
        set("high"),
        "invalid_params",
        None,
    )
    .await;
    client.result("session.set_effort", set("low")).await;
}

// verifies: PROTO-CORE-API-R104
#[tokio::test(flavor = "multi_thread")]
async fn a_fork_of_a_session_whose_alias_resolved_asks_for_the_alias() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    // `model-b` resolves to `model-b-1`, as `opus` to `claude-opus-5-5`.
    let id = started(&core, &mut client, json!({ "model": "model-b" })).await;
    client
        .result(
            "session.send",
            json!({ "id": id, "text": "report model-b-1 ask" }),
        )
        .await;
    wait_for_values(
        &mut client,
        &id,
        (json!("model-b-1"), Value::Null, json!("ask")),
    )
    .await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while row(&mut client, &id).await["state"] != "idle" {
        assert!(tokio::time::Instant::now() < deadline, "never idle");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let fork = client.result("session.fork", json!({ "id": id })).await;

    // The original's choice, not the id it resolved to.
    assert_eq!(fork["model_request"], json!("model-b"));
    let config = fake.stats.started(2).await.remove(1);
    assert_eq!(config.model.as_deref(), Some("model-b"));
}

// verifies: PROTO-CORE-API-R71
#[tokio::test(flavor = "multi_thread")]
async fn a_fork_starts_with_the_values_its_original_lists() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let before = OffsetDateTime::now_utc() - time::Duration::hours(1);
    let id = started(
        &core,
        &mut client,
        json!({ "model": "model-b", "effort": "low", "permission_mode": "auto" }),
    )
    .await;
    client
        .result(
            "session.send",
            json!({ "id": id, "text": "report model-a ask" }),
        )
        .await;
    wait_for_values(&mut client, &id, three("model-a", "low", "ask")).await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while row(&mut client, &id).await["state"] != "idle" {
        assert!(tokio::time::Instant::now() < deadline, "never idle");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let original = backend
        .records
        .lock()
        .unwrap()
        .keys()
        .next()
        .unwrap()
        .clone();

    let fork = client.result("session.fork", json!({ "id": id })).await;

    assert_eq!(
        (
            fork["model"].clone(),
            fork["effort"].clone(),
            fork["permission_mode"].clone()
        ),
        three("model-a", "low", "ask")
    );
    let config = fake.stats.started(2).await.remove(1);
    assert_eq!(
        (
            config.model.as_deref(),
            config.effort.as_deref(),
            config.permission_mode.as_str()
        ),
        (Some("model-a"), Some("low"), "ask")
    );

    // The fork's record holds the original's turns, from before the fork:
    // the values the fork was started with are newer, and a restarted Core
    // still knows when it gave them.
    let fork_id = fork["id"].as_str().unwrap().to_string();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    let fork_backend = loop {
        let found = (backend.records.lock().unwrap().keys())
            .find(|k| **k != original)
            .cloned();
        if let Some(found) = found {
            break found;
        }
        assert!(tokio::time::Instant::now() < deadline, "no fork record");
        tokio::time::sleep(Duration::from_millis(10)).await;
    };
    backend.record_of_says(&fork_backend, "model-b", "high", "auto", Some(before));
    drop(client);
    let (_core, mut client) = restart(core, &backend).await;
    assert_eq!(
        values(&mut client, &fork_id).await,
        three("model-a", "low", "ask")
    );
}

/// Stops `core` and takes away the times of its sessions' requests, as a
/// Core from before it kept them would have left the store.
async fn without_request_times(core: TestCore) -> tempfile::TempDir {
    let db = core.data_dir().join("ersa.db");
    let TestCore { dir, task, .. } = core;
    task.abort();
    let _ = task.await;
    let conn = rusqlite::Connection::open(&db).unwrap();
    conn.execute(
        "UPDATE sessions SET model_at = NULL, effort_at = NULL, permission_mode_at = NULL",
        [],
    )
    .unwrap();
    dir
}

// verifies: PROTO-CORE-API-R97
#[tokio::test(flavor = "multi_thread")]
async fn a_value_stored_without_its_time_yields_to_the_records_from_any_turn() {
    let backend = Backend::default();
    let (core, _) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let before = OffsetDateTime::now_utc() - time::Duration::hours(1);
    let id = started(
        &core,
        &mut client,
        json!({ "model": "model-b", "effort": "low", "permission_mode": "auto" }),
    )
    .await;
    drop(client);

    // The record holds none: the stored values stand.
    let dir = without_request_times(core).await;
    let (core, _) = start(&backend, dir).await;
    let mut client = core.client().await;
    assert_eq!(
        values(&mut client, &id).await,
        three("model-b", "low", "auto")
    );

    // The record holds values from a turn that began before the stored
    // request was made: with no time to compare, the record's stand.
    backend.record_says("model-a", "high", "ask", Some(before));
    drop(client);
    let (_core, mut client) = restart(core, &backend).await;
    assert_eq!(
        values(&mut client, &id).await,
        three("model-a", "high", "ask")
    );
}

// verifies: PROTO-CORE-API-R71
#[tokio::test(flavor = "multi_thread")]
async fn a_session_stored_with_no_permission_mode_lists_its_backend_s_default() {
    let backend = Backend::default();
    let (core, _) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(&core, &mut client, json!({ "permission_mode": "auto" })).await;
    drop(client);

    // As a Core from before it recorded the permission mode left the row:
    // such a session was started stating its backend's default.
    let db = core.data_dir().join("ersa.db");
    let TestCore { dir, task, .. } = core;
    task.abort();
    let _ = task.await;
    let conn = rusqlite::Connection::open(&db).unwrap();
    let unrecorded = "UPDATE sessions SET permission_mode = NULL, permission_mode_at = NULL";
    conn.execute(unrecorded, []).unwrap();
    drop(conn);

    let (core, _) = start(&backend, dir).await;
    let mut client = core.client().await;
    let (_, _, permission_mode) = values(&mut client, &id).await;
    assert_eq!(permission_mode, "ask");
    // The default is shown, never stored.
    drop(client);
    let db = core.data_dir().join("ersa.db");
    let TestCore { task, .. } = core;
    task.abort();
    let _ = task.await;
    let conn = rusqlite::Connection::open(&db).unwrap();
    let stored: Option<String> = conn
        .query_row("SELECT permission_mode FROM sessions", [], |row| row.get(0))
        .unwrap();
    assert_eq!(stored, None);
}

/// Stops the session, resumes it, and returns the values its backend was
/// started with again: `(model, effort, permission_mode)`.
async fn relaunched(
    client: &mut Client,
    fake: &FakeAdapter,
    id: &str,
) -> (Option<String>, Option<String>, String) {
    client.result("session.stop", json!({ "id": id })).await;
    let starts = fake.stats.configs.lock().unwrap().len();
    client.result("session.resume", json!({ "id": id })).await;
    let config = fake.stats.started(starts + 1).await.remove(starts);
    assert!(config.resume.is_some(), "{config:?}");
    (config.model, config.effort, config.permission_mode)
}

fn passed(model: &str, effort: &str, mode: &str) -> (Option<String>, Option<String>, String) {
    (Some(model.into()), Some(effort.into()), mode.into())
}

/// A resume, by `session.resume` or by a send, whose looks at the record do
/// not answer in the limit, or fail, starts the backend all the same: it
/// resumes the record, since Core could not see whether there is one, and
/// passes Core's own requests in place of the record's later values. Each
/// look has its own limit, so two that do not answer take two.
// verifies: PROTO-CORE-API-R184
#[tokio::test(flavor = "multi_thread")]
async fn a_relaunch_whose_looks_at_the_record_do_not_answer_or_fail_starts_all_the_same() {
    // Far shorter than Core's own 30 seconds, whose default `core_waits`
    // reads; the fake reads from memory in well under it.
    let limit = Duration::from_secs(1);
    for fails in [false, true] {
        for by_send in [false, true] {
            let backend = Backend::default();
            let fake = backend.adapter();
            let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&fake) as Arc<dyn Adapter>];
            let configure = |config: &mut ersa_core::CoreConfig| {
                support::detecting(config);
                config.record_read_limit = limit;
            };
            let core = start_with_adapters(tempdir(), configure, adapters).await;
            let mut client = core.client().await;
            let id = started(
                &core,
                &mut client,
                json!({ "model": "model-b", "effort": "low", "permission_mode": "auto" }),
            )
            .await;
            // Read, the record would pass its later turn's values.
            let first = OffsetDateTime::now_utc() + time::Duration::minutes(1);
            let later = first + time::Duration::minutes(1);
            backend.record_relaunch(
                turn("model-a", "low", "plan", Some(later)),
                turn("model-b-1", "low", "auto", Some(first)),
            );
            client.result("session.stop", json!({ "id": id })).await;
            let starts = fake.stats.configs.lock().unwrap().len();

            // Held, or failing at once.
            let held = if fails {
                fake.versions_fail.store(true, Ordering::SeqCst);
                fake.settings_fail.store(true, Ordering::SeqCst);
                None
            } else {
                Some((
                    fake.version_gate.lock().await,
                    fake.settings_gate.lock().await,
                ))
            };
            let began = std::time::Instant::now();
            if by_send {
                client
                    .result("session.send", json!({ "id": id, "text": "again" }))
                    .await;
            } else {
                client.result("session.resume", json!({ "id": id })).await;
            }
            let config = fake.stats.started(starts + 1).await.remove(starts);
            let took = began.elapsed();
            let case = format!("fails: {fails}, by send: {by_send}");
            if !fails {
                assert!(took >= limit * 2, "{case}: started after {took:?}");
            }
            assert!(took < limit * 20, "{case}: started after {took:?}");
            assert!(config.resume.is_some(), "{case}: {config:?}");
            assert_eq!(
                (config.model, config.effort, config.permission_mode),
                passed("model-b", "low", "auto"),
                "{case}"
            );
            drop(held);
        }
    }
}

/// No turn has begun since Core's requests: the relaunch passes them.
// verifies: PROTO-CORE-API-R71
#[tokio::test(flavor = "multi_thread")]
async fn a_relaunch_with_no_turn_after_the_request_passes_the_request() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let before = OffsetDateTime::now_utc() - time::Duration::hours(1);
    let id = started(
        &core,
        &mut client,
        json!({ "model": "model-b", "effort": "low", "permission_mode": "auto" }),
    )
    .await;
    backend.record_relaunch(
        turn("model-a", "high", "plan", Some(before)),
        RecordedSettings::default(),
    );
    assert_eq!(
        relaunched(&mut client, &fake, &id).await,
        passed("model-b", "low", "auto")
    );
}

/// The turns since Core's requests ran with what the first of them did, as
/// the backend names it: the relaunch passes the request, so an alias the
/// backend resolved stays an alias.
// verifies: PROTO-CORE-API-R71
#[tokio::test(flavor = "multi_thread")]
async fn a_relaunch_after_turns_that_kept_the_requested_values_passes_the_request() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(
        &core,
        &mut client,
        json!({ "model": "model-b", "effort": "low", "permission_mode": "auto" }),
    )
    .await;
    let first = OffsetDateTime::now_utc() + time::Duration::minutes(1);
    let later = first + time::Duration::minutes(1);
    backend.record_relaunch(
        turn("model-b-1", "low", "auto", Some(later)),
        turn("model-b-1", "low", "auto", Some(first)),
    );
    assert_eq!(
        relaunched(&mut client, &fake, &id).await,
        passed("model-b", "low", "auto")
    );
}

/// A later turn ran with values other than the first after Core's requests,
/// as when the user changed them in the backend's own tools: the relaunch
/// passes the record's latest for each value that changed, and the request
/// for one that did not.
// verifies: PROTO-CORE-API-R71
#[tokio::test(flavor = "multi_thread")]
async fn a_relaunch_after_a_later_turn_changed_a_value_passes_the_records_latest() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(
        &core,
        &mut client,
        json!({ "model": "model-b", "effort": "low", "permission_mode": "auto" }),
    )
    .await;
    let first = OffsetDateTime::now_utc() + time::Duration::minutes(1);
    let later = first + time::Duration::minutes(1);
    backend.record_relaunch(
        turn("model-a", "low", "plan", Some(later)),
        turn("model-b-1", "low", "auto", Some(first)),
    );
    assert_eq!(
        relaunched(&mut client, &fake, &id).await,
        passed("model-a", "low", "plan")
    );
}

/// A model and effort left to the backend: the relaunch passes nothing
/// while the record's latest is what the first turn after the call ran with,
/// so the default stays one, and the record's latest once a later turn ran
/// with another, as after `/model` in the backend's own tools.
// verifies: PROTO-CORE-API-R98
#[tokio::test(flavor = "multi_thread")]
async fn a_relaunch_keeps_a_default_until_the_record_shows_a_change() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(&core, &mut client, json!({ "permission_mode": "auto" })).await;
    let first = OffsetDateTime::now_utc() + time::Duration::minutes(1);
    let later = first + time::Duration::minutes(1);

    backend.record_relaunch(
        turn("model-a", "high", "auto", Some(later)),
        turn("model-a", "high", "auto", Some(first)),
    );
    assert_eq!(
        relaunched(&mut client, &fake, &id).await,
        (None, None, "auto".to_string())
    );

    backend.record_relaunch(
        turn("model-b-1", "low", "auto", Some(later)),
        turn("model-a", "high", "auto", Some(first)),
    );
    assert_eq!(
        relaunched(&mut client, &fake, &id).await,
        passed("model-b-1", "low", "auto")
    );
}

/// A fork that left its model and effort to the backend weighs them from
/// the fork's own call, as a new session does.
// verifies: PROTO-CORE-API-R98
#[tokio::test(flavor = "multi_thread")]
async fn a_fork_keeps_a_default_from_its_own_call() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(&core, &mut client, json!({ "permission_mode": "auto" })).await;
    // The backend idle, having named no model, so the session can be forked.
    client
        .result("session.send", json!({ "id": id, "text": "idle" }))
        .await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while row(&mut client, &id).await["state"] != "idle" {
        assert!(tokio::time::Instant::now() < deadline, "never idle");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let original = backend
        .records
        .lock()
        .unwrap()
        .keys()
        .next()
        .unwrap()
        .clone();
    let fork = client.result("session.fork", json!({ "id": id })).await;
    let fork_id = fork["id"].as_str().unwrap().to_string();
    assert_eq!(
        (fork["model"].clone(), fork["effort"].clone()),
        (Value::Null, Value::Null)
    );
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    let fork_backend = loop {
        let found = (backend.records.lock().unwrap().keys())
            .find(|k| **k != original)
            .cloned();
        if let Some(found) = found {
            break found;
        }
        assert!(tokio::time::Instant::now() < deadline, "no fork record");
        tokio::time::sleep(Duration::from_millis(10)).await;
    };

    // The fork's record holds the original's turn from before the fork: it
    // is not after the fork's call, so the fork lists no model or effort.
    let before = OffsetDateTime::now_utc() - time::Duration::hours(1);
    backend.record_of_says(&fork_backend, "model-a", "high", "auto", Some(before));
    assert_eq!(
        values(&mut client, &fork_id).await,
        (Value::Null, Value::Null, json!("auto"))
    );

    // A later turn of the fork changed them: its relaunch passes the change.
    let first = OffsetDateTime::now_utc() + time::Duration::minutes(1);
    let later = first + time::Duration::minutes(1);
    backend.settings.lock().unwrap().insert(
        fork_backend,
        RelaunchSettings {
            latest: turn("model-b-1", "low", "auto", Some(later)),
            first: turn("model-a", "high", "auto", Some(first)),
        },
    );
    assert_eq!(
        relaunched(&mut client, &fake, &fork_id).await,
        passed("model-b-1", "low", "auto")
    );
}

/// A value Core holds no time for, stored before it kept them: the relaunch
/// passes the record's latest from any turn, and the stored value only while
/// the record holds none.
// verifies: PROTO-CORE-API-R99
#[tokio::test(flavor = "multi_thread")]
async fn a_relaunch_passes_the_records_latest_for_a_value_without_a_time() {
    let backend = Backend::default();
    let (core, _) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(
        &core,
        &mut client,
        json!({ "model": "model-b", "effort": "low", "permission_mode": "auto" }),
    )
    .await;
    client.result("session.stop", json!({ "id": id })).await;
    drop(client);
    let dir = without_request_times(core).await;
    let (core, fake) = start(&backend, dir).await;
    let mut client = core.client().await;

    // The record holds none: the stored values.
    assert_eq!(
        relaunched(&mut client, &fake, &id).await,
        passed("model-b", "low", "auto")
    );

    // The record's latest, from a turn of unknown start.
    backend.record_relaunch(
        turn("model-a", "high", "plan", None),
        RecordedSettings::default(),
    );
    assert_eq!(
        relaunched(&mut client, &fake, &id).await,
        passed("model-a", "high", "plan")
    );
}

// ---------------------------------------------------------------------------
// Changing a live session's values (PROTO-CORE-API-R73, R74, R82)

/// A moment strictly between what happened before this call and what
/// happens after it, on the millisecond clock Core stamps its requests
/// with: the clock is watched until it has moved on, never slept on.
async fn moment_between() -> OffsetDateTime {
    let moved_on = |since: OffsetDateTime| async move {
        while OffsetDateTime::now_utc() - since < time::Duration::milliseconds(2) {
            tokio::task::yield_now().await;
        }
    };
    moved_on(OffsetDateTime::now_utc()).await;
    let moment = OffsetDateTime::now_utc();
    moved_on(moment).await;
    moment
}

/// What the backend took, in order.
fn changes(fake: &FakeAdapter) -> Vec<SessionControl> {
    fake.stats.changes.lock().unwrap().clone()
}

/// A change refused with `kind` (and `reason`, when given).
async fn refused(
    client: &mut Client,
    method: &str,
    params: Value,
    kind: &str,
    reason: Option<&str>,
) {
    let error = client.error(method, params).await;
    // Invalid params is JSON-RPC's own code, with no `data`.
    if kind == "invalid_params" {
        assert_eq!(error["code"], -32602, "{method}: {error:#}");
    } else {
        assert_eq!(error["data"]["kind"], kind, "{method}: {error:#}");
    }
    if let Some(reason) = reason {
        assert_eq!(error["data"]["reason"], reason, "{method}: {error:#}");
    }
}

/// `session.set_model` changes the model through the backend at once and
/// returns the session listed with the backend's report of it, the id the
/// choice resolves to. Core keeps the request with its time, so a relaunch
/// before any turn ran with it passes it; a turn that began before the
/// change does not count against it.
// verifies: PROTO-CORE-API-R73
#[tokio::test(flavor = "multi_thread")]
async fn set_model_changes_a_live_sessions_model_at_once_and_keeps_it() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(&core, &mut client, json!({ "model": "model-a" })).await;
    // After the session was created and before the change.
    let before = moment_between().await;

    let session = client
        .result("session.set_model", json!({ "id": id, "model": "model-b" }))
        .await;
    assert_eq!(session["id"], id.as_str());
    assert_eq!(session["model"], "model-b-1");
    assert_eq!(changes(&fake), [SessionControl::Model("model-b".into())]);

    // A turn that began before the change ran with the old model.
    backend.record_relaunch(
        turn("model-a", "low", "ask", Some(before)),
        RecordedSettings::default(),
    );
    let (model, ..) = relaunched(&mut client, &fake, &id).await;
    assert_eq!(model.as_deref(), Some("model-b"));
}

/// Only a model `backend.list` lists, and only for a live session.
// verifies: PROTO-CORE-API-R73
#[tokio::test(flavor = "multi_thread")]
async fn set_model_refuses_an_unlisted_model_and_a_session_that_is_not_live() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(&core, &mut client, json!({ "model": "model-a" })).await;
    let set = |model: &str| json!({ "id": id, "model": model });

    refused(
        &mut client,
        "session.set_model",
        set("model-z"),
        "invalid_params",
        None,
    )
    .await;
    client.result("session.stop", json!({ "id": id })).await;
    refused(
        &mut client,
        "session.set_model",
        set("model-b"),
        "invalid_state",
        Some("session_not_running"),
    )
    .await;
    assert!(changes(&fake).is_empty());
}

/// `session.set_permission_mode` changes the mode through the backend at
/// once, returns the session listed with it, and keeps it with its time,
/// so a relaunch passes it.
// verifies: PROTO-CORE-API-R74
#[tokio::test(flavor = "multi_thread")]
async fn set_permission_mode_changes_a_live_sessions_mode_at_once_and_keeps_it() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(&core, &mut client, json!({ "permission_mode": "auto" })).await;
    // After the session was created and before the change.
    let before = moment_between().await;

    let session = client
        .result(
            "session.set_permission_mode",
            json!({ "id": id, "permission_mode": "ask" }),
        )
        .await;
    assert_eq!(session["permission_mode"], "ask");
    assert_eq!(
        changes(&fake),
        [SessionControl::PermissionMode("ask".into())]
    );

    backend.record_relaunch(
        turn("model-a", "low", "auto", Some(before)),
        RecordedSettings::default(),
    );
    let (.., mode) = relaunched(&mut client, &fake, &id).await;
    assert_eq!(mode, "ask");
}

/// Only a mode `backend.list` lists, and only for a live session.
// verifies: PROTO-CORE-API-R74
#[tokio::test(flavor = "multi_thread")]
async fn set_permission_mode_refuses_an_unlisted_mode_and_a_session_that_is_not_live() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(&core, &mut client, json!({})).await;
    let set = |mode: &str| json!({ "id": id, "permission_mode": mode });

    refused(
        &mut client,
        "session.set_permission_mode",
        set("bypassPermissions"),
        "invalid_params",
        None,
    )
    .await;
    client.result("session.stop", json!({ "id": id })).await;
    refused(
        &mut client,
        "session.set_permission_mode",
        set("auto"),
        "invalid_state",
        Some("session_not_running"),
    )
    .await;
    assert!(changes(&fake).is_empty());
}

/// `session.set_effort` changes the effort through the backend at once and
/// returns the session listed with it; a turn that began before the change
/// does not count against it, one that began after it does.
// verifies: PROTO-CORE-API-R82
#[tokio::test(flavor = "multi_thread")]
async fn set_effort_changes_a_live_sessions_effort_at_once_and_keeps_it() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(&core, &mut client, json!({ "model": "model-b" })).await;
    // After the session was created and before the change.
    let before = moment_between().await;

    let session = client
        .result("session.set_effort", json!({ "id": id, "effort": "low" }))
        .await;
    assert_eq!(session["effort"], "low");
    assert_eq!(changes(&fake), [SessionControl::Effort("low".into())]);

    // A turn that began after the session was created and before the
    // change ran with another effort; the record is read when the session
    // stops.
    backend.record_says("model-b-1", "high", "ask", Some(before));
    client.result("session.stop", json!({ "id": id })).await;
    // The model's request is older than that turn, so the record's model
    // stands; the effort's is newer, so the change does.
    wait_for_values(&mut client, &id, three("model-b-1", "low", "ask")).await;
}

/// The effort is checked against the session's model as `session.list`
/// reports it: the backend's default `model-a`, for a model left to it,
/// takes none; `model-b`, which the session reports as `model-b-1`, takes
/// only `low`. A session that is not live is refused.
// verifies: PROTO-CORE-API-R82
#[tokio::test(flavor = "multi_thread")]
async fn set_effort_is_checked_against_the_sessions_model() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(&core, &mut client, json!({})).await;
    let set = |effort: &str| json!({ "id": id, "effort": effort });

    refused(
        &mut client,
        "session.set_effort",
        set("low"),
        "invalid_params",
        None,
    )
    .await;

    client
        .result("session.set_model", json!({ "id": id, "model": "model-b" }))
        .await;
    refused(
        &mut client,
        "session.set_effort",
        set("high"),
        "invalid_params",
        None,
    )
    .await;
    client.result("session.set_effort", set("low")).await;

    assert_eq!(
        changes(&fake),
        [
            SessionControl::Model("model-b".into()),
            SessionControl::Effort("low".into()),
        ]
    );

    client.result("session.stop", json!({ "id": id })).await;
    refused(
        &mut client,
        "session.set_effort",
        set("low"),
        "invalid_state",
        Some("session_not_running"),
    )
    .await;
}

/// A session whose model matches none `backend.list` lists, by `id` or by
/// `resolved` (one chosen in the backend's own tools, say), takes any
/// effort the backend offers, and no other.
// verifies: PROTO-CORE-API-R101
#[tokio::test(flavor = "multi_thread")]
async fn a_model_the_backend_does_not_list_takes_any_effort_it_offers() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(&core, &mut client, json!({})).await;
    let set = |effort: &str| json!({ "id": id, "effort": effort });

    client
        .result(
            "session.send",
            json!({ "id": id, "text": "report model-z ask" }),
        )
        .await;
    wait_for_values(
        &mut client,
        &id,
        (json!("model-z"), Value::Null, json!("ask")),
    )
    .await;
    refused(
        &mut client,
        "session.set_effort",
        set("max"),
        "invalid_params",
        None,
    )
    .await;
    for effort in ["low", "high"] {
        let session = client.result("session.set_effort", set(effort)).await;
        assert_eq!(session["effort"], effort);
    }
    assert_eq!(
        changes(&fake),
        [
            SessionControl::Effort("low".into()),
            SessionControl::Effort("high".into()),
        ]
    );
}

/// A change the backend refuses is an error, and Core keeps nothing of it:
/// the session lists what it did, and a relaunch passes the old value.
// verifies: PROTO-CORE-API-R73
#[tokio::test(flavor = "multi_thread")]
async fn a_change_the_backend_refuses_is_not_kept() {
    let backend = Backend::default();
    let (core, fake) = start(&backend, tempdir()).await;
    let mut client = core.client().await;
    let id = started(
        &core,
        &mut client,
        json!({ "model": "model-b", "effort": "low", "permission_mode": "auto" }),
    )
    .await;
    fake.stats.refuse_changes.store(true, Ordering::SeqCst);

    refused(
        &mut client,
        "session.set_model",
        json!({ "id": id, "model": "model-a" }),
        "invalid_state",
        None,
    )
    .await;
    assert_eq!(
        values(&mut client, &id).await,
        three("model-b", "low", "auto")
    );
    assert_eq!(
        relaunched(&mut client, &fake, &id).await,
        passed("model-b", "low", "auto")
    );
}
