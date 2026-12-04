//! Ersa lists only its own sessions (FLOW-RESUME-SESSION, step 5; ADR
//! 0045), through the Core API with the fake adapter (`support/fake.rs`),
//! whose records, and the folders it files them under, outlive a Core as
//! Claude Code's do. `session.list` holds the sessions Core holds and lists
//! no folder; a session whose record is gone stays; no removal forgets a
//! session; and a conversation the backend holds that Core has no session
//! for counts for nothing in a workspace. On an install from before, the
//! first start keeps the sessions a person made their own (R31).

mod support;

use std::sync::atomic::Ordering;

use serde_json::{Value, json};
use support::backend_only::{
    Backend, as_written_before_the_change, ersa_session, path, workspaces,
};
use support::fake;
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
/// session stays listed, whether Ersa started it or the user brought it in,
/// and after a restart too.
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
    drop(client);
    let core = restart(core, &backend).await;
    let mut client = core.client().await;
    let mut all = vec![started, brought];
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
/// session is there, stopped or running, in an isolated workspace or the
/// project's own folder, and forget none: each stays listed in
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
    backend.record("rec-old", "in the root", &path(&root), &path(&root));
    let in_root = client
        .result("session.bring_in", bring_in("rec-old", &root))
        .await["id"]
        .clone();
    drop(client);
    let core = restart(core, &backend).await;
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

    // The project, its own folder holding a session, stopped and then
    // running.
    let refused = client
        .error("project.remove", json!({ "id": project["id"] }))
        .await;
    assert_eq!(kind(&refused), "invalid_state", "{refused}");
    client
        .result("session.resume", json!({ "id": in_root }))
        .await;
    let refused = client
        .error("project.remove", json!({ "id": project["id"] }))
        .await;
    assert_eq!(kind(&refused), "invalid_state", "{refused}");
    client
        .result("session.stop", json!({ "id": in_root }))
        .await;
    let listed = sessions(&mut client).await;
    assert_eq!(listed.len(), 1, "{listed:#?}");
    assert_eq!(listed[0]["id"], in_root);
    assert_eq!(listed[0]["workspace_id"], root["id"]);

    client
        .result("session.remove", json!({ "id": in_root }))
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
// FLOW-RESUME-SESSION-R40 but its clause on a conversation Core holds a session in; the ticket that builds that clause cites it here.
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

/// Sorted, for comparing sets of ids.
fn sorted(mut ids: Vec<Value>) -> Vec<Value> {
    ids.sort_by_key(|id| id.as_str().unwrap().to_string());
    ids
}

/// The session `id` as `session.list` lists it.
async fn listed_one(client: &mut Client, id: &Value) -> Value {
    let listed = sessions(client).await;
    let found = listed.iter().find(|s| &s["id"] == id);
    found.unwrap_or_else(|| panic!("{id} not listed")).clone()
}

/// An install from before the change (FLOW-RESUME-SESSION-R31): the
/// project's own folder holds sessions an earlier Core stored from the
/// backend's records, one pinned, one in a section, one unseen, one the
/// person ran in Ersa and then archived, one archived and nothing else, one
/// never touched; an isolated workspace holds one never touched, and
/// nothing else; and Ersa started one. The first start on that store keeps
/// the person's and forgets the rest: those are not in `session.list` and
/// `session.list_outside` offers them in their workspace, every record
/// stays, and a kept one keeps its pin, section and unseen mark, resumes
/// when written to, and stays as it is on later starts, whatever then
/// changes.
// verifies: FLOW-RESUME-SESSION-R31
// verifies: FLOW-RESUME-SESSION-R24
#[tokio::test(flavor = "multi_thread")]
async fn an_install_from_before_keeps_the_sessions_a_person_made_their_own() {
    let backend = Backend::default();
    let (core, mut client, _project, root, isolated) = setup(&backend).await;
    let (ersa, _) = ersa_session(&core, &mut client, &root, fake::BACKEND).await;
    let mut listed = Vec::new();
    for id in [
        "rec-pin",
        "rec-section",
        "rec-unseen",
        "rec-ran",
        "rec-archived",
        "rec-plain",
    ] {
        backend.record(id, id, &path(&root), &path(&root));
        let session = client.result("session.bring_in", bring_in(id, &root)).await;
        listed.push(session["id"].clone());
    }
    backend.record("rec-iso", "rec-iso", &path(&isolated), &path(&isolated));
    let iso = client
        .result("session.bring_in", bring_in("rec-iso", &isolated))
        .await["id"]
        .clone();
    let [pin, section, unseen, ran, archived, _plain] =
        <[Value; 6]>::try_from(listed.clone()).unwrap();
    let work = client
        .result("section.create", json!({ "name": "Work" }))
        .await;
    for arrangement in [
        json!({ "id": pin, "pinned": true }),
        json!({ "id": section, "section_id": work["id"] }),
        json!({ "id": unseen, "unseen": true }),
    ] {
        client.result("session.arrange", arrangement).await;
    }
    // Run in Ersa, so the app log holds facts for it, then archived.
    client
        .result("session.send", json!({ "id": ran, "text": "from ersa" }))
        .await;
    client.result("session.stop", json!({ "id": ran })).await;
    for id in [&ran, &archived] {
        client
            .result(
                "session.set_archived",
                json!({ "id": id, "archived": true }),
            )
            .await;
    }
    drop(client);
    let mut marked: Vec<&Value> = listed.iter().collect();
    marked.push(&iso);
    let core = restart_after(core, &backend, |conn| {
        as_written_before_the_change(conn, &marked)
    })
    .await;
    let mut client = core.client().await;

    let kept = sorted(vec![
        ersa.clone(),
        pin.clone(),
        section.clone(),
        unseen.clone(),
        ran.clone(),
        iso.clone(),
    ]);
    assert_eq!(sorted(listed_ids(&mut client).await), kept);
    assert_eq!(offered(&mut client).await, ["rec-archived", "rec-plain"]);
    let answer = client.result("session.list_outside", json!({})).await;
    for offer in answer["sessions"].as_array().unwrap() {
        assert_eq!(offer["workspace_id"], root["id"], "{offer:#}");
    }
    // No record is deleted.
    for id in [
        "rec-pin",
        "rec-section",
        "rec-unseen",
        "rec-ran",
        "rec-archived",
        "rec-plain",
        "rec-iso",
    ] {
        assert!(has_record(&backend, id), "{id}");
    }
    // The person's arrangement is as they left it.
    assert_eq!(listed_one(&mut client, &pin).await["pinned"], true);
    assert_eq!(
        listed_one(&mut client, &section).await["section_id"],
        work["id"]
    );
    assert_eq!(listed_one(&mut client, &unseen).await["unseen"], true);
    assert_eq!(listed_one(&mut client, &ran).await["archived"], true);

    // A kept one resumes when written to, in its own record, and keeps its
    // pin.
    let starts = backend.stats.starts.load(Ordering::SeqCst);
    client
        .result("session.send", json!({ "id": pin, "text": "again" }))
        .await;
    assert_eq!(backend.stats.starts.load(Ordering::SeqCst), starts + 1);
    let config = backend
        .stats
        .configs
        .lock()
        .unwrap()
        .last()
        .cloned()
        .unwrap();
    assert_eq!(config.resume.as_deref(), Some("rec-pin"));
    client.result("session.stop", json!({ "id": pin })).await;
    assert_eq!(listed_one(&mut client, &pin).await["pinned"], true);

    // The change runs once: unpinned, and on a later start, every session
    // stays as it is.
    client
        .result("session.arrange", json!({ "id": pin, "pinned": false }))
        .await;
    drop(client);
    let core = restart(core, &backend).await;
    let mut client = core.client().await;
    assert_eq!(sorted(listed_ids(&mut client).await), kept);
    assert_eq!(offered(&mut client).await, ["rec-archived", "rec-plain"]);
}

/// A session kept by the change carries its backend id by its backend's
/// rule alone: the fake backend names its sessions itself, so the id stays
/// carried once the record is gone, as for one brought in.
// verifies: FLOW-RESUME-SESSION-R32
#[tokio::test(flavor = "multi_thread")]
async fn a_kept_session_of_a_backend_that_names_its_sessions_carries_its_id() {
    let backend = Backend::default();
    let (core, mut client, _project, root, _isolated) = setup(&backend).await;
    backend.record("rec-pin", "pinned", &path(&root), &path(&root));
    let pin = client
        .result("session.bring_in", bring_in("rec-pin", &root))
        .await["id"]
        .clone();
    client
        .result("session.arrange", json!({ "id": pin, "pinned": true }))
        .await;
    drop(client);
    let core = restart_after(core, &backend, |conn| {
        as_written_before_the_change(conn, &[&pin])
    })
    .await;
    let mut client = core.client().await;
    assert_eq!(
        listed_one(&mut client, &pin).await["backend_session_id"],
        "rec-pin"
    );

    backend.records.lock().unwrap().clear();
    assert_eq!(
        listed_one(&mut client, &pin).await["backend_session_id"],
        "rec-pin"
    );
}

/// How a test leaves the app log beside a store from before the change.
#[derive(Clone, Copy, Debug)]
enum AppLogLeft {
    /// The previous app log's name taken by a folder: Core can't read it.
    Unreadable,
    /// The file Core writes the app log to is gone.
    Missing,
}

/// When Core can't read the whole app log on the first start on such a
/// store, because a file of it can't be read or the file Core writes to is
/// missing, it can't tell which sessions Ersa ran, so it forgets none of
/// them, and the change is still made once: a whole read on a later start
/// changes nothing.
// verifies: FLOW-RESUME-SESSION-R38
#[tokio::test(flavor = "multi_thread")]
async fn an_app_log_not_read_whole_forgets_no_session() {
    for left in [AppLogLeft::Unreadable, AppLogLeft::Missing] {
        let backend = Backend::default();
        let (core, mut client, _project, root, _isolated) = setup(&backend).await;
        backend.record("rec-plain", "never touched", &path(&root), &path(&root));
        let plain = client
            .result("session.bring_in", bring_in("rec-plain", &root))
            .await["id"]
            .clone();
        drop(client);
        let data = core.data_dir();
        let core = restart_after(core, &backend, |conn| {
            as_written_before_the_change(conn, &[&plain]);
            match left {
                AppLogLeft::Unreadable => {
                    std::fs::create_dir(data.join("app-log.1.jsonl")).unwrap()
                }
                AppLogLeft::Missing => std::fs::remove_file(data.join("app-log.jsonl")).unwrap(),
            }
        })
        .await;
        let mut client = core.client().await;
        let listed = listed_ids(&mut client).await;
        assert_eq!(listed, std::slice::from_ref(&plain), "{left:?}");
        drop(client);

        // Read whole on the next start, it changes nothing: the change ran.
        if let AppLogLeft::Unreadable = left {
            std::fs::remove_dir(core.data_dir().join("app-log.1.jsonl")).unwrap();
        }
        let core = restart(core, &backend).await;
        let mut client = core.client().await;
        assert_eq!(listed_ids(&mut client).await, [plain], "{left:?}");
    }
}

/// The copies of the store kept beside `db`, by file name.
fn copies_beside(db: &std::path::Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(db.parent().unwrap())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.ends_with(".bak"))
        .collect();
    names.sort();
    names
}

/// The schema version of the store at `db`, and how many sessions it holds.
fn version_and_sessions(db: &std::path::Path) -> (i64, i64) {
    let conn = rusqlite::Connection::open(db).unwrap();
    let version = conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    let sessions = conn
        .query_row("SELECT COUNT(*) FROM sessions", [], |r| r.get(0))
        .unwrap();
    (version, sessions)
}

/// Before R31's change, which deletes what no later Core can rebuild, Core
/// writes one whole copy of the store as it stood, beside it and named for
/// schema 15, replacing a copy of that name; it writes none for a new
/// store and none on a later start, and leaves the copy where it is; and
/// when the copy can't be written it applies no migration. (That no copy
/// is written when only migrations that delete nothing lie ahead is
/// checked in `persistence.rs`, since no such store exists today.)
// verifies: ARCH-CORE-R23
#[tokio::test(flavor = "multi_thread")]
async fn a_copy_of_the_store_is_kept_before_the_change() {
    use ersa_core::persistence::{Store, backup_path};
    let backend = Backend::default();
    let (core, mut client, _project, root, _isolated) = setup(&backend).await;
    let db = core.data_dir().join("ersa.db");
    // A new store: no copy.
    assert_eq!(copies_beside(&db), Vec::<String>::new());
    backend.record("rec-plain", "never touched", &path(&root), &path(&root));
    let plain = client
        .result("session.bring_in", bring_in("rec-plain", &root))
        .await["id"]
        .clone();
    drop(client);
    let TestCore { dir, task, .. } = core;
    task.abort();
    let _ = task.await;

    // The copy's name taken by a folder: no migration is applied.
    as_written_before_the_change(&rusqlite::Connection::open(&db).unwrap(), &[&plain]);
    let copy = backup_path(&db, 15);
    std::fs::create_dir(&copy).unwrap();
    assert!(Store::open_with_app_log(&db, &|_| false).is_err());
    assert_eq!(version_and_sessions(&db), (15, 1));

    // An older copy of that name is replaced by a whole one, written
    // before the change forgets the session.
    std::fs::remove_dir(&copy).unwrap();
    std::fs::write(&copy, b"an older copy").unwrap();
    drop(Store::open_with_app_log(&db, &|_| false).unwrap());
    assert_eq!(version_and_sessions(&db), (16, 0));
    assert_eq!(version_and_sessions(&copy), (15, 1));
    assert_eq!(copies_beside(&db), ["ersa.db.v15.bak"]);

    // A later start writes none, and the copy stays as it was.
    let core = start(&backend, dir).await;
    drop(core.client().await);
    assert_eq!(copies_beside(&db), ["ersa.db.v15.bak"]);
    assert_eq!(version_and_sessions(&copy), (15, 1));
}

/// A first start on such a store whose app log is missing, which stops
/// before the change is made (here, because the copy of the store can't be
/// written), leaves the app log missing; so the next start also reads it as
/// not whole and forgets none of the sessions, those Ersa ran included.
// verifies: FLOW-RESUME-SESSION-R38
#[tokio::test(flavor = "multi_thread")]
async fn a_start_that_stops_before_the_change_leaves_a_missing_app_log_missing() {
    let backend = Backend::default();
    let (core, mut client, _project, root, _isolated) = setup(&backend).await;
    backend.record("rec-plain", "never touched", &path(&root), &path(&root));
    let plain = client
        .result("session.bring_in", bring_in("rec-plain", &root))
        .await["id"]
        .clone();
    drop(client);
    let data = core.data_dir();
    let TestCore { dir, task, .. } = core;
    task.abort();
    let _ = task.await;
    as_written_before_the_change(
        &rusqlite::Connection::open(data.join("ersa.db")).unwrap(),
        &[&plain],
    );
    std::fs::remove_file(data.join("app-log.jsonl")).unwrap();
    let copy = ersa_core::persistence::backup_path(&data.join("ersa.db"), 15);
    std::fs::create_dir(&copy).unwrap();

    let config = support::sealed_config(&data, &support::unique_endpoint(), |_| {});
    let failed = ersa_core::Server::bind_with(config, vec![backend.adapter(fake::BACKEND)]).await;
    assert!(failed.is_err(), "the start stops on the copy");
    assert!(
        !data.join("app-log.jsonl").exists(),
        "the log is still missing"
    );

    std::fs::remove_dir(&copy).unwrap();
    let core = start(&backend, dir).await;
    let mut client = core.client().await;
    assert_eq!(listed_ids(&mut client).await, [plain]);
}
