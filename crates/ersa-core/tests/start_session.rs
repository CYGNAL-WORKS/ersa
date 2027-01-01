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
    setup_of(FakeAdapter::new(1), configure).await
}

/// [`setup_with`], with `fake` as the backend.
async fn setup_of(fake: FakeAdapter, configure: impl FnOnce(&mut ersa_core::CoreConfig)) -> Setup {
    let fake = Arc::new(fake);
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
// verifies: PROTO-HARNESS-TOOLS-R17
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
// verifies: PROTO-HARNESS-TOOLS-R17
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

/// A name the backend refuses. The caller's own tool would reach the session
/// by it, so the start stops there and the session stays. A backend with no
/// such tool needs no name: the session gets its work all the same, and the
/// answer says it has no name of the caller's.
// verifies: PROTO-HARNESS-TOOLS-R17
// verifies: PROTO-HARNESS-TOOLS-R18
#[tokio::test(flavor = "multi_thread")]
async fn a_name_refused_stops_only_a_start_that_needs_it() {
    for needed in [true, false] {
        let mut fake = FakeAdapter::new(1);
        fake.harness_needs.message_sessions = !needed;
        let Setup {
            core: _core,
            fake,
            mut client,
            workspace_id,
            ..
        } = setup_of(fake, |_| {}).await;
        let lead = caller(&mut client, &workspace_id, json!({})).await;
        fake.stats
            .refuse_renames
            .store(true, std::sync::atomic::Ordering::SeqCst);

        let arguments = json!({ "title": "Helper", "message": "Help with the notes." });
        let result = start_session(&fake, 0, arguments).await;

        let said = text(&result);
        assert!(
            said.contains("could not name it: the fake takes no name."),
            "{said}"
        );
        let ids = session_ids(&mut client).await;
        let left: Vec<&String> = ids.iter().filter(|id| **id != lead).collect();
        assert_eq!(left.len(), 1, "it stays");
        let messages = fake.stats.messages.lock().unwrap().clone();
        let last = &messages.last().unwrap().text;
        if needed {
            assert_eq!(result["isError"], true, "{result:#}");
            assert!(said.contains(left[0].as_str()), "{said}");
            assert_eq!(last, "idle", "the caller's own");
        } else {
            assert_eq!(result["isError"], Value::Null, "{result:#}");
            let named = json!({ "session_id": left[0] });
            assert_eq!(result["structuredContent"], named);
            assert_eq!(last, "Help with the notes.");

            // Refused its first message as well, it is not named by a title
            // it has not got.
            let arguments = json!({ "title": "Helper", "message": "stopped before the write" });
            let result = start_session(&fake, 0, arguments).await;
            assert_eq!(result["isError"], true, "{result:#}");
            let said = text(&result);
            assert!(
                said.contains("could not send it its first message"),
                "{said}"
            );
            assert!(!said.contains("Helper"), "{said}");
            let known = [&lead, left[0]];
            let now = session_ids(&mut client).await;
            let second = now.iter().find(|id| !known.contains(id)).unwrap();
            assert!(said.contains(second.as_str()), "{said}");
        }
    }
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

/// A call that came over a run's own endpoint stops where it is when the
/// client cancels it, and when its connection closes: it has no answer, and
/// what it made is gone.
// verifies: PROTO-HARNESS-TOOLS-R15
#[tokio::test(flavor = "multi_thread")]
async fn a_call_over_an_endpoint_is_dropped_when_canceled_or_cut_off() {
    let Setup {
        core: _core,
        fake,
        mut client,
        project_id,
        workspace_id,
    } = setup_with(|config| config.tools_program = Some("the-program".into())).await;
    let lead = caller(&mut client, &workspace_id, json!({})).await;
    let before = workspaces(&mut client, &project_id).await;
    let command = server(&fake, 0).command().await.expect("a command");
    let endpoint = ersa_core::platform::labelled_endpoint(&command.args[2]).unwrap();
    let held = fake.start_gate.lock().await;

    for canceled in [true, false] {
        let mut tools = Client::connect(&endpoint).await;
        let start = call(json!({ "title": "Helper", "message": "m" }));
        tools.send_line(&start.to_string()).await;
        until("the new session is listed", async || {
            let ids = session_ids(&mut client).await;
            seen(ids.len() == 2, format!("{} sessions", ids.len()))
        })
        .await;
        if canceled {
            let cancel = json!({ "jsonrpc": "2.0", "method": "notifications/cancelled",
                "params": { "requestId": 7 } });
            tools.send_line(&cancel.to_string()).await;
        } else {
            drop(tools);
            tools = Client::connect(&endpoint).await;
        }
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
        // The next answer is to the next request: the call has none.
        let ping = json!({ "jsonrpc": "2.0", "id": 8, "method": "ping" });
        tools.send_line(&ping.to_string()).await;
        assert_eq!(tools.read_line().await.unwrap()["id"], 8);
    }
    drop(held);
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

/// `start_session` called through start `n`'s server, held at the fake's
/// start gate until a second client sees the new session's first tile:
/// the new session as that client then lists it, while its backend is
/// still starting, and the call's answer once let go.
async fn started_while_held(s: &Setup, n: usize, title: &str) -> (Value, Value) {
    let mut watcher = s.core.client().await;
    let known = session_ids(&mut watcher).await;
    let held = s.fake.start_gate.lock().await;
    let calling = tokio::spawn({
        let server = server(&s.fake, n);
        // "idle" is the message the fake ends a turn on.
        let arguments = json!({ "title": title, "message": "idle" });
        async move { server.message(call(arguments)).await }
    });
    let tile = watcher
        .notification_where(|n| {
            n["method"] == "session.tile"
                && !known
                    .iter()
                    .any(|id| n["params"]["session_id"] == id.as_str())
        })
        .await;
    let id = tile["params"]["session_id"].as_str().unwrap().to_string();
    let first = listed(&mut watcher, &id).await;
    assert_eq!(first["state"], "starting");
    drop(held);
    let answer = calling.await.unwrap().expect("an answer");
    assert_eq!(answer["result"]["structuredContent"]["session_id"], id);
    (first, answer["result"].clone())
}

fn id_of(session: &Value) -> String {
    session["id"].as_str().unwrap().to_string()
}

/// A started session is stored with its caller as its starting session and
/// in its caller's section, or in none when the caller is in none, so the
/// first `session.list` that has it already says both; Core keeps them
/// across a restart; and no other session has a starting session: not the
/// caller, which the Interface created, nor a fork of a started session.
// verifies: PROTO-HARNESS-TOOLS-R10
// verifies: PROTO-CORE-API-R188
#[tokio::test(flavor = "multi_thread")]
async fn a_started_session_lists_its_starting_session_and_section_across_a_restart() {
    let s = setup().await;
    let mut client = s.core.client().await;
    let lead = caller(&mut client, &s.workspace_id, json!({})).await;
    let section = client
        .result("section.create", json!({ "name": "Work" }))
        .await;
    let section = id_of(&section);
    client
        .result(
            "session.arrange",
            json!({ "id": lead, "section_id": section }),
        )
        .await;

    // In the caller's section: listed so from the first.
    let (first, _) = started_while_held(&s, 0, "In the section").await;
    let in_section = id_of(&first);
    assert_eq!(first["started_by"], lead.as_str());
    assert_eq!(first["section_id"], section.as_str());
    // The caller in none: the new session in none.
    client
        .result("session.arrange", json!({ "id": lead, "section_id": null }))
        .await;
    let (first, _) = started_while_held(&s, 0, "In none").await;
    let in_none = id_of(&first);
    assert_eq!(first["started_by"], lead.as_str());
    assert_eq!(first.get("section_id"), None);
    // Sessions it did not start have none.
    let listed_lead = listed(&mut client, &lead).await;
    assert_eq!(listed_lead.get("started_by"), None, "{listed_lead:#}");
    wait_for_state(&mut client, &in_section, "idle").await;
    let fork = client
        .result("session.fork", json!({ "id": in_section }))
        .await;
    let fork = id_of(&fork);
    let forked = listed(&mut client, &fork).await;
    assert_eq!(forked.get("started_by"), None, "{forked:#}");
    assert_eq!(forked["section_id"], section.as_str());

    // Kept across a restart, from the store.
    let Setup { fake, core, .. } = s;
    let records = Arc::clone(&fake.records);
    let (_core, mut client) = support::restarted(core, FakeAdapter::with_records(records)).await;
    let again = listed(&mut client, &in_section).await;
    assert_eq!(again["started_by"], lead.as_str());
    assert_eq!(again["section_id"], section.as_str());
    let again = listed(&mut client, &in_none).await;
    assert_eq!(again["started_by"], lead.as_str());
    assert_eq!(again.get("section_id"), None);
    for other in [&lead, &fork] {
        let again = listed(&mut client, other).await;
        assert_eq!(again.get("started_by"), None, "{again:#}");
    }
}

/// Removing a starting session, and deleting one, leaves the sessions it
/// started with no starting session at once, and after a restart.
// verifies: PROTO-CORE-API-R190
#[tokio::test(flavor = "multi_thread")]
async fn removing_or_deleting_a_starting_session_leaves_its_started_sessions_with_none() {
    let s = setup().await;
    let mut client = s.core.client().await;
    let lead = caller(&mut client, &s.workspace_id, json!({})).await;
    let (first, _) = started_while_held(&s, 0, "Started by lead").await;
    let middle = id_of(&first);
    wait_for_state(&mut client, &middle, "idle").await;
    // The second start of the fake's is the started session's.
    let (first, _) = started_while_held(&s, 1, "Started by middle").await;
    let last = id_of(&first);
    assert_eq!(first["started_by"], middle.as_str());

    // `session.remove` of the stopped lead.
    client.result("session.stop", json!({ "id": lead })).await;
    wait_for_state(&mut client, &lead, "ended").await;
    client.result("session.remove", json!({ "id": lead })).await;
    let now = listed(&mut client, &middle).await;
    assert_eq!(now.get("started_by"), None, "{now:#}");
    assert_eq!(
        listed(&mut client, &last).await["started_by"],
        middle.as_str()
    );

    // `session.delete` of the middle one, in its own isolated workspace.
    let workspace = json!({ "id": listed(&mut client, &middle).await["workspace_id"] });
    let token = support::deleting::token(&mut client, &workspace).await;
    client
        .result("session.delete", json!({ "id": middle, "token": token }))
        .await;
    until("the middle session is deleted", async || {
        let ids = session_ids(&mut client).await;
        seen(!ids.contains(&middle), ids)
    })
    .await;
    let now = listed(&mut client, &last).await;
    assert_eq!(now.get("started_by"), None, "{now:#}");

    let Setup { fake, core, .. } = s;
    let records = Arc::clone(&fake.records);
    let (_core, mut client) = support::restarted(core, FakeAdapter::with_records(records)).await;
    let again = listed(&mut client, &last).await;
    assert_eq!(again.get("started_by"), None, "{again:#}");
}

/// Detach to top level: `session.arrange` with `started_by: null` leaves a
/// started session with no starting session, in its answer, in the list and
/// after a restart, while the sessions it started keep it as theirs. A
/// session with none is left as it is, and any other value of `started_by`
/// is `invalid_params` and changes nothing.
// verifies: PROTO-CORE-API-R189
// verifies: FLOW-ORGANIZE-SESSIONS-R47
#[tokio::test(flavor = "multi_thread")]
async fn detaching_a_started_session_leaves_it_none_and_keeps_its_own() {
    let s = setup().await;
    let mut client = s.core.client().await;
    let lead = caller(&mut client, &s.workspace_id, json!({})).await;
    let (first, _) = started_while_held(&s, 0, "Started by lead").await;
    let middle = id_of(&first);
    wait_for_state(&mut client, &middle, "idle").await;
    let (first, _) = started_while_held(&s, 1, "Started by middle").await;
    let last = id_of(&first);
    assert_eq!(first["started_by"], middle.as_str());

    // Any value but null is refused, naming another session or its own
    // starting session alike, and nothing changes.
    for value in [json!(last), json!(lead), json!(""), json!(1)] {
        let error = client
            .error(
                "session.arrange",
                json!({ "id": middle, "started_by": value, "pinned": true }),
            )
            .await;
        assert_eq!(error["code"], -32602, "{value}: {error:#}");
        let now = listed(&mut client, &middle).await;
        assert_eq!(now["started_by"], lead.as_str(), "{value}: {now:#}");
        assert_eq!(now["pinned"], false, "{value}: {now:#}");
    }

    // Detached: none from Core's answer on, and the fields not given are
    // left as they were.
    let detached = client
        .result(
            "session.arrange",
            json!({ "id": middle, "started_by": null }),
        )
        .await;
    assert_eq!(detached["id"], middle.as_str());
    assert_eq!(detached.get("started_by"), None, "{detached:#}");
    assert_eq!(detached["pinned"], false);
    let now = listed(&mut client, &middle).await;
    assert_eq!(now.get("started_by"), None, "{now:#}");
    // What it started still names it (FLOW-ORGANIZE-SESSIONS-R47).
    assert_eq!(
        listed(&mut client, &last).await["started_by"],
        middle.as_str()
    );

    // A session with none is left as it is.
    let unchanged = client
        .result("session.arrange", json!({ "id": lead, "started_by": null }))
        .await;
    assert_eq!(unchanged.get("started_by"), None, "{unchanged:#}");
    let again = client
        .result(
            "session.arrange",
            json!({ "id": middle, "started_by": null }),
        )
        .await;
    assert_eq!(again.get("started_by"), None, "{again:#}");

    // Kept across a restart, from the store.
    let Setup { fake, core, .. } = s;
    let records = Arc::clone(&fake.records);
    let (_core, mut client) = support::restarted(core, FakeAdapter::with_records(records)).await;
    let again = listed(&mut client, &middle).await;
    assert_eq!(again.get("started_by"), None, "{again:#}");
    assert_eq!(
        listed(&mut client, &last).await["started_by"],
        middle.as_str()
    );
}

/// The fake names each new session itself as it starts. A session
/// `start_session` started is named once its backend runs, Core waiting for
/// the id its backend named it by to be stored.
// verifies: PROTO-CORE-API-R196
#[tokio::test(flavor = "multi_thread")]
async fn a_started_session_is_named_once_its_backend_has_named_it() {
    let projecting = Arc::new(ersa_core::Gate::default());
    let storing = Arc::new(ersa_core::Gate::default());
    let (held_projecting, held_storing) = (Arc::clone(&projecting), Arc::clone(&storing));
    let Setup {
        core: _core,
        fake,
        mut client,
        workspace_id,
        ..
    } = setup_with(move |config| {
        config
            .holds
            .set(ersa_core::Point::StartProjecting, held_projecting);
        config
            .holds
            .set(ersa_core::Point::StoreBackendId, held_storing);
    })
    .await;
    let _let_go = (
        support::LetGo(Arc::clone(&projecting)),
        support::LetGo(Arc::clone(&storing)),
    );
    // The caller's own id is stored as any session's.
    let caller_named = tokio::spawn({
        let storing = Arc::clone(&storing);
        async move {
            support::reached(&storing).await;
            storing.go();
        }
    });
    caller(&mut client, &workspace_id, json!({})).await;
    caller_named.await.unwrap();

    let calling = tokio::spawn({
        let server = server(&fake, 0);
        async move {
            server
                .message(call(json!({ "title": "Helper", "message": "idle" })))
                .await
        }
    });
    // The new session's backend has named it and runs; Core has not
    // stored the id yet.
    support::reached(&storing).await;
    support::reached(&projecting).await;
    projecting.open();
    storing.open();
    let answer = calling.await.unwrap().expect("an answer");
    assert!(answer["result"]["isError"] != json!(true), "{answer:#}");
    assert_eq!(
        fake.stats
            .live_renames
            .load(std::sync::atomic::Ordering::SeqCst),
        1
    );
}
