//! Resuming a stopped session (FLOW-RESUME-SESSION), through the Core API
//! with the fake adapter (`support/fake.rs`), whose session records outlive
//! a Core as Claude Code's do: `session.resume`, a send to a session that is
//! not running, a session whose folder is gone, and a session a Core that
//! died left running.

mod support;

use std::sync::Arc;
use std::sync::atomic::Ordering;

use ersa_adapter::OpenElsewhere;
use ersa_core::Adapter;
use serde_json::{Value, json};
use support::fake::{self, FakeAdapter, Records, Stats};
use support::{
    Client, LetGo, TestCore, kind, reached, start_with_adapters, tempdir, until_behind_the_run,
    wait_for_state, workspace,
};

async fn start_fake(adapter: FakeAdapter) -> (TestCore, Arc<Stats>) {
    let stats = Arc::clone(&adapter.stats);
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::new(adapter)];
    (
        start_with_adapters(tempdir(), |_| {}, adapters).await,
        stats,
    )
}

/// A session of the fake backend in a new workspace, which has had one
/// turn ("hello") and has been stopped; returns its id.
async fn stopped_session(core: &TestCore, client: &mut Client) -> String {
    let workspace_id = workspace(client, core.dir.path()).await;
    let session = client
        .result(
            "session.create",
            json!({ "workspace_id": workspace_id, "backend": fake::BACKEND }),
        )
        .await;
    let id = session["id"].as_str().unwrap().to_string();
    client
        .result("session.send", json!({ "id": id, "text": "hello" }))
        .await;
    client.result("session.stop", json!({ "id": id })).await;
    id
}

async fn session_row(client: &mut Client, id: &str) -> Value {
    let sessions = client.result("session.list", json!({})).await;
    sessions
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .cloned()
        .unwrap_or_else(|| panic!("session {id} listed"))
}

/// The one record the fake backend keeps: its id for the session.
fn only_record(records: &Records) -> String {
    let records = records.lock().unwrap();
    assert_eq!(records.len(), 1, "{:?}", records.keys());
    records.keys().next().unwrap().clone()
}

/// The text of each message event, with where it came from.
fn messages(events: &[Value]) -> Vec<(String, String)> {
    events
        .iter()
        .filter(|e| {
            matches!(
                e["event"]["type"].as_str(),
                Some("user.message" | "assistant.text")
            )
        })
        .map(|e| {
            (
                e["source"]["input"].as_str().unwrap().to_string(),
                e["event"]["text"].as_str().unwrap().to_string(),
            )
        })
        .collect()
}

// verifies: FLOW-RESUME-SESSION-R01
// verifies: PROTO-AGENT-EVENTS-R24
#[tokio::test(flavor = "multi_thread")]
async fn a_resumed_session_continues_its_record_in_its_own_folder() {
    let records = Records::default();
    let (core, stats) = start_fake(FakeAdapter::with_records(Arc::clone(&records))).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;
    let backend_id = only_record(&records);
    // Open, as a user reading the stopped session is.
    let subscribed = client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    let before = client.events_until("session.ended").await;

    let resumed = client.result("session.resume", json!({ "id": id })).await;
    assert_eq!(resumed["id"], id.as_str());
    assert_eq!(resumed["state"], "starting");
    let configs = stats.started(2).await;
    // Its backend id, in its folder: the backend continues that record.
    assert_eq!(configs[1].resume.as_deref(), Some(backend_id.as_str()));
    assert_eq!(configs[1].backend_session_id, None);
    assert_eq!(configs[1].cwd, configs[0].cwd);
    assert_eq!(configs[1].permission_mode, configs[0].permission_mode);

    // Resuming a running session leaves it as it is.
    client.result("session.resume", json!({ "id": id })).await;

    // The view the user reads goes on: the record, then the new run.
    client
        .result("session.send", json!({ "id": id, "text": "again" }))
        .await;
    let after = client.events_until("assistant.text").await;
    let all: Vec<Value> = before.iter().chain(&after).cloned().collect();
    let seqs: Vec<u64> = all.iter().map(|e| e["seq"].as_u64().unwrap()).collect();
    assert_eq!(seqs, (0..all.len() as u64).collect::<Vec<_>>());
    assert_eq!(
        messages(&all),
        [
            ("record".into(), "hello".into()),
            ("record".into(), "echo: hello".into()),
            ("live".into(), "again".into()),
            ("live".into(), "echo: again".into()),
        ]
    );
    let view = client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await["view"]
        .clone();
    assert_eq!(view, subscribed["view"], "the same view");
    // Started once, by the first resume: by now any second start would
    // have reached the backend.
    assert_eq!(stats.starts.load(Ordering::SeqCst), 2, "started once");
    // One record holds both turns.
    assert_eq!(only_record(&records), backend_id);
    assert_eq!(records.lock().unwrap()[&backend_id].len(), 4);
}

/// A session whose backend has no record of it yet (stopped before its
/// first message) starts again as a new one, under the id Core stored.
// verifies: FLOW-RESUME-SESSION-R01
#[tokio::test(flavor = "multi_thread")]
async fn a_session_with_no_record_yet_starts_again_as_new_under_its_id() {
    let records = Records::default();
    let (core, stats) = start_fake(FakeAdapter::with_records(Arc::clone(&records))).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;
    let backend_id = only_record(&records);
    // As Claude Code before a session's first message: no record.
    records.lock().unwrap().clear();

    client.result("session.resume", json!({ "id": id })).await;
    let configs = stats.started(2).await;
    assert_eq!(configs[1].resume, None);
    assert_eq!(
        configs[1].backend_session_id.as_deref(),
        Some(backend_id.as_str())
    );
    assert_eq!(configs[1].fork_of, None);
}

// verifies: FLOW-RESUME-SESSION-R02
#[tokio::test(flavor = "multi_thread")]
async fn a_send_to_a_stopped_session_resumes_it_reporting_starting() {
    let records = Records::default();
    // Long enough for a progress report, which goes out at most once a
    // second, to land while the backend starts.
    let mut adapter = FakeAdapter::slow_start(std::time::Duration::from_millis(2500));
    adapter.records = Arc::clone(&records);
    let (core, stats) = start_fake(adapter).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;
    let backend_id = only_record(&records);
    client.clear_notifications();

    let request = client
        .request("session.send", json!({ "id": id, "text": "again" }))
        .await;
    let starting = client
        .notification_where(|n| {
            n["method"] == "session.send_progress" && n["params"]["phase"] == "starting"
        })
        .await;
    assert_eq!(starting["params"]["session_id"], id.as_str());
    assert_eq!(starting["params"]["phase"], "starting");
    let sent = client.response(request).await;
    assert!(sent["result"].is_object(), "{sent:#}");

    assert_eq!(stats.starts.load(Ordering::SeqCst), 2);
    let configs = stats.configs.lock().unwrap().clone();
    assert_eq!(configs[1].resume.as_deref(), Some(backend_id.as_str()));
    let texts: Vec<String> = stats
        .messages
        .lock()
        .unwrap()
        .iter()
        .map(|m| m.text.clone())
        .collect();
    assert_eq!(texts, ["hello", "again"]);
    assert_eq!(records.lock().unwrap()[&backend_id].len(), 4);
}

// verifies: FLOW-RESUME-SESSION-R23
// verifies: PROTO-CORE-API-R43
#[tokio::test(flavor = "multi_thread")]
async fn a_session_whose_folder_is_gone_is_neither_resumed_nor_sent_to() {
    let (core, stats) = start_fake(FakeAdapter::new(1)).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;
    client
        .result("session.arrange", json!({ "id": id, "pinned": true }))
        .await;
    let folder = stats.configs.lock().unwrap()[0].cwd.clone();
    std::fs::remove_dir_all(&folder).unwrap();
    let before = session_row(&mut client, &id).await;

    for (method, params) in [
        ("session.resume", json!({ "id": id })),
        ("session.send", json!({ "id": id, "text": "again" })),
    ] {
        let error = client.error(method, params).await;
        assert_eq!(kind(&error), "invalid_state", "{method}");
        assert_eq!(error["data"]["reason"], "folder_gone", "{method}");
        assert_eq!(
            stats.starts.load(Ordering::SeqCst),
            1,
            "{method} started nothing"
        );
        let row = session_row(&mut client, &id).await;
        assert_eq!(row["state"], "ended");
        assert_eq!(row["pinned"], true);
        assert_eq!(row["workspace_id"], before["workspace_id"]);
        assert_eq!(row["section_id"], before["section_id"]);
    }
    assert_eq!(
        stats.messages.lock().unwrap().len(),
        1,
        "only the first message"
    );

    // An archived one stays archived (PROTO-CORE-API-R43).
    client
        .result(
            "session.set_archived",
            json!({ "id": id, "archived": true }),
        )
        .await;
    let error = client.error("session.resume", json!({ "id": id })).await;
    assert_eq!(error["data"]["reason"], "folder_gone");
    assert_eq!(session_row(&mut client, &id).await["archived"], true);
}

/// An accepted resume of an archived session unarchives it before its
/// backend starts.
// verifies: PROTO-CORE-API-R43
#[tokio::test(flavor = "multi_thread")]
async fn resuming_an_archived_session_unarchives_it() {
    let (core, stats) = start_fake(FakeAdapter::new(1)).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;
    client
        .result(
            "session.set_archived",
            json!({ "id": id, "archived": true }),
        )
        .await;
    let resumed = client.result("session.resume", json!({ "id": id })).await;
    assert_eq!(resumed["archived"], false);
    assert_eq!(resumed["state"], "starting");
    stats.started(2).await;
}

// verifies: FLOW-RESUME-SESSION-R08
#[tokio::test(flavor = "multi_thread")]
async fn a_session_live_when_core_died_ends_its_transcript_and_resumes() {
    let records = Records::default();
    let (core, _) = start_fake(FakeAdapter::with_records(Arc::clone(&records))).await;
    let mut client = core.client().await;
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
    client
        .result("session.send", json!({ "id": id, "text": "hello" }))
        .await;
    let backend_id = only_record(&records);
    drop(client);
    // No shutdown: the server stops with the session still live.
    let TestCore { dir, task, .. } = core;
    task.abort();
    let _ = task.await;

    let adapter = FakeAdapter::with_records(Arc::clone(&records));
    let stats = Arc::clone(&adapter.stats);
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::new(adapter)];
    let core = start_with_adapters(dir, |_| {}, adapters).await;
    let mut client = core.client().await;
    assert_eq!(session_row(&mut client, &id).await["state"], "ended");
    client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    let events = client.events_until("session.ended").await;
    assert_eq!(events.last().unwrap()["event"]["reason"], "error");

    // Stopped, and resumable: a message continues the same record.
    client
        .result("session.send", json!({ "id": id, "text": "again" }))
        .await;
    let configs = stats.started(1).await;
    assert_eq!(configs[0].resume.as_deref(), Some(backend_id.as_str()));
    let after = client.events_until("assistant.text").await;
    assert_eq!(
        messages(&after),
        [
            ("live".into(), "again".into()),
            ("live".into(), "echo: again".into()),
        ]
    );
}

/// A fork of a stopped session, stopped in turn before its first message,
/// so that, as with Claude Code, which writes a fork's record with that
/// message, it has no record of its own. Returns the original's id, the
/// fork's, and the backend's ids for each.
async fn recordless_fork(
    client: &mut Client,
    core: &TestCore,
    records: &Records,
    stats: &Stats,
) -> (String, String, String, String) {
    let original = stopped_session(core, client).await;
    let original_backend_id = only_record(records);
    let fork = client
        .result("session.fork", json!({ "id": original }))
        .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let starts = stats.starts.load(Ordering::SeqCst);
    stats.started(starts).await;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
    while records.lock().unwrap().len() < 2 {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the fork never started"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let fork_backend_id = records
        .lock()
        .unwrap()
        .keys()
        .find(|k| **k != original_backend_id)
        .unwrap()
        .clone();
    records.lock().unwrap().remove(&fork_backend_id);
    client.result("session.stop", json!({ "id": fork })).await;
    (original, fork, original_backend_id, fork_backend_id)
}

/// A resume of a fork with no record of its own forks its original again;
/// when its reads of the original have not ended in the limit, it answers
/// `invalid_state` and makes nothing, by `session.resume` and by a send.
// verifies: PROTO-CORE-API-R184
#[tokio::test(flavor = "multi_thread")]
async fn a_resume_that_forks_again_and_whose_reads_run_out_makes_nothing() {
    // Far shorter than Core's own 30 seconds, whose default `core_waits`
    // reads; the fake reads from memory in well under it.
    let limit = std::time::Duration::from_secs(1);
    // Each by a Core of its own, so no read left running from one holds
    // back the other.
    for by_send in [false, true] {
        let records = Records::default();
        let fake = FakeAdapter::with_records(Arc::clone(&records));
        let stats = Arc::clone(&fake.stats);
        let read_gate = Arc::clone(&fake.read_gate);
        let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::new(fake)];
        let configure = |config: &mut ersa_core::CoreConfig| config.record_read_limit = limit;
        let core = start_with_adapters(tempdir(), configure, adapters).await;
        let mut client = core.client().await;
        let (_, fork, _, _) = recordless_fork(&mut client, &core, &records, &stats).await;
        let ids = |list: Value| -> Vec<Value> {
            list.as_array()
                .unwrap()
                .iter()
                .map(|s| s["id"].clone())
                .collect()
        };
        let before = ids(client.result("session.list", json!({})).await);
        let starts = stats.starts.load(Ordering::SeqCst);
        let held = read_gate.lock().await;

        let (method, params) = if by_send {
            ("session.send", json!({ "id": fork, "text": "again" }))
        } else {
            ("session.resume", json!({ "id": fork }))
        };
        let began = std::time::Instant::now();
        let error = client.error(method, params).await;
        let took = began.elapsed();
        assert_eq!(kind(&error), "invalid_state", "{method}: {error:#}");
        assert!(took >= limit, "{method}: answered after {took:?}");
        assert!(took < limit * 10, "{method}: answered after {took:?}");
        assert_eq!(stats.starts.load(Ordering::SeqCst), starts, "{method}");
        let after = ids(client.result("session.list", json!({})).await);
        assert_eq!(after, before, "{method}");
        drop(held);
    }
}

/// A fork stopped before its first message has no record of its own: it
/// starts again as a fork of its original, under its own id.
// verifies: FLOW-RESUME-SESSION-R01
#[tokio::test(flavor = "multi_thread")]
async fn a_fork_with_no_record_yet_is_forked_from_its_original_again() {
    let records = Records::default();
    let (core, stats) = start_fake(FakeAdapter::with_records(Arc::clone(&records))).await;
    let mut client = core.client().await;
    let (_, fork, original_backend_id, fork_backend_id) =
        recordless_fork(&mut client, &core, &records, &stats).await;

    client.result("session.resume", json!({ "id": fork })).await;
    let configs = stats.started(3).await;
    let again = &configs[2];
    assert_eq!(
        again.fork_of.as_ref().map(|f| f.original.as_str()),
        Some(original_backend_id.as_str())
    );
    assert_eq!(
        again.backend_session_id.as_deref(),
        Some(fork_backend_id.as_str())
    );
    assert_eq!(again.resume, None);
}

/// Resuming a fork with no record of its own copies its original again, so
/// it is refused whenever forking the original would be, with the same
/// answer, by `session.resume` and by a send alike: here while a turn runs
/// in the original, which the copy would take part way (fixture
/// 2.1.316/18), and while another process has the original open.
// verifies: FLOW-RESUME-SESSION-R10
#[tokio::test(flavor = "multi_thread")]
async fn a_recordless_fork_is_resumed_only_when_its_original_can_be_forked() {
    let records = Records::default();
    let fake = FakeAdapter::with_records(Arc::clone(&records));
    let open_elsewhere = Arc::clone(&fake.open_elsewhere);
    let (core, stats) = start_fake(fake).await;
    let mut client = core.client().await;
    let (original, fork, _, _) = recordless_fork(&mut client, &core, &records, &stats).await;

    // Another process has the original open.
    *open_elsewhere.lock().unwrap() = OpenElsewhere::Yes { pids: vec![4242] };
    let starts = stats.starts.load(Ordering::SeqCst);
    let forking = client
        .error("session.fork", json!({ "id": original }))
        .await;
    assert_eq!(forking["data"]["reason"], "open_elsewhere", "{forking:#}");
    let resuming = client.error("session.resume", json!({ "id": fork })).await;
    assert_eq!(resuming, forking);
    let sending = client
        .error("session.send", json!({ "id": fork, "text": "go on" }))
        .await;
    assert_eq!(sending, forking);
    *open_elsewhere.lock().unwrap() = OpenElsewhere::No;

    // A turn runs in the original.
    client
        .result("session.send", json!({ "id": original, "text": "work" }))
        .await;
    wait_for_state(&mut client, &original, "running").await;
    let starts_now = stats.starts.load(Ordering::SeqCst);
    assert_eq!(starts_now, starts + 1, "only the original resumed");
    let forking = client
        .error("session.fork", json!({ "id": original }))
        .await;
    assert_eq!(kind(&forking), "invalid_state");
    assert_eq!(forking["data"]["reason"], "session_busy", "{forking:#}");
    let resuming = client.error("session.resume", json!({ "id": fork })).await;
    assert_eq!(resuming, forking);
    let sending = client
        .error("session.send", json!({ "id": fork, "text": "go on" }))
        .await;
    assert_eq!(sending, forking);

    // Neither started the fork's backend again.
    assert_eq!(stats.starts.load(Ordering::SeqCst), starts_now);
    assert_eq!(session_row(&mut client, &fork).await["state"], "ended");
}

/// Deletes session `id`, so Core no longer lists it.
async fn delete(client: &mut Client, id: &str) {
    let workspace_id = session_row(client, id).await["workspace_id"].clone();
    let token = client
        .result("workspace.changes", json!({ "id": workspace_id }))
        .await["token"]
        .clone();
    client
        .result("session.delete", json!({ "id": id, "token": token }))
        .await;
}

/// A recordless fork whose original Core no longer lists has no original
/// to check `session.fork`'s conditions on: its backend is asked to fork
/// the original's record all the same, even while, for instance, the
/// registry says another process has that record open, which would refuse
/// a fork of a listed original. Here the record is still there, as when
/// Core forgot the original without deleting it, so the fork resumes.
// verifies: FLOW-RESUME-SESSION-R11
#[tokio::test(flavor = "multi_thread")]
async fn a_recordless_fork_whose_original_is_gone_is_forked_without_its_conditions() {
    let records = Records::default();
    let fake = FakeAdapter::with_records(Arc::clone(&records));
    let open_elsewhere = Arc::clone(&fake.open_elsewhere);
    let (core, stats) = start_fake(fake).await;
    let mut client = core.client().await;
    let (original, fork, original_backend_id, _) =
        recordless_fork(&mut client, &core, &records, &stats).await;
    let record = records.lock().unwrap()[&original_backend_id].clone();
    delete(&mut client, &original).await;
    // Forgotten, not deleted: the backend still has the record.
    records
        .lock()
        .unwrap()
        .insert(original_backend_id.clone(), record);

    *open_elsewhere.lock().unwrap() = OpenElsewhere::Yes { pids: vec![4242] };
    client
        .result("session.send", json!({ "id": fork, "text": "go on" }))
        .await;
    let configs = stats.started(3).await;
    assert_eq!(
        configs[2].fork_of.as_ref().map(|f| f.original.as_str()),
        Some(original_backend_id.as_str())
    );
    let texts: Vec<String> = stats
        .messages
        .lock()
        .unwrap()
        .iter()
        .map(|m| m.text.clone())
        .collect();
    assert_eq!(texts.last().map(String::as_str), Some("go on"));
}

/// A recordless fork whose original was deleted, record and all, is still
/// started from that record; the backend can't fork it, and the answer is
/// the one any backend that could not be started gives: its own words,
/// with no `reason`, and the session in `error`.
// verifies: FLOW-RESUME-SESSION-R11
#[tokio::test(flavor = "multi_thread")]
async fn a_recordless_fork_whose_original_was_deleted_fails_as_a_start_does() {
    let records = Records::default();
    let (core, stats) = start_fake(FakeAdapter::with_records(Arc::clone(&records))).await;
    let mut client = core.client().await;
    let (original, fork, original_backend_id, _) =
        recordless_fork(&mut client, &core, &records, &stats).await;
    delete(&mut client, &original).await;
    assert!(!records.lock().unwrap().contains_key(&original_backend_id));

    let error = client
        .error("session.send", json!({ "id": fork, "text": "go on" }))
        .await;
    let configs = stats.started(3).await;
    assert_eq!(
        configs[2].fork_of.as_ref().map(|f| f.original.as_str()),
        Some(original_backend_id.as_str())
    );
    assert_eq!(kind(&error), "invalid_state", "{error:#}");
    assert!(error["data"].get("reason").is_none(), "{error:#}");
    let message = error["message"].as_str().unwrap();
    assert!(
        message.contains("the backend could not be started")
            && message.contains("the fake has no record"),
        "the backend's reason, got {message:?}"
    );
    assert_eq!(session_row(&mut client, &fork).await["state"], "error");
}

/// While a recordless fork's backend starts, copying its original again, a
/// message to the original is held off, as it is while `session.fork`'s
/// fork starts, so no turn begins that the copy would take part way.
// verifies: FLOW-RESUME-SESSION-R10
#[tokio::test(flavor = "multi_thread")]
async fn sends_to_the_original_wait_until_a_resumed_recordless_fork_is_ready() {
    let records = Records::default();
    let fake = FakeAdapter::quiet_restart(Arc::clone(&records));
    let start_gate = Arc::clone(&fake.start_gate);
    let (core, stats) = start_fake(fake).await;
    let mut client = core.client().await;
    let (original, fork, _, _) = recordless_fork(&mut client, &core, &records, &stats).await;
    // The original running, so a send to it that were let through would
    // reach its backend at once.
    client
        .result("session.send", json!({ "id": original, "text": "again" }))
        .await;
    assert_eq!(stats.messages.lock().unwrap().len(), 2);

    let held = start_gate.lock().await;
    client.result("session.resume", json!({ "id": fork })).await;
    let configs = stats.started(4).await;
    assert!(configs[3].fork_of.is_some(), "forked again");
    let error = client
        .error(
            "session.send",
            json!({ "id": original, "text": "meanwhile" }),
        )
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error:#}");
    assert_eq!(stats.messages.lock().unwrap().len(), 2, "nothing more");

    drop(held);
    wait_for_state(&mut client, &fork, "idle").await;
    client
        .result("session.send", json!({ "id": original, "text": "now" }))
        .await;
}

/// Stopping a message that waits for a stopped session's backend to start
/// stops the message, not the session: the backend, started once, goes on
/// to be ready and idle.
// verifies: PROTO-CORE-API-R86
#[tokio::test(flavor = "multi_thread")]
async fn interrupting_a_send_that_waits_for_a_resume_leaves_the_session_idle() {
    let fake = FakeAdapter::quiet_restart(Records::default());
    let start_gate = Arc::clone(&fake.start_gate);
    let (core, stats) = start_fake(fake).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;
    let stops = stats.stops.load(Ordering::SeqCst);
    client.clear_notifications();

    let held = start_gate.lock().await;
    let send = client
        .request("session.send", json!({ "id": id, "text": "again" }))
        .await;
    client
        .notification_where(|n| {
            n["method"] == "session.send_progress" && n["params"]["phase"] == "starting"
        })
        .await;
    client
        .result("session.interrupt", json!({ "id": id }))
        .await;
    let response = client.response(send).await;
    assert_eq!(kind(&response["error"]), "invalid_state", "{response:#}");
    assert_eq!(response["error"]["data"]["reason"], "send_stopped");

    drop(held);
    wait_for_state(&mut client, &id, "idle").await;
    assert_eq!(stats.starts.load(Ordering::SeqCst), 2, "started once more");
    assert_eq!(stats.stops.load(Ordering::SeqCst), stops, "never stopped");
    let texts: Vec<String> = stats
        .messages
        .lock()
        .unwrap()
        .iter()
        .map(|m| m.text.clone())
        .collect();
    assert_eq!(texts, ["hello"], "the stopped message never sent");
    // Resumed: the next message goes to the backend running now.
    client
        .result("session.send", json!({ "id": id, "text": "after" }))
        .await;
    assert_eq!(stats.starts.load(Ordering::SeqCst), 2);
}

/// Why a start failed is the answer for that start only. Once a later
/// start succeeds it is forgotten: a message that then waits for a start
/// the user stops is told the session is not running, not the old reason.
#[tokio::test(flavor = "multi_thread")]
async fn a_start_that_succeeds_forgets_why_an_earlier_one_failed() {
    let fake = FakeAdapter::quiet_restart(Records::default());
    let (fail_start, start_gate) = (Arc::clone(&fake.fail_start), Arc::clone(&fake.start_gate));
    let (core, stats) = start_fake(fake).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;

    // The backend does not start: the message is answered with its words.
    fail_start.store(true, Ordering::SeqCst);
    let error = client
        .error("session.send", json!({ "id": id, "text": "again" }))
        .await;
    let message = error["message"].as_str().unwrap();
    assert!(message.contains("the fake refused to start"), "{error:#}");

    // It starts, and is stopped.
    fail_start.store(false, Ordering::SeqCst);
    client
        .result("session.send", json!({ "id": id, "text": "once more" }))
        .await;
    client.result("session.stop", json!({ "id": id })).await;
    assert_eq!(stats.starts.load(Ordering::SeqCst), 3);
    client.clear_notifications();

    // A message waits for the next start, which the user stops before the
    // backend is ready. That start did not fail.
    let held = start_gate.lock().await;
    let send = client
        .request("session.send", json!({ "id": id, "text": "last" }))
        .await;
    client
        .notification_where(|n| {
            n["method"] == "session.send_progress" && n["params"]["phase"] == "starting"
        })
        .await;
    let stop = client.request("session.stop", json!({ "id": id })).await;
    let response = client.response(send).await;
    drop(held);
    client.response(stop).await;
    let error = &response["error"];
    assert_eq!(kind(error), "invalid_state", "{response:#}");
    assert_eq!(
        error["data"]["reason"], "session_not_running",
        "{response:#}"
    );
    let message = error["message"].as_str().unwrap();
    assert!(!message.contains("refused to start"), "{response:#}");
}

/// A send that starts a stopped session reports `starting` only once the
/// start has the session's turn, so a stop sent after that report always ends
/// the start: the message is refused and the session is left stopped. While
/// another request has the turn, here a window opening the session whose
/// record is slow to read, the send reports `checking`.
// verifies: PROTO-CORE-API-R202
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_after_starting_is_reported_ends_the_start() {
    let fake = FakeAdapter::quiet_restart(Records::default());
    let (read_gate, start_gate) = (Arc::clone(&fake.read_gate), Arc::clone(&fake.start_gate));
    let (core, stats) = start_fake(fake).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;
    client.clear_notifications();

    let reading = read_gate.lock().await;
    let starting = start_gate.lock().await;
    let mut window = core.client().await;
    let opening = window
        .request("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    until("the window's record is being read", || {
        stats.at_gate.load(Ordering::SeqCst) > 0
    })
    .await;
    let send = client
        .request("session.send", json!({ "id": id, "text": "again" }))
        .await;
    until_behind_the_run(&core.core(), &id).await;
    assert_eq!(session_row(&mut client, &id).await["sending"], "checking");

    // The window's record is read: the start has its turn, and says so.
    drop(reading);
    window.response(opening).await;
    client
        .notification_where(|n| {
            n["method"] == "session.send_progress" && n["params"]["phase"] == "starting"
        })
        .await;
    let stop = client.request("session.stop", json!({ "id": id })).await;
    let sent = client.response(send).await;
    assert_eq!(kind(&sent["error"]), "invalid_state", "{sent:#}");
    assert_eq!(
        sent["error"]["data"]["reason"], "session_not_running",
        "{sent:#}"
    );
    drop(starting);
    assert_eq!(client.response(stop).await["result"]["state"], "ended");
    let texts: Vec<String> = stats
        .messages
        .lock()
        .unwrap()
        .iter()
        .map(|m| m.text.clone())
        .collect();
    assert_eq!(texts, ["hello"], "the stopped message was never sent");
}

/// A resumed session is `starting` until its backend answers Core's first
/// request, then `idle`, though the backend reports no turn.
// verifies: PROTO-AGENT-EVENTS-R25
#[tokio::test(flavor = "multi_thread")]
async fn a_resumed_session_goes_from_starting_to_idle_once_its_backend_answers() {
    let fake = FakeAdapter::quiet_restart(Records::default());
    let start_gate = Arc::clone(&fake.start_gate);
    let (core, stats) = start_fake(fake).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;
    client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    client.events_until("session.ended").await;

    let held = start_gate.lock().await;
    client.result("session.resume", json!({ "id": id })).await;
    let starting = client.events_until("session.state").await;
    assert_eq!(starting.last().unwrap()["event"]["state"], "starting");
    // The backend has been asked to start, and has not answered.
    stats.started(2).await;
    assert_eq!(session_row(&mut client, &id).await["state"], "starting");

    drop(held);
    let ready = client.events_until("session.state").await;
    assert_eq!(
        ready.last().unwrap()["event"]["state"],
        "idle",
        "{ready:#?}"
    );
    assert_eq!(session_row(&mut client, &id).await["state"], "idle");
}

/// A session resumed while nobody reads its view is read afresh by the
/// next reader: the record's events, then the new run's.
// verifies: FLOW-RESUME-SESSION-R01
#[tokio::test(flavor = "multi_thread")]
async fn a_session_resumed_unread_is_read_from_its_record_then_live() {
    let (core, _) = start_fake(FakeAdapter::new(1)).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;

    client.result("session.resume", json!({ "id": id })).await;
    client
        .result("session.send", json!({ "id": id, "text": "again" }))
        .await;
    client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    let events = client.events_until("assistant.text").await;
    let events = if messages(&events).len() < 4 {
        let mut all = events;
        all.extend(client.events_until("assistant.text").await);
        all
    } else {
        events
    };
    let seqs: Vec<u64> = events.iter().map(|e| e["seq"].as_u64().unwrap()).collect();
    assert_eq!(seqs, (0..events.len() as u64).collect::<Vec<_>>());
    assert_eq!(
        messages(&events),
        [
            ("record".into(), "hello".into()),
            ("record".into(), "echo: hello".into()),
            ("live".into(), "again".into()),
            ("live".into(), "echo: again".into()),
        ]
    );
}

/// A message with attachments to a session whose folder is gone is refused
/// before anything is copied or the backend is said to be starting.
// verifies: FLOW-RESUME-SESSION-R23
#[tokio::test(flavor = "multi_thread")]
async fn a_send_with_attachments_to_a_session_whose_folder_is_gone_copies_nothing() {
    let (core, stats) = start_fake(FakeAdapter::new(1)).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;
    let folder = stats.configs.lock().unwrap()[0].cwd.clone();
    std::fs::remove_dir_all(&folder).unwrap();
    let notes = core.dir.path().join("notes.txt");
    std::fs::write(&notes, "notes").unwrap();
    client.clear_notifications();

    let error = client
        .error(
            "session.send",
            json!({
                "id": id,
                "text": "again",
                "attachments": [{ "kind": "file", "path": notes.display().to_string() }],
            }),
        )
        .await;
    assert_eq!(error["data"]["reason"], "folder_gone", "{error:#}");
    // Nothing made the folder again by copying into it.
    assert!(!std::path::Path::new(&folder).exists());
    assert_eq!(stats.starts.load(Ordering::SeqCst), 1);
    // And no progress said the backend was starting.
    while let Ok(Some(n)) =
        tokio::time::timeout(std::time::Duration::from_millis(200), client.notification()).await
    {
        assert_ne!(n["params"]["phase"], "starting", "{n:#}");
    }
}

/// A backend that exits by itself is announced ended before Core has let go
/// of its run; a message sent in that moment resumes the session rather
/// than finding it still running.
// verifies: FLOW-RESUME-SESSION-R02
#[tokio::test(flavor = "multi_thread")]
async fn a_send_just_after_the_backend_exited_resumes_the_session() {
    let fake = FakeAdapter::new(1);
    let stats = Arc::clone(&fake.stats);
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::new(fake)];
    let wind_down = Arc::new(ersa_core::Gate::default());
    let core = start_with_adapters(
        tempdir(),
        |config| {
            config
                .holds
                .set(ersa_core::Point::WindDown, Arc::clone(&wind_down))
        },
        adapters,
    )
    .await;
    let _wound_down = LetGo(Arc::clone(&wind_down));
    let mut client = core.client().await;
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
    client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    client
        .result("session.send", json!({ "id": id, "text": "exit" }))
        .await;
    client.events_until("session.ended").await;

    // Asked while the run winds down, and waiting on it.
    reached(&wind_down).await;
    let send = client
        .request("session.send", json!({ "id": id, "text": "again" }))
        .await;
    until_behind_the_run(&core.core(), &id).await;
    wind_down.go();
    let answer = client.response(send).await;
    assert!(answer.get("result").is_some(), "{answer:#}");
    let configs = stats.started(2).await;
    assert!(configs[1].resume.is_some(), "{:?}", configs[1]);
}

/// The same for `session.resume`: asked for once the session was announced
/// ended and before Core has let go of its run, it waits for that and
/// starts the backend again rather than finding the session still running.
// verifies: FLOW-RESUME-SESSION-R02
#[tokio::test(flavor = "multi_thread")]
async fn a_resume_just_after_the_backend_exited_starts_the_session_again() {
    let fake = FakeAdapter::new(1);
    let stats = Arc::clone(&fake.stats);
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::new(fake)];
    let wind_down = Arc::new(ersa_core::Gate::default());
    let core = start_with_adapters(
        tempdir(),
        |config| {
            config
                .holds
                .set(ersa_core::Point::WindDown, Arc::clone(&wind_down))
        },
        adapters,
    )
    .await;
    let _wound_down = LetGo(Arc::clone(&wind_down));
    let mut client = core.client().await;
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
    client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    client
        .result("session.send", json!({ "id": id, "text": "exit" }))
        .await;
    client.events_until("session.ended").await;

    // Asked while the run winds down, and waiting on it.
    reached(&wind_down).await;
    let resume = client.request("session.resume", json!({ "id": id })).await;
    until_behind_the_run(&core.core(), &id).await;
    wind_down.go();
    let answer = client.response(resume).await;
    assert!(answer.get("result").is_some(), "{answer:#}");
    let configs = stats.started(2).await;
    assert!(configs[1].resume.is_some(), "{:?}", configs[1]);
}

/// A backend that names a session itself, as the fake does: Core holds no id
/// for it until the backend names it on its stream, and lists none until
/// then; from then on the list carries that id, also once the session stops.
// verifies: FLOW-RESUME-SESSION-R32
// verifies: FLOW-RESUME-SESSION-R20
#[tokio::test(flavor = "multi_thread")]
async fn the_list_carries_a_self_named_session_id_from_when_the_backend_names_it() {
    let records = Records::default();
    let fake = FakeAdapter::with_records(Arc::clone(&records));
    let start_gate = Arc::clone(&fake.start_gate);
    let (core, stats) = start_fake(fake).await;
    let mut client = core.client().await;
    let workspace_id = workspace(&mut client, core.dir.path()).await;

    // The fake, unlike Claude Code, names a session itself as it starts:
    // while its start is held, it has reported no id.
    let held = start_gate.lock().await;
    let session = client
        .result(
            "session.create",
            json!({ "workspace_id": workspace_id, "backend": fake::BACKEND }),
        )
        .await;
    let id = session["id"].as_str().unwrap().to_string();
    stats.started(1).await;
    let before = session_row(&mut client, &id).await;
    assert!(before.get("backend_session_id").is_none(), "{before:#}");

    // Once it has started, it has named the session on its stream.
    drop(held);
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
    let after = loop {
        let row = session_row(&mut client, &id).await;
        if row.get("backend_session_id").is_some() {
            break row;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "no id listed: {row:#}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    };
    let backend_id = only_record(&records);
    assert_eq!(after["backend_session_id"], json!(backend_id));
    // A tile carries it as the list does, so a window that already has the
    // session learns it (FLOW-RESUME-SESSION-R20).
    let carrying = |n: &Value| {
        n["method"] == "session.tile"
            && n["params"]["session_id"] == id
            && n["params"]["backend_session_id"] == backend_id
    };
    tokio::time::timeout(
        std::time::Duration::from_secs(10),
        client.notification_where(carrying),
    )
    .await
    .expect("no session.tile carried the backend's id");

    client.result("session.stop", json!({ "id": id })).await;
    let stopped = session_row(&mut client, &id).await;
    assert_eq!(stopped["backend_session_id"], json!(backend_id));
}

/// When the backend names a session anew on its stream, and nothing else
/// about the tile changes, Core still sends a tile carrying the id it now
/// carries, so a window that has the session learns it.
// verifies: FLOW-RESUME-SESSION-R20
#[tokio::test(flavor = "multi_thread")]
async fn a_tile_goes_out_when_the_backend_names_the_session_anew() {
    let (core, _stats) = start_fake(FakeAdapter::new(1)).await;
    let mut client = core.client().await;
    let workspace_id = workspace(&mut client, core.dir.path()).await;
    let session = client
        .result(
            "session.create",
            json!({ "workspace_id": workspace_id, "backend": fake::BACKEND }),
        )
        .await;
    let id = session["id"].as_str().unwrap().to_string();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
    while session_row(&mut client, &id)
        .await
        .get("backend_session_id")
        .is_none()
    {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the fake never named the session"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    client
        .result(
            "session.send",
            json!({ "id": id, "text": "name as fake-renamed" }),
        )
        .await;
    let carrying = |n: &Value| {
        n["method"] == "session.tile"
            && n["params"]["session_id"] == id
            && n["params"]["backend_session_id"] == "fake-renamed"
    };
    tokio::time::timeout(
        std::time::Duration::from_secs(10),
        client.notification_where(carrying),
    )
    .await
    .expect("no session.tile carried the new id");
}

// -- Leaving a session while it starts again (PROTO-AGENT-EVENTS-R27) --------

/// Waits until `reached` holds, polled, failing past a generous limit.
async fn until(what: &str, reached: impl Fn() -> bool) {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
    while !reached() {
        assert!(tokio::time::Instant::now() < deadline, "never: {what}");
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
}

/// Starts `id` again by `method` with its relaunch held at the fake's
/// settings read: between the start keeping its view and its launch.
/// Returns the request's id and what holds the start there.
async fn held_before_launch(
    client: &mut Client,
    stats: &Stats,
    gate: &Arc<tokio::sync::Mutex<()>>,
    method: &str,
    id: &str,
) -> (i64, tokio::sync::OwnedMutexGuard<()>) {
    let held = Arc::clone(gate).lock_owned().await;
    let before = stats.settings_reads.load(Ordering::SeqCst);
    let params = match method {
        "session.send" => json!({ "id": id, "text": "again" }),
        _ => json!({ "id": id }),
    };
    let starting = client.request(method, params).await;
    until("the start reads the record's settings", || {
        stats.settings_reads.load(Ordering::SeqCst) > before
    })
    .await;
    (starting, held)
}

/// The session's tile, as `session.list` has it, follows its run: the
/// backend runs, and the rail reads it so rather than as ended.
async fn follows_the_run(client: &mut Client, id: &str) {
    let row = session_row(client, id).await;
    assert_eq!(row["state"], "running", "{row:#}");
    assert_eq!(row["tile"]["state"], "running", "{row:#}");
}

/// The run's `session.started`: one numbered after `after`, the last event
/// the view held before the session was started again.
async fn the_runs_start(reader: &mut Client, after: u64) -> Value {
    reader
        .notification_where(|n| {
            let event = &n["params"]["event"];
            n["method"] == "session.event"
                && event["event"]["type"] == "session.started"
                && event["seq"].as_u64().is_some_and(|seq| seq > after)
        })
        .await
}

/// The person has the session open, sends to it (or resumes it) while it is
/// stopped, and opens another session before it has started: their only
/// subscription goes. The start keeps the view it found, so the run's events
/// are in it: opening the session again answers with that same view, which
/// holds the run's `session.started`, and the tile follows the run.
async fn a_view_left_while_its_session_starts_again_stays_for_the_run(method: &str) {
    let fake = FakeAdapter::new(1);
    let gate = Arc::clone(&fake.settings_gate);
    let (core, stats) = start_fake(fake).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;
    let mut reader = core.client().await;
    let opened = reader
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    let last = opened["last_seq"].as_u64().expect("the record's events");

    let (starting, held) = held_before_launch(&mut client, &stats, &gate, method, &id).await;
    // Opening another session lets this one go.
    reader
        .result("session.unsubscribe", json!({ "id": id }))
        .await;
    drop(held);
    let answer = client.response(starting).await;
    assert!(answer["result"].is_object(), "{method}: {answer:#}");

    // Opened again: the view the start kept, with the run in it.
    let again = reader
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    assert_eq!(again["view"], opened["view"], "{method}: {again:#}");
    reader.clear_notifications();
    the_runs_start(&mut reader, last).await;
    // The tile follows the run rather than reading it as ended.
    follows_the_run(&mut client, &id).await;
    assert_eq!(stats.starts.load(Ordering::SeqCst), 2);
}

// verifies: PROTO-AGENT-EVENTS-R27
#[tokio::test(flavor = "multi_thread")]
async fn a_session_left_while_a_send_starts_it_again_keeps_its_view() {
    a_view_left_while_its_session_starts_again_stays_for_the_run("session.send").await;
}

// verifies: PROTO-AGENT-EVENTS-R27
#[tokio::test(flavor = "multi_thread")]
async fn a_session_left_while_it_resumes_keeps_its_view() {
    a_view_left_while_its_session_starts_again_stays_for_the_run("session.resume").await;
}

/// A second window opens the session from the start while it starts again,
/// after the first let go of it: that subscribe waits behind the start and
/// answers once the backend has started, with the view the start kept and
/// the run's events, while the run goes on. It never waits for the run to
/// end.
// verifies: PROTO-CORE-API-R173
// verifies: PROTO-AGENT-EVENTS-R27
#[tokio::test(flavor = "multi_thread")]
async fn a_subscribe_made_while_its_session_starts_again_answers_once_it_has_started() {
    let fake = FakeAdapter::new(1);
    let gate = Arc::clone(&fake.settings_gate);
    let (core, stats) = start_fake(fake).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;
    let mut first = core.client().await;
    let opened = first
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    let last = opened["last_seq"].as_u64().expect("the record's events");

    let (starting, held) =
        held_before_launch(&mut client, &stats, &gate, "session.send", &id).await;
    first
        .result("session.unsubscribe", json!({ "id": id }))
        .await;
    // From the start with nobody else reading: it would build a view, so it
    // waits behind the start, held in admission.
    let mut second = core.client().await;
    let subscribing = second
        .request("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    let core_now = core.core();
    until("the subscribe waits behind the start", || {
        let state = core_now.admission.snapshot();
        state.held().iter().any(|held| {
            matches!(
                held,
                ersa_core::admission::Command::BeginExclusive { session } if *session == id
            )
        })
    })
    .await;
    drop(held);

    let answer = second.response(subscribing).await;
    let subscribed = &answer["result"];
    assert_eq!(subscribed["view"], opened["view"], "{answer:#}");
    second.clear_notifications();
    the_runs_start(&mut second, last).await;
    assert!(client.response(starting).await["result"].is_object());
    // The run it answered during is still going.
    follows_the_run(&mut client, &id).await;
    let state = core_now.admission.snapshot();
    assert_eq!(
        state.session(&id).map(|s| s.run),
        Some(ersa_core::admission::Run::Running)
    );
}

/// A start whose backend fails, left by its only reader while it started:
/// nobody reads the view, so it goes with the run, and the next opening
/// from a later `seq` gets a new view, with no raw lines from a run
/// nobody had open (FLOW-READ-RAW-LOG).
// verifies: PROTO-AGENT-EVENTS-R27
#[tokio::test(flavor = "multi_thread")]
async fn a_start_left_by_its_reader_whose_backend_fails_lets_its_view_go() {
    let fake = FakeAdapter::new(1);
    let (gate, fail_start) = (
        Arc::clone(&fake.settings_gate),
        Arc::clone(&fake.fail_start),
    );
    let (core, stats) = start_fake(fake).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;
    let mut reader = core.client().await;
    let opened = reader
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;

    fail_start.store(true, Ordering::SeqCst);
    let (starting, held) =
        held_before_launch(&mut client, &stats, &gate, "session.resume", &id).await;
    reader
        .result("session.unsubscribe", json!({ "id": id }))
        .await;
    drop(held);
    client.response(starting).await;
    stats.started(2).await;

    // The run ends unread: its view and raw log go.
    let mut lines = Value::Null;
    for _ in 0..3_000 {
        lines = client.result("session.raw_log", json!({ "id": id })).await;
        if lines.as_array().is_some_and(Vec::is_empty) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(lines, json!([]), "the raw log has no lines");
    let again = reader
        .result("session.subscribe", json!({ "id": id, "from_seq": 1 }))
        .await;
    assert_ne!(again["view"], opened["view"], "{again:#}");
}

/// A second window opens the session from where it left off while the
/// start, its first reader gone, reads the record afresh for a new view:
/// it is never registered on the old view the new one replaces, but waits
/// behind the start and answers with the run's view.
// verifies: PROTO-AGENT-EVENTS-R27
#[tokio::test(flavor = "multi_thread")]
async fn a_subscribe_while_the_start_projects_anew_answers_with_the_new_view() {
    let fake = FakeAdapter::new(1);
    let (versions, reads) = (Arc::clone(&fake.version_gate), Arc::clone(&fake.read_gate));
    let at_gate = Arc::clone(&fake.stats);
    let (core, _stats) = start_fake(fake).await;
    let mut client = core.client().await;
    let id = stopped_session(&core, &mut client).await;
    let mut first = core.client().await;
    let opened = first
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;

    // The start, held before it looks at the view.
    let looking = Arc::clone(&versions).lock_owned().await;
    let resuming = client.request("session.resume", json!({ "id": id })).await;
    let core_now = core.core();
    until("the start is under way", || {
        let state = core_now.admission.snapshot();
        state.session(&id).and_then(|s| s.exclusive.clone())
            == Some(ersa_core::admission::Exclusive::Start)
    })
    .await;
    first
        .result("session.unsubscribe", json!({ "id": id }))
        .await;
    // Nobody reads it now: the start reads the record for a new view.
    let reading = Arc::clone(&reads).lock_owned().await;
    drop(looking);
    until("the start reads the record", || {
        at_gate.at_gate.load(Ordering::SeqCst) > 0
    })
    .await;
    let mut second = core.client().await;
    let subscribing = second
        .request("session.subscribe", json!({ "id": id, "from_seq": 1 }))
        .await;
    until("the subscribe waits behind the start", || {
        let state = core_now.admission.snapshot();
        state.held().iter().any(|held| {
            matches!(
                held,
                ersa_core::admission::Command::BeginExclusive { session } if *session == id
            )
        })
    })
    .await;
    drop(reading);

    let answer = second.response(subscribing).await;
    assert!(client.response(resuming).await["result"].is_object());
    let view = &answer["result"]["view"];
    assert_ne!(*view, opened["view"], "{answer:#}");
    let now = first
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    assert_eq!(now["view"], *view, "{now:#}");
}
