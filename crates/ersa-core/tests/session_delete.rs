//! `session.delete`, the user's Delete (PROTO-CORE-API, Sessions;
//! FLOW-ARCHIVE-DELETE-SESSION), driven over the socket against temporary
//! git repositories, with the fake backend's record standing in for Claude
//! Code's (support/fake.rs).

mod support;

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use ersa_adapter::OpenElsewhere;
use ersa_core::{Adapter, Gate};
use serde_json::{Value, json};
use support::deleting::{FailingGit, Removal, idle_session, isolated, project, root, token};
use support::fake::{self, FakeAdapter, Records};
use support::log::Log;
use support::{
    Client, LetGo, TestCore, git, git_repo, kind, listed, reached, restarted, shut_down,
    start_with_adapters, tempdir,
};

/// A started Core with `fake` as its backend, and a client.
async fn start(fake: &Arc<FakeAdapter>) -> (TestCore, Client) {
    start_with(fake, |_| {}).await
}

/// [`start`], with `configure` applied to Core's configuration.
async fn start_with(
    fake: &Arc<FakeAdapter>,
    configure: impl FnOnce(&mut ersa_core::CoreConfig),
) -> (TestCore, Client) {
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(fake) as Arc<dyn Adapter>];
    let core = start_with_adapters(tempdir(), configure, adapters).await;
    let client = core.client().await;
    (core, client)
}

/// A stop limit far shorter than Core's own 30 seconds (whose default
/// `core_waits` reads), for a test that lets it run out: a backend that
/// never stops is given up on after it.
const SHORT_STOP_LIMIT: Duration = Duration::from_secs(1);

/// Whether `workspace.list` still lists the workspace.
async fn workspace_listed(client: &mut Client, project: &Value, workspace: &Value) -> bool {
    let workspaces = client
        .result("workspace.list", json!({ "project_id": project["id"] }))
        .await;
    workspaces
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["id"] == workspace["id"])
}

fn branch_exists(repo: &Path, branch: &str) -> bool {
    !git(repo, &["branch", "--list", branch]).trim().is_empty()
}

fn branch_of(workspace: &Value) -> String {
    workspace["vcs_ref"].as_str().unwrap().to_string()
}

/// The backend's own id for the session, which keys its record.
fn backend_ids(records: &Records) -> Vec<String> {
    let mut ids: Vec<String> = records.lock().unwrap().keys().cloned().collect();
    ids.sort();
    ids
}

// verifies: FLOW-ARCHIVE-DELETE-SESSION-R05
// verifies: FLOW-ARCHIVE-DELETE-SESSION-R09
// verifies: PROTO-CORE-API-R35
// verifies: PROTO-CORE-API-R36
#[tokio::test(flavor = "multi_thread")]
async fn a_session_alone_in_its_workspace_goes_with_its_folder_branch_and_record() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    assert_eq!(backend_ids(&fake.records).len(), 1);
    let branch = branch_of(&workspace);
    assert!(folder.is_dir() && branch_exists(&repo, &branch));

    let token = token(&mut client, &workspace).await;
    let response = client
        .call("session.delete", json!({ "id": id, "token": token }))
        .await;
    support::assert_valid("session.delete", &response);
    assert_eq!(
        response["result"],
        json!({ "id": id, "workspace_deleted": true, "branch_kept": false })
    );
    // It was stopped first, then everything went: the folder, the branch,
    // the backend's record, the session and the workspace.
    assert_eq!(fake.stats.stops.load(Ordering::SeqCst), 1);
    assert!(!folder.exists());
    assert!(!branch_exists(&repo, &branch));
    assert!(backend_ids(&fake.records).is_empty());
    assert_eq!(fake.stats.record_deletes.load(Ordering::SeqCst), 1);
    assert!(listed(&mut client, &id).await.is_none());
    assert!(!workspace_listed(&mut client, &project, &workspace).await);
    // The project's own folder and branch are as they were.
    assert!(repo.join("README.md").is_file());
    assert!(branch_exists(&repo, "main"));

    // Never listed again, across a restart either.
    let records = Arc::clone(&fake.records);
    let (_core, mut client) = restarted(core, FakeAdapter::with_records(records)).await;
    assert!(listed(&mut client, &id).await.is_none());
}

// verifies: FLOW-ARCHIVE-DELETE-SESSION-R05
// verifies: PROTO-CORE-API-R35
#[tokio::test(flavor = "multi_thread")]
async fn a_branch_holding_commits_found_nowhere_else_is_kept() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    git(
        &folder,
        &["commit", "--quiet", "--allow-empty", "-m", "work"],
    );
    let id = idle_session(&mut client, &workspace).await;

    let token = token(&mut client, &workspace).await;
    let deleted = client
        .result("session.delete", json!({ "id": id, "token": token }))
        .await;
    assert_eq!(deleted["workspace_deleted"], true);
    assert_eq!(deleted["branch_kept"], true);
    assert!(!folder.exists());
    let branch = branch_of(&workspace);
    assert!(branch_exists(&repo, &branch), "the branch holds the work");
    assert_eq!(
        git(&repo, &["log", "-1", "--format=%s", &branch]).trim(),
        "work"
    );
}

// verifies: FLOW-ARCHIVE-DELETE-SESSION-R05
// verifies: PROTO-CORE-API-R35
#[tokio::test(flavor = "multi_thread")]
async fn a_workspace_another_session_uses_keeps_its_files() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let deleted = idle_session(&mut client, &workspace).await;
    let kept = idle_session(&mut client, &workspace).await;
    std::fs::write(folder.join("notes.txt"), "mine\n").unwrap();

    let token = token(&mut client, &workspace).await;
    let result = client
        .result("session.delete", json!({ "id": deleted, "token": token }))
        .await;
    assert_eq!(
        result,
        json!({ "id": deleted, "workspace_deleted": false, "branch_kept": false })
    );
    assert!(folder.join("notes.txt").is_file());
    assert!(branch_exists(&repo, &branch_of(&workspace)));
    assert!(workspace_listed(&mut client, &project, &workspace).await);
    assert!(listed(&mut client, &deleted).await.is_none());
    assert!(listed(&mut client, &kept).await.is_some());
    // Only the deleted session's record went.
    assert_eq!(backend_ids(&fake.records).len(), 1);
}

// verifies: FLOW-ARCHIVE-DELETE-SESSION-R06
// verifies: PROTO-CORE-API-R35
#[tokio::test(flavor = "multi_thread")]
async fn a_root_workspace_is_never_touched_and_needs_no_token() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, repo) = project(&mut client, core.dir.path()).await;
    let root = root(&mut client, &project).await;
    let id = idle_session(&mut client, &root).await;
    // Work of every kind in the project's own folder.
    std::fs::write(repo.join("untracked.txt"), "keep\n").unwrap();
    std::fs::write(repo.join("README.md"), "changed\n").unwrap();
    git(&repo, &["checkout", "--quiet", "-b", "topic"]);
    git(
        &repo,
        &["commit", "--quiet", "--allow-empty", "-m", "topic work"],
    );
    let status = git(&repo, &["status", "--porcelain"]);

    let result = client.result("session.delete", json!({ "id": id })).await;
    assert_eq!(
        result,
        json!({ "id": id, "workspace_deleted": false, "branch_kept": false })
    );
    assert_eq!(git(&repo, &["status", "--porcelain"]), status);
    assert_eq!(
        git(&repo, &["rev-parse", "--abbrev-ref", "HEAD"]).trim(),
        "topic"
    );
    assert!(branch_exists(&repo, "main"));
    assert!(workspace_listed(&mut client, &project, &root).await);
    assert!(listed(&mut client, &id).await.is_none());
    assert!(backend_ids(&fake.records).is_empty());
}

// verifies: FLOW-ARCHIVE-DELETE-SESSION-R08
// verifies: PROTO-CORE-API-R40
// verifies: PROTO-CORE-API-R53
#[tokio::test(flavor = "multi_thread")]
async fn a_stale_token_is_refused_with_the_new_changes_after_the_stop_and_nothing_goes() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    let shown = token(&mut client, &workspace).await;
    // Something changes after the question: a file, even with the same
    // counts as some earlier state.
    std::fs::write(folder.join("late.txt"), "late\n").unwrap();

    let response = client
        .call("session.delete", json!({ "id": id, "token": shown }))
        .await;
    support::assert_valid("session.delete", &response);
    let error = &response["error"];
    assert_eq!(kind(error), "invalid_state", "{error}");
    let now: Value = serde_json::from_str(error["data"]["detail"].as_str().unwrap()).unwrap();
    assert_eq!(now["uncommitted"], 1, "{now}");
    assert_eq!(now["sessions"], 1, "{now}");
    assert_ne!(now["token"], shown);
    assert_eq!(now["token"], token(&mut client, &workspace).await);

    // Stopped, and otherwise as it was: nothing deleted, nothing marked.
    assert_eq!(fake.stats.stops.load(Ordering::SeqCst), 1);
    let row = listed(&mut client, &id).await.expect("still listed");
    assert_eq!(row["state"], "ended");
    assert!(row.get("deleting").is_none(), "{row}");
    assert!(folder.join("late.txt").is_file());
    assert!(branch_exists(&repo, &branch_of(&workspace)));
    assert_eq!(backend_ids(&fake.records).len(), 1);

    // With the token of what is there now, it goes.
    let result = client
        .result("session.delete", json!({ "id": id, "token": now["token"] }))
        .await;
    assert_eq!(result["workspace_deleted"], true);
    assert!(!folder.exists());
}

// verifies: PROTO-CORE-API-R54
#[tokio::test(flavor = "multi_thread")]
async fn a_session_in_an_isolated_workspace_needs_a_token() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    let error = client.error("session.delete", json!({ "id": id })).await;
    assert_eq!(error["code"], -32602, "{error}");
    assert_eq!(fake.stats.stops.load(Ordering::SeqCst), 0);
    assert!(folder.is_dir());

    // Before any other refusal: a session with a turn running, which would
    // otherwise be refused `invalid_state`, answers `invalid_params` first.
    let busy = idle_session(&mut client, &workspace).await;
    client
        .result("session.send", json!({ "id": busy, "text": "work" }))
        .await;
    let error = client.error("session.delete", json!({ "id": busy })).await;
    assert_eq!(error["code"], -32602, "{error}");
    assert_eq!(fake.stats.stops.load(Ordering::SeqCst), 0);
    assert!(folder.is_dir());
}

// verifies: FLOW-ARCHIVE-DELETE-SESSION-R05
// verifies: PROTO-CORE-API-R35
// verifies: PROTO-CORE-API-R79
#[tokio::test(flavor = "multi_thread")]
async fn refused_while_the_session_is_starting_or_a_turn_is_running() {
    // Starting: the backend takes a while to become ready.
    let fake = Arc::new(FakeAdapter::slow_start(Duration::from_secs(2)));
    let (core, mut client) = start(&fake).await;
    let (proj, _repo) = project(&mut client, core.dir.path()).await;
    let root_ws = root(&mut client, &proj).await;
    let starting = client
        .result(
            "session.create",
            json!({ "workspace_id": root_ws["id"], "backend": fake::BACKEND }),
        )
        .await;
    assert_eq!(starting["state"], "starting");
    let error = client
        .error("session.delete", json!({ "id": starting["id"] }))
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error}");
    assert_eq!(error["data"]["reason"], "session_busy", "{error}");
    assert!(
        error["data"].get("detail").is_none(),
        "refused before any claim"
    );

    // A turn running, and one waiting on the user.
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (proj, _repo) = project(&mut client, core.dir.path()).await;
    let root_ws = root(&mut client, &proj).await;
    for (text, state) in [("work", "running"), ("ask", "waiting_user")] {
        let id = idle_session(&mut client, &root_ws).await;
        client
            .result("session.send", json!({ "id": id, "text": text }))
            .await;
        if text == "ask" {
            client.events_until("permission.requested").await;
        }
        let error = client.error("session.delete", json!({ "id": id })).await;
        assert_eq!(kind(&error), "invalid_state", "{state}: {error}");
        assert_eq!(error["data"]["reason"], "session_busy", "{state}: {error}");
        let row = listed(&mut client, &id).await.expect("still listed");
        assert!(row.get("deleting").is_none());
        assert_ne!(row["state"], "ended", "{state}: not stopped");
    }
    assert_eq!(fake.stats.stops.load(Ordering::SeqCst), 0);
    assert_eq!(fake.stats.record_deletes.load(Ordering::SeqCst), 0);
}

/// While a delete holds its workspace, what would change the session or
/// the workspace is refused `busy`; once it is done, the claim is gone.
#[tokio::test(flavor = "multi_thread")]
async fn the_claim_holds_off_other_requests_until_the_delete_ends() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let (workspace, _folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    let other = idle_session(&mut client, &workspace).await;
    let shown = token(&mut client, &workspace).await;

    // The registry check, after the claim and the stop, waits on the gate.
    let gate = Arc::clone(&fake.open_check_gate);
    let held = gate.lock().await;
    let pending = client
        .request("session.delete", json!({ "id": id, "token": shown }))
        .await;
    // Until the stop has run, the claim is certainly taken.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while fake.stats.stops.load(Ordering::SeqCst) == 0 {
        assert!(tokio::time::Instant::now() < deadline, "never stopped");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    let mut second = core.client().await;
    let refusals = [
        ("session.send", json!({ "id": id, "text": "hello" })),
        ("session.delete", json!({ "id": other, "token": shown })),
        ("session.remove", json!({ "id": other })),
        ("session.fork", json!({ "id": id })),
        ("session.fork", json!({ "id": other })),
        (
            "session.create",
            json!({ "workspace_id": workspace["id"], "backend": fake::BACKEND }),
        ),
    ];
    for (method, params) in refusals {
        let response = second.call(method, params).await;
        support::assert_valid(method, &response);
        let error = &response["error"];
        assert_eq!(kind(error), "invalid_state", "{method}: {response}");
        assert_eq!(error["data"]["detail"], "busy", "{method}: {response}");
    }
    // The refused create left no session behind.
    let sessions = second.result("session.list", json!({})).await;
    assert_eq!(sessions.as_array().unwrap().len(), 2);

    drop(held);
    let response = client.response(pending).await;
    assert_eq!(response["result"]["workspace_deleted"], false, "{response}");

    // Released: the workspace takes a new session again.
    second
        .result(
            "session.create",
            json!({ "workspace_id": workspace["id"], "backend": fake::BACKEND }),
        )
        .await;
}

/// While a delete of a session is under way, archiving or arranging that
/// session is refused `busy` too, though neither touches its workspace:
/// nothing has marked the session yet, so only the delete's hold says so.
#[tokio::test(flavor = "multi_thread")]
async fn a_session_is_not_archived_or_arranged_while_its_delete_is_under_way() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let (workspace, _folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    let shown = token(&mut client, &workspace).await;

    // The registry check, after the hold and the stop and before the mark,
    // waits on the gate.
    let gate = Arc::clone(&fake.open_check_gate);
    let held = gate.lock().await;
    let pending = client
        .request("session.delete", json!({ "id": id, "token": shown }))
        .await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while fake.stats.stops.load(Ordering::SeqCst) == 0 {
        assert!(tokio::time::Instant::now() < deadline, "never stopped");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    let mut second = core.client().await;
    for (method, params) in [
        (
            "session.set_archived",
            json!({ "id": id, "archived": true }),
        ),
        ("session.arrange", json!({ "id": id, "pinned": true })),
    ] {
        let response = second.call(method, params).await;
        support::assert_valid(method, &response);
        let error = &response["error"];
        assert_eq!(kind(error), "invalid_state", "{method}: {response}");
        assert_eq!(error["data"]["detail"], "busy", "{method}: {response}");
    }

    drop(held);
    let response = client.response(pending).await;
    assert_eq!(response["result"]["workspace_deleted"], true, "{response}");
}

/// Another process with the session open, or a registry that cannot say,
/// refuses the delete with nothing deleted or marked, and releases the
/// claim.
// verifies: PROTO-CORE-API-R52
// verifies: PROTO-CORE-API-R56
// verifies: PROTO-CORE-API-R79
#[tokio::test(flavor = "multi_thread")]
async fn refused_with_nothing_deleted_when_another_process_has_the_session_open() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;

    for answer in [
        OpenElsewhere::Yes { pids: vec![4242] },
        OpenElsewhere::Unknown,
    ] {
        *fake.open_elsewhere.lock().unwrap() = answer.clone();
        let shown = token(&mut client, &workspace).await;
        let error = client
            .error("session.delete", json!({ "id": id, "token": shown }))
            .await;
        assert_eq!(kind(&error), "invalid_state", "{error}");
        if answer == OpenElsewhere::Unknown {
            assert_eq!(error["data"]["reason"], "open_unknown", "{error}");
        } else {
            assert_eq!(error["data"]["reason"], "open_elsewhere", "{error}");
            // `detail` names the processes, for the Interface to show.
            assert!(
                error["data"]["detail"].as_str().unwrap().contains("4242"),
                "{error}"
            );
            assert!(
                error["message"].as_str().unwrap().contains("4242"),
                "{error}"
            );
        }
        // Stopped before the registry was asked, and left stopped.
        assert_eq!(fake.stats.stops.load(Ordering::SeqCst), 1);
        let checks = fake.stats.open_checks.lock().unwrap().len();
        assert!(checks >= 1, "the registry was asked");
        let row = listed(&mut client, &id).await.expect("still listed");
        assert_eq!(row["state"], "ended", "{row}");
        assert!(row.get("deleting").is_none(), "{row}");
        assert!(folder.is_dir());
        assert!(branch_exists(&repo, &branch_of(&workspace)));
        assert_eq!(backend_ids(&fake.records).len(), 1);
    }
    // The claim went with the refusal.
    client
        .result(
            "session.create",
            json!({ "workspace_id": workspace["id"], "backend": fake::BACKEND }),
        )
        .await;
}

/// A delete tried again while the registry check hangs waits on the check
/// still running, never starts one beside it: each try answers that the
/// registry cannot say, and however many tries there are, one check (one
/// blocking thread) is left. A try that joined that check, begun before its
/// own stop, does not take its answer when it comes: it asks again, and
/// deletes on the new answer.
// verifies: PROTO-CORE-API-R56
#[tokio::test(flavor = "multi_thread")]
async fn deletes_tried_again_while_the_registry_hangs_leave_one_check() {
    let fake = Arc::new(FakeAdapter::new(1));
    let joined = Arc::new(Gate::default());
    let holds = Arc::clone(&joined);
    let (core, mut client) = start_with(&fake, move |config| {
        config
            .holds
            .set(ersa_core::Point::OpenElsewhereJoined, holds);
    })
    .await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let (workspace, _folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    let arrived = &fake.stats.open_checks_arrived;

    let registry = Arc::clone(&fake.open_check_gate);
    let held = registry.lock().await;
    for attempt in 0..3 {
        let shown = token(&mut client, &workspace).await;
        let params = json!({ "id": id, "token": shown });
        let pending = client.request("session.delete", params).await;
        // The first try starts the check; each later one joins it.
        if attempt > 0 {
            reached(&joined).await;
            joined.go();
        }
        let response = client.response(pending).await;
        let error = &response["error"];
        assert_eq!(kind(error), "invalid_state", "{response}");
        assert_eq!(error["data"]["reason"], "open_unknown", "{response}");
    }
    assert_eq!(arrived.load(Ordering::SeqCst), 1);

    // A fourth try joins the check, which then answers, before the try
    // waits on it: that answer began before this try's stop.
    let shown = token(&mut client, &workspace).await;
    let pending = client
        .request("session.delete", json!({ "id": id, "token": shown }))
        .await;
    reached(&joined).await;
    drop(held);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while fake.stats.open_checks.lock().unwrap().is_empty() {
        assert!(tokio::time::Instant::now() < deadline, "never answered");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    joined.go();
    let response = client.response(pending).await;
    assert_eq!(response["result"]["workspace_deleted"], true, "{response}");
    // Asked again once that check had ended, never beside it.
    assert_eq!(arrived.load(Ordering::SeqCst), 2);
}

/// A session whose backend does not stop ends the delete with the stop's
/// error, deleting and marking nothing, once the stop limit runs out.
// verifies: PROTO-CORE-API-R183
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_that_times_out_ends_the_delete() {
    let fake = Arc::new(FakeAdapter::unstoppable());
    let (core, mut client) = start_with(&fake, |config| config.stop_limit = SHORT_STOP_LIMIT).await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let root = root(&mut client, &project).await;
    let id = idle_session(&mut client, &root).await;

    let began = std::time::Instant::now();
    let error = client.error("session.delete", json!({ "id": id })).await;
    // Given up on at the configured limit, not Core's own 30 seconds; the
    // bound leaves ten times the limit for a busy machine.
    assert!(
        began.elapsed() < SHORT_STOP_LIMIT * 10,
        "{:?}",
        began.elapsed()
    );
    assert_eq!(kind(&error), "internal", "{error}");
    assert!(
        error["message"].as_str().unwrap().contains("did not stop"),
        "{error}"
    );
    let row = listed(&mut client, &id).await.expect("still listed");
    assert!(row.get("deleting").is_none(), "{row}");
    assert_eq!(fake.stats.record_deletes.load(Ordering::SeqCst), 0);
}

/// A failed step leaves the session marked `deleting: failed`, refused
/// what would change it and left out of `workspace.changes`; a new delete
/// with a fresh token finishes it.
// verifies: FLOW-ARCHIVE-DELETE-SESSION-R07
// verifies: PROTO-CORE-API-R35
// verifies: PROTO-CORE-API-R79
#[tokio::test(flavor = "multi_thread")]
async fn a_failed_step_reads_failed_and_a_fresh_token_finishes_it() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    // A locked worktree refuses removal.
    git(&repo, &["worktree", "lock", folder.to_str().unwrap()]);

    let shown = token(&mut client, &workspace).await;
    let error = client
        .error("session.delete", json!({ "id": id, "token": shown }))
        .await;
    assert_eq!(kind(&error), "vcs_error", "{error}");
    let row = listed(&mut client, &id).await.expect("kept");
    assert_eq!(row["deleting"], "failed");
    assert_eq!(row["state"], "ended");
    assert!(folder.is_dir());
    assert_eq!(backend_ids(&fake.records).len(), 1, "the record stays");

    // Marked deleting: refused what would change it.
    for (method, params) in [
        ("session.send", json!({ "id": id, "text": "hello" })),
        (
            "session.set_archived",
            json!({ "id": id, "archived": true }),
        ),
        ("session.arrange", json!({ "id": id, "pinned": true })),
        ("session.remove", json!({ "id": id })),
    ] {
        let error = client.error(method, params).await;
        assert_eq!(kind(&error), "invalid_state", "{method}: {error}");
        assert_eq!(
            error["data"]["reason"], "session_deleting",
            "{method}: {error}"
        );
    }

    // The old token is stale now, since the session is no longer counted.
    let changes = client
        .result("workspace.changes", json!({ "id": workspace["id"] }))
        .await;
    assert_eq!(changes["sessions"], 0, "{changes}");
    let error = client
        .error("session.delete", json!({ "id": id, "token": shown }))
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error}");
    assert_eq!(
        listed(&mut client, &id).await.unwrap()["deleting"],
        "failed"
    );

    git(&repo, &["worktree", "unlock", folder.to_str().unwrap()]);
    let fresh = token(&mut client, &workspace).await;
    let result = client
        .result("session.delete", json!({ "id": id, "token": fresh }))
        .await;
    assert_eq!(result["workspace_deleted"], true);
    assert!(!folder.exists());
    assert!(!branch_exists(&repo, &branch_of(&workspace)));
    assert!(listed(&mut client, &id).await.is_none());
    assert!(backend_ids(&fake.records).is_empty());
}

/// A backend that refuses to delete the record while saying no process has
/// the session open broke its contract: the delete fails `internal`, never
/// with a reason the user could act on.
#[tokio::test(flavor = "multi_thread")]
async fn a_record_deletion_refused_with_nothing_open_fails_internal() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let (workspace, _folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    *fake.delete_refusal.lock().unwrap() = Some(OpenElsewhere::No);

    let shown = token(&mut client, &workspace).await;
    let error = client
        .error("session.delete", json!({ "id": id, "token": shown }))
        .await;
    assert_eq!(kind(&error), "internal", "{error}");
    assert!(error["data"].get("reason").is_none(), "{error}");
    assert_eq!(
        listed(&mut client, &id).await.unwrap()["deleting"],
        "failed"
    );
}

/// A record deletion that stalls past its limit fails the delete, and Core
/// calls it off: when the stalled deletion goes on after the answer, it
/// deletes nothing, so the record the user was told is kept stays. Trying
/// again deletes it.
// verifies: PROTO-CORE-API-R91
#[tokio::test(flavor = "multi_thread")]
async fn a_record_deletion_given_up_on_deletes_nothing_later() {
    let fake = Arc::new(FakeAdapter::new(1));
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&fake) as Arc<dyn Adapter>];
    let core = start_with_adapters(
        tempdir(),
        |config| config.record_deletion_limit = Duration::from_millis(200),
        adapters,
    )
    .await;
    let mut client = core.client().await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let root = root(&mut client, &project).await;
    let id = idle_session(&mut client, &root).await;

    // The disk stops answering.
    let stalled = fake.delete_gate.lock().await;
    let error = client.error("session.delete", json!({ "id": id })).await;
    assert_eq!(kind(&error), "internal", "{error}");
    assert!(
        error["message"]
            .as_str()
            .unwrap()
            .contains("the session's record was not deleted within 200ms"),
        "{error}"
    );
    assert_eq!(
        listed(&mut client, &id).await.unwrap()["deleting"],
        "failed"
    );

    // It answers again, and the deletion Core gave up on goes on.
    drop(stalled);
    fake.stats.record_deletion_ended.notified().await;
    assert_eq!(backend_ids(&fake.records).len(), 1, "the record is kept");
    assert_eq!(fake.stats.record_deletes.load(Ordering::SeqCst), 0);

    deleted_once_let_go(&mut client, json!({ "id": id })).await;
    assert!(backend_ids(&fake.records).is_empty());
    assert!(listed(&mut client, &id).await.is_none());
}

/// Retries `session.delete` with `params` while it answers `busy`, which it
/// does until the call a delete gave up on has ended and let go of its
/// claim; fails unless it then succeeds. A busy refusal changes nothing.
async fn deleted_once_let_go(client: &mut Client, params: Value) {
    let started = std::time::Instant::now();
    loop {
        let answer = client.call("session.delete", params.clone()).await;
        if answer.get("result").is_some() {
            return;
        }
        let error = &answer["error"];
        assert_eq!(error["data"]["detail"], "busy", "{answer}");
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "the claim was never let go: {answer}"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// A delete that gave up on a record deletion that never returns keeps its
/// claim until the deletion has ended: however often the user tries again
/// meanwhile, each try is refused `busy` and no second deletion begins, so
/// the stuck one stays the only one. Once it ends, trying again deletes the
/// record.
// verifies: PROTO-CORE-API-R107
#[tokio::test(flavor = "multi_thread")]
async fn retries_while_a_record_deletion_is_stuck_begin_no_second_one() {
    let fake = Arc::new(FakeAdapter::new(1));
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&fake) as Arc<dyn Adapter>];
    let core = start_with_adapters(
        tempdir(),
        |config| config.record_deletion_limit = Duration::from_millis(200),
        adapters,
    )
    .await;
    let mut client = core.client().await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let root = root(&mut client, &project).await;
    let id = idle_session(&mut client, &root).await;

    let stalled = fake.delete_gate.lock().await;
    let error = client.error("session.delete", json!({ "id": id })).await;
    assert_eq!(kind(&error), "internal", "{error}");
    assert_eq!(
        listed(&mut client, &id).await.unwrap()["deleting"],
        "failed"
    );

    for _ in 0..3 {
        let error = client.error("session.delete", json!({ "id": id })).await;
        assert_eq!(kind(&error), "invalid_state", "{error}");
        assert_eq!(error["data"]["detail"], "busy", "{error}");
    }
    let calls = &fake.stats.record_deletion_calls;
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    drop(stalled);
    deleted_once_let_go(&mut client, json!({ "id": id })).await;
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert!(backend_ids(&fake.records).is_empty());
    assert!(listed(&mut client, &id).await.is_none());
}

/// A delete that gave up on a try at its workspace's folder that never
/// returns keeps its claim until the try has ended: each try again
/// meanwhile is refused `busy` and starts no second removal beside the
/// stuck one. The stuck try, called off, deletes nothing when it returns;
/// trying again then removes the folder.
// verifies: PROTO-CORE-API-R107
#[tokio::test(flavor = "multi_thread")]
async fn retries_while_a_folder_removal_is_stuck_begin_no_second_one() {
    let fake = Arc::new(FakeAdapter::new(1));
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&fake) as Arc<dyn Adapter>];
    let gate = Arc::new(Gate::default());
    let _let_go = LetGo(Arc::clone(&gate));
    let core = start_with_adapters(
        tempdir(),
        {
            let gate = Arc::clone(&gate);
            move |config| {
                config.holds.set(ersa_core::Point::Folder, gate);
                // Each try at the folder has this long: enough for the last
                // one's real removal of it on a busy machine, and short enough
                // to wait out for the try stuck at the gate (#723).
                config.folder_removal_limit = Duration::from_secs(5);
            }
        },
        adapters,
    )
    .await;
    let mut client = core.client().await;
    // The project's folder is inspected at the gate too.
    let repo = core.dir.path().join("repo");
    git_repo(&repo);
    let add = client
        .request(
            "project.add",
            json!({ "host_id": "local", "path": repo.display().to_string(), "trusted": false }),
        )
        .await;
    reached(&gate).await;
    gate.go();
    let project = client.response(add).await["result"].clone();
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    // git loses its record of the worktree, as a failed removal on Windows
    // can leave it, so the delete removes the folder as a folder.
    let name = folder.file_name().unwrap();
    std::fs::remove_dir_all(repo.join(".git").join("worktrees").join(name)).unwrap();

    let shown = token(&mut client, &workspace).await;
    let delete = client
        .request("session.delete", json!({ "id": id, "token": shown }))
        .await;
    reached(&gate).await;
    let answer = client.response(delete).await;
    assert_eq!(kind(&answer["error"]), "vcs_error", "{answer}");
    assert_eq!(
        listed(&mut client, &id).await.unwrap()["deleting"],
        "failed"
    );

    for _ in 0..3 {
        let shown = token(&mut client, &workspace).await;
        let error = client
            .error("session.delete", json!({ "id": id, "token": shown }))
            .await;
        assert_eq!(kind(&error), "invalid_state", "{error}");
        assert_eq!(error["data"]["detail"], "busy", "{error}");
    }

    // The stuck try returns, and the try again that follows goes through.
    // The gate opens for good: the try again may need more than one try at
    // the folder, one that meets a file still busy among them (#723).
    for _ in 0..16 {
        gate.go();
    }
    let shown = token(&mut client, &workspace).await;
    deleted_once_let_go(&mut client, json!({ "id": id, "token": shown })).await;
    assert!(!folder.exists());
    assert!(listed(&mut client, &id).await.is_none());
}

/// A record the registry shows newly open when it is deleted fails the
/// delete after the files went; trying again with what is left finishes it.
// verifies: FLOW-ARCHIVE-DELETE-SESSION-R07
// verifies: FLOW-ARCHIVE-DELETE-SESSION-R09
// verifies: PROTO-CORE-API-R79
#[tokio::test(flavor = "multi_thread")]
async fn a_record_opened_elsewhere_part_way_fails_the_delete_until_tried_again() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    *fake.delete_refusal.lock().unwrap() = Some(OpenElsewhere::Yes { pids: vec![777] });

    let shown = token(&mut client, &workspace).await;
    let error = client
        .error("session.delete", json!({ "id": id, "token": shown }))
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error}");
    assert_eq!(error["data"]["reason"], "open_elsewhere", "{error}");
    assert!(
        error["data"]["detail"].as_str().unwrap().contains("777"),
        "{error}"
    );
    assert!(
        error["message"].as_str().unwrap().contains("777"),
        "{error}"
    );
    assert_eq!(
        listed(&mut client, &id).await.unwrap()["deleting"],
        "failed"
    );
    assert!(!folder.exists(), "the files had gone");
    assert_eq!(backend_ids(&fake.records).len(), 1);
    // Its files gone, the workspace takes no new session.
    assert_eq!(
        workspace_state(&mut client, &project, &workspace).await,
        "error"
    );
    let error = client
        .error(
            "session.create",
            json!({ "workspace_id": workspace["id"], "backend": fake::BACKEND }),
        )
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error}");
    // Nor a fork of the session marked deleting in it.
    let error = client.error("session.fork", json!({ "id": id })).await;
    assert_eq!(kind(&error), "invalid_state", "{error}");
    assert_eq!(error["data"]["reason"], "session_deleting", "{error}");
    assert!(
        error["message"].as_str().unwrap().contains("being deleted"),
        "{error}"
    );

    // What is left: nothing of the folder, nor the branch.
    *fake.delete_refusal.lock().unwrap() = None;
    let fresh = token(&mut client, &workspace).await;
    let result = client
        .result("session.delete", json!({ "id": id, "token": fresh }))
        .await;
    assert_eq!(
        result,
        json!({ "id": id, "workspace_deleted": true, "branch_kept": false })
    );
    assert!(!branch_exists(&repo, &branch_of(&workspace)));
    assert!(backend_ids(&fake.records).is_empty());
    assert!(!workspace_listed(&mut client, &project, &workspace).await);
}

/// Core restarting part way through a delete marks it failed and deletes
/// nothing more; whether the files go was recorded at the mark and is
/// never widened, and a new delete with a fresh token finishes it.
// verifies: PROTO-CORE-API-R40
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_marks_a_running_delete_failed_and_deletes_nothing_more() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    client.result("session.stop", json!({ "id": id })).await;

    // A delete under way when Core went: marked running, the files to stay
    // (as they would for a workspace shared at the time of the mark).
    let db = core.data_dir().join("ersa.db");
    let records = Arc::clone(&fake.records);
    let dir = shut_down(core).await;
    {
        let conn = rusqlite::Connection::open(&db).unwrap();
        let marked = conn
            .execute(
                "UPDATE sessions SET deleting = 'running', delete_files = 0 WHERE id = ?1",
                [&id],
            )
            .unwrap();
        assert_eq!(marked, 1);
    }
    let adapters: Vec<Arc<dyn Adapter>> =
        vec![Arc::new(FakeAdapter::with_records(Arc::clone(&records)))];
    let core = start_with_adapters(dir, |_| {}, adapters).await;
    let mut client = core.client().await;

    let row = listed(&mut client, &id).await.expect("listed");
    assert_eq!(row["deleting"], "failed");
    assert!(folder.is_dir());
    assert_eq!(backend_ids(&records).len(), 1, "nothing more was deleted");

    // Tried again, now alone in the workspace: the files still stay, as
    // recorded, and the rest goes.
    let fresh = token(&mut client, &workspace).await;
    let result = client
        .result("session.delete", json!({ "id": id, "token": fresh }))
        .await;
    assert_eq!(
        result,
        json!({ "id": id, "workspace_deleted": false, "branch_kept": false })
    );
    assert!(folder.is_dir());
    assert!(branch_exists(&repo, &branch_of(&workspace)));
    assert!(backend_ids(&records).is_empty());
    assert!(listed(&mut client, &id).await.is_none());
}

/// `workspace.changes` leaves a session marked deleting out of `sessions`
/// and out of its token.
// verifies: PROTO-CORE-API-R35
#[tokio::test(flavor = "multi_thread")]
async fn workspace_changes_leaves_out_a_session_marked_deleting() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let (workspace, _folder) = isolated(&mut client, &project).await;
    let marked = idle_session(&mut client, &workspace).await;
    let _counted = idle_session(&mut client, &workspace).await;
    let before = client
        .result("workspace.changes", json!({ "id": workspace["id"] }))
        .await;
    assert_eq!(before["sessions"], 2);

    // Its record refuses to go, so the delete stops marked failed.
    *fake.delete_refusal.lock().unwrap() = Some(OpenElsewhere::Unknown);
    let error = client
        .error(
            "session.delete",
            json!({ "id": marked, "token": before["token"] }),
        )
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error}");
    assert_eq!(
        listed(&mut client, &marked).await.unwrap()["deleting"],
        "failed"
    );

    let after = client
        .result("workspace.changes", json!({ "id": workspace["id"] }))
        .await;
    assert_eq!(after["sessions"], 1, "{after}");
    assert_ne!(after["token"], before["token"]);
}

/// When `workspace.changes` fails in step 3, the delete answers with its
/// error, releases the claim, and has deleted and marked nothing.
// verifies: PROTO-CORE-API-R50
#[tokio::test(flavor = "multi_thread")]
async fn a_failed_check_of_the_changes_releases_the_claim_and_deletes_nothing() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    let shown = token(&mut client, &workspace).await;
    // git can no longer find the repository.
    let hidden = repo.with_file_name("hidden-git");
    std::fs::rename(repo.join(".git"), &hidden).unwrap();

    let error = client
        .error("session.delete", json!({ "id": id, "token": shown }))
        .await;
    assert_eq!(kind(&error), "vcs_error", "{error}");
    let row = listed(&mut client, &id).await.expect("still listed");
    assert!(row.get("deleting").is_none(), "{row}");
    assert!(folder.is_dir());
    assert_eq!(backend_ids(&fake.records).len(), 1);
    // The claim went with the error.
    client
        .result(
            "session.create",
            json!({ "workspace_id": workspace["id"], "backend": fake::BACKEND }),
        )
        .await;

    std::fs::rename(&hidden, repo.join(".git")).unwrap();
    assert!(branch_exists(&repo, &branch_of(&workspace)));
}

/// A session whose delete kept the shared workspace's files, then left
/// behind when another session's delete took them, takes the workspace's
/// row with it when its own delete finishes: no workspace is left listed
/// with its folder gone.
// verifies: PROTO-CORE-API-R35
// verifies: PROTO-CORE-API-R55
#[tokio::test(flavor = "multi_thread")]
async fn the_last_session_out_of_a_workspace_whose_files_went_takes_its_row() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let first = idle_session(&mut client, &workspace).await;
    let second = idle_session(&mut client, &workspace).await;

    // The first delete, shared, keeps the files and fails at the record.
    *fake.delete_refusal.lock().unwrap() = Some(OpenElsewhere::Unknown);
    let shown = token(&mut client, &workspace).await;
    client
        .error("session.delete", json!({ "id": first, "token": shown }))
        .await;
    *fake.delete_refusal.lock().unwrap() = None;

    // The second, counted alone, takes the files; the first still refers
    // to the workspace, so its row stays for now.
    let shown = token(&mut client, &workspace).await;
    let result = client
        .result("session.delete", json!({ "id": second, "token": shown }))
        .await;
    assert_eq!(result["workspace_deleted"], true);
    assert!(!folder.exists());
    assert!(workspace_listed(&mut client, &project, &workspace).await);

    // The first, tried again, keeps the files as recorded, and being the
    // last out of a workspace whose folder is gone, takes the row.
    let shown = token(&mut client, &workspace).await;
    let result = client
        .result("session.delete", json!({ "id": first, "token": shown }))
        .await;
    assert_eq!(result["workspace_deleted"], false);
    assert!(!workspace_listed(&mut client, &project, &workspace).await);
    assert!(backend_ids(&fake.records).is_empty());
}

/// A folder missing for some other reason (a drive unplugged, a folder
/// deleted by hand) while git still lists the worktree keeps the row: Ersa
/// did not delete those files, and their worktree and branch stay findable.
// verifies: PROTO-CORE-API-R55
#[tokio::test(flavor = "multi_thread")]
async fn a_folder_missing_while_git_still_lists_it_keeps_the_row() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let first = idle_session(&mut client, &workspace).await;
    let second = idle_session(&mut client, &workspace).await;

    // Shared: the first delete keeps the files, and fails at the record.
    *fake.delete_refusal.lock().unwrap() = Some(OpenElsewhere::Unknown);
    let shown = token(&mut client, &workspace).await;
    client
        .error("session.delete", json!({ "id": first, "token": shown }))
        .await;
    *fake.delete_refusal.lock().unwrap() = None;
    client.result("session.stop", json!({ "id": second })).await;
    client
        .result("session.remove", json!({ "id": second }))
        .await;
    std::fs::remove_dir_all(&folder).unwrap();

    let shown = token(&mut client, &workspace).await;
    let result = client
        .result("session.delete", json!({ "id": first, "token": shown }))
        .await;
    assert_eq!(result["workspace_deleted"], false);
    assert!(workspace_listed(&mut client, &project, &workspace).await);
}

/// Once the session is marked deleting with its files to go, the workspace
/// is `error`, before its folder is touched: here a locked worktree stops
/// the delete at step 5 with every file in place, and the workspace still
/// takes no new session. The finished delete removes its row.
// verifies: PROTO-CORE-API-R57
#[tokio::test(flavor = "multi_thread")]
async fn a_workspace_leaves_ready_when_the_session_is_marked_before_its_folder_is_touched() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    std::fs::write(folder.join("kept.txt"), "kept\n").unwrap();
    git(&repo, &["worktree", "lock", folder.to_str().unwrap()]);

    let shown = token(&mut client, &workspace).await;
    let error = client
        .error("session.delete", json!({ "id": id, "token": shown }))
        .await;
    assert_eq!(kind(&error), "vcs_error", "{error}");
    assert!(folder.join("kept.txt").is_file(), "the folder is untouched");
    assert_eq!(
        listed(&mut client, &id).await.unwrap()["deleting"],
        "failed"
    );
    assert_eq!(
        workspace_state(&mut client, &project, &workspace).await,
        "error"
    );
    let error = client
        .error(
            "session.create",
            json!({ "workspace_id": workspace["id"], "backend": fake::BACKEND }),
        )
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error}");

    git(&repo, &["worktree", "unlock", folder.to_str().unwrap()]);
    let fresh = token(&mut client, &workspace).await;
    client
        .result("session.delete", json!({ "id": id, "token": fresh }))
        .await;
    assert!(!workspace_listed(&mut client, &project, &workspace).await);
}

/// The workspace's state in `workspace.list`.
async fn workspace_state(client: &mut Client, project: &Value, workspace: &Value) -> Value {
    let workspaces = client
        .result("workspace.list", json!({ "project_id": project["id"] }))
        .await;
    workspaces
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["id"] == workspace["id"])
        .map(|w| w["state"].clone())
        .expect("the workspace is listed")
}

/// A `workspace.remove` of a workspace a delete set to `error` is refused
/// for the session that delete left, and leaves `error`, so the workspace
/// takes no new session while its folder may be going. The delete takes the
/// files (a sole session, a token it showed), so it sets `error` (R57), and
/// a locked worktree stops it at step 5 with the session kept. How a removal
/// under way and the mark order is admission's table, fed directly in
/// `crates/ersa-admission/tests/admission.rs`.
// verifies: PROTO-CORE-API-R94
#[tokio::test(flavor = "multi_thread")]
async fn a_removal_refused_for_sessions_keeps_a_deletes_error_mark() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client) = start(&fake).await;
    let (project, repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    git(&repo, &["worktree", "lock", folder.to_str().unwrap()]);
    let shown = token(&mut client, &workspace).await;

    let error = client
        .error("session.delete", json!({ "id": id, "token": shown }))
        .await;
    assert_eq!(kind(&error), "vcs_error", "{error}");
    assert_eq!(
        workspace_state(&mut client, &project, &workspace).await,
        "error"
    );

    let error = client
        .error("workspace.remove", json!({ "id": workspace["id"] }))
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error}");
    assert!(
        error["message"].as_str().unwrap().contains("has sessions"),
        "{error}"
    );
    assert_eq!(
        workspace_state(&mut client, &project, &workspace).await,
        "error"
    );
    let error = client
        .error(
            "session.create",
            json!({ "workspace_id": workspace["id"], "backend": fake::BACKEND }),
        )
        .await;
    assert_eq!(kind(&error), "invalid_state", "{error}");
}

/// A started Core whose git fails worktree removals as `removal` says, and
/// whose warnings are written to the returned log.
async fn start_failing_git(fake: &Arc<FakeAdapter>, removal: Removal) -> (TestCore, Client, Log) {
    start_failing_git_with(fake, removal, None, |_| {}).await
}

/// [`start_failing_git`], with `configure` applied to Core's configuration.
async fn start_failing_git_with(
    fake: &Arc<FakeAdapter>,
    removal: Removal,
    hold: Option<Duration>,
    configure: impl FnOnce(&mut ersa_core::CoreConfig),
) -> (TestCore, Client, Log) {
    let log = Log::installed();
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(fake) as Arc<dyn Adapter>];
    let git = Arc::new(FailingGit::new(removal, hold));
    let core = start_with_adapters(
        tempdir(),
        move |config| {
            git.install(config);
            configure(config);
        },
        adapters,
    )
    .await;
    let client = core.client().await;
    (core, client, log)
}

const GIT_FAILED: &str = "git's removal of the worktree failed";
const STEP_FAILED: &str = "a step of the session's delete failed";

/// git's removal fails after deleting its record of the worktree, leaving
/// the files: the same delete goes on to delete the folder itself, then the
/// branch, the record and the session, and the warning for git's failure
/// names the session, the step and git's reason.
// verifies: PROTO-CORE-API-R112
// verifies: PROTO-CORE-API-R114
#[tokio::test]
async fn a_git_removal_that_drops_its_record_and_fails_still_deletes_the_folder() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client, log) = start_failing_git(&fake, Removal::DropsRecordThenFails).await;
    let (project, repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    let branch = branch_of(&workspace);

    let token = token(&mut client, &workspace).await;
    let response = client
        .call("session.delete", json!({ "id": id, "token": token }))
        .await;
    assert_eq!(
        response["result"],
        json!({ "id": id, "workspace_deleted": true, "branch_kept": false }),
        "{response}"
    );
    assert!(!folder.exists());
    assert!(!branch_exists(&repo, &branch));
    assert!(backend_ids(&fake.records).is_empty());
    assert!(listed(&mut client, &id).await.is_none());
    assert!(!workspace_listed(&mut client, &project, &workspace).await);

    let git_failed = log.warning(GIT_FAILED, &id);
    assert!(git_failed.contains("step=5"), "{git_failed}");
    assert!(git_failed.contains("is not a working tree"), "{git_failed}");
    // No step failed in the end.
    let warnings = log.warnings();
    let session = format!("session={id}");
    assert!(
        !warnings
            .iter()
            .any(|line| line.contains(STEP_FAILED) && line.contains(&session)),
        "{warnings:#?}"
    );
}

/// git's removal fails with the worktree still listed: the delete fails at
/// step 5, keeping the folder, and both git's failure and the step's are
/// warnings naming the session, the step and the reason. A record deletion
/// that then fails is a warning for step 6.
// verifies: PROTO-CORE-API-R114
#[tokio::test]
async fn failed_steps_of_a_delete_are_warnings_naming_the_session_step_and_reason() {
    let fake = Arc::new(FakeAdapter::new(1));
    let (core, mut client, log) = start_failing_git(&fake, Removal::Fails).await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;

    let token = token(&mut client, &workspace).await;
    let error = client
        .error("session.delete", json!({ "id": id, "token": token }))
        .await;
    assert_eq!(kind(&error), "vcs_error", "{error}");
    assert!(folder.is_dir());
    let git_failed = log.warning(GIT_FAILED, &id);
    assert!(git_failed.contains("step=5"), "{git_failed}");
    // git's own words: it rejects the option with its usage.
    assert!(
        git_failed.contains("usage: git worktree remove"),
        "{git_failed}"
    );
    let step_failed = log.warning(STEP_FAILED, &id);
    assert!(step_failed.contains("step=5"), "{step_failed}");
    assert!(
        step_failed.contains("git worktree remove failed")
            && step_failed.contains("usage: git worktree remove"),
        "{step_failed}"
    );

    // Step 6: a root workspace's session skips step 5, and its record
    // deletion is refused.
    let root = root(&mut client, &project).await;
    let id = idle_session(&mut client, &root).await;
    *fake.delete_refusal.lock().unwrap() = Some(OpenElsewhere::No);
    let error = client.error("session.delete", json!({ "id": id })).await;
    assert_eq!(kind(&error), "internal", "{error}");
    let step_failed = log.warning(STEP_FAILED, &id);
    assert!(step_failed.contains("step=6"), "{step_failed}");
    assert!(step_failed.contains("refused to delete"), "{step_failed}");
}

/// git's removal fails at once, after dropping its record, and a file in
/// the workspace is held in use for 6 seconds from git's first try, longer
/// than git's tries and then several tries at the folder take: the delete
/// goes on trying the folder until the file is let go, then finishes.
// verifies: PROTO-CORE-API-R113
#[cfg(windows)]
#[tokio::test]
async fn a_folder_held_in_use_for_a_few_seconds_is_still_deleted() {
    let fake = Arc::new(FakeAdapter::new(1));
    let hold = Some(Duration::from_secs(6));
    let (core, mut client, _log) =
        start_failing_git_with(&fake, Removal::DropsRecordThenFails, hold, |_| {}).await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    std::fs::write(folder.join("in-use.txt"), "held").unwrap();

    let token = token(&mut client, &workspace).await;
    let response = client
        .call("session.delete", json!({ "id": id, "token": token }))
        .await;
    assert_eq!(response["result"]["workspace_deleted"], true, "{response}");
    assert!(!folder.exists());
    assert!(listed(&mut client, &id).await.is_none());
}

/// The same, with the tries at the folder ending before the file is let
/// go: the last try fails, and so does the delete, leaving the file and the
/// session marked failed.
// verifies: PROTO-CORE-API-R113
#[cfg(windows)]
#[tokio::test]
async fn a_folder_still_in_use_when_the_tries_end_fails_the_delete() {
    let fake = Arc::new(FakeAdapter::new(1));
    // Held until Core, and with it the stand-in git, is dropped.
    let hold = Some(Duration::from_secs(600));
    let (core, mut client, _log) =
        start_failing_git_with(&fake, Removal::DropsRecordThenFails, hold, |config| {
            config.folder_try_window = Duration::from_millis(500)
        })
        .await;
    let (project, _repo) = project(&mut client, core.dir.path()).await;
    let (workspace, folder) = isolated(&mut client, &project).await;
    let id = idle_session(&mut client, &workspace).await;
    let file = folder.join("in-use.txt");
    std::fs::write(&file, "held").unwrap();

    let token = token(&mut client, &workspace).await;
    let error = client
        .error("session.delete", json!({ "id": id, "token": token }))
        .await;
    assert_eq!(kind(&error), "vcs_error", "{error}");
    assert!(file.exists());
    assert_eq!(
        listed(&mut client, &id).await.unwrap()["deleting"],
        "failed"
    );
}

// A delete whose step 5 waited its whole limit for another change to the
// project's worktrees starts none of its git work: it answers `vcs_error`,
// reads failed, and its folder is still there.
// verifies: PROTO-CORE-API-R119
#[tokio::test(flavor = "multi_thread")]
async fn a_delete_that_waited_too_long_for_its_turn_runs_no_git_and_answers_vcs_error() {
    use support::deleting::{hold_the_turn, made_through, with_stopping_adds};

    let fake = Arc::new(FakeAdapter::new(1));
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&fake) as Arc<dyn Adapter>];
    let gate = Arc::new(Gate::default());
    let wait = Duration::from_millis(300);
    let (core, git, mut client, project) = with_stopping_adds(&gate, wait, adapters).await;
    let workspace = made_through(&gate, &mut client, &project).await;
    let folder = std::path::PathBuf::from(workspace["path"].as_str().unwrap());
    let id = idle_session(&mut client, &workspace).await;
    let shown = token(&mut client, &workspace).await;

    // A create whose add stands stopped holds the project's turn.
    let mut holder = core.client().await;
    let holding = hold_the_turn(&gate, &mut holder, &project).await;
    let before = git.changes();

    let answer = client
        .call("session.delete", json!({ "id": id, "token": shown }))
        .await;
    assert_eq!(kind(&answer["error"]), "vcs_error", "{answer}");
    assert_eq!(
        listed(&mut client, &id).await.unwrap()["deleting"],
        "failed"
    );
    assert!(folder.is_dir());
    // It neither removed nor pruned a worktree.
    assert_eq!(git.changes(), before);

    gate.go();
    let made = holder.response(holding).await;
    assert_eq!(made["result"]["state"], json!("ready"), "{made}");
}
