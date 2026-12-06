//! A session starts a session through the harness tools server's
//! `start_session` (PROTO-HARNESS-TOOLS), driven through the server Core
//! offered the fake adapter's start (`support/fake.rs`), with a client on
//! Core's socket to see what the Interface would.

mod support;

use std::sync::Arc;
use std::time::Duration;

use ersa_core::Adapter;
use serde_json::{Value, json};
use support::fake::{self, FakeAdapter};
use support::{Client, TestCore, start_with_adapters, tempdir, wait_for_state};

/// A Core with the fake backend, a client attached to it, and a git
/// project with an isolated workspace for the caller.
struct Setup {
    fake: Arc<FakeAdapter>,
    /// Holds the temporary folder the project is in: dropped, it goes.
    core: TestCore,
    client: Client,
    project_id: String,
    workspace_id: String,
}

async fn setup() -> Setup {
    setup_with(|_| {}).await
}

/// [`setup`], with `configure` applied to Core's configuration.
async fn setup_with(configure: impl FnOnce(&mut ersa_core::CoreConfig)) -> Setup {
    let fake = Arc::new(FakeAdapter::new(1));
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&fake) as Arc<dyn Adapter>];
    let configured = |config: &mut ersa_core::CoreConfig| {
        support::detecting(config);
        configure(config);
    };
    let core = start_with_adapters(tempdir(), configured, adapters).await;
    let mut client = core.client().await;
    let project = support::project(&mut client, core.dir.path()).await;
    let project_id = project["id"].as_str().unwrap().to_string();
    let workspace = client
        .result("workspace.create", json!({ "project_id": project_id }))
        .await;
    let workspace_id = workspace["id"].as_str().unwrap().to_string();
    Setup {
        fake,
        core,
        client,
        project_id,
        workspace_id,
    }
}

/// A session of the fake's in `workspace_id`, created with `settings`, that
/// has taken a turn and is idle: the caller.
async fn caller(client: &mut Client, workspace_id: &str, settings: Value) -> String {
    let mut params = json!({ "workspace_id": workspace_id, "backend": fake::BACKEND });
    params
        .as_object_mut()
        .unwrap()
        .extend(settings.as_object().unwrap().clone());
    let session = client.result("session.create", params).await;
    let id = session["id"].as_str().unwrap().to_string();
    client
        .result("session.send", json!({ "id": id, "text": "idle" }))
        .await;
    wait_for_state(client, &id, "idle").await;
    id
}

/// The `n`th start's server (from 0), as the fake was offered it.
fn server(fake: &FakeAdapter, n: usize) -> Arc<dyn ersa_adapter::HarnessTools> {
    fake.stats.harness_tools.lock().unwrap()[n]
        .0
        .clone()
        .unwrap_or_else(|| panic!("start {n} was offered no harness tools server"))
}

/// `start_session` called through start `n`'s server with `arguments`: the
/// tool's result.
async fn start_session(fake: &FakeAdapter, n: usize, arguments: Value) -> Value {
    let answer = server(fake, n)
        .message(call(arguments))
        .await
        .expect("an answer");
    assert_eq!(answer["id"], 7, "{answer:#}");
    answer["result"].clone()
}

fn call(arguments: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call",
            "params": { "name": "start_session", "arguments": arguments } })
}

/// The sessions Core lists, by id.
async fn session_ids(client: &mut Client) -> Vec<String> {
    let listed = client.result("session.list", json!({})).await;
    listed
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_str().unwrap().to_string())
        .collect()
}

async fn listed(client: &mut Client, id: &str) -> Value {
    support::listed(client, id)
        .await
        .unwrap_or_else(|| panic!("session {id} is not listed"))
}

/// The workspaces of `project_id`.
async fn workspaces(client: &mut Client, project_id: &str) -> Vec<Value> {
    let listed = client
        .result("workspace.list", json!({ "project_id": project_id }))
        .await;
    listed.as_array().unwrap().clone()
}

/// Polls `check` until it holds, failing after a minute (a removal runs git
/// and deletes a folder, which a busy runner can take a while over) with
/// what `check` last saw.
async fn until<F: AsyncFnMut() -> Result<(), String>>(what: &str, mut check: F) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
    while let Err(seen) = check().await {
        assert!(
            tokio::time::Instant::now() < deadline,
            "never: {what}; last saw {seen}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// `Ok` when `holds`, else what was seen.
fn seen(holds: bool, what: impl std::fmt::Debug) -> Result<(), String> {
    if holds {
        Ok(())
    } else {
        Err(format!("{what:?}"))
    }
}

/// The text of a tool's result.
fn text(result: &Value) -> &str {
    result["content"][0]["text"].as_str().unwrap_or_default()
}

/// What a caller's start makes, made in order: a new isolated workspace of
/// the caller's project, a session there with the caller's backend, model
/// and effort and permission mode (or the one asked for), named the title,
/// then the message as its first turn; answered with the session's id and
/// its name, once it has the message.
// verifies: PROTO-HARNESS-TOOLS-R02
// verifies: PROTO-HARNESS-TOOLS-R03
// verifies: PROTO-HARNESS-TOOLS-R08
#[tokio::test(flavor = "multi_thread")]
async fn a_session_starts_one_in_a_new_workspace_of_its_project() {
    let Setup {
        // Held to the test's end: it keeps the project's folder.
        core: _core,
        fake,
        mut client,
        project_id,
        workspace_id,
        ..
    } = setup().await;
    // A caller whose effort its model lists, in a mode that asks less than
    // the default.
    let lead = caller(
        &mut client,
        &workspace_id,
        json!({ "model": "model-b", "effort": "low", "permission_mode": "auto" }),
    )
    .await;
    let before = workspaces(&mut client, &project_id).await.len();

    let title = "Helper ".repeat(7) + "abcdefghij"; // 59 characters
    assert_eq!(title.chars().count(), 59);
    let result = start_session(
        &fake,
        0,
        json!({ "title": title, "message": "Help with the notes." }),
    )
    .await;
    assert_eq!(result["isError"], Value::Null, "{result:#}");

    // The new session, listed in a new isolated workspace of the project.
    let id = result["structuredContent"]["session_id"]
        .as_str()
        .unwrap()
        .to_string();
    let started = listed(&mut client, &id).await;
    assert_eq!(started["backend"], fake::BACKEND);
    assert_eq!(started["title"], title.as_str());
    assert_eq!(
        result["structuredContent"],
        json!({ "session_id": id, "title": title })
    );
    assert!(text(&result).contains(&format!("{title:?}")), "{result:#}");
    let after = workspaces(&mut client, &project_id).await;
    assert_eq!(after.len(), before + 1);
    let made = after
        .iter()
        .find(|w| w["id"] == started["workspace_id"])
        .expect("the new session's workspace is the project's");
    assert_eq!(made["kind"], "isolated");
    assert_ne!(made["id"].as_str(), Some(workspace_id.as_str()));
    assert!(
        made["vcs_ref"].as_str().unwrap().starts_with("ersa/"),
        "{made}"
    );

    // Started as a fork of the caller would be, in the caller's mode.
    let configs = fake.stats.started(2).await;
    let config = &configs[1];
    assert_eq!(config.cwd, made["path"].as_str().unwrap());
    assert_eq!(config.model.as_deref(), Some("model-b"));
    assert_eq!(config.effort.as_deref(), Some("low"));
    assert_eq!(config.permission_mode, "auto");

    // Named, then given the message as its first turn.
    let log = client.result("session.raw_log", json!({ "id": id })).await;
    let host: Vec<String> = log
        .as_array()
        .unwrap_or_else(|| panic!("{log:#}"))
        .iter()
        .filter(|entry| entry["dir"] == "host")
        .filter_map(|entry| {
            let line: Value = serde_json::from_str(entry["line"].as_str()?).ok()?;
            line["t"].as_str().map(String::from)
        })
        .collect();
    assert_eq!(host, ["hello", "rename", "user"], "{log:#}");
    let messages = fake.stats.messages.lock().unwrap().clone();
    assert_eq!(messages.last().unwrap().text, "Help with the notes.");

    // A mode that asks more than the caller's is taken.
    let result = start_session(
        &fake,
        0,
        json!({ "title": "Asker", "message": "m", "permission_mode": "ask" }),
    )
    .await;
    assert_eq!(result["isError"], Value::Null, "{result:#}");
    assert_eq!(fake.stats.started(3).await[2].permission_mode, "ask");
    assert_eq!(session_ids(&mut client).await.len(), 3);
    let _ = lead;
}

/// An effort the caller's model does not take is not carried over: the
/// new session gets none, and a caller in the default mode starts one in it.
// verifies: PROTO-HARNESS-TOOLS-R03
#[tokio::test(flavor = "multi_thread")]
async fn an_effort_its_model_does_not_list_is_left_to_the_backend() {
    let Setup {
        // Held to the test's end: it keeps the project's folder.
        core: _core,
        fake,
        mut client,
        workspace_id,
        ..
    } = setup().await;
    caller(
        &mut client,
        &workspace_id,
        json!({ "model": "model-b", "effort": "high" }),
    )
    .await;
    let result = start_session(&fake, 0, json!({ "title": "Helper", "message": "m" })).await;
    assert_eq!(result["isError"], Value::Null, "{result:#}");
    let config = &fake.stats.started(2).await[1];
    assert_eq!(config.model.as_deref(), Some("model-b"));
    assert_eq!(config.effort, None);
    assert_eq!(config.permission_mode, "ask");
}

/// A caller whose backend reports a model and a permission mode of its own
/// choosing, as a model switched in the CLI's own tools is: the new session
/// takes the model a fork would, the id the backend reported though no
/// choice of `backend.list` names it, and, for a mode `backend.list` does
/// not list, the backend's default mode.
// verifies: PROTO-HARNESS-TOOLS-R03
#[tokio::test(flavor = "multi_thread")]
async fn what_the_callers_backend_reported_is_carried_over_as_a_fork_takes_it() {
    let Setup {
        core: _core,
        fake,
        mut client,
        workspace_id,
        ..
    } = setup().await;
    let lead = caller(&mut client, &workspace_id, json!({})).await;
    client
        .result(
            "session.send",
            json!({ "id": lead, "text": "report model-b-1 bypass" }),
        )
        .await;
    until("the caller's report is listed", async || {
        let listed = listed(&mut client, &lead).await;
        let reported = listed["model"] == "model-b-1" && listed["permission_mode"] == "bypass";
        seen(reported, (&listed["model"], &listed["permission_mode"]))
    })
    .await;

    let result = start_session(&fake, 0, json!({ "title": "Helper", "message": "m" })).await;
    assert_eq!(result["isError"], Value::Null, "{result:#}");
    let config = &fake.stats.started(2).await[1];
    assert_eq!(config.model.as_deref(), Some("model-b-1"));
    assert_eq!(config.permission_mode, "ask");
}

/// The answer names the session as its backend announced it, which may not
/// be the title asked for.
// verifies: PROTO-HARNESS-TOOLS-R08
#[tokio::test(flavor = "multi_thread")]
async fn the_answer_names_the_session_as_its_backend_announced_it() {
    let Setup {
        core: _core,
        fake,
        mut client,
        workspace_id,
        ..
    } = setup().await;
    caller(&mut client, &workspace_id, json!({})).await;
    // The fake announces this name as it takes the first message.
    let result = start_session(
        &fake,
        0,
        json!({ "title": "Helper", "message": "announce Helper 2" }),
    )
    .await;
    assert_eq!(result["isError"], Value::Null, "{result:#}");
    assert_eq!(result["structuredContent"]["title"], "Helper 2");
    assert!(text(&result).contains("\"Helper 2\""), "{result:#}");
}

/// Each refusal of the call's input: said in words, with `isError`, and
/// nothing started: no workspace, no session, no backend.
// verifies: PROTO-HARNESS-TOOLS-R04
// verifies: PROTO-HARNESS-TOOLS-R05
#[tokio::test(flavor = "multi_thread")]
async fn a_refused_call_starts_nothing() {
    let Setup {
        // Held to the test's end: it keeps the project's folder.
        core: _core,
        fake,
        mut client,
        project_id,
        workspace_id,
        ..
    } = setup().await;
    caller(&mut client, &workspace_id, json!({})).await;
    let workspaces_before = workspaces(&mut client, &project_id).await;
    let sixty = "x".repeat(60);

    for (arguments, why) in [
        (json!({ "title": "", "message": "m" }), "cannot be empty"),
        (
            json!({ "title": " \n ", "message": "m" }),
            "cannot be empty",
        ),
        (
            json!({ "title": sixty, "message": "m" }),
            "fewer than 60 characters",
        ),
        (json!({ "title": "t", "message": "" }), "can't be empty"),
        (json!({ "message": "m" }), "`title` is required"),
        (
            json!({ "title": "t", "message": "m", "permission_mode": "bypass" }),
            "The permission mode \"bypass\" is not one this backend offers: ask, auto.",
        ),
        // The caller asks before acting; `auto` asks less.
        (
            json!({ "title": "t", "message": "m", "permission_mode": "auto" }),
            "asks the person less than yours",
        ),
    ] {
        let result = start_session(&fake, 0, arguments.clone()).await;
        assert_eq!(result["isError"], true, "{arguments}: {result:#}");
        assert!(text(&result).contains(why), "{arguments}: {result:#}");
    }
    assert_eq!(session_ids(&mut client).await.len(), 1);
    assert_eq!(
        workspaces(&mut client, &project_id).await,
        workspaces_before
    );
    assert_eq!(
        fake.stats.starts.load(std::sync::atomic::Ordering::SeqCst),
        1
    );
}

/// A caller in a folder with no version control: there is no isolated
/// workspace to give, so the call is refused and nothing is made.
// verifies: PROTO-HARNESS-TOOLS-R06
#[tokio::test(flavor = "multi_thread")]
async fn a_project_with_no_isolated_workspaces_is_refused() {
    let Setup {
        fake,
        core,
        mut client,
        ..
    } = setup().await;
    let folder = core.dir.path().join("plain");
    std::fs::create_dir_all(&folder).unwrap();
    let project = client
        .result(
            "project.add",
            json!({ "host_id": "local", "path": folder.display().to_string(), "trusted": false }),
        )
        .await;
    let root = workspaces(&mut client, project["id"].as_str().unwrap()).await;
    assert_eq!(root.len(), 1);
    caller(&mut client, root[0]["id"].as_str().unwrap(), json!({})).await;

    let result = start_session(&fake, 0, json!({ "title": "Helper", "message": "m" })).await;
    assert_eq!(result["isError"], true, "{result:#}");
    assert!(
        text(&result).contains("could not make its workspace"),
        "{result:#}"
    );
    assert!(
        text(&result).contains("only git projects get isolated workspaces"),
        "{result:#}"
    );
    assert_eq!(session_ids(&mut client).await.len(), 1);
    assert_eq!(
        workspaces(&mut client, project["id"].as_str().unwrap())
            .await
            .len(),
        1
    );
}

/// A backend that fails to start: the answer says which step failed, with
/// the backend's reason, and Core removes the session and the workspace it
/// made, since nobody else is there to.
// verifies: PROTO-HARNESS-TOOLS-R07
#[tokio::test(flavor = "multi_thread")]
async fn a_start_that_fails_before_the_backend_runs_leaves_nothing() {
    let Setup {
        // Held to the test's end: it keeps the project's folder.
        core: _core,
        fake,
        mut client,
        project_id,
        workspace_id,
        ..
    } = setup().await;
    let lead = caller(&mut client, &workspace_id, json!({})).await;
    let before = workspaces(&mut client, &project_id).await;
    fake.fail_start
        .store(true, std::sync::atomic::Ordering::SeqCst);

    let result = start_session(&fake, 0, json!({ "title": "Helper", "message": "m" })).await;
    assert_eq!(result["isError"], true, "{result:#}");
    assert!(
        text(&result).contains("could not start the session's backend"),
        "{result:#}"
    );
    assert!(
        text(&result).contains("the fake refused to start"),
        "{result:#}"
    );
    assert_eq!(session_ids(&mut client).await, [lead]);
    assert_eq!(workspaces(&mut client, &project_id).await, before);
}

/// A first message refused once the new session's backend runs: the
/// session is the person's, so it stays, and the answer names it.
// verifies: PROTO-HARNESS-TOOLS-R07
#[tokio::test(flavor = "multi_thread")]
async fn a_first_message_refused_once_running_leaves_the_session() {
    let Setup {
        // Held to the test's end: it keeps the project's folder.
        core: _core,
        fake,
        mut client,
        workspace_id,
        ..
    } = setup().await;
    let lead = caller(&mut client, &workspace_id, json!({})).await;

    // The fake's backend is found stopped before this message is written.
    let result = start_session(
        &fake,
        0,
        json!({ "title": "Helper", "message": "stopped before the write" }),
    )
    .await;
    assert_eq!(result["isError"], true, "{result:#}");
    assert!(
        text(&result).contains("could not send it its first message"),
        "{result:#}"
    );
    let ids = session_ids(&mut client).await;
    let left: Vec<&String> = ids.iter().filter(|id| **id != lead).collect();
    assert_eq!(left.len(), 1, "sessions other than the caller");
    assert!(text(&result).contains("\"Helper\""), "{result:#}");
    assert!(text(&result).contains(left[0].as_str()), "{result:#}");
}

/// Every attached client hears of the new session as soon as Core lists
/// it, while its backend is still starting, since no client asked for it.
// verifies: PROTO-CORE-API-R187
#[tokio::test(flavor = "multi_thread")]
async fn a_started_session_is_announced_once_listed() {
    let Setup {
        fake,
        core,
        mut client,
        workspace_id,
        ..
    } = setup().await;
    let lead = caller(&mut client, &workspace_id, json!({})).await;
    let mut watcher = core.client().await;

    let held = fake.start_gate.lock().await;
    let calling = tokio::spawn({
        let server = server(&fake, 0);
        async move {
            server
                .message(call(json!({ "title": "Helper", "message": "m" })))
                .await
        }
    });
    let tile = watcher
        .notification_where(|n| {
            n["method"] == "session.tile" && n["params"]["session_id"] != lead.as_str()
        })
        .await;
    let id = tile["params"]["session_id"].as_str().unwrap().to_string();
    // Listed already, while the backend is held starting.
    assert_eq!(listed(&mut watcher, &id).await["state"], "starting");
    drop(held);
    let answer = calling.await.unwrap().expect("an answer");
    assert_eq!(answer["result"]["structuredContent"]["session_id"], id);
}

/// A call the backend cancels while the new session's backend is still
/// starting: no answer, no further step, and Core removes the session and
/// the workspace it made.
// verifies: PROTO-HARNESS-TOOLS-R09
#[tokio::test(flavor = "multi_thread")]
async fn a_call_cancelled_before_the_backend_runs_leaves_nothing() {
    let Setup {
        // Held to the test's end: it keeps the project's folder.
        core: _core,
        fake,
        mut client,
        project_id,
        workspace_id,
        ..
    } = setup().await;
    let lead = caller(&mut client, &workspace_id, json!({})).await;
    let before = workspaces(&mut client, &project_id).await;

    let held = fake.start_gate.lock().await;
    let calling = tokio::spawn({
        let server = server(&fake, 0);
        async move {
            server
                .message(call(json!({ "title": "Helper", "message": "m" })))
                .await
        }
    });
    until("the new session is listed", async || {
        let ids = session_ids(&mut client).await;
        seen(ids.len() == 2, format!("{} sessions", ids.len()))
    })
    .await;
    // The adapter drops the call's future when the CLI cancels it.
    calling.abort();
    assert!(calling.await.unwrap_err().is_cancelled());

    // Gone while its backend is still held starting: it never ran.
    until("the session and its workspace are gone", async || {
        let ids = session_ids(&mut client).await;
        let made = workspaces(&mut client, &project_id).await;
        let gone = ids == [lead.clone()] && made == before;
        seen(
            gone,
            format!("{} sessions, {} workspaces", ids.len(), made.len()),
        )
    })
    .await;
    drop(held);
    let messages = fake.stats.messages.lock().unwrap().clone();
    assert_eq!(messages.len(), 1, "only the caller's own: {messages:?}");
    assert_eq!(
        fake.stats
            .live_renames
            .load(std::sync::atomic::Ordering::SeqCst),
        0
    );
}

/// A call cancelled once the new session's backend runs: the session is the
/// person's, and stays.
// verifies: PROTO-HARNESS-TOOLS-R09
#[tokio::test(flavor = "multi_thread")]
async fn a_call_cancelled_once_the_backend_runs_leaves_the_session() {
    let Setup {
        // Held to the test's end: it keeps the project's folder.
        core: _core,
        fake,
        mut client,
        workspace_id,
        ..
    } = setup().await;
    let lead = caller(&mut client, &workspace_id, json!({})).await;

    let calling = tokio::spawn({
        let server = server(&fake, 0);
        async move {
            server
                .message(call(json!({ "title": "Helper", "message": "slow" })))
                .await
        }
    });
    // Named: its backend runs.
    until("the new session is named", async || {
        let renames = fake
            .stats
            .live_renames
            .load(std::sync::atomic::Ordering::SeqCst);
        seen(renames == 1, renames)
    })
    .await;
    calling.abort();
    assert!(calling.await.unwrap_err().is_cancelled());

    let ids = session_ids(&mut client).await;
    let started = ids
        .iter()
        .find(|id| **id != lead)
        .expect("still listed")
        .clone();
    // It takes a message of the person's as any session does, once a
    // message the start may have begun sending is through.
    until("the person's message is taken", async || {
        let answer = client
            .call("session.send", json!({ "id": started, "text": "idle" }))
            .await;
        seen(answer.get("result").is_some(), answer)
    })
    .await;
    wait_for_state(&mut client, &started, "idle").await;
    assert!(session_ids(&mut client).await.contains(&started));
}

/// A call cancelled once the new session's backend is ready, while Core
/// still waits for its start's lines to be projected: the backend runs, so
/// the session is the person's and stays.
// verifies: PROTO-HARNESS-TOOLS-R09
#[tokio::test(flavor = "multi_thread")]
async fn a_call_cancelled_as_the_backend_becomes_ready_leaves_the_session() {
    let projecting = Arc::new(ersa_core::Gate::default());
    let held = Arc::clone(&projecting);
    let Setup {
        core: _core,
        fake,
        mut client,
        workspace_id,
        ..
    } = setup_with(move |config| {
        config.holds.set(ersa_core::Point::StartProjecting, held);
    })
    .await;
    let _let_go = support::LetGo(Arc::clone(&projecting));
    let lead = caller(&mut client, &workspace_id, json!({})).await;

    let calling = tokio::spawn({
        let server = server(&fake, 0);
        async move {
            server
                .message(call(json!({ "title": "Helper", "message": "m" })))
                .await
        }
    });
    // Ready, and held before its start is projected.
    support::reached(&projecting).await;
    calling.abort();
    assert!(calling.await.unwrap_err().is_cancelled());
    projecting.open();

    let ids = session_ids(&mut client).await;
    let started = ids
        .iter()
        .find(|id| **id != lead)
        .expect("still listed")
        .clone();
    // It takes a message of the person's as any session does.
    until("the person's message is taken", async || {
        let answer = client
            .call("session.send", json!({ "id": started, "text": "idle" }))
            .await;
        seen(answer.get("result").is_some(), answer)
    })
    .await;
    wait_for_state(&mut client, &started, "idle").await;
    assert!(session_ids(&mut client).await.contains(&started));
    // Named and sent nothing: the start stopped where the cancel found it.
    assert_eq!(
        fake.stats
            .live_renames
            .load(std::sync::atomic::Ordering::SeqCst),
        0
    );
}
