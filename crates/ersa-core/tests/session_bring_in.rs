//! `session.bring_in` (FLOW-RESUME-SESSION, step 6; ADR 0044): a backend-only
//! session the fake backend holds for a workspace's folder made one of
//! Core's, through the Core API. The fake names its sessions itself, so its
//! id is carried from the moment the session is brought in (R32).

mod support;

use std::sync::atomic::Ordering;
use std::time::Duration;

use ersa_core::admission::Report;
use serde_json::{Value, json};
use support::backend_only::{Backend, ersa_session, held, listed_times, path, workspaces};
use support::fake::{self, FolderListing};
use support::{Client, TestCore, kind, listed, project, shut_down, start_with_adapters, tempdir};

/// A Core with the fake backend, a project with an isolated workspace, and
/// both workspaces, root first.
async fn setup() -> (Backend, TestCore, Client, Value, Value) {
    let backend = Backend::default();
    let core = start_with_adapters(tempdir(), |_| {}, vec![backend.adapter(fake::BACKEND)]).await;
    let mut client = core.client().await;
    let project = project(&mut client, core.dir.path()).await;
    client
        .result("workspace.create", json!({ "project_id": project["id"] }))
        .await;
    let [root, isolated] = <[Value; 2]>::try_from(workspaces(&mut client, &project["id"]).await)
        .expect("a root and an isolated workspace");
    (backend, core, client, root, isolated)
}

/// The support's `ersa_session` returns only once Core holds what the
/// session's record says of it, which a read begun after the stop has its
/// answer brings in (#876): what a test then takes as `before` is what Core
/// keeps. With that read held, `ersa_session` is still waiting; let go, it
/// returns with the record's title and first time in Core's list.
#[tokio::test(flavor = "multi_thread")]
async fn ersa_session_returns_once_core_holds_what_the_record_says() {
    let (backend, core, mut client, root, _isolated) = setup().await;
    let summaries = backend.summary_gate.lock().await;
    let read = backend.stats.summaries.load(Ordering::SeqCst);
    let returned = std::sync::atomic::AtomicBool::new(false);
    let make = async {
        let made = ersa_session(&core, &mut client, &root, fake::BACKEND).await;
        returned.store(true, Ordering::SeqCst);
        made
    };
    let hold = async {
        // The record's read has begun, and waits on the gate.
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while backend.stats.summaries.load(Ordering::SeqCst) == read {
            assert!(
                std::time::Instant::now() < deadline,
                "the record was never read"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        // Still waiting while the read is held. The pause only limits how
        // long a regression takes to show: the right code never returns here.
        tokio::time::sleep(Duration::from_millis(200)).await;
        let early = returned.load(Ordering::SeqCst);
        drop(summaries);
        early
    };
    let ((id, _), early) = tokio::join!(make, hold);
    assert!(
        !early,
        "ersa_session returned before Core held the record's summary"
    );
    let (_, listed) = held(&core).await;
    let session = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .unwrap();
    assert_eq!(session["title"], "from ersa", "{session:#}");
    assert_eq!(
        session["created_at"], "2026-11-01T00:00:00.000Z",
        "{session:#}"
    );
}

fn bring_in(backend_id: &str, workspace: &Value) -> Value {
    json!({
        "backend": fake::BACKEND,
        "backend_session_id": backend_id,
        "workspace_id": workspace["id"],
    })
}

async fn offered_ids(client: &mut Client) -> Vec<String> {
    let answer = client.result("session.list_outside", json!({})).await;
    let sessions = answer["sessions"].as_array().unwrap();
    sessions
        .iter()
        .map(|s| s["backend_session_id"].as_str().unwrap().to_string())
        .collect()
}

/// Brought in, a record is a session in the workspace it ran in, stored as
/// one Ersa started is, with none of the user's arrangement and no request
/// of Core's, its backend not started; it is answered as `session.list`
/// lists it, carrying the id the backend named it by; a window that did not
/// ask learns of it from a `session.tile`; it is no longer offered as a
/// backend-only session; and it keeps its Ersa id across a restart of Core.
// verifies: FLOW-RESUME-SESSION-R26
// verifies: FLOW-RESUME-SESSION-R32
// verifies: PROTO-CORE-API-R188
#[tokio::test(flavor = "multi_thread")]
async fn a_record_brought_in_is_a_session_like_one_ersa_started_and_nothing_starts() {
    let (backend, core, mut client, root, isolated) = setup().await;
    backend.record(
        "rec-1",
        "from the terminal",
        &path(&isolated),
        &path(&isolated),
    );
    backend.record("rec-2", "left outside", &path(&root), &path(&root));
    let mut other_window = core.client().await;
    other_window.clear_notifications();

    let session = client
        .result("session.bring_in", bring_in("rec-1", &isolated))
        .await;
    let id = session["id"].as_str().unwrap().to_string();

    assert_eq!(session["workspace_id"], isolated["id"]);
    assert_eq!(session["backend"], fake::BACKEND);
    assert_eq!(session["backend_session_id"], "rec-1");
    assert_eq!(session["title"], "from the terminal");
    assert_eq!(session["created_at"], "2026-11-01T00:00:00.000Z");
    // Not running.
    let state = session["state"].as_str().unwrap();
    assert!(
        !["starting", "running", "idle", "waiting_user"].contains(&state),
        "{session:#}"
    );
    for (field, value) in [
        ("pinned", json!(false)),
        ("archived", json!(false)),
        ("unseen", json!(false)),
    ] {
        assert_eq!(session[field], value, "{field}: {session:#}");
    }
    // No starting session either: only `start_session` gives one
    // (PROTO-CORE-API-R188).
    for absent in [
        "section_id",
        "started_by",
        "model_request",
        "deleting",
        "sending",
    ] {
        assert!(session.get(absent).is_none(), "{absent}: {session:#}");
    }
    // No backend started for it.
    assert_eq!(backend.stats.starts.load(Ordering::SeqCst), 0);

    // Stored with what finds it again and nothing else: no arrangement, no
    // request of Core's.
    let rows = core.core().store.sessions().await.unwrap();
    let row = rows.iter().find(|row| row.id == id).expect("its row");
    assert_eq!(row.backend_session_id.as_deref(), Some("rec-1"));
    assert_eq!(row.workspace_id, isolated["id"]);
    assert_eq!(row.cwd, path(&isolated));
    assert_eq!(row.host_id, "local");
    let requests = (
        &row.mode,
        &row.model,
        &row.effort,
        &row.permission_mode,
        &row.model_at,
        &row.effort_at,
        &row.permission_mode_at,
    );
    assert_eq!(requests, (&None, &None, &None, &None, &None, &None, &None));
    assert!(!row.pinned && !row.archived && !row.unseen && row.section_id.is_none());
    assert!(row.deleting.is_none() && row.forked_from.is_none());

    // Another window hears of it.
    let tile = other_window
        .notification_where(|n| n["method"] == "session.tile" && n["params"]["session_id"] == id)
        .await;
    assert_eq!(tile["params"]["backend_session_id"], "rec-1");
    assert_eq!(tile["params"]["title"], "from the terminal");

    // As `session.list` lists it, and no longer offered as a backend-only one.
    assert_eq!(offered_ids(&mut client).await, ["rec-2"]);
    // But for what the listing that `session.list` makes first learns of the
    // record's earlier records, which the bring-in's answer could not know.
    let mut again = listed(&mut client, &id).await.expect("listed");
    assert_eq!(again["has_earlier_records"], false, "{again:#}");
    again.as_object_mut().unwrap().remove("has_earlier_records");
    assert_eq!(again, session);

    // Closed and opened again, Core has it under the same id.
    let dir = shut_down(core).await;
    let core = start_with_adapters(dir, |_| {}, vec![backend.adapter(fake::BACKEND)]).await;
    let mut client = core.client().await;
    let again = listed(&mut client, &id)
        .await
        .expect("listed after a restart");
    assert_eq!(again["backend_session_id"], "rec-1");
    assert_eq!(again["workspace_id"], isolated["id"]);
    assert_eq!(again["title"], "from the terminal");
}

/// Once brought in, the session resumes when the user resumes it or writes
/// to it, in the folder it ran in, continuing its record, as any session
/// that is not running does (FLOW-RESUME-SESSION-R01, R02); and
/// `session.list` adds what it added before beside it.
// verifies: FLOW-RESUME-SESSION-R26
#[tokio::test(flavor = "multi_thread")]
async fn a_session_brought_in_resumes_in_its_folder_when_written_to() {
    let (backend, core, mut client, root, isolated) = setup().await;
    backend.record(
        "rec-1",
        "from the terminal",
        &path(&isolated),
        &path(&isolated),
    );
    let session = client
        .result("session.bring_in", bring_in("rec-1", &isolated))
        .await;
    let id = session["id"].clone();

    client.result("session.resume", json!({ "id": id })).await;
    let started = backend.stats.started(1).await;
    assert_eq!(started[0].cwd, path(&isolated));
    assert_eq!(started[0].resume.as_deref(), Some("rec-1"));
    client.result("session.stop", json!({ "id": id })).await;

    client
        .result("session.send", json!({ "id": id, "text": "and now" }))
        .await;
    let started = backend.stats.started(2).await;
    assert_eq!(started[1].cwd, path(&isolated));
    assert_eq!(started[1].resume.as_deref(), Some("rec-1"));
    client.result("session.stop", json!({ "id": id })).await;

    // `session.list` lists the one brought in once, and adds no record the
    // backend holds (FLOW-RESUME-SESSION-R24).
    backend.record("rec-2", "found", &path(&root), &path(&root));
    let sessions = client.result("session.list", json!({})).await;
    let sessions = sessions.as_array().unwrap();
    let of = |backend_id: &str| {
        sessions
            .iter()
            .filter(|s| s["backend_session_id"] == backend_id)
            .count()
    };
    assert_eq!((of("rec-1"), of("rec-2")), (1, 0), "{sessions:#?}");
    drop(core);
}

/// R171's refusals through the socket, each with its `kind` and `detail`,
/// the first that applies winning, and each storing and starting nothing.
// verifies: PROTO-CORE-API-R171
#[tokio::test(flavor = "multi_thread")]
async fn a_bring_in_is_refused_with_the_first_refusal_that_applies() {
    let (backend, core, mut client, root, isolated) = setup().await;
    backend.record("rec-1", "outside", &path(&root), &path(&root));
    let (ersa_id, ersa_backend_id) = ersa_session(&core, &mut client, &root, fake::BACKEND).await;
    backend.file(&ersa_backend_id, &path(&root), &path(&root));
    let starts = backend.stats.starts.load(Ordering::SeqCst);
    let before = held(&core).await;

    let mut refused = async |params: Value| -> Value {
        let error = client.error("session.bring_in", params).await;
        assert_eq!(held(&core).await, before, "{error:#}");
        assert_eq!(backend.stats.starts.load(Ordering::SeqCst), starts);
        error
    };

    // A backend Core has no adapter for, before a workspace that is not there.
    let missing = json!({
        "backend": "no-such-backend", "backend_session_id": "rec-1", "workspace_id": "w-none",
    });
    assert_eq!(kind(&refused(missing).await), "backend_missing");
    let nowhere = json!({
        "backend": fake::BACKEND, "backend_session_id": "rec-none", "workspace_id": "w-none",
    });
    assert_eq!(kind(&refused(nowhere).await), "not_found");

    // A record Core holds a session for, one Ersa started: its id.
    let error = refused(bring_in(&ersa_backend_id, &root)).await;
    assert_eq!(kind(&error), "invalid_state", "{error:#}");
    assert_eq!(error["data"]["detail"], ersa_id, "{error:#}");

    // A record the folder's listing does not hold: one the backend's own
    // list hides, which a look by its id would find; one that ran in another
    // folder, though the backend files it with this one's; and one of
    // another workspace's folder.
    backend
        .records
        .lock()
        .unwrap()
        .insert("rec-hidden".into(), vec![fake::recorded_user("m-1", "hid")]);
    let elsewhere = format!("{}-other", path(&root));
    backend.record("rec-elsewhere", "elsewhere", &path(&root), &elsewhere);
    backend.record(
        "rec-isolated",
        "isolated",
        &path(&isolated),
        &path(&isolated),
    );
    for not_held in ["rec-hidden", "rec-elsewhere", "rec-isolated", "rec-none"] {
        let error = refused(bring_in(not_held, &root)).await;
        assert_eq!(kind(&error), "not_found", "{not_held}: {error:#}");
    }

    // A folder whose listing fails.
    backend
        .folders
        .lock()
        .unwrap()
        .insert(path(&root), FolderListing::Fails);
    let error = refused(bring_in("rec-1", &root)).await;
    assert_eq!(kind(&error), "permission", "{error:#}");
    backend.folders.lock().unwrap().clear();

    // A workspace that is not `ready`: put away.
    ersa_core::api::put_away_workspace(&core.core(), isolated["id"].as_str().unwrap())
        .await
        .expect("the workspace is put away");
    let before = held(&core).await;
    let error = client
        .error("session.bring_in", bring_in("rec-isolated", &isolated))
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error:#}");
    assert!(error["data"].get("detail").is_none(), "{error:#}");
    assert_eq!(held(&core).await, before);

    // Brought in, a second bring-in of it is answered with its id.
    let brought = client
        .result("session.bring_in", bring_in("rec-1", &root))
        .await;
    let error = client
        .error("session.bring_in", bring_in("rec-1", &root))
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error:#}");
    assert_eq!(error["data"]["detail"], brought["id"], "{error:#}");
}

/// A record that carries on the conversation of a session Core holds is
/// not brought in: Core stores nothing and answers `invalid_state` with
/// that session's id, so the Interface opens the session the person has,
/// whether Ersa started the session or brought it in. R171's refusals come
/// first, and a record whose earlier records no session holds is brought in.
// verifies: PROTO-CORE-API-R186
#[tokio::test(flavor = "multi_thread")]
async fn a_record_of_a_conversation_core_holds_a_session_in_is_answered_with_that_session() {
    let (backend, core, mut client, root, _isolated) = setup().await;
    let (ersa_id, ersa_backend_id) = ersa_session(&core, &mut client, &root, fake::BACKEND).await;
    backend.file(&ersa_backend_id, &path(&root), &path(&root));
    // The backend carried the conversation of Ersa's session on, under a
    // newer record, as Claude Desktop does.
    backend.record("rec-later", "carried on", &path(&root), &path(&root));
    backend.carry_on("rec-later", &[&ersa_backend_id]);
    let starts = backend.stats.starts.load(Ordering::SeqCst);
    let before = held(&core).await;

    let error = client
        .error("session.bring_in", bring_in("rec-later", &root))
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error:#}");
    assert_eq!(error["data"]["detail"], ersa_id, "{error:#}");
    assert_eq!(held(&core).await, before, "nothing stored: {error:#}");
    assert_eq!(backend.stats.starts.load(Ordering::SeqCst), starts);

    // R171's refusals come first: a folder whose listing fails.
    backend
        .folders
        .lock()
        .unwrap()
        .insert(path(&root), FolderListing::Fails);
    let error = client
        .error("session.bring_in", bring_in("rec-later", &root))
        .await;
    assert_eq!(kind(&error), "permission", "{error:#}");
    backend.folders.lock().unwrap().clear();

    // A session brought in holds its conversation the same way.
    backend.record("rec-a", "first", &path(&root), &path(&root));
    let brought = client
        .result("session.bring_in", bring_in("rec-a", &root))
        .await;
    backend.record("rec-b", "first, carried on", &path(&root), &path(&root));
    backend.carry_on("rec-b", &["rec-a"]);
    let before = held(&core).await;
    let error = client
        .error("session.bring_in", bring_in("rec-b", &root))
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error:#}");
    assert_eq!(error["data"]["detail"], brought["id"], "{error:#}");
    assert_eq!(held(&core).await, before, "nothing stored: {error:#}");

    // Earlier records no session holds keep nothing out.
    backend.record("rec-c", "of a gone one", &path(&root), &path(&root));
    backend.carry_on("rec-c", &["rec-gone"]);
    let brought = client
        .result("session.bring_in", bring_in("rec-c", &root))
        .await;
    assert_eq!(brought["backend_session_id"], "rec-c", "{brought:#}");
}

/// While a delete holds the workspace, a bring-in into it is `busy`; and
/// while Core is closing it is answered as `session.create` is.
// verifies: PROTO-CORE-API-R171
#[tokio::test(flavor = "multi_thread")]
async fn a_bring_in_is_busy_while_a_delete_holds_the_workspace_and_refused_while_closing() {
    let (backend, core, mut client, root, _isolated) = setup().await;
    let (deleting, deleting_id) = ersa_session(&core, &mut client, &root, fake::BACKEND).await;
    backend.file(&deleting_id, &path(&root), &path(&root));
    backend.record("rec-1", "outside", &path(&root), &path(&root));

    let stalled = backend.delete_gate.lock().await;
    let mut deleter = core.client().await;
    let delete = deleter
        .request("session.delete", json!({ "id": deleting }))
        .await;
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while backend.stats.record_deletion_calls.load(Ordering::SeqCst) == 0 {
        assert!(
            std::time::Instant::now() < deadline,
            "the delete never began"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let before = held(&core).await;
    let error = client
        .error("session.bring_in", bring_in("rec-1", &root))
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error:#}");
    assert_eq!(error["data"]["detail"], "busy", "{error:#}");
    assert_eq!(held(&core).await, before);
    drop(stalled);
    deleter.response(delete).await;

    // Closing: the same answer `session.create` gets.
    core.core().admission.report(Report::Closing);
    let created = client
        .error(
            "session.create",
            json!({ "workspace_id": root["id"], "backend": fake::BACKEND }),
        )
        .await;
    let before = held(&core).await;
    let error = client
        .error("session.bring_in", bring_in("rec-1", &root))
        .await;
    assert_eq!(kind(&error), kind(&created), "{error:#}");
    assert_eq!(error["message"], created["message"], "{error:#}");
    assert_eq!(held(&core).await, before);
}

/// Of two bring-ins of one record at once, one brings it in and the other is
/// answered as for a record Core holds a session for; the folder is listed
/// once.
// verifies: PROTO-CORE-API-R171
#[tokio::test(flavor = "multi_thread")]
async fn of_two_bring_ins_of_one_record_at_once_one_brings_it_in() {
    let (backend, core, mut client, root, _isolated) = setup().await;
    backend.record("rec-1", "outside", &path(&root), &path(&root));
    let gate = backend.hold(&path(&root));
    let mut second = core.client().await;
    let first_asked = client
        .request("session.bring_in", bring_in("rec-1", &root))
        .await;
    listed_times(&backend, &path(&root), 1).await;
    let second_asked = second
        .request("session.bring_in", bring_in("rec-1", &root))
        .await;
    // The second waits in admission for the first, and lists nothing.
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while core.core().admission.snapshot().held().is_empty() {
        assert!(
            std::time::Instant::now() < deadline,
            "the second never waited"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    drop(gate);

    let first = client.response(first_asked).await;
    let brought = first["result"].clone();
    assert_eq!(brought["backend_session_id"], "rec-1", "{first:#}");
    let answer = second.response(second_asked).await;
    let error = &answer["error"];
    assert_eq!(kind(error), "invalid_state", "{answer:#}");
    assert_eq!(error["data"]["detail"], brought["id"], "{answer:#}");
    assert_eq!(backend.listings_of(&path(&root)).len(), 1);
    let rows = core.core().store.sessions().await.unwrap();
    assert_eq!(rows.len(), 1, "{rows:#?}");
}

/// A record whose summary does not answer in its bound is brought in all the
/// same, untitled, and a window that did not ask still hears of it. Set up
/// on real time, then on tokio's paused clock.
// verifies: FLOW-RESUME-SESSION-R26
#[tokio::test]
async fn a_session_brought_in_whose_record_does_not_answer_is_sent_as_a_tile() {
    let (backend, core, mut client, root, _isolated) = setup().await;
    backend.record("rec-1", "outside", &path(&root), &path(&root));
    let mut other_window = core.client().await;
    other_window.clear_notifications();
    let summaries = backend.summary_gate.lock().await;

    tokio::time::pause();
    let session = client
        .result("session.bring_in", bring_in("rec-1", &root))
        .await;
    assert!(session.get("title").is_none(), "{session:#}");
    let id = session["id"].clone();
    let tile = other_window
        .notification_where(|n| n["method"] == "session.tile" && n["params"]["session_id"] == id)
        .await;
    assert_eq!(tile["params"]["backend_session_id"], "rec-1");
    drop(summaries);
}

/// A folder's listing is given the 5 seconds `session.list_outside` gives
/// it: one that does not answer in that time is `permission`, and one still
/// being listed for an earlier call is `permission` at once, not listed
/// again. Set up on real time, then on tokio's paused clock.
// verifies: PROTO-CORE-API-R171
#[tokio::test]
async fn a_folder_that_does_not_answer_in_5_seconds_or_is_still_listed_is_permission() {
    let (backend, core, mut client, root, _isolated) = setup().await;
    backend.record("rec-1", "outside", &path(&root), &path(&root));
    let gate = backend.hold(&path(&root));
    let before = held(&core).await;

    tokio::time::pause();
    let began = tokio::time::Instant::now();
    let error = client
        .error("session.bring_in", bring_in("rec-1", &root))
        .await;
    let took = began.elapsed();
    assert_eq!(kind(&error), "permission", "{error:#}");
    assert!(took >= Duration::from_secs(5), "answered after {took:?}");
    assert!(
        took < Duration::from_millis(5500),
        "answered after {took:?}"
    );

    let began = tokio::time::Instant::now();
    let error = client
        .error("session.bring_in", bring_in("rec-1", &root))
        .await;
    assert_eq!(kind(&error), "permission", "{error:#}");
    assert!(
        began.elapsed() < Duration::from_secs(5),
        "{:?}",
        began.elapsed()
    );
    assert_eq!(backend.listings_of(&path(&root)).len(), 1);
    assert_eq!(held(&core).await, before);

    // Once the folder answers, the record is brought in.
    tokio::time::resume();
    drop(gate);
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    loop {
        let answer = client
            .call("session.bring_in", bring_in("rec-1", &root))
            .await;
        if answer.get("result").is_some() {
            break;
        }
        assert_eq!(kind(&answer["error"]), "permission", "{answer:#}");
        assert!(std::time::Instant::now() < deadline, "never brought in");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// A record brought in that carries on a conversation begun in an earlier
/// record is answered dated from that record's first entry, as every list
/// after it dates it.
// verifies: FLOW-RESUME-SESSION-R44
#[tokio::test(flavor = "multi_thread")]
async fn a_record_brought_in_dates_from_when_its_conversation_began() {
    let (backend, _core, mut client, _root, isolated) = setup().await;
    let folder = path(&isolated);
    let at = |ts: &str| {
        let mut user = fake::recorded_user("m-1", "carried on");
        user.ts = Some(ts.into());
        vec![user]
    };
    backend.record_of("rec-old", at("2026-11-01T09:00:00.000Z"), &folder, &folder);
    backend.record_of("rec-new", at("2026-11-05T09:00:00.000Z"), &folder, &folder);
    backend.carry_on("rec-new", &["rec-old"]);

    let session = client
        .result("session.bring_in", bring_in("rec-new", &isolated))
        .await;

    assert_eq!(
        session["created_at"], "2026-11-01T09:00:00.000Z",
        "{session:#}"
    );
    let id = session["id"].as_str().unwrap();
    let listed = client.result("session.list", json!({})).await;
    let listed = listed.as_array().unwrap().iter().find(|s| s["id"] == id);
    assert_eq!(listed.unwrap()["created_at"], "2026-11-01T09:00:00.000Z");
}

/// A session nothing has dated yet, its record unread since Core started,
/// is not dated from a placeholder when its earlier record can't be read
/// either: once its own record is read it dates from that, and once the
/// earlier record is read, from when its conversation began.
// verifies: FLOW-RESUME-SESSION-R44
#[tokio::test(flavor = "multi_thread")]
async fn a_session_not_yet_dated_keeps_no_placeholder_while_its_earlier_record_is_unread() {
    let (backend, core, mut client, _root, isolated) = setup().await;
    let folder = path(&isolated);
    let at = |ts: &str| {
        let mut user = fake::recorded_user("m-1", "carried on");
        user.ts = Some(ts.into());
        vec![user]
    };
    backend.record_of("rec-old", at("2026-11-01T09:00:00.000Z"), &folder, &folder);
    backend.record_of("rec-new", at("2026-11-05T09:00:00.000Z"), &folder, &folder);
    backend.carry_on("rec-new", &["rec-old"]);
    let session = client
        .result("session.bring_in", bring_in("rec-new", &isolated))
        .await;
    let id = session["id"].as_str().unwrap().to_string();
    drop(client);

    // Neither record can be read as Core starts again: nothing dates it.
    let dir = shut_down(core).await;
    backend.unreadable.lock().unwrap().insert("rec-new".into());
    backend.unreadable.lock().unwrap().insert("rec-old".into());
    let core = start_with_adapters(dir, |_| {}, vec![backend.adapter(fake::BACKEND)]).await;
    let mut client = core.client().await;
    backend.unreadable.lock().unwrap().remove("rec-new");

    let session = listed(&mut client, &id).await.expect("listed");
    assert_eq!(
        session["created_at"], "2026-11-05T09:00:00.000Z",
        "{session:#}"
    );

    backend.unreadable.lock().unwrap().clear();
    let session = listed(&mut client, &id).await.expect("listed");
    assert_eq!(
        session["created_at"], "2026-11-01T09:00:00.000Z",
        "{session:#}"
    );
}

/// A backend that names a new session on its stream with the record a
/// session Core holds is on, as one that reports one id for two sessions
/// would: Core stores that id for the new session as the backend names it,
/// and changes nothing of the session already on the record.
// verifies: FLOW-RESUME-SESSION-R45
#[tokio::test(flavor = "multi_thread")]
async fn a_backend_naming_a_new_session_with_a_held_record_is_taken_as_it_names_it() {
    let (backend, core, mut client, root, _isolated) = setup().await;
    backend.record("rec-1", "from the terminal", &path(&root), &path(&root));
    let brought = client
        .result("session.bring_in", bring_in("rec-1", &root))
        .await;
    let (rows_before, listed_before) = held(&core).await;
    let of = |rows: &[ersa_core::persistence::SessionRow], id: &Value| {
        rows.iter().find(|row| row.id == *id).cloned()
    };
    let listed_of = |listed: &Value, id: &Value| {
        listed
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == *id)
            .cloned()
    };

    *backend.names_new.lock().unwrap() = Some("rec-1".into());
    let made = client
        .result(
            "session.create",
            json!({ "workspace_id": root["id"], "backend": fake::BACKEND }),
        )
        .await;
    // Stored once the backend has started and named it.
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    loop {
        let (rows, _) = held(&core).await;
        let named = of(&rows, &made["id"]).and_then(|row| row.backend_session_id);
        if named.as_deref() == Some("rec-1") {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "the id the backend named was never stored for the new session"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let (rows, listed) = held(&core).await;
    let made_listed = listed_of(&listed, &made["id"]).unwrap();
    assert_eq!(
        made_listed["backend_session_id"], "rec-1",
        "{made_listed:#}"
    );
    // The session already on the record is as it was.
    assert_eq!(of(&rows, &brought["id"]), of(&rows_before, &brought["id"]));
    assert_eq!(
        listed_of(&listed, &brought["id"]),
        listed_of(&listed_before, &brought["id"])
    );
}
