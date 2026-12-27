//! A session following its conversation (FLOW-RESUME-SESSION-R41; ADR
//! 0042): when the fake backend carries a conversation on under a newer
//! record, `session.list` moves the session Core holds in it there, through
//! the Core API.

mod support;

use std::sync::atomic::Ordering;
use std::time::Duration;

use ersa_adapter::RecordEvent;
use ersa_core::persistence::SessionRow;
use ersa_protocol::events::{BackendPassthrough, Event};
use serde_json::{Value, json};
use support::backend_only::{Backend, ersa_session, listed_times, path, workspaces};
use support::fake::{self, FolderListing};
use support::{Client, TestCore, project, start_with_adapters, tempdir};

/// A Core with the fake backend `backend`, its project, and the project's
/// root workspace.
async fn setup(backend: &Backend) -> (TestCore, Client, Value) {
    let core = start_with_adapters(tempdir(), |_| {}, vec![backend.adapter(fake::BACKEND)]).await;
    let mut client = core.client().await;
    let project = project(&mut client, core.dir.path()).await;
    let root = workspaces(&mut client, &project["id"]).await.remove(0);
    (core, client, root)
}

/// A conversation entry of the fake's record, at `at`.
fn said(id: &str, text: &str, at: &str) -> Vec<RecordEvent> {
    let mut user = fake::recorded_user(id, text);
    user.ts = Some(at.into());
    let mut reply = fake::recorded_reply(id, "done");
    reply.ts = Some(at.into());
    vec![user, reply]
}

/// Record `id` in `folder`, last active at `at`, whose title is `title`.
fn record_at(backend: &Backend, id: &str, title: &str, at: &str, folder: &str) {
    backend.record_of(id, said("m-1", title, at), folder, folder);
}

/// A session Ersa started in `root` and stopped, its record last active at
/// `at` and filed in the root's folder. Returns Core's id and the backend's.
async fn stopped_at(
    core: &TestCore,
    client: &mut Client,
    backend: &Backend,
    root: &Value,
    at: &str,
) -> (String, String) {
    let (id, backend_id) = ersa_session(core, client, root, fake::BACKEND).await;
    record_at(backend, &backend_id, "from ersa", at, &path(root));
    (id.as_str().unwrap().to_string(), backend_id)
}

/// Session `id`'s row as stored.
async fn row_of(core: &TestCore, id: &str) -> SessionRow {
    let rows = core.core().store.sessions().await.unwrap();
    rows.into_iter().find(|row| row.id == id).expect("stored")
}

async fn listed(client: &mut Client, id: &str) -> Value {
    let sessions = client.result("session.list", json!({})).await;
    let found = sessions.as_array().unwrap().iter().find(|s| s["id"] == id);
    found
        .cloned()
        .unwrap_or_else(|| panic!("session {id} listed"))
}

/// Its stored backend id, once `session.list` has answered.
async fn on_after_list(core: &TestCore, client: &mut Client, id: &str) -> String {
    client.result("session.list", json!({})).await;
    let row = row_of(core, id).await;
    row.backend_session_id.expect("a backend id")
}

/// A stopped session moves to the record that carries its conversation on
/// when Core lists it: its backend id, in the store, in `session.list` and
/// on a `session.tile`, becomes that record's, and so its title; everything
/// else Core stores of it stays, its arrangement and requested values
/// included. One listing of the folder serves every session there, and
/// neither record is offered on the Resume list.
// verifies: FLOW-RESUME-SESSION-R41
#[tokio::test(flavor = "multi_thread")]
async fn a_stopped_session_moves_to_the_record_that_carries_its_conversation_on() {
    let backend = Backend::default();
    let (core, mut client, root) = setup(&backend).await;
    let folder = path(&root);
    let (moving, moving_from) = stopped_at(
        &core,
        &mut client,
        &backend,
        &root,
        "2026-11-01T09:00:00.000Z",
    )
    .await;
    let (staying, staying_on) = stopped_at(
        &core,
        &mut client,
        &backend,
        &root,
        "2026-11-01T09:00:00.000Z",
    )
    .await;
    // Arranged, so its arrangement is something to keep.
    let section = client
        .result("section.create", json!({ "name": "Kept" }))
        .await;
    client
        .result(
            "session.arrange",
            json!({ "id": moving, "pinned": true, "section_id": section["id"] }),
        )
        .await;
    record_at(
        &backend,
        "rec-next",
        "carried on",
        "2026-11-02T09:00:00.000Z",
        &folder,
    );
    backend.carry_on("rec-next", &[&moving_from]);
    let before = row_of(&core, &moving).await;
    assert!(before.pinned && before.section_id.is_some(), "{before:#?}");
    let listings = backend.listings_of(&folder).len();
    client.clear_notifications();

    let session = listed(&mut client, &moving).await;

    assert_eq!(session["backend_session_id"], "rec-next", "{session:#}");
    assert_eq!(session["title"], "carried on", "{session:#}");
    assert_eq!(session["workspace_id"], root["id"], "{session:#}");
    assert_eq!(
        row_of(&core, &moving).await,
        SessionRow {
            backend_session_id: Some("rec-next".into()),
            ..before
        }
    );
    let tile = client
        .notification_where(|n| {
            n["method"] == "session.tile"
                && n["params"]["session_id"] == moving.as_str()
                && n["params"]["backend_session_id"] == "rec-next"
        })
        .await;
    assert_eq!(tile["params"]["backend_session_id"], "rec-next");
    // The other session's record carries nothing on: it stays. Both were
    // served by one listing of their folder.
    assert_eq!(
        row_of(&core, &staying).await.backend_session_id,
        Some(staying_on)
    );
    assert_eq!(backend.listings_of(&folder).len(), listings + 1);
    // Neither record of the conversation is offered.
    let outside = client.result("session.list_outside", json!({})).await;
    let offered: Vec<&Value> = outside["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| &s["backend_session_id"])
        .collect();
    assert!(
        !offered.contains(&&json!("rec-next")) && !offered.contains(&&json!(moving_from)),
        "{outside:#}"
    );
}

/// A running session does not move, since its own process writes its
/// record; it moves at the first listing after it stops.
// verifies: FLOW-RESUME-SESSION-R41
#[tokio::test(flavor = "multi_thread")]
async fn a_running_session_moves_only_once_it_has_stopped() {
    let backend = Backend::default();
    let (core, mut client, root) = setup(&backend).await;
    let folder = path(&root);
    let session = client
        .result(
            "session.create",
            json!({ "workspace_id": root["id"], "backend": fake::BACKEND }),
        )
        .await;
    let id = session["id"].as_str().unwrap().to_string();
    client
        .result("session.send", json!({ "id": id, "text": "from ersa" }))
        .await;
    let from = row_of(&core, &id).await.backend_session_id.unwrap();
    // A record that reads as the session's own does, so that what tells a
    // window of the move is the move alone.
    let same = backend.records.lock().unwrap()[&from].clone();
    backend.record_of("rec-next", same, &folder, &folder);
    backend.carry_on("rec-next", &[&from]);

    assert_eq!(on_after_list(&core, &mut client, &id).await, from);

    client.result("session.stop", json!({ "id": id })).await;
    // Core reads the record's title after the stop's answer, and a tile
    // carries it: then nothing is left to tell a window but the move.
    tokio::time::timeout(
        Duration::from_secs(10),
        client.notification_where(|n| {
            n["method"] == "session.tile"
                && n["params"]["session_id"] == id.as_str()
                && n["params"]["title"] == "from ersa"
        }),
    )
    .await
    .expect("a tile with the record's title");
    assert_eq!(on_after_list(&core, &mut client, &id).await, "rec-next");
    let tile = tokio::time::timeout(
        Duration::from_secs(10),
        client.notification_where(|n| {
            n["method"] == "session.tile"
                && n["params"]["session_id"] == id.as_str()
                && n["params"]["backend_session_id"] == "rec-next"
        }),
    )
    .await
    .expect("a tile for the move");
    assert_eq!(tile["params"]["title"], "from ersa");
}

/// Of several records carrying one session's conversation on, it moves to
/// the one last active latest, whatever their ids. A record that can't be
/// read, or holds no conversation entry, counts as earlier than one that
/// can; of two tied, the lowest id is taken. Times are compared as times:
/// one with a fraction is later than the same second without.
// verifies: FLOW-RESUME-SESSION-R43
#[tokio::test(flavor = "multi_thread")]
async fn of_records_carrying_one_on_the_one_last_active_latest_is_taken() {
    let backend = Backend::default();
    let (core, mut client, root) = setup(&backend).await;
    let folder = path(&root);
    let at = "2026-11-01T09:00:00.000Z";
    let (earlier_day, later_day) = ("2026-11-02T09:00:00.000Z", "2026-11-03T09:00:00.000Z");
    let mut sessions = Vec::new();
    for _ in 0..5 {
        sessions.push(stopped_at(&core, &mut client, &backend, &root, at).await);
    }
    // 0: the later is the higher id. 1: the lower id can't be read. 2: the
    // lower id holds no conversation entry. 3: the two tied. 4: the later is
    // the higher id, and sorts first as text.
    let pairs = [
        ("rec-0a", earlier_day, "rec-0b", later_day),
        ("rec-1a", later_day, "rec-1b", earlier_day),
        ("rec-2a", later_day, "rec-2b", earlier_day),
        ("rec-3a", earlier_day, "rec-3b", earlier_day),
        (
            "rec-4a",
            "2026-11-02T09:00:01Z",
            "rec-4b",
            "2026-11-02T09:00:01.500Z",
        ),
    ];
    for ((_, from), (lower, lower_at, higher, higher_at)) in sessions.iter().zip(pairs) {
        record_at(&backend, lower, "one", lower_at, &folder);
        record_at(&backend, higher, "two", higher_at, &folder);
        backend.carry_on(lower, &[from]);
        backend.carry_on(higher, &[from]);
    }
    backend.unreadable.lock().unwrap().insert("rec-1a".into());
    let entry_free = RecordEvent {
        message_id: None,
        ts: Some(later_day.into()),
        backend_version: Some("1.0".into()),
        event: Event::BackendPassthrough(BackendPassthrough {
            backend: fake::BACKEND.into(),
            kind: "file-history-snapshot".into(),
            payload: json!({}),
        }),
    };
    backend.record_of("rec-2a", vec![entry_free], &folder, &folder);

    client.result("session.list", json!({})).await;

    let moved_to = ["rec-0b", "rec-1b", "rec-2b", "rec-3a", "rec-4b"];
    for (n, (id, _)) in sessions.iter().enumerate() {
        let now = row_of(&core, id).await.backend_session_id.unwrap();
        assert_eq!(now, moved_to[n], "case {n}");
    }
}

/// A record gone between the listing and the read of when it was last
/// active is no target: the session moves to one still there, and with
/// none left it does not move.
// verifies: FLOW-RESUME-SESSION-R43
#[tokio::test(flavor = "multi_thread")]
async fn a_record_gone_since_the_listing_is_no_target() {
    let backend = Backend::default();
    let (core, mut client, root) = setup(&backend).await;
    let folder = path(&root);
    let at = "2026-11-01T09:00:00.000Z";
    let (one_left, one_left_on) = stopped_at(&core, &mut client, &backend, &root, at).await;
    let (none_left, none_left_on) = stopped_at(&core, &mut client, &backend, &root, at).await;
    // The gone one is the later, so only its going makes the other the one.
    record_at(
        &backend,
        "rec-a",
        "gone",
        "2026-11-03T09:00:00.000Z",
        &folder,
    );
    record_at(
        &backend,
        "rec-b",
        "left",
        "2026-11-02T09:00:00.000Z",
        &folder,
    );
    record_at(
        &backend,
        "rec-c",
        "gone",
        "2026-11-02T09:00:00.000Z",
        &folder,
    );
    backend.carry_on("rec-a", &[&one_left_on]);
    backend.carry_on("rec-b", &[&one_left_on]);
    backend.carry_on("rec-c", &[&none_left_on]);
    let listed = backend.listings_of(&folder).len();

    // The folder is read, then held; the two records go meanwhile.
    let gate = backend.hold(&folder);
    let listing = client.request("session.list", json!({})).await;
    listed_times(&backend, &folder, listed + 1).await;
    for gone in ["rec-a", "rec-c"] {
        backend.records.lock().unwrap().remove(gone);
    }
    drop(gate);
    client.response(listing).await;

    let now = |id: &str| {
        let core = core.core();
        let id = id.to_string();
        async move {
            let rows = core.store.sessions().await.unwrap();
            let row = rows.into_iter().find(|row| row.id == id).unwrap();
            row.backend_session_id.unwrap()
        }
    };
    assert_eq!(now(&one_left).await, "rec-b");
    assert_eq!(now(&none_left).await, none_left_on);
}

/// Of the sessions Core holds in one conversation, only the one whose
/// record was last active latest moves, and the others stay where they
/// are. A record that is gone, holds no conversation entry, or can't be
/// read counts as earlier than one that can; of two tied, the one Core
/// stored first moves.
// verifies: FLOW-RESUME-SESSION-R41
#[tokio::test(flavor = "multi_thread")]
async fn of_held_sessions_in_one_conversation_the_one_used_last_moves() {
    let backend = Backend::default();
    let (core, mut client, root) = setup(&backend).await;
    let folder = path(&root);
    let (early, late) = ("2026-11-01T09:00:00.000Z", "2026-11-01T10:00:00.000Z");
    // Five conversations, each held by two sessions, the first stored first.
    let mut pairs = Vec::new();
    for _ in 0..5 {
        let first = stopped_at(&core, &mut client, &backend, &root, early).await;
        let second = stopped_at(&core, &mut client, &backend, &root, early).await;
        pairs.push((first, second));
    }
    // 0: the second used later. 1: the second's record gone. 2: the second's
    // record holds no conversation entry. 3: the second's record can't be
    // read. 4: the two tied.
    record_at(&backend, &pairs[0].1.1, "from ersa", late, &folder);
    backend.records.lock().unwrap().remove(&pairs[1].1.1);
    let bookkeeping = RecordEvent {
        message_id: None,
        ts: Some(late.into()),
        backend_version: Some("1.0".into()),
        event: Event::BackendPassthrough(BackendPassthrough {
            backend: fake::BACKEND.into(),
            kind: "file-history-snapshot".into(),
            payload: json!({}),
        }),
    };
    backend.record_of(&pairs[2].1.1, vec![bookkeeping], &folder, &folder);
    backend
        .unreadable
        .lock()
        .unwrap()
        .insert(pairs[3].1.1.clone());
    for (n, (first, second)) in pairs.iter().enumerate() {
        let next = format!("rec-next-{n}");
        record_at(
            &backend,
            &next,
            "carried on",
            "2026-11-02T09:00:00.000Z",
            &folder,
        );
        backend.carry_on(&next, &[&first.1, &second.1]);
    }

    client.result("session.list", json!({})).await;

    let moved = [false, true, true, true, true];
    for (n, ((first, first_on), (second, second_on))) in pairs.iter().enumerate() {
        let next = format!("rec-next-{n}");
        let (first_now, second_now) = (
            row_of(&core, first).await.backend_session_id.unwrap(),
            row_of(&core, second).await.backend_session_id.unwrap(),
        );
        if moved[n] {
            assert_eq!((&first_now, &second_now), (&next, second_on), "case {n}");
        } else {
            assert_eq!((&first_now, &second_now), (first_on, &next), "case {n}");
        }
    }
}

/// Two listings at once, from two windows or a window and the sweep: the
/// second waits for the first to finish with the folder and then reads it
/// afresh, so only the session used last moves, the other stays, and the
/// second answers with the move made.
// verifies: FLOW-RESUME-SESSION-R41
#[tokio::test(flavor = "multi_thread")]
async fn of_two_listings_at_once_one_chooses_and_only_the_session_used_last_moves() {
    let backend = Backend::default();
    let (core, mut client, root) = setup(&backend).await;
    let mut other = core.client().await;
    let folder = path(&root);
    let (first, first_on) = stopped_at(
        &core,
        &mut client,
        &backend,
        &root,
        "2026-11-01T09:00:00.000Z",
    )
    .await;
    let (used_last, used_last_on) = stopped_at(
        &core,
        &mut client,
        &backend,
        &root,
        "2026-11-01T10:00:00.000Z",
    )
    .await;
    record_at(
        &backend,
        "rec-next",
        "carried on",
        "2026-11-02T09:00:00.000Z",
        &folder,
    );
    backend.carry_on("rec-next", &[&first_on, &used_last_on]);

    // The first listing reads the folder, then waits on its first read of
    // when a record was last active; the second begins meanwhile.
    let gate = backend.summary_gate.lock().await;
    let read = backend.stats.summaries.load(Ordering::SeqCst);
    let listing = client.request("session.list", json!({})).await;
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while backend.stats.summaries.load(Ordering::SeqCst) == read {
        assert!(std::time::Instant::now() < deadline, "never read");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let second = other.request("session.list", json!({})).await;
    // Long enough for a second listing that did not wait to read and choose.
    tokio::time::sleep(Duration::from_millis(500)).await;

    drop(gate);
    client.response(listing).await;
    let answer = other.response(second).await;
    assert_eq!(
        row_of(&core, &first).await.backend_session_id.unwrap(),
        first_on
    );
    assert_eq!(
        row_of(&core, &used_last).await.backend_session_id.unwrap(),
        "rec-next"
    );
    let listed = answer["result"].as_array().unwrap();
    let moved = listed
        .iter()
        .find(|s| s["id"] == used_last.as_str())
        .unwrap();
    assert_eq!(moved["backend_session_id"], "rec-next", "{answer:#}");
}

/// No session moves onto a record Core holds a session for.
// verifies: FLOW-RESUME-SESSION-R41
#[tokio::test(flavor = "multi_thread")]
async fn no_session_moves_onto_a_record_core_holds() {
    let backend = Backend::default();
    let (core, mut client, root) = setup(&backend).await;
    let at = "2026-11-01T09:00:00.000Z";
    let (earlier, earlier_on) = stopped_at(&core, &mut client, &backend, &root, at).await;
    let (later, later_on) = stopped_at(&core, &mut client, &backend, &root, at).await;
    backend.carry_on(&later_on, &[&earlier_on]);

    assert_eq!(
        on_after_list(&core, &mut client, &earlier).await,
        earlier_on
    );
    assert_eq!(
        row_of(&core, &later).await.backend_session_id,
        Some(later_on)
    );
}

/// A listing that fails moves nothing, and nor does one that does not
/// answer within its 5 seconds, which `session.list` waits no longer for;
/// the next listing that answers moves the session.
// verifies: FLOW-RESUME-SESSION-R41
#[tokio::test]
async fn a_listing_that_fails_or_does_not_answer_moves_nothing() {
    let backend = Backend::default();
    let (core, mut client, root) = setup(&backend).await;
    let folder = path(&root);
    let (id, from) = stopped_at(
        &core,
        &mut client,
        &backend,
        &root,
        "2026-11-01T09:00:00.000Z",
    )
    .await;
    record_at(
        &backend,
        "rec-next",
        "carried on",
        "2026-11-02T09:00:00.000Z",
        &folder,
    );
    backend.carry_on("rec-next", &[&from]);

    let fails = FolderListing::Fails;
    backend
        .folders
        .lock()
        .unwrap()
        .insert(folder.clone(), fails);
    assert_eq!(on_after_list(&core, &mut client, &id).await, from);

    let gate = backend.hold(&folder);
    tokio::time::pause();
    let began = tokio::time::Instant::now();
    assert_eq!(on_after_list(&core, &mut client, &id).await, from);
    let took = began.elapsed();
    assert!(
        took >= Duration::from_secs(5) && took < Duration::from_secs(6),
        "{took:?}"
    );
    tokio::time::resume();

    drop(gate);
    backend.folders.lock().unwrap().remove(&folder);
    // The listing still under way ends once let go; until then the folder
    // is not listed again.
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while on_after_list(&core, &mut client, &id).await != "rec-next" {
        assert!(std::time::Instant::now() < deadline, "never moved");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// Deleting a session that followed its conversation deletes the record it
/// is on, the conversation's current record, and no earlier one; the
/// earlier record, no longer carried on by any record, is offered on the
/// Resume list again with the conversation as it stood there.
// verifies: FLOW-ARCHIVE-DELETE-SESSION-R16
#[tokio::test(flavor = "multi_thread")]
async fn delete_deletes_the_current_record_alone() {
    let backend = Backend::default();
    let (core, mut client, root) = setup(&backend).await;
    let folder = path(&root);
    let (id, first) = stopped_at(
        &core,
        &mut client,
        &backend,
        &root,
        "2026-11-01T09:00:00.000Z",
    )
    .await;
    record_at(
        &backend,
        "rec-next",
        "carried on",
        "2026-11-02T09:00:00.000Z",
        &folder,
    );
    backend.carry_on("rec-next", &[&first]);
    assert_eq!(on_after_list(&core, &mut client, &id).await, "rec-next");

    client.result("session.delete", json!({ "id": id })).await;

    let records = backend.records.lock().unwrap().clone();
    assert!(
        !records.contains_key("rec-next"),
        "the current record stays"
    );
    assert!(records.contains_key(&first), "the earlier record went");
    assert_eq!(backend.stats.record_deletes.load(Ordering::SeqCst), 1);
    let outside = client.result("session.list_outside", json!({})).await;
    let offered: Vec<&Value> = outside["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| &s["backend_session_id"])
        .collect();
    assert_eq!(offered, [&json!(first)], "{outside:#}");
}

/// `session.list` says whether anything of a session's conversation stays
/// with the backend once the session is deleted: whether the adapter, in
/// Core's latest listing of its folder, reported earlier records with the
/// session's record. False when it reported none, true once it reports
/// some, and absent while Core does not know: for a folder not listed yet,
/// after a listing that failed, and for a session whose record the listing
/// holds only as another's earlier record.
// verifies: FLOW-ARCHIVE-DELETE-SESSION-R17
#[tokio::test(flavor = "multi_thread")]
async fn session_list_says_whether_earlier_records_stay() {
    let backend = Backend::default();
    let (core, mut client, root) = setup(&backend).await;
    let folder = path(&root);
    let (id, first) = stopped_at(
        &core,
        &mut client,
        &backend,
        &root,
        "2026-11-01T09:00:00.000Z",
    )
    .await;
    // Running, no session there is listed: nothing is known yet.
    let running = client
        .result(
            "session.create",
            json!({ "workspace_id": root["id"], "backend": fake::BACKEND }),
        )
        .await;
    let running = running["id"].as_str().unwrap().to_string();
    client
        .result("session.send", json!({ "id": running, "text": "busy" }))
        .await;
    // Read in process, before any listing of the folder.
    let unlisted = serde_json::to_value(core.core().sessions.list()).unwrap();
    let before = unlisted
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id.as_str())
        .unwrap();
    assert!(before.get("has_earlier_records").is_none(), "{before:#}");

    // Listed, with no earlier records.
    let session = listed(&mut client, &id).await;
    assert_eq!(session["has_earlier_records"], false, "{session:#}");

    // The backend carried it on: the session moves, and its new record has
    // the old one as an earlier record.
    record_at(
        &backend,
        "rec-next",
        "carried on",
        "2026-11-02T09:00:00.000Z",
        &folder,
    );
    backend.carry_on("rec-next", &[&first]);
    let session = listed(&mut client, &id).await;
    assert_eq!(session["backend_session_id"], "rec-next", "{session:#}");
    assert_eq!(session["has_earlier_records"], true, "{session:#}");

    // A listing that fails leaves it not known, until one answers again.
    backend
        .folders
        .lock()
        .unwrap()
        .insert(folder.clone(), FolderListing::Fails);
    let session = listed(&mut client, &id).await;
    assert!(session.get("has_earlier_records").is_none(), "{session:#}");
    backend.folders.lock().unwrap().remove(&folder);
    let session = listed(&mut client, &id).await;
    assert_eq!(session["has_earlier_records"], true, "{session:#}");
}

/// Of two sessions in one conversation, the one on the earlier record stays
/// there while the other holds the current record: the listing holds its
/// record only as the other's earlier record, so whether it has earlier
/// records of its own is not known, and the other's are.
// verifies: FLOW-ARCHIVE-DELETE-SESSION-R17
#[tokio::test(flavor = "multi_thread")]
async fn a_session_on_an_earlier_record_another_holds_is_not_known() {
    let backend = Backend::default();
    let (core, mut client, root) = setup(&backend).await;
    let (earlier, first) = stopped_at(
        &core,
        &mut client,
        &backend,
        &root,
        "2026-11-01T09:00:00.000Z",
    )
    .await;
    let (current, second) = stopped_at(
        &core,
        &mut client,
        &backend,
        &root,
        "2026-11-02T09:00:00.000Z",
    )
    .await;
    backend.carry_on(&second, &[&first]);

    let session = listed(&mut client, &earlier).await;
    assert_eq!(session["backend_session_id"], first.as_str(), "{session:#}");
    assert!(session.get("has_earlier_records").is_none(), "{session:#}");
    let session = listed(&mut client, &current).await;
    assert_eq!(session["has_earlier_records"], true, "{session:#}");
}

/// When a list can't have its folder's turn in time, because another list
/// is following that folder's sessions, what Core knew of their earlier
/// records is no longer known: it says nothing of them rather than what an
/// earlier listing said.
// verifies: FLOW-ARCHIVE-DELETE-SESSION-R17
#[tokio::test(flavor = "multi_thread")]
async fn a_list_that_could_not_have_the_folders_turn_says_nothing_of_earlier_records() {
    let backend = Backend::default();
    let core = start_with_adapters(
        tempdir(),
        |config| config.follow_turn_limit = Duration::from_millis(200),
        vec![backend.adapter(fake::BACKEND)],
    )
    .await;
    let mut client = core.client().await;
    let project = project(&mut client, core.dir.path()).await;
    let root = workspaces(&mut client, &project["id"]).await.remove(0);
    let folder = path(&root);
    let (id, first) = stopped_at(
        &core,
        &mut client,
        &backend,
        &root,
        "2026-11-01T09:00:00.000Z",
    )
    .await;
    record_at(
        &backend,
        "rec-next",
        "carried on",
        "2026-11-02T09:00:00.000Z",
        &folder,
    );
    backend.carry_on("rec-next", &[&first]);
    let session = listed(&mut client, &id).await;
    assert_eq!(session["has_earlier_records"], true, "{session:#}");

    // A window's list has the folder's turn, and its listing waits.
    let gate = backend.hold(&folder);
    let listings = backend.listings_of(&folder).len();
    let mut window = core.client().await;
    let holding = window.request("session.list", json!({})).await;
    listed_times(&backend, &folder, listings + 1).await;

    let session = listed(&mut client, &id).await;
    assert!(session.get("has_earlier_records").is_none(), "{session:#}");

    drop(gate);
    window.response(holding).await;
}

/// A session that follows its conversation to a newer record keeps the date
/// the conversation began: its earlier record's first entry, not the newer
/// record's, also while the earlier record can't be read as it moves.
// verifies: FLOW-RESUME-SESSION-R44
#[tokio::test(flavor = "multi_thread")]
async fn a_moved_session_keeps_the_date_its_conversation_began() {
    let backend = Backend::default();
    let (core, mut client, root) = setup(&backend).await;
    let folder = path(&root);
    let (id, first) = stopped_at(
        &core,
        &mut client,
        &backend,
        &root,
        "2026-11-01T09:00:00.000Z",
    )
    .await;
    let session = listed(&mut client, &id).await;
    assert_eq!(session["created_at"], "2026-11-01T09:00:00.000Z");
    record_at(
        &backend,
        "rec-next",
        "carried on",
        "2026-11-02T09:00:00.000Z",
        &folder,
    );
    backend.carry_on("rec-next", &[&first]);
    // Unreadable as the session moves: the date it was last given stays.
    backend.unreadable.lock().unwrap().insert(first.clone());

    let session = listed(&mut client, &id).await;

    assert_eq!(session["backend_session_id"], "rec-next", "{session:#}");
    assert_eq!(
        session["created_at"], "2026-11-01T09:00:00.000Z",
        "{session:#}"
    );
    // Read once more, the earlier record dates it.
    backend.unreadable.lock().unwrap().clear();
    let session = listed(&mut client, &id).await;
    assert_eq!(
        session["created_at"], "2026-11-01T09:00:00.000Z",
        "{session:#}"
    );
}

/// A session on a record that carries on a conversation begun in an earlier
/// record dates from that record's first entry, and the change of date is
/// sent on a `session.tile`. While the earlier record can't be read, the
/// date stays; once the backend no longer has it, it no longer counts.
// verifies: FLOW-RESUME-SESSION-R44
#[tokio::test(flavor = "multi_thread")]
async fn a_session_dates_from_the_first_entry_of_its_earlier_records() {
    let backend = Backend::default();
    let (core, mut client, root) = setup(&backend).await;
    let folder = path(&root);
    let (id, own) = stopped_at(
        &core,
        &mut client,
        &backend,
        &root,
        "2026-11-05T09:00:00.000Z",
    )
    .await;
    let session = listed(&mut client, &id).await;
    assert_eq!(session["created_at"], "2026-11-05T09:00:00.000Z");
    // The backend reports a record no session holds as its earlier record,
    // as for a session brought in on a record that carries one on.
    record_at(
        &backend,
        "rec-old",
        "begun",
        "2026-11-01T09:00:00.000Z",
        &folder,
    );
    backend.carry_on(&own, &["rec-old"]);
    client.clear_notifications();

    let session = listed(&mut client, &id).await;
    assert_eq!(session["backend_session_id"], own.as_str(), "{session:#}");
    assert_eq!(
        session["created_at"], "2026-11-01T09:00:00.000Z",
        "{session:#}"
    );
    let redated = client.notification_where(|n| {
        n["method"] == "session.tile"
            && n["params"]["session_id"] == id.as_str()
            && n["params"]["created_at"] == "2026-11-01T09:00:00.000Z"
    });
    let tile = tokio::time::timeout(Duration::from_secs(30), redated)
        .await
        .expect("a session.tile carrying the new date");
    assert_eq!(tile["params"]["backend_session_id"], own.as_str());

    // Unreadable: the date it last gave stays.
    backend.unreadable.lock().unwrap().insert("rec-old".into());
    let session = listed(&mut client, &id).await;
    assert_eq!(
        session["created_at"], "2026-11-01T09:00:00.000Z",
        "{session:#}"
    );

    // Gone: it no longer counts, though the backend still reports it.
    backend.unreadable.lock().unwrap().clear();
    backend.records.lock().unwrap().remove("rec-old");
    let session = listed(&mut client, &id).await;
    assert_eq!(
        session["created_at"], "2026-11-05T09:00:00.000Z",
        "{session:#}"
    );
}
