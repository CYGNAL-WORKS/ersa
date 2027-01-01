//! The harness tools server reaches every session Core starts, resumes or
//! forks (PROTO-HARNESS-TOOLS, Parties), through the Core API with the fake
//! adapter (`support/fake.rs`), which keeps the server each start's sink
//! offered it.

mod support;

use std::sync::Arc;
use std::time::Duration;

use ersa_adapter::OpenElsewhere;
use ersa_core::{Adapter, CoreConfig, platform};
use serde_json::{Value, json};
use support::fake::{self, FakeAdapter};
use support::log::Log;
use support::{Client, TestCore, start_with_adapters, tempdir, wait_for_state, workspace};

/// A new session of the fake's that has taken a turn and is idle.
async fn idle_session(core: &TestCore, client: &mut Client) -> String {
    let workspace_id = workspace(client, core.dir.path()).await;
    let session = client
        .result(
            "session.create",
            json!({ "workspace_id": workspace_id, "backend": fake::BACKEND }),
        )
        .await;
    let id = session["id"].as_str().unwrap().to_string();
    client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    client.events_until("session.started").await;
    client
        .result("session.send", json!({ "id": id, "text": "idle" }))
        .await;
    wait_for_state(client, &id, "idle").await;
    id
}

/// One JSON-RPC request to the server start `n` (from 0) was offered.
async fn ask(fake: &FakeAdapter, n: usize, request: Value) -> Value {
    let served = fake.stats.harness_tools.lock().unwrap()[n].clone();
    let server = served
        .0
        .unwrap_or_else(|| panic!("start {n} was offered no harness tools server"));
    server.message(request).await.expect("an answer")
}

/// The tools start `n`'s server lists, by name.
async fn listed(fake: &FakeAdapter, n: usize) -> Vec<String> {
    let answer = ask(
        fake,
        n,
        json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
    )
    .await;
    answer["result"]["tools"]
        .as_array()
        .unwrap_or_else(|| panic!("{answer:#}"))
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_string())
        .collect()
}

/// Calls `start_session` through start `n`'s server, with an empty title,
/// which it refuses before starting anything.
async fn call(fake: &FakeAdapter, n: usize) {
    let answer = ask(
        fake,
        n,
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call",
                "params": { "name": "start_session",
                            "arguments": { "title": "", "message": "Help." } } }),
    )
    .await;
    assert_eq!(answer["result"]["isError"], true, "{answer:#}");
}

/// How many calls the log says session `id` made.
fn calls_by(log: &Log, id: &str) -> usize {
    log.count(
        "INFO",
        "a session called a harness tool",
        &format!("session={id}"),
    )
}

/// A new session, its fork and the session resumed each get a server of
/// their own: `tools/list` lists `start_session` on each, and a call on
/// each is answered as that session, the fork's as the fork and not as
/// the session it was forked from.
// verifies: PROTO-HARNESS-TOOLS-R16
#[tokio::test(flavor = "multi_thread")]
async fn every_session_started_resumed_or_forked_is_served_as_itself() {
    let log = Log::installed();
    let fake = Arc::new(FakeAdapter::new(1));
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&fake) as Arc<dyn Adapter>];
    let core = start_with_adapters(tempdir(), support::detecting, adapters).await;
    let mut client = core.client().await;

    // Started.
    let original = idle_session(&core, &mut client).await;
    // Forked.
    let fork = client
        .result("session.fork", json!({ "id": original }))
        .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    fake.stats.started(2).await;
    // Resumed.
    client
        .result("session.stop", json!({ "id": original }))
        .await;
    client
        .result("session.resume", json!({ "id": original }))
        .await;
    let configs = fake.stats.started(3).await;
    assert!(configs[1].fork_of.is_some(), "{configs:#?}");
    assert!(configs[2].resume.is_some(), "{configs:#?}");

    for n in 0..3 {
        assert_eq!(listed(&fake, n).await, ["start_session"], "start {n}");
    }

    call(&fake, 0).await;
    assert_eq!(calls_by(&log, &original), 1);
    call(&fake, 1).await;
    assert_eq!(calls_by(&log, &fork), 1);
    assert_eq!(
        calls_by(&log, &original),
        1,
        "the fork's call is the fork's"
    );
    call(&fake, 2).await;
    assert_eq!(calls_by(&log, &original), 2);
    assert_eq!(calls_by(&log, &fork), 1);
}

/// The label of the endpoint in the command start `n`'s server gives.
async fn endpoint(fake: &FakeAdapter, n: usize) -> String {
    let served = fake.stats.harness_tools.lock().unwrap()[n].clone();
    let command = served.0.unwrap().command().await.expect("a command");
    assert_eq!(command.program, "the-program");
    let [verb, flag, label] = &command.args[..] else {
        panic!("{command:?}");
    };
    assert_eq!(
        [verb.as_str(), flag.as_str()],
        ["harness-tools", "--endpoint"]
    );
    label.clone()
}

/// A connection to the endpoint labelled `label`, as the program makes one.
async fn reach(label: &str) -> Client {
    Client::connect(&platform::labelled_endpoint(label).unwrap()).await
}

/// What `list_sessions` answers over `tools`.
async fn sessions(tools: &mut Client) -> Value {
    let call = json!({ "jsonrpc": "2.0", "id": "l", "method": "tools/call",
        "params": { "name": "list_sessions", "arguments": {} } });
    tools.send_line(&call.to_string()).await;
    let answer = tools.read_line().await.expect("an answer");
    assert_eq!(answer["id"], "l");
    assert_eq!(answer["result"].get("isError"), None, "{answer:#}");
    answer["result"].clone()
}

/// A backend that starts its tool servers itself is given a program and the
/// label of an endpoint of the run's own. A call over it is answered as the
/// session whose run it is, and it goes with the run.
// verifies: PROTO-HARNESS-TOOLS-R13
// verifies: PROTO-HARNESS-TOOLS-R14
#[tokio::test(flavor = "multi_thread")]
async fn each_run_has_an_endpoint_of_its_own_that_goes_when_it_ends() {
    let log = Log::installed();
    let mut fake = FakeAdapter::new(1);
    fake.harness_needs.list_sessions = true;
    let fake = Arc::new(fake);
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&fake) as Arc<dyn Adapter>];
    let configure = |config: &mut CoreConfig| {
        support::detecting(config);
        config.tools_program = Some("the-program".into());
    };
    let core = start_with_adapters(tempdir(), configure, adapters).await;
    let mut client = core.client().await;
    let first = idle_session(&core, &mut client).await;
    let row = support::listed(&mut client, &first).await.unwrap();
    let mut ids = vec![first];
    for title in ["Second", "Third"] {
        let create = json!({ "workspace_id": row["workspace_id"], "backend": fake::BACKEND });
        let made = client.result("session.create", create).await;
        let id = made["id"].as_str().unwrap().to_string();
        fake.stats.started(ids.len() + 1).await;
        wait_for_state(&mut client, &id, "running").await;
        let named = json!({ "id": id, "title": title });
        client.result("session.set_title", named).await;
        ids.push(id);
    }
    let (one, two) = (endpoint(&fake, 0).await, endpoint(&fake, 1).await);
    assert_ne!(one, two);
    assert_eq!(endpoint(&fake, 0).await, one, "asked again, the same");

    let (mut of_one, mut of_two) = (reach(&one).await, reach(&two).await);
    let listed = sessions(&mut of_one).await;
    let told = |id: &str, title: &str| {
        json!({ "session_id": id, "title": title, "project": "repo",
            "backend": fake::BACKEND, "status": "running" })
    };
    assert_eq!(
        listed["structuredContent"],
        json!({ "sessions": [told(&ids[1], "Second"), told(&ids[2], "Third")] })
    );
    let text = listed["content"][0]["text"].as_str().unwrap();
    assert_eq!(text.lines().count(), 2, "{text}");
    for said in ["Second", "repo", "running", &ids[1]] {
        assert!(text.lines().next().unwrap().contains(said), "{text}");
    }
    assert_eq!(calls_by(&log, &ids[0]), 1);
    let others = sessions(&mut of_two).await["structuredContent"]["sessions"].clone();
    let others: Vec<&Value> = others.as_array().unwrap().iter().collect();
    assert!(others.iter().all(|s| s["session_id"] != json!(ids[1])));
    assert_eq!(others.len(), 2);
    assert_eq!(calls_by(&log, &ids[1]), 1);

    // An archived session is not one of them, nor one whose run has ended.
    client.result("session.stop", json!({ "id": ids[1] })).await;
    let listed = sessions(&mut of_one).await["structuredContent"]["sessions"].clone();
    assert_eq!(listed[0]["status"], "ended", "stopped, and still listed");
    client
        .result(
            "session.set_archived",
            json!({ "id": ids[1], "archived": true }),
        )
        .await;
    let listed = sessions(&mut of_one).await["structuredContent"]["sessions"].clone();
    assert_eq!(listed, json!([told(&ids[2], "Third")]));

    // Nor one being deleted: here a deletion that failed part way.
    client.result("session.stop", json!({ "id": ids[2] })).await;
    *fake.delete_refusal.lock().unwrap() = Some(OpenElsewhere::No);
    let workspace = json!({ "id": row["workspace_id"] });
    let token = client.result("workspace.changes", workspace).await["token"].clone();
    let delete = json!({ "id": ids[2], "token": token });
    client.error("session.delete", delete).await;
    let row = support::listed(&mut client, &ids[2]).await.unwrap();
    assert_eq!(row["deleting"], "failed");
    let none = sessions(&mut of_one).await;
    assert_eq!(none["structuredContent"], json!({ "sessions": [] }));
    let said = &none["content"][0]["text"];
    assert_eq!(said, "The person has no other sessions.");

    // Its run over, the second's endpoint is gone, and the connection to it.
    assert_eq!(of_two.read_line().await, None);
    let gone = platform::labelled_endpoint(&two).unwrap();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    // Windows closes a pipe's last instance a moment after it is let go.
    while platform::connect(&gone).await.is_ok() {
        assert!(tokio::time::Instant::now() < deadline, "still there");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let served = fake.stats.harness_tools.lock().unwrap()[1].clone();
    assert_eq!(served.0.unwrap().command().await, None, "nor a new one");
}

/// A session is listed what its backend can use: `start_session` where the
/// backend can name the session it starts, `list_sessions` where it has no
/// tool of its own that lists them, each with the `_meta` the adapter asks
/// for. What is not listed is no tool it has: calling it is an error, and
/// gives it nothing.
// verifies: PROTO-HARNESS-TOOLS-R12
#[tokio::test(flavor = "multi_thread")]
async fn a_session_is_listed_the_tools_its_backend_can_use() {
    let meta = json!({ "vendor/load": true });
    let all = ["start_session", "list_sessions"];
    let cases = [
        (false, true, &all[1..]),
        (true, true, &all[..]),
        (true, false, &all[..1]),
        (false, false, &all[..0]),
    ];
    for (renames, needs_list, listed_to_it) in cases {
        let mut fake = FakeAdapter::new(1);
        fake.harness_needs.list_sessions = needs_list;
        fake.harness_needs.tool_meta = meta.as_object().unwrap().clone();
        fake.title_rules = fake.title_rules.filter(|_| renames);
        let fake = Arc::new(fake);
        let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&fake) as Arc<dyn Adapter>];
        let core = start_with_adapters(tempdir(), support::detecting, adapters).await;
        let mut client = core.client().await;
        idle_session(&core, &mut client).await;

        assert_eq!(listed(&fake, 0).await, listed_to_it);
        let list = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" });
        let answer = ask(&fake, 0, list).await;
        let tools = answer["result"]["tools"].as_array().unwrap();
        assert!(tools.iter().all(|tool| tool["_meta"] == meta), "{tools:#?}");
        if needs_list {
            let lists = tools.last().unwrap();
            assert_eq!(lists["annotations"], json!({ "readOnlyHint": true }));
            let takes = json!({ "type": "object", "properties": {} });
            assert_eq!(lists["inputSchema"], takes);
        }
        for tool in all {
            let call = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call",
                "params": { "name": tool, "arguments": {} } });
            let code = ask(&fake, 0, call).await["error"]["code"].clone();
            let refused = !listed_to_it.contains(&tool);
            assert_eq!(code == json!(-32602), refused, "{tool} of {listed_to_it:?}");
        }
    }
}

/// A backend with a tool of its own that messages sessions is told how to
/// reach the new one by it, in the description and in the answer. One with
/// none is told of none, and that the first message is all it can say.
// verifies: PROTO-HARNESS-TOOLS-R16
#[tokio::test(flavor = "multi_thread")]
async fn a_backend_that_cannot_message_a_session_is_not_told_to() {
    let named = "`title` becomes the new session's name";
    let its_own = [
        named,
        "message it with your own tool for messaging sessions",
        "carries your address, and the new session replies to it",
        "permission mode other than yours",
        "held for the person's approval",
    ];
    let none = [
        named,
        "can't message it afterwards and it can't message you",
        "put everything it needs in `message`",
        "The person reads its work and answers it in Ersa",
    ];
    for (needs, said, answered) in [
        (
            false,
            &its_own[..],
            "Message it by that name with your tool",
        ),
        (true, &none[..], "The person can follow it in Ersa."),
    ] {
        let mut fake = FakeAdapter::new(1);
        fake.harness_needs.message_sessions = needs;
        let fake = Arc::new(fake);
        let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&fake) as Arc<dyn Adapter>];
        let core = start_with_adapters(tempdir(), support::detecting, adapters).await;
        let mut client = core.client().await;
        idle_session(&core, &mut client).await;

        let list = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" });
        let tool = ask(&fake, 0, list).await["result"]["tools"][0].clone();
        let description = tool["description"].as_str().unwrap();
        for said in said {
            assert!(description.contains(said), "{said:?} in {description:?}");
        }
        let start = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
            "name": "start_session", "arguments": { "title": "Helper", "message": "m" } } });
        let answer = ask(&fake, 0, start).await["result"].clone();
        let text = answer["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("\"Helper\""), "{text}");
        assert!(text.contains(answered), "{text}");
        for words in [description, text] {
            assert_eq!(words.contains("messaging sessions"), !needs, "{words}");
        }
    }
}

/// With no program to give, there is no way in to offer.
// verifies: PROTO-HARNESS-TOOLS-R13
#[tokio::test(flavor = "multi_thread")]
async fn a_core_with_no_program_gives_no_command() {
    let fake = Arc::new(FakeAdapter::new(1));
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::clone(&fake) as Arc<dyn Adapter>];
    let core = start_with_adapters(tempdir(), support::detecting, adapters).await;
    let mut client = core.client().await;
    idle_session(&core, &mut client).await;
    let served = fake.stats.harness_tools.lock().unwrap()[0].clone();
    assert_eq!(served.0.unwrap().command().await, None);
}
