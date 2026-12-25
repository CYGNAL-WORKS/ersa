//! An Antigravity session's permission requests through Core's API: asked,
//! answered and taken back to work, against the stand-in CLI.

use std::sync::Arc;

use ersa_adapter_antigravity::AntigravityAdapter;
use serde_json::{Value, json};

use crate::install_with;
use crate::session::{noted, workspace};
use crate::support::{Client, TestCore, detecting, start_with_adapters, tempdir};

/// A session that has been sent `text` and has asked `requests` times.
pub(crate) struct Asking {
    cli: tempfile::TempDir,
    _core: TestCore,
    pub(crate) client: Client,
    pub(crate) id: Value,
    pub(crate) requests: Vec<Value>,
}

impl Asking {
    /// The stand-in offers the two options agy 1.5.31 offers, under ids of its
    /// own (`once`, `no`), so only choosing by kind picks them.
    pub(crate) async fn after(text: &str, requests: usize) -> Asking {
        Asking::until(text, "permission.requested", requests).await
    }

    /// As [`Asking::after`], for requests shown as events of the type `kind`.
    pub(crate) async fn until(text: &str, kind: &str, requests: usize) -> Asking {
        let kinds = ("FAKE_AGY_KINDS", "allow_once,reject_once");
        Asking::on(kinds, json!({}), text, kind, requests).await
    }

    /// A session created with `named` as well, sent `text`, that has asked
    /// once, on a stand-in with `variable` set to `value`.
    pub(crate) async fn with(variable: &str, value: &str, named: Value, text: &str) -> Asking {
        let set = (variable, value);
        Asking::on(set, named, text, "permission.requested", 1).await
    }

    async fn on(
        set: (&str, &str),
        named: Value,
        text: &str,
        kind: &str,
        requests: usize,
    ) -> Asking {
        let cli = tempdir();
        let program = install_with(cli.path(), set.0, set.1);
        let adapter = AntigravityAdapter::with_program(program.to_string_lossy());
        let core = start_with_adapters(tempdir(), detecting, vec![Arc::new(adapter)]).await;
        let mut client = core.client().await;
        let workspace = workspace(&mut client, &core, true).await;
        let mut create = named;
        create["workspace_id"] = workspace["id"].clone();
        create["backend"] = json!("antigravity");
        let id = client.result("session.create", create).await["id"].clone();
        let subscribe = json!({ "id": id, "from_seq": 0 });
        client.result("session.subscribe", subscribe).await;
        client
            .result("session.send", json!({ "id": id, "text": text }))
            .await;
        let mut asked = Vec::new();
        for _ in 0..requests {
            let mut events = client.events_until(kind).await;
            asked.push(events.pop().unwrap()["event"].clone());
        }
        Asking {
            cli,
            _core: core,
            client,
            id,
            requests: asked,
        }
    }

    /// The folder the stand-in CLI keeps its notes in.
    pub(crate) fn cli(&self) -> &std::path::Path {
        self.cli.path()
    }

    pub(crate) fn decision(&self, request: usize, behavior: &str) -> Value {
        let request_id = &self.requests[request]["request_id"];
        json!({ "id": self.id, "request_id": request_id, "behavior": behavior })
    }

    async fn decide(&mut self, request: usize, behavior: &str) {
        let decision = self.decision(request, behavior);
        self.client
            .result("session.decide_permission", decision)
            .await;
    }

    /// The session's state and the requests it waits on.
    pub(crate) async fn waiting(&mut self) -> (Value, Vec<Value>) {
        let row = self.client.result("session.list", json!({})).await[0].clone();
        let pending = row["tile"]["pending"].as_array().unwrap();
        let ids = pending.iter().map(|p| p["request_id"].clone()).collect();
        (row["state"].clone(), ids)
    }

    /// Every event up to the turn's end and the state after it.
    pub(crate) async fn finish(&mut self) -> Vec<Value> {
        let mut events = self.client.events_until("turn.completed").await;
        events.extend(self.client.events_until("session.state").await);
        events.into_iter().map(|e| e["event"].clone()).collect()
    }

    /// Each control the stand-in was asked to set, by the setting's id or
    /// the method, with its value.
    pub(crate) fn set(&self) -> Vec<Value> {
        let noted = noted(self.cli.path());
        let set = noted.iter().filter_map(|n| {
            let method = n["method"].as_str()?;
            let params = &n["params"];
            let value = params.get("value").or(params.get("modeId"))?;
            let named = params["configId"].as_str().unwrap_or(method);
            Some(json!([named, value]))
        });
        set.collect()
    }

    /// What the stand-in was answered, without the JSON-RPC around it.
    pub(crate) fn answers(&self) -> Vec<Value> {
        let noted = noted(self.cli.path());
        let answers = noted.iter().filter(|n| n.get("result").is_some());
        answers.map(|n| n["result"].clone()).collect()
    }
}

fn selected(option: &str) -> Value {
    json!({ "outcome": { "outcome": "selected", "optionId": option } })
}

pub(crate) fn of_type<'a>(events: &'a [Value], kind: &str) -> Vec<&'a Value> {
    events.iter().filter(|e| e["type"] == kind).collect()
}

// verifies: PROTO-ANTIGRAVITY-ACP-R17
// verifies: PROTO-ANTIGRAVITY-ACP-R18
// verifies: PROTO-ANTIGRAVITY-ACP-R38
#[tokio::test(flavor = "multi_thread")]
async fn a_request_waits_on_the_person_and_their_answer_goes_back() {
    for (behavior, option, failed) in [("allow", "once", false), ("deny", "no", true)] {
        let mut asking = Asking::after("Run `echo ersa`", 1).await;
        let request = asking.requests[0].clone();
        assert_eq!(request["tool_use_id"], "run-echo ersa");
        assert_eq!(request["tool_name"], "run_command");
        assert_eq!(request["description"], "Echo ersa");
        assert_eq!(request["input"]["CommandLine"], "echo ersa");
        assert_eq!(request["suggestions"], json!([]));
        let request_id = request["request_id"].clone();
        let id = request_id.as_str().unwrap();
        assert!(id.starts_with("run-echo ersa/"), "{id}");
        let waiting = (json!("waiting_user"), vec![request_id.clone()]);
        assert_eq!(asking.waiting().await, waiting);

        asking.decide(0, behavior).await;
        let events = asking.finish().await;

        assert_eq!(asking.answers(), [selected(option)]);
        let decided = of_type(&events, "permission.decided")[0];
        assert_eq!(decided["request_id"], request_id);
        assert_eq!(decided["behavior"], behavior);
        assert_eq!(decided["decided_by"], "user");
        let states: Vec<&Value> = of_type(&events, "session.state")
            .iter()
            .map(|e| &e["state"])
            .collect();
        assert_eq!(states, ["waiting_user", "running", "idle"]);
        assert_eq!(of_type(&events, "tool.result")[0]["is_error"], failed);
        assert_eq!(asking.waiting().await, (json!("idle"), vec![]));
    }
}

// verifies: PROTO-ANTIGRAVITY-ACP-R18
#[tokio::test(flavor = "multi_thread")]
async fn a_decision_on_no_pending_request_is_not_found() {
    let mut asking = Asking::after("Run `echo ersa`", 1).await;
    let request_id = asking.requests[0]["request_id"].clone();
    let (_, server_id) = request_id.as_str().unwrap().rsplit_once('/').unwrap();
    // The last is the right server's id for another run's call.
    let others = ["nothing", "run-echo ersa/99", &format!("other/{server_id}")];

    for other in others {
        let mut decision = asking.decision(0, "allow");
        decision["request_id"] = json!(other);
        let error = asking
            .client
            .error("session.decide_permission", decision)
            .await;
        assert_eq!(error["data"]["kind"], "not_found", "{other}: {error}");
    }
    assert!(asking.answers().is_empty());

    asking.decide(0, "allow").await;
    asking.finish().await;
    let again = asking.decision(0, "allow");
    let error = asking
        .client
        .error("session.decide_permission", again)
        .await;
    assert_eq!(error["data"]["kind"], "not_found", "{error}");
    assert_eq!(asking.answers(), [selected("once")]);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R18
// verifies: PROTO-ANTIGRAVITY-ACP-R38
#[tokio::test(flavor = "multi_thread")]
async fn two_requests_at_once_are_answered_each_on_its_own() {
    let mut asking = Asking::after("Run `echo one` and `echo two` at once", 2).await;
    let first = asking.requests[0]["request_id"].clone();

    asking.decide(1, "deny").await;
    asking.client.events_until("permission.decided").await;
    let waiting = (json!("waiting_user"), vec![first]);
    assert_eq!(asking.waiting().await, waiting);

    asking.decide(0, "allow").await;
    let events = asking.finish().await;

    assert_eq!(asking.answers(), [selected("no"), selected("once")]);
    let results: Vec<(&Value, &Value)> = of_type(&events, "tool.result")
        .iter()
        .map(|e| (&e["tool_use_id"], &e["is_error"]))
        .collect();
    assert_eq!(
        results,
        [
            (&json!("run-echo two"), &json!(true)),
            (&json!("run-echo one"), &json!(false)),
        ]
    );
}
