//! `session.list_outside` (FLOW-RESUME-SESSION, step 5; ADR 0041): the
//! conversations the fake backend holds for the folders of a project's
//! `ready` workspaces that Core has no session for, through the Core API.
//!
//! Only the test of the two listings together calls `session.list`, which
//! still adds the records it finds as sessions (until FLOW-RESUME-SESSION-R24
//! is built), and would so make them sessions Core holds.

mod support;

use std::sync::atomic::Ordering;
use std::time::Duration;

use ersa_adapter::RecordEvent;
use ersa_protocol::events::{BackendPassthrough, Event};
use serde_json::{Value, json};
use support::backend_only::{Backend, ersa_session, held, path, workspaces};
use support::fake::{self, FolderListing};
use support::{Client, TestCore, project, start_with_adapters, tempdir};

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

async fn outside(client: &mut Client) -> Value {
    client.result("session.list_outside", json!({})).await
}

/// The backend-only session the backend knows by `id`.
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

/// Every record of a ready folder is offered in its workspace, apart from
/// those of a conversation Core holds a session in: a record of a session
/// it holds, idle, dormant or marked deleting, and a record among whose
/// earlier records is such a session's (ADR 0042).
// verifies: FLOW-RESUME-SESSION-R40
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

    // Conversations the backend carried on under newer records (ADR 0042):
    // one of the idle session's, one of the session marked deleting's, one
    // of a record no session holds, and one whose earlier record is the
    // dormant session's id in another backend, which names no record of
    // this one. The backend lists none of their earlier records.
    backend.record(
        "rec-after-idle",
        "idle, carried on",
        &path(&root),
        &path(&root),
    );
    backend.carry_on("rec-after-idle", &[&idle_id]);
    backend.record(
        "rec-after-deleting",
        "deleting, carried on",
        &path(&root),
        &path(&root),
    );
    backend.carry_on("rec-after-deleting", &[&deleting_id]);
    backend.record("rec-old", "an old conversation", &path(&root), &path(&root));
    backend.record(
        "rec-after-old",
        "the old one, carried on",
        &path(&root),
        &path(&root),
    );
    backend.carry_on("rec-after-old", &["rec-old"]);
    backend.record(
        "rec-after-other",
        "another backend's id",
        &path(&root),
        &path(&root),
    );
    backend.carry_on("rec-after-other", &[&dormant_id]);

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
        [
            "rec-after-old",
            "rec-after-other",
            "rec-bare",
            "rec-isolated",
            "rec-odd-time",
            "rec-root"
        ],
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

/// A backend whose command is not on the host leaves nothing out of the
/// answer, though it is asked: most people have only some of the backends.
/// A bring-in from it is still refused as from a folder that was not listed.
// verifies: PROTO-CORE-API-R199
#[tokio::test(flavor = "multi_thread")]
async fn a_backend_that_is_not_on_the_host_makes_the_answer_no_less_whole() {
    let here = Backend::default();
    let gone = Backend::default();
    let adapters = vec![here.adapter(fake::BACKEND), gone.adapter("gone")];
    let core = start_with_adapters(tempdir(), |_| {}, adapters).await;
    let mut client = core.client().await;
    let project = project(&mut client, core.dir.path()).await;
    let root = workspaces(&mut client, &project["id"]).await.remove(0);
    here.record("rec-here", "rec-here", &path(&root), &path(&root));
    let answers = |listing| {
        let mut folders = gone.folders.lock().unwrap();
        folders.insert(path(&root), listing);
    };

    answers(FolderListing::NoBackend);
    let answer = outside(&mut client).await;
    assert_eq!(ids(&answer), ["rec-here"], "{answer:#}");
    assert!(answer.get("incomplete").is_none(), "{answer:#}");
    assert_eq!(gone.listings_of(&path(&root)).len(), 1);
    let refused = client
        .error(
            "session.bring_in",
            json!({ "backend": "gone", "backend_session_id": "rec-gone", "workspace_id": root["id"] }),
        )
        .await;
    assert_eq!(refused["data"]["kind"], "permission", "{refused:#}");

    // Any other failure still leaves something out.
    answers(FolderListing::Fails);
    let answer = outside(&mut client).await;
    assert_eq!(answer["incomplete"], true, "{answer:#}");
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

// verifies: PROTO-CORE-API-R199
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
// verifies: FLOW-RESUME-SESSION-R40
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
// verifies: FLOW-RESUME-SESSION-R40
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
