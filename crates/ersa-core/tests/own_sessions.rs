//! Ersa lists only its own sessions (FLOW-RESUME-SESSION, step 5; ADR
//! 0045), through the Core API with the fake adapter (`support/fake.rs`),
//! whose records, and the folders it files them under, outlive a Core as
//! Claude Code's do. `session.list` holds the sessions Core holds and lists
//! no folder; a session whose record is gone stays; no removal forgets a
//! session; and a conversation the backend holds that Core has no session
//! for counts for nothing in a workspace.

mod support;

use std::sync::atomic::Ordering;

use serde_json::{Value, json};
use support::fake;
use support::outside::{Backend, ersa_session, path, workspaces};
use support::{Client, TestCore, kind, project, start_with_adapters, tempdir};

async fn start(backend: &Backend, dir: tempfile::TempDir) -> TestCore {
    start_with_adapters(dir, |_| {}, vec![backend.adapter(fake::BACKEND)]).await
}

/// Stops `core`, runs `between` on its store, and starts another Core over
/// the same data folder.
async fn restart_after(
    core: TestCore,
    backend: &Backend,
    between: impl FnOnce(&rusqlite::Connection),
) -> TestCore {
    let db = core.data_dir().join("ersa.db");
    let TestCore { dir, task, .. } = core;
    task.abort();
    let _ = task.await;
    between(&rusqlite::Connection::open(&db).unwrap());
    start(backend, dir).await
}

async fn restart(core: TestCore, backend: &Backend) -> TestCore {
    restart_after(core, backend, |_| {}).await
}

/// Marks `id` as a session Core stored from the backend's records, as
/// `session.list` once did: what a store written by an earlier Core holds.
fn listed_from_the_records(id: &Value) -> impl FnOnce(&rusqlite::Connection) {
    let id = id.as_str().unwrap().to_string();
    move |conn| {
        let marked = conn
            .execute(
                "UPDATE sessions SET started_elsewhere = 1 WHERE id = ?1",
                [&id],
            )
            .unwrap();
        assert_eq!(marked, 1);
    }
}

async fn sessions(client: &mut Client) -> Vec<Value> {
    let listed = client.result("session.list", json!({})).await;
    listed.as_array().unwrap().clone()
}

/// The ids `session.list` lists, in its order.
async fn listed_ids(client: &mut Client) -> Vec<Value> {
    let listed = sessions(client).await;
    listed.iter().map(|s| s["id"].clone()).collect()
}

/// The backend's ids `session.list_outside` offers.
async fn offered(client: &mut Client) -> Vec<String> {
    let answer = client.result("session.list_outside", json!({})).await;
    let mut ids: Vec<String> = answer["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["backend_session_id"].as_str().unwrap().to_string())
        .collect();
    ids.sort();
    ids
}

fn bring_in(backend_id: &str, workspace: &Value) -> Value {
    json!({
        "backend": fake::BACKEND,
        "backend_session_id": backend_id,
        "workspace_id": workspace["id"],
    })
}

/// How many folder listings the backend has been asked for.
fn listings(backend: &Backend) -> usize {
    backend.stats.listings.load(Ordering::SeqCst)
}

fn has_record(backend: &Backend, id: &str) -> bool {
    backend.records.lock().unwrap().contains_key(id)
}

/// A Core with the fake backend, a project with an isolated workspace, and
/// both workspaces, root first.
async fn setup(backend: &Backend) -> (TestCore, Client, Value, Value, Value) {
    let core = start(backend, tempdir()).await;
    let mut client = core.client().await;
    let project = project(&mut client, core.dir.path()).await;
    client
        .result("workspace.create", json!({ "project_id": project["id"] }))
        .await;
    let [root, isolated] = <[Value; 2]>::try_from(workspaces(&mut client, &project["id"]).await)
        .expect("a root and an isolated workspace");
    (core, client, project, root, isolated)
}

/// The backend holds conversations for the project's own folder and for an
/// isolated workspace's that Core has no session for, one filed with the
/// root's that ran in another folder among them; Core holds one session it
/// started. `session.list` lists that one alone, asks the backend for no
/// folder's records, and lists the same after a restart; the others are
/// offered by `session.list_outside` instead.
// verifies: FLOW-RESUME-SESSION-R24
#[tokio::test(flavor = "multi_thread")]
async fn session_list_holds_exactly_the_sessions_core_holds_and_lists_no_folder() {
    let backend = Backend::default();
    let (core, mut client, _project, root, isolated) = setup(&backend).await;
    backend.record("rec-root", "in the root", &path(&root), &path(&root));
    backend.record(
        "rec-isolated",
        "in the isolated",
        &path(&isolated),
        &path(&isolated),
    );
    let other = format!("{}-other", path(&root));
    backend.record("rec-other", "in another folder", &path(&root), &other);
    let (ersa, ersa_backend_id) = ersa_session(&core, &mut client, &root, fake::BACKEND).await;
    backend.file(&ersa_backend_id, &path(&root), &path(&root));

    let before = listings(&backend);
    let listed = sessions(&mut client).await;
    assert_eq!(listed.len(), 1, "{listed:#?}");
    assert_eq!(listed[0]["id"], ersa);
    assert_eq!(listed[0]["workspace_id"], root["id"]);
    assert_eq!(listed[0]["title"], "from ersa");
    assert_eq!(listings(&backend), before, "session.list listed a folder");

    // What Core holds is what its store holds, and no other.
    let rows = core.core().store.sessions().await.unwrap();
    assert_eq!(rows.len(), 1, "{rows:#?}");

    let core = restart(core, &backend).await;
    let mut client = core.client().await;
    let before = listings(&backend);
    assert_eq!(listed_ids(&mut client).await, [ersa]);
    assert_eq!(listings(&backend), before, "session.list listed a folder");
    assert_eq!(offered(&mut client).await, ["rec-isolated", "rec-root"]);
}

/// A session's record is gone, as the backend's retention removes one: the
/// session stays listed, whether Ersa started it, the user brought it in, or
/// Core stored it from the backend's records as `session.list` once did, and
/// after a restart too.
// verifies: FLOW-RESUME-SESSION-R27
#[tokio::test(flavor = "multi_thread")]
async fn a_session_whose_record_is_gone_stays_listed() {
    let backend = Backend::default();
    let (core, mut client, _project, root, isolated) = setup(&backend).await;
    let (started, _) = ersa_session(&core, &mut client, &root, fake::BACKEND).await;
    backend.record("rec-in", "brought in", &path(&isolated), &path(&isolated));
    let brought = client
        .result("session.bring_in", bring_in("rec-in", &isolated))
        .await["id"]
        .clone();
    backend.record("rec-old", "listed once", &path(&root), &path(&root));
    let listed_once = client
        .result("session.bring_in", bring_in("rec-old", &root))
        .await["id"]
        .clone();
    drop(client);
    let core = restart_after(core, &backend, listed_from_the_records(&listed_once)).await;
    let mut client = core.client().await;
    let mut all = vec![started, brought, listed_once];
    all.sort_by_key(|id| id.as_str().unwrap().to_string());
    let sorted = |mut ids: Vec<Value>| {
        ids.sort_by_key(|id| id.as_str().unwrap().to_string());
        ids
    };
    assert_eq!(sorted(listed_ids(&mut client).await), all);

    // The backend's retention removes every record.
    backend.records.lock().unwrap().clear();
    assert_eq!(sorted(listed_ids(&mut client).await), all);
    drop(client);
    let core = restart(core, &backend).await;
    let mut client = core.client().await;
    assert_eq!(sorted(listed_ids(&mut client).await), all);
}

/// `workspace.remove` and `project.remove` answer `invalid_state` while a
/// session is there, stopped or running, one brought in and one Core stored
/// from the backend's records alike, and forget none: each stays listed in
/// its workspace, and its record stays. Once the session is removed, the
/// removal goes through, and the record still stays.
// verifies: FLOW-RESUME-SESSION-R28
#[tokio::test(flavor = "multi_thread")]
async fn no_removal_forgets_a_session() {
    let backend = Backend::default();
    let (core, mut client, project, root, isolated) = setup(&backend).await;
    backend.record("rec-in", "brought in", &path(&isolated), &path(&isolated));
    let brought = client
        .result("session.bring_in", bring_in("rec-in", &isolated))
        .await["id"]
        .clone();
    backend.record("rec-old", "listed once", &path(&root), &path(&root));
    let listed_once = client
        .result("session.bring_in", bring_in("rec-old", &root))
        .await["id"]
        .clone();
    drop(client);
    let core = restart_after(core, &backend, listed_from_the_records(&listed_once)).await;
    let mut client = core.client().await;
    let everything = listed_ids(&mut client).await;
    assert_eq!(everything.len(), 2);

    // The isolated workspace, its session brought in and stopped.
    let refused = client
        .error("workspace.remove", json!({ "id": isolated["id"] }))
        .await;
    assert_eq!(kind(&refused), "invalid_state", "{refused}");
    assert_eq!(listed_ids(&mut client).await, everything);
    // Running.
    client
        .result("session.resume", json!({ "id": brought }))
        .await;
    let refused = client
        .error("workspace.remove", json!({ "id": isolated["id"] }))
        .await;
    assert_eq!(kind(&refused), "invalid_state", "{refused}");
    client
        .result("session.stop", json!({ "id": brought }))
        .await;
    assert_eq!(listed_ids(&mut client).await, everything);
    assert_eq!(workspaces(&mut client, &project["id"]).await.len(), 2);

    client
        .result("session.remove", json!({ "id": brought }))
        .await;
    client
        .result("workspace.remove", json!({ "id": isolated["id"] }))
        .await;
    assert!(has_record(&backend, "rec-in"));

    // The project, its own folder holding a session Core stored from the
    // backend's records, stopped and then running.
    let refused = client
        .error("project.remove", json!({ "id": project["id"] }))
        .await;
    assert_eq!(kind(&refused), "invalid_state", "{refused}");
    client
        .result("session.resume", json!({ "id": listed_once }))
        .await;
    let refused = client
        .error("project.remove", json!({ "id": project["id"] }))
        .await;
    assert_eq!(kind(&refused), "invalid_state", "{refused}");
    client
        .result("session.stop", json!({ "id": listed_once }))
        .await;
    let listed = sessions(&mut client).await;
    assert_eq!(listed.len(), 1, "{listed:#?}");
    assert_eq!(listed[0]["id"], listed_once);
    assert_eq!(listed[0]["workspace_id"], root["id"]);

    client
        .result("session.remove", json!({ "id": listed_once }))
        .await;
    client
        .result("project.remove", json!({ "id": project["id"] }))
        .await;
    assert!(has_record(&backend, "rec-old"));
    assert!(sessions(&mut client).await.is_empty());
}

/// A conversation the backend holds for an isolated workspace's folder that
/// Core has no session for is no session there: `workspace.changes` counts
/// only Core's, and deleting the last of them removes the folder, the
/// conversation's record left the backend's. Neither asks the backend for
/// the folder's records.
// verifies: FLOW-ARCHIVE-DELETE-SESSION-R05
#[tokio::test(flavor = "multi_thread")]
async fn a_conversation_core_has_no_session_for_keeps_no_folder() {
    let backend = Backend::default();
    let (core, mut client, project, _root, isolated) = setup(&backend).await;
    backend.record(
        "rec-isolated",
        "in the terminal",
        &path(&isolated),
        &path(&isolated),
    );
    let (ersa, _) = ersa_session(&core, &mut client, &isolated, fake::BACKEND).await;
    // The window reads the list first, as it does before the delete question.
    assert_eq!(listed_ids(&mut client).await, std::slice::from_ref(&ersa));
    let before = listings(&backend);

    let changes = client
        .result("workspace.changes", json!({ "id": isolated["id"] }))
        .await;
    assert_eq!(changes["sessions"], 1, "{changes:#}");
    let deleted = client
        .result(
            "session.delete",
            json!({ "id": ersa, "token": changes["token"] }),
        )
        .await;
    assert_eq!(deleted["workspace_deleted"], true, "{deleted:#}");
    assert!(!std::path::Path::new(&path(&isolated)).exists());
    assert_eq!(workspaces(&mut client, &project["id"]).await.len(), 1);
    assert!(has_record(&backend, "rec-isolated"));
    assert_eq!(listings(&backend), before, "a folder was listed");
}

/// A session removed with `session.remove` whose record exists is a
/// backend-only session again: `session.list_outside` offers it, and
/// `session.list` no longer lists it.
// verifies: FLOW-RESUME-SESSION-R25
#[tokio::test(flavor = "multi_thread")]
async fn a_removed_session_whose_record_exists_is_offered_again() {
    let backend = Backend::default();
    let (core, mut client, _project, root, _isolated) = setup(&backend).await;
    let (ersa, ersa_backend_id) = ersa_session(&core, &mut client, &root, fake::BACKEND).await;
    backend.file(&ersa_backend_id, &path(&root), &path(&root));
    assert!(offered(&mut client).await.is_empty());

    client.result("session.remove", json!({ "id": ersa })).await;
    assert!(sessions(&mut client).await.is_empty());
    assert_eq!(offered(&mut client).await, [ersa_backend_id]);
}

/// A session of Core's in an isolated workspace stays listed once the
/// workspace is put away, under the same id and with its arrangement, and
/// a conversation the backend records there since joins no list.
// verifies: PROTO-CORE-API-R123
#[tokio::test(flavor = "multi_thread")]
async fn a_put_away_workspaces_sessions_stay_listed_with_their_arrangement() {
    let backend = Backend::default();
    let (core, mut client, _project, _root, isolated) = setup(&backend).await;
    let (ersa, _) = ersa_session(&core, &mut client, &isolated, fake::BACKEND).await;
    client
        .result("session.arrange", json!({ "id": ersa, "pinned": true }))
        .await;

    let core_now = core.core();
    ersa_core::api::put_away_workspace(&core_now, isolated["id"].as_str().unwrap())
        .await
        .expect("put away");
    drop(core_now);
    backend.record("rec-after", "after", &path(&isolated), &path(&isolated));

    let listed = sessions(&mut client).await;
    assert_eq!(listed.len(), 1, "{listed:#?}");
    assert_eq!(listed[0]["id"], ersa);
    assert_eq!(listed[0]["pinned"], true);
    assert_eq!(listed[0]["workspace_id"], isolated["id"]);
}
