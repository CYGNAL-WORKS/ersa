//! `session.list_outside` (FLOW-RESUME-SESSION, step 5; ADR 0041): the
//! conversations the fake backend holds for the folders of a project's
//! `ready` workspaces that Core has no session for, through the Core API.
//!
//! Only the test of the two listings together calls `session.list`, which
//! still adds the records it finds as sessions (until FLOW-RESUME-SESSION-R24
//! is built), and would so make them sessions Core holds.

mod support;

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use ersa_adapter::RecordEvent;
use ersa_core::Adapter;
use ersa_protocol::events::{BackendPassthrough, Event};
use serde_json::{Value, json};
use support::fake::{
    self, FakeAdapter, Filed, FiledRecord, FolderListing, FolderListings, Records,
};
use support::{Client, TestCore, project, start_with_adapters, tempdir};

/// The fake backend's records and where it files them, shared by every Core
/// of a test.
#[derive(Default, Clone)]
struct Backend {
    records: Records,
    filed: Filed,
    folders: FolderListings,
    list_gate: Arc<tokio::sync::Mutex<()>>,
    summary_gate: Arc<tokio::sync::Mutex<()>>,
    delete_gate: Arc<tokio::sync::Mutex<()>>,
    stats: Arc<fake::Stats>,
}

impl Backend {
    /// The fake adapter for backend `name`, keeping this backend's records.
    fn adapter(&self, name: &'static str) -> Arc<dyn Adapter> {
        let mut adapter = FakeAdapter::named(name);
        adapter.records = Arc::clone(&self.records);
        adapter.filed = Arc::clone(&self.filed);
        adapter.folder_listings = Arc::clone(&self.folders);
        adapter.list_gate = Arc::clone(&self.list_gate);
        adapter.summary_gate = Arc::clone(&self.summary_gate);
        adapter.delete_gate = Arc::clone(&self.delete_gate);
        adapter.stats = Arc::clone(&self.stats);
        Arc::new(adapter)
    }

    /// A record of a conversation had in the backend's own tools, whose
    /// first prompt is `prompt`, filed under folder `under` and naming `cwd`
    /// as its own.
    fn record(&self, id: &str, prompt: &str, under: &str, cwd: &str) {
        let events = vec![
            fake::recorded_user("m-1", prompt),
            fake::recorded_reply("m-1", "done"),
        ];
        self.record_of(id, events, under, cwd);
    }

    fn record_of(&self, id: &str, events: Vec<RecordEvent>, under: &str, cwd: &str) {
        self.records.lock().unwrap().insert(id.into(), events);
        self.file(id, under, cwd);
    }

    fn file(&self, id: &str, under: &str, cwd: &str) {
        self.filed.lock().unwrap().insert(
            id.into(),
            FiledRecord {
                under: under.into(),
                cwd: cwd.into(),
            },
        );
    }

    /// The listing of `folder` is held until the gate it returns is dropped.
    fn hold(&self, folder: &str) -> tokio::sync::OwnedMutexGuard<()> {
        let gate = Arc::new(tokio::sync::Mutex::new(()));
        let held = Arc::clone(&gate).try_lock_owned().unwrap();
        self.folders
            .lock()
            .unwrap()
            .insert(folder.into(), FolderListing::Held(gate));
        held
    }

    /// How many times Core asked for `folder`'s records, and when.
    fn listings_of(&self, folder: &str) -> Vec<tokio::time::Instant> {
        let listed = self.stats.folders_listed.lock().unwrap();
        listed
            .iter()
            .filter(|(path, _)| path == folder)
            .map(|(_, at)| *at)
            .collect()
    }
}

/// A record entry that is neither a prompt, a reply nor a title, at `ts`:
/// a record of it alone gives no title and no last activity.
fn bookkeeping(ts: &str) -> RecordEvent {
    RecordEvent {
        message_id: None,
        ts: Some(ts.into()),
        backend_version: Some("1.0".into()),
        event: Event::BackendPassthrough(BackendPassthrough {
            backend: fake::BACKEND.into(),
            kind: "file-history-snapshot".into(),
            payload: json!({}),
        }),
    }
}

/// A project's workspaces, root first.
async fn workspaces(client: &mut Client, project_id: &Value) -> Vec<Value> {
    let listed = client
        .result("workspace.list", json!({ "project_id": project_id }))
        .await;
    listed.as_array().unwrap().clone()
}

fn path(workspace: &Value) -> String {
    workspace["path"].as_str().unwrap().to_string()
}

async fn outside(client: &mut Client) -> Value {
    client.result("session.list_outside", json!({})).await
}

/// The outside session the backend knows by `id`.
fn by_id<'a>(answer: &'a Value, id: &str) -> Option<&'a Value> {
    let sessions = answer["sessions"].as_array().unwrap();
    sessions.iter().find(|s| s["backend_session_id"] == id)
}

fn ids(answer: &Value) -> Vec<String> {
    let sessions = answer["sessions"].as_array().unwrap();
    let mut ids: Vec<String> = sessions
        .iter()
        .map(|s| s["backend_session_id"].as_str().unwrap().to_string())
        .collect();
    ids.sort();
    ids
}

/// A session Ersa started in `workspace` with `backend`, sent one message so
/// its record exists, and stopped. Returns Core's id and the backend's.
async fn ersa_session(
    core: &TestCore,
    client: &mut Client,
    workspace: &Value,
    backend: &str,
) -> (Value, String) {
    let session = client
        .result(
            "session.create",
            json!({ "workspace_id": workspace["id"], "backend": backend }),
        )
        .await;
    client
        .result(
            "session.send",
            json!({ "id": session["id"], "text": "from ersa" }),
        )
        .await;
    client
        .result("session.stop", json!({ "id": session["id"] }))
        .await;
    // The id Core holds for it in the backend, as stored.
    let rows = core.core().store.sessions().await.unwrap();
    let row = rows.iter().find(|row| row.id == session["id"]).unwrap();
    let backend_id = row.backend_session_id.clone().expect("its backend id");
    (session["id"].clone(), backend_id)
}

/// What Core holds, read in process: every stored row, and the sessions as
/// `session.list` would answer them before it looks at any record.
async fn held(core: &TestCore) -> (Vec<ersa_core::persistence::SessionRow>, Value) {
    let core = core.core();
    let mut rows = core.store.sessions().await.unwrap();
    rows.sort_by(|a, b| a.id.cmp(&b.id));
    let mut listed = serde_json::to_value(core.sessions.list()).unwrap();
    listed
        .as_array_mut()
        .unwrap()
        .sort_by_key(|s| s["id"].as_str().unwrap().to_string());
    (rows, listed)
}

// verifies: FLOW-RESUME-SESSION-R25
#[tokio::test(flavor = "multi_thread")]
async fn every_record_of_a_ready_folder_core_holds_no_session_for_is_offered_in_its_workspace() {
    let backend = Backend::default();
    // A first Core with a second backend, which keeps records of its own,
    // whose session is dormant once Core runs without its adapter.
    let (other, others) = ("other-backend", Backend::default());
    let first = start_with_adapters(
        tempdir(),
        |_| {},
        vec![backend.adapter(fake::BACKEND), others.adapter(other)],
    )
    .await;
    let mut client = first.client().await;
    let project = project(&mut client, first.dir.path()).await;
    client
        .result("workspace.create", json!({ "project_id": project["id"] }))
        .await;
    client
        .result("workspace.create", json!({ "project_id": project["id"] }))
        .await;
    let [root, isolated, put_away] =
        <[Value; 3]>::try_from(workspaces(&mut client, &project["id"]).await)
            .expect("a root and two isolated workspaces");
    let (_, dormant_id) = ersa_session(&first, &mut client, &root, other).await;
    others.file(&dormant_id, &path(&root), &path(&root));
    drop(client);
    let TestCore { dir, task, .. } = first;
    task.abort();
    let _ = task.await;
    let core = start_with_adapters(
        dir,
        |config| config.record_deletion_limit = Duration::from_millis(200),
        vec![backend.adapter(fake::BACKEND)],
    )
    .await;
    let mut client = core.client().await;

    // Conversations had in the backend's own tools: two in the root (one
    // with neither a title nor a conversation entry, one whose first time
    // is not RFC 3339), one in the ready isolated workspace, one in the
    // workspace about to be put away, and one the backend files with the
    // root's records whose own folder is another.
    backend.record("rec-root", "in the root", &path(&root), &path(&root));
    backend.record_of(
        "rec-bare",
        vec![bookkeeping("2026-11-02T08:30:00.000Z")],
        &path(&root),
        &path(&root),
    );
    backend.record_of(
        "rec-odd-time",
        vec![bookkeeping("yesterday"), fake::recorded_user("m-1", "odd")],
        &path(&root),
        &path(&root),
    );
    backend.record(
        "rec-isolated",
        "in the isolated",
        &path(&isolated),
        &path(&isolated),
    );
    backend.record(
        "rec-put-away",
        "in the put away",
        &path(&put_away),
        &path(&put_away),
    );
    let elsewhere = format!("{}-other", path(&root));
    backend.record(
        "rec-elsewhere",
        "in another folder",
        &path(&root),
        &elsewhere,
    );
    ersa_core::api::put_away_workspace(&core.core(), put_away["id"].as_str().unwrap())
        .await
        .expect("the workspace is put away");

    // Sessions Core holds whose records are filed with the root's: one idle,
    // and one marked deleting, whose record deletion failed.
    let (_, idle_id) = ersa_session(&core, &mut client, &root, fake::BACKEND).await;
    backend.file(&idle_id, &path(&root), &path(&root));
    let (deleting, deleting_id) = ersa_session(&core, &mut client, &root, fake::BACKEND).await;
    backend.file(&deleting_id, &path(&root), &path(&root));
    {
        let _stalled = backend.delete_gate.lock().await;
        let error = client
            .error("session.delete", json!({ "id": deleting }))
            .await;
        assert_eq!(error["data"]["kind"], "internal", "{error:#}");
    }

    let before = held(&core).await;
    assert!(
        before.0.iter().any(|row| row.deleting.is_some()),
        "a session marked deleting: {:#?}",
        before.0
    );
    let starts = backend.stats.starts.load(Ordering::SeqCst);
    let answer = outside(&mut client).await;

    assert_eq!(
        ids(&answer),
        ["rec-bare", "rec-isolated", "rec-odd-time", "rec-root"],
        "{answer:#}"
    );
    assert!(answer.get("incomplete").is_none(), "{answer:#}");
    assert_eq!(
        by_id(&answer, "rec-root").unwrap(),
        &json!({
            "backend": fake::BACKEND,
            "backend_session_id": "rec-root",
            "workspace_id": root["id"],
            "host_id": "local",
            "title": "in the root",
            "created_at": "2026-11-01T00:00:00.000Z",
            "last_activity_at": "2026-11-01T00:00:01.000Z",
        })
    );
    // No title and no last activity while the record gives none.
    assert_eq!(
        by_id(&answer, "rec-bare").unwrap(),
        &json!({
            "backend": fake::BACKEND,
            "backend_session_id": "rec-bare",
            "workspace_id": root["id"],
            "host_id": "local",
            "created_at": "2026-11-02T08:30:00.000Z",
        })
    );
    // A first time that is not RFC 3339 is not used, as `session.list`
    // would not use it.
    let odd = by_id(&answer, "rec-odd-time").unwrap();
    assert_eq!(odd["created_at"], "1970-01-01T00:00:00.000Z");
    assert_eq!(odd["last_activity_at"], "2026-11-01T00:00:00.000Z");
    let in_isolated = by_id(&answer, "rec-isolated").unwrap();
    assert_eq!(in_isolated["workspace_id"], isolated["id"]);
    assert_eq!(in_isolated["title"], "in the isolated");

    // Nothing stored, changed or started.
    assert_eq!(held(&core).await, before);
    assert_eq!(backend.stats.starts.load(Ordering::SeqCst), starts);
    // And asked again, the same.
    assert_eq!(ids(&outside(&mut client).await), ids(&answer));
}

/// The 5 seconds a folder is given pass on tokio's paused clock: each test
/// below sets up on real time, then pauses it, so Core's own git calls never
/// see time jump.
async fn paused_setup() -> (Backend, TestCore, Client, Vec<Value>) {
    let backend = Backend::default();
    let core = start_with_adapters(tempdir(), |_| {}, vec![backend.adapter(fake::BACKEND)]).await;
    let mut client = core.client().await;
    let project = project(&mut client, core.dir.path()).await;
    for _ in 0..3 {
        client
            .result("workspace.create", json!({ "project_id": project["id"] }))
            .await;
    }
    let workspaces = workspaces(&mut client, &project["id"]).await;
    for (n, workspace) in workspaces.iter().enumerate() {
        let id = format!("rec-{n}");
        backend.record(&id, &id, &path(workspace), &path(workspace));
    }
    (backend, core, client, workspaces)
}

// verifies: PROTO-CORE-API-R172
#[tokio::test]
async fn folders_are_listed_at_once_each_within_5_seconds_and_one_still_listed_is_not_begun_again()
{
    let (backend, core, mut client, workspaces) = paused_setup().await;
    let [answers, fails, slow, slower] = <[Value; 4]>::try_from(workspaces).unwrap();
    backend
        .folders
        .lock()
        .unwrap()
        .insert(path(&fails), FolderListing::Fails);
    let slow_gate = backend.hold(&path(&slow));
    let slower_gate = backend.hold(&path(&slower));
    let before = held(&core).await;

    tokio::time::pause();
    let began = tokio::time::Instant::now();
    let answer = outside(&mut client).await;
    let took = began.elapsed();

    // The folder that answered is listed; the one that failed and the two
    // that did not answer in their 5 seconds are left out, and said to be.
    assert_eq!(ids(&answer), ["rec-0"], "{answer:#}");
    assert_eq!(
        by_id(&answer, "rec-0").unwrap()["workspace_id"],
        answers["id"]
    );
    assert_eq!(answer["incomplete"], true, "{answer:#}");
    // Each held folder had its 5 seconds, no more and no less, both at once
    // from the start: listed one after another, the answer would take 10.
    // The paused clock moves only to the next timer, so the answer comes as
    // the 5 seconds run out.
    assert!(took >= Duration::from_secs(5), "answered after {took:?}");
    assert!(
        took < Duration::from_millis(5500),
        "answered after {took:?}"
    );
    for held_folder in [&slow, &slower] {
        let asked = backend.listings_of(&path(held_folder));
        assert_eq!(asked.len(), 1, "{asked:?}");
        assert!(asked[0] - began < Duration::from_millis(100), "{asked:?}");
    }

    // Asked again while both are still being listed: neither is listed a
    // second time, and the answer does not wait for them.
    let began = tokio::time::Instant::now();
    let again = outside(&mut client).await;
    assert!(
        began.elapsed() < Duration::from_secs(5),
        "{:?}",
        began.elapsed()
    );
    assert_eq!(ids(&again), ["rec-0"], "{again:#}");
    assert_eq!(again["incomplete"], true);
    assert_eq!(backend.listings_of(&path(&slow)).len(), 1);
    assert_eq!(backend.listings_of(&path(&slower)).len(), 1);
    assert_eq!(backend.listings_of(&path(&fails)).len(), 2);

    // Once they answer and the folder that failed reads again, the answer
    // is whole.
    tokio::time::resume();
    drop((slow_gate, slower_gate));
    backend.folders.lock().unwrap().clear();
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    let whole = loop {
        let answer = outside(&mut client).await;
        if answer.get("incomplete").is_none() {
            break answer;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "never whole: {answer:#}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    assert_eq!(ids(&whole), ["rec-0", "rec-1", "rec-2", "rec-3"]);
    // None of it stored or changed anything.
    assert_eq!(held(&core).await, before);
}

/// A record listed whose summary can't be read in time is offered as
/// `session.list` would list it once brought in: untitled and undated. Its
/// folder was listed, so the answer is whole. A summary still being read is
/// not read again.
// verifies: FLOW-RESUME-SESSION-R25
#[tokio::test]
async fn a_record_whose_summary_does_not_answer_is_offered_untitled() {
    let (backend, _core, mut client, workspaces) = paused_setup().await;
    let summaries = backend.summary_gate.lock().await;

    tokio::time::pause();
    let began = tokio::time::Instant::now();
    let answer = outside(&mut client).await;
    assert!(
        began.elapsed() >= Duration::from_secs(5),
        "{:?}",
        began.elapsed()
    );
    let read = backend.stats.summaries.load(Ordering::SeqCst);
    assert_eq!(read, 4);

    // Asked again while those reads are still held: none is begun again, and
    // the answer does not wait for them.
    let began = tokio::time::Instant::now();
    let again = outside(&mut client).await;
    assert!(
        began.elapsed() < Duration::from_secs(5),
        "{:?}",
        began.elapsed()
    );
    assert_eq!(backend.stats.summaries.load(Ordering::SeqCst), read);
    assert_eq!(again, answer);
    drop(summaries);

    assert_eq!(ids(&answer), ["rec-0", "rec-1", "rec-2", "rec-3"]);
    assert!(answer.get("incomplete").is_none(), "{answer:#}");
    assert_eq!(
        by_id(&answer, "rec-0").unwrap(),
        &json!({
            "backend": fake::BACKEND,
            "backend_session_id": "rec-0",
            "workspace_id": workspaces[0]["id"],
            "host_id": "local",
            "created_at": "1970-01-01T00:00:00.000Z",
        })
    );
}

/// A record gone between its folder's listing and the read of its summary
/// is no longer offered, and says nothing is missing: the backend no longer
/// holds it (FLOW-RESUME-SESSION, Variations).
// verifies: FLOW-RESUME-SESSION-R25
#[tokio::test(flavor = "multi_thread")]
async fn a_record_gone_once_listed_is_not_offered() {
    let backend = Backend::default();
    let core = start_with_adapters(tempdir(), |_| {}, vec![backend.adapter(fake::BACKEND)]).await;
    let mut client = core.client().await;
    let project = project(&mut client, core.dir.path()).await;
    let root = workspaces(&mut client, &project["id"]).await.remove(0);
    backend.record("rec-gone", "gone", &path(&root), &path(&root));
    backend.record("rec-kept", "kept", &path(&root), &path(&root));

    // The folder is read, then held, while the backend's retention removes
    // one of the records it listed.
    let held = backend.list_gate.lock().await;
    let asked = client.request("session.list_outside", json!({})).await;
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while backend.stats.listings.load(Ordering::SeqCst) == 0 {
        assert!(std::time::Instant::now() < deadline, "never listed");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    backend.records.lock().unwrap().remove("rec-gone");
    drop(held);

    let answer = client.response(asked).await["result"].clone();
    assert_eq!(ids(&answer), ["rec-kept"], "{answer:#}");
    assert!(answer.get("incomplete").is_none(), "{answer:#}");
}

/// Waits until Core has asked for `folder`'s records `n` times in all.
async fn listed_times(backend: &Backend, folder: &str, n: usize) {
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while backend.listings_of(folder).len() < n {
        assert!(std::time::Instant::now() < deadline, "never listed");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// `session.list_outside` begins no listing of a folder `session.list` is
/// still listing (PROTO-CORE-API-R172), and never makes `session.list` skip
/// one: `session.list` answers what it answered before, the sweep and Clean
/// up reading what it reads.
// verifies: PROTO-CORE-API-R172
#[tokio::test(flavor = "multi_thread")]
async fn the_two_listings_never_skip_or_repeat_each_others_folders() {
    let backend = Backend::default();
    let core = start_with_adapters(tempdir(), |_| {}, vec![backend.adapter(fake::BACKEND)]).await;
    let mut client = core.client().await;
    let project = project(&mut client, core.dir.path()).await;
    let root = path(&workspaces(&mut client, &project["id"]).await[0]);
    backend.record("rec-a", "found", &root, &root);

    // While `session.list_outside` is listing the folder, `session.list`
    // still reads it, and finds its record.
    let gate = backend.hold(&root);
    let mut other = core.client().await;
    let outside_asked = other.request("session.list_outside", json!({})).await;
    listed_times(&backend, &root, 1).await;
    backend.folders.lock().unwrap().clear();
    let listed = client.result("session.list", json!({})).await;
    assert_eq!(listed.as_array().unwrap().len(), 1, "{listed:#}");
    assert_eq!(listed[0]["title"], "found");
    assert_eq!(backend.listings_of(&root).len(), 2);
    drop(gate);
    other.response(outside_asked).await;

    // While `session.list` is listing it, `session.list_outside` leaves it
    // out, saying so, and does not list it a second time.
    let gate = backend.hold(&root);
    let list_asked = other.request("session.list", json!({})).await;
    listed_times(&backend, &root, 3).await;
    let answer = outside(&mut client).await;
    assert_eq!(answer, json!({ "sessions": [], "incomplete": true }));
    assert_eq!(backend.listings_of(&root).len(), 3);
    drop(gate);
    other.response(list_asked).await;
}
