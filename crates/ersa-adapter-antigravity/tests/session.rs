//! Starting, sending to and stopping a session against a stand-in server
//! (PROTO-ANTIGRAVITY-ACP, Opening and A turn).

mod common;

use std::sync::Arc;
use std::time::Duration;

use common::{RecordingSink, ToolsBy, answer, fixture, recorded_session, refusal, result_of, sent};
use ersa_adapter::fake::FakeTransport;
use ersa_adapter::{
    Adapter, AdapterError, AdapterSession, Direction, ForkOf, OutgoingAttachment, OutgoingMessage,
    PermissionDecision, RawLine, SessionConfig, ToolCommand,
};
use ersa_adapter_antigravity::AntigravityAdapter;
use ersa_protocol::events::PermissionBehavior;
use serde_json::{Value, json};

/// Far past what any answer here takes: only a hang reaches it.
const HANG: Duration = Duration::from_secs(600);

const REFUSED_UNTRUSTED: &str =
    "Antigravity runs a folder's own hooks, so it needs a project you trust.";

/// A stand-in that answers the adapter's requests in turn, the first with
/// `answers[0]`, then stays up until its stdin closes.
fn server(answers: impl IntoIterator<Item = String>) -> FakeTransport {
    let quiet = FakeTransport::new(Vec::<String>::new());
    let script = answers.into_iter().fold(quiet, |script, answer| {
        script.wait_for_stdin(|_| Ok(())).then_stdout([answer])
    });
    script.hold_open()
}

/// The recorded answer to setting the model `id`, which holds its levels.
fn model_set(id: &str) -> Value {
    result_of(&fixture("07-models"), |m| m["params"]["value"] == id)
}

/// The answers to the handshake and to `session/new`.
fn opening() -> Vec<String> {
    let handshake = result_of(&fixture("00-probe"), |m| m["method"] == "initialize");
    vec![answer(1, handshake), answer(2, recorded_session())]
}

fn trusted() -> SessionConfig {
    SessionConfig {
        cwd: "C:\\work".into(),
        project_trusted: true,
        ..SessionConfig::default()
    }
}

async fn start_into(
    server: &FakeTransport,
    config: SessionConfig,
    sink: &Arc<RecordingSink>,
) -> Result<Box<dyn AdapterSession>, AdapterError> {
    let adapter = AntigravityAdapter::with_program("stand-in");
    let start = adapter.start(Arc::new(server.clone()), config, sink.clone());
    tokio::time::timeout(HANG, start)
        .await
        .expect("the start ends")
}

async fn start(
    server: &FakeTransport,
    config: SessionConfig,
) -> Result<Box<dyn AdapterSession>, AdapterError> {
    start_into(server, config, &Arc::default()).await
}

/// Why the start failed, as Core hands it to the person.
async fn failure(server: &FakeTransport, config: SessionConfig) -> String {
    match start(server, config).await {
        Err(error) => error.to_string(),
        Ok(_) => panic!("the session started"),
    }
}

/// What the adapter asked, without the JSON-RPC around it.
fn asked(server: &FakeTransport) -> Vec<(String, Value)> {
    let requests = sent(server).into_iter();
    requests
        .map(|m| (m["method"].as_str().unwrap().into(), m["params"].clone()))
        .collect()
}

fn session_id() -> Value {
    recorded_session()["sessionId"].clone()
}

fn option(id: &str, value: &str) -> (String, Value) {
    let params = json!({ "sessionId": session_id(), "configId": id, "value": value });
    ("session/set_config_option".into(), params)
}

fn mode(id: &str) -> (String, Value) {
    let params = json!({ "sessionId": session_id(), "modeId": id });
    ("session/set_mode".into(), params)
}

// verifies: PROTO-ANTIGRAVITY-ACP-R01
#[tokio::test]
async fn each_session_has_a_server_of_its_own_that_is_first_sent_the_handshake() {
    let server = server(opening());

    let _first = start(&server, trusted()).await.unwrap();
    let spawned = server.spawned();
    assert_eq!(spawned.len(), 1);
    assert_eq!(spawned[0].program, "stand-in");
    assert_eq!(spawned[0].args, ["acp"]);
    assert_eq!(spawned[0].cwd.as_deref(), Some("C:\\work"));
    let asked = asked(&server);
    assert_eq!(asked[0].0, "initialize");
    assert_eq!(asked[0].1["protocolVersion"], 1);
    assert_eq!(
        asked[0].1["clientCapabilities"],
        json!({ "elicitation": { "form": {} } })
    );
    let new = json!({ "cwd": "C:\\work", "mcpServers": [] });
    assert_eq!(asked[1..], [("session/new".into(), new)]);
}

/// A new and a resumed session are given Ersa's own tools as a process to
/// start, by the command Core gives for them.
// verifies: PROTO-ANTIGRAVITY-ACP-R48
#[tokio::test]
async fn ersas_own_tools_are_declared_to_a_new_and_a_resumed_session() {
    let command = ToolCommand {
        program: "C:\\Program Files\\Ersa\\ersa-core.exe".into(),
        args: vec!["harness-tools".into(), "--endpoint".into(), "t-1".into()],
    };
    let declared = json!([{ "name": "ersa", "command": command.program,
        "args": ["harness-tools", "--endpoint", "t-1"], "env": [] }]);
    let resumed = SessionConfig {
        resume: Some("s-1".into()),
        ..trusted()
    };
    for (config, method) in [(trusted(), "session/new"), (resumed, "session/resume")] {
        let sink = Arc::new(RecordingSink {
            tools: Some(Arc::new(ToolsBy(command.clone()))),
            ..RecordingSink::default()
        });
        let server = server(opening());
        let _session = start_into(&server, config, &sink).await.unwrap();
        let asked = asked(&server);
        assert_eq!(asked[1].0, method);
        assert_eq!(asked[1].1["mcpServers"], declared, "{method}");
    }
}

/// Each tool asks to be loaded from the start, and the person's sessions are
/// listed by Ersa's tool, the agent having none, nor one that messages them.
// verifies: PROTO-ANTIGRAVITY-ACP-R54
#[test]
fn ersas_tools_are_asked_for_with_the_sessions_list_and_loaded_from_the_start() {
    let needs = AntigravityAdapter::with_program("never-run").harness_needs();
    assert!(needs.list_sessions);
    assert!(needs.message_sessions);
    let meta = json!({ "antigravity/alwaysLoad": true });
    assert_eq!(Value::Object(needs.tool_meta), meta);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R01
#[tokio::test]
async fn a_second_session_starts_a_second_server() {
    let adapter = AntigravityAdapter::with_program("stand-in");
    let servers = [server(opening()), server(opening())];
    let mut running = Vec::new();
    for server in &servers {
        let sink = Arc::new(RecordingSink::default());
        let transport = Arc::new(server.clone());
        running.push(adapter.start(transport, trusted(), sink).await.unwrap());
    }
    running[0].stop().await.unwrap();

    // The other is untouched.
    running[1].send_user("hi").await.unwrap();
    assert_eq!(asked(&servers[0]).len(), 2);
    assert_eq!(asked(&servers[1]).len(), 3);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R02
#[tokio::test]
async fn the_model_the_level_and_the_mode_are_set_in_that_order() {
    let mut answers = opening();
    answers.push(answer(3, model_set("gemini-4-hydrogen")));
    answers.push(answer(4, model_set("gemini-4-hydrogen")));
    answers.push(answer(5, json!({})));
    let server = server(answers);
    let config = SessionConfig {
        model: Some("gemini-4-hydrogen".into()),
        effort: Some("low".into()),
        permission_mode: "plan".into(),
        ..trusted()
    };

    start(&server, config).await.unwrap();

    assert_eq!(
        asked(&server)[2..],
        [
            option("model", "gemini-4-hydrogen"),
            option("thought_level", "low"),
            mode("plan"),
        ]
    );
}

/// The mode is the last request, so the start is not over before its answer.
// verifies: PROTO-ANTIGRAVITY-ACP-R02
#[tokio::test(start_paused = true)]
async fn a_session_is_not_ready_before_its_last_setting_is_answered() {
    let answers = server(opening())
        .wait_for_stdin(|_| Ok(()))
        .then_pause(Duration::from_secs(20))
        .then_stdout([answer(3, json!({}))]);
    let config = SessionConfig {
        permission_mode: "auto".into(),
        ..trusted()
    };

    let began = tokio::time::Instant::now();
    start(&answers, config).await.unwrap();

    assert_eq!(began.elapsed(), Duration::from_secs(20));
}

// verifies: PROTO-ANTIGRAVITY-ACP-R02
#[tokio::test]
async fn a_model_without_levels_is_sent_none() {
    let recording = fixture("07-models");
    let orchestrator = recording
        .iter()
        .filter(|m| m.message["params"]["configId"] == "model")
        .map(|m| m.message["params"]["value"].as_str().unwrap())
        .find(|id| {
            let options = model_set(id)["configOptions"].clone();
            let options = options.as_array().unwrap().clone();
            options.iter().all(|o| o["category"] != "thought_level")
        })
        .expect("a recorded model has no levels");
    let mut answers = opening();
    answers.push(answer(3, model_set(orchestrator)));
    answers.push(answer(4, json!({})));
    let server = server(answers);
    let config = SessionConfig {
        model: Some(orchestrator.into()),
        effort: Some("low".into()),
        permission_mode: "default".into(),
        ..trusted()
    };

    start(&server, config).await.unwrap();

    let set = [option("model", orchestrator), mode("default")];
    assert_eq!(asked(&server)[2..], set);
}

/// With no model named, the level is the default model's, which has levels.
// verifies: PROTO-ANTIGRAVITY-ACP-R02
#[tokio::test]
async fn what_core_did_not_name_is_not_sent() {
    let bare = server(opening());
    start(&bare, trusted()).await.unwrap();
    assert_eq!(asked(&bare).len(), 2, "the handshake and the session");

    let mut answers = opening();
    answers.push(answer(3, recorded_session()));
    let leveled = server(answers);
    let config = SessionConfig {
        effort: Some("high".into()),
        ..trusted()
    };
    start(&leveled, config).await.unwrap();
    assert_eq!(asked(&leveled)[2..], [option("thought_level", "high")]);
}

/// Whichever request is refused, the start fails with the server's words
/// alone, and the server is ended.
// verifies: PROTO-ANTIGRAVITY-ACP-R05
#[tokio::test]
async fn a_refused_request_fails_the_start_with_the_servers_message() {
    for refused in 1..=5 {
        let mut answers = opening();
        answers.push(answer(3, model_set("gemini-4-hydrogen")));
        answers.push(answer(4, model_set("gemini-4-hydrogen")));
        answers.truncate(refused - 1);
        answers.push(refusal(refused as u64, -32602, "Not on your plan"));
        let server = server(answers);
        let sink = Arc::new(RecordingSink::default());
        let config = SessionConfig {
            model: Some("gemini-4-hydrogen".into()),
            effort: Some("low".into()),
            permission_mode: "auto".into(),
            ..trusted()
        };

        let Err(error) = start_into(&server, config, &sink).await else {
            panic!("request {refused} was refused and the session started");
        };

        assert_eq!(error.to_string(), "Not on your plan", "request {refused}");
        assert_eq!(asked(&server).len(), refused);
        assert_eq!(*sink.exits.lock().unwrap(), [Some(0)], "it has exited");
    }
}

/// The error the person signs in from is projected from the line, which is in
/// the sink before the start fails.
#[tokio::test]
async fn a_start_without_a_sign_in_fails_with_the_servers_message() {
    let server = server([
        opening().remove(0),
        refusal(2, -32000, "Authentication required"),
    ]);
    let sink = Arc::new(RecordingSink::default());

    let started = start_into(&server, trusted(), &sink).await;

    let Err(error) = started else {
        panic!("the session started");
    };
    assert_eq!(error.to_string(), "Authentication required");
    let last = sink.server_lines().pop().unwrap();
    assert!(last.contains("-32000"), "{last}");
}

// verifies: PROTO-ANTIGRAVITY-ACP-R05
#[tokio::test(start_paused = true)]
async fn a_request_with_no_answer_in_sixty_seconds_fails_the_start() {
    for answered in 0..=2 {
        let mut answers = opening();
        answers.truncate(answered);
        let server = server(answers);
        let config = SessionConfig {
            permission_mode: "auto".into(),
            ..trusted()
        };

        let began = tokio::time::Instant::now();
        let why = failure(&server, config).await;

        assert_eq!(why, "Antigravity did not answer within 60 seconds.");
        assert_eq!(began.elapsed(), Duration::from_secs(60));
        assert_eq!(asked(&server).len(), answered + 1);
    }
}

#[tokio::test]
async fn a_server_that_ends_during_the_start_fails_it() {
    let ends = FakeTransport::new(Vec::<String>::new()).wait_for_stdin(|_| Ok(()));
    let why = failure(&ends, trusted()).await;
    assert_eq!(why, "Antigravity ended before it was ready.");
}

/// `history.rs` has the same of reading a history.
// verifies: PROTO-ANTIGRAVITY-ACP-R08
#[tokio::test]
async fn a_project_that_is_not_trusted_starts_no_process() {
    let server = server(opening());
    let config = SessionConfig {
        project_trusted: false,
        ..trusted()
    };

    assert_eq!(failure(&server, config).await, REFUSED_UNTRUSTED);
    assert!(server.spawned().is_empty());
}

/// A new conversation never takes the place of the one Core asked for.
#[tokio::test]
async fn a_session_to_fork_starts_no_process() {
    let forked = SessionConfig {
        fork_of: Some(ForkOf::default()),
        ..trusted()
    };
    let server = server(opening());

    let why = failure(&server, forked).await;

    assert_eq!(why, "Ersa can't fork an Antigravity session yet.");
    assert!(server.spawned().is_empty());
}

/// Fixture 13 resumed a session in a second process: it went on, and came
/// back with the server's own model and level, and fixture 21's with its own
/// mode, so all three are set again.
// verifies: PROTO-ANTIGRAVITY-ACP-R41
// verifies: PROTO-ANTIGRAVITY-ACP-R02
#[tokio::test]
async fn a_resumed_session_goes_on_in_a_process_of_its_own_with_its_settings_set_again() {
    let resumed = result_of(&fixture("13-resume-and-fork"), |m| {
        m["method"] == "session/resume"
    });
    let id = resumed["sessionId"].as_str().unwrap().to_string();
    let answers = [
        opening().remove(0),
        answer(2, resumed),
        answer(3, model_set("gemini-4-hydrogen")),
        answer(4, model_set("gemini-4-hydrogen")),
        answer(5, json!({})),
    ];
    let server = server(answers);
    let config = SessionConfig {
        resume: Some(id.clone()),
        model: Some("gemini-4-hydrogen".into()),
        effort: Some("low".into()),
        permission_mode: "plan".into(),
        ..trusted()
    };

    let session = start(&server, config).await.unwrap();
    session.send_user("Go on").await.unwrap();

    assert_eq!(server.spawned().len(), 1);
    assert_eq!(server.spawned()[0].cwd.as_deref(), Some("C:\\work"));
    let set = |field: &str, value: &str| {
        let params = json!({ "sessionId": id, "configId": field, "value": value });
        ("session/set_config_option".to_string(), params)
    };
    let asked = asked(&server);
    assert_eq!(
        asked[1..5],
        [
            (
                "session/resume".into(),
                json!({ "sessionId": id, "cwd": "C:\\work", "mcpServers": [] })
            ),
            set("model", "gemini-4-hydrogen"),
            set("thought_level", "low"),
            (
                "session/set_mode".into(),
                json!({ "sessionId": id, "modeId": "plan" })
            ),
        ]
    );
    assert_eq!(asked[5].0, "session/prompt");
    assert_eq!(asked[5].1["sessionId"], *id);
}

/// The person is told, whatever the reason, rather than given an empty
/// conversation in the place of theirs.
// verifies: PROTO-ANTIGRAVITY-ACP-R41
#[tokio::test]
async fn a_refused_resume_fails_the_start_and_starts_no_other_session() {
    for (code, words) in [
        (-32002, "Session not found: s"),
        (-32603, "The disk is full"),
    ] {
        let mut answers = opening();
        answers.insert(1, refusal(2, code, words));
        let server = server(answers);
        let config = SessionConfig {
            resume: Some("s".into()),
            ..trusted()
        };

        assert_eq!(failure(&server, config).await, words);
        let methods: Vec<String> = asked(&server).into_iter().map(|(m, _)| m).collect();
        assert_eq!(methods, ["initialize", "session/resume"]);
    }
}

/// Core looked in the list and did not find it. Asked to load one like it,
/// the server took a minute and gave no models (fixture 12).
// verifies: PROTO-ANTIGRAVITY-ACP-R42
#[tokio::test]
async fn a_session_with_no_record_is_started_as_a_new_one_under_its_new_id() {
    let server = server(opening());
    let sink = Arc::new(RecordingSink::default());
    let config = SessionConfig {
        backend_session_id: Some("never-prompted".into()),
        ..trusted()
    };

    let session = start_into(&server, config, &sink).await.unwrap();
    session.send_user("Hello").await.unwrap();

    let asked = asked(&server);
    let new = json!({ "cwd": "C:\\work", "mcpServers": [] });
    assert_eq!(asked[1], ("session/new".into(), new));
    assert_eq!(asked[2].0, "session/prompt");
    assert_eq!(asked[2].1["sessionId"], session_id());
}

/// Neither message waits for the other's answer, nor for its own: a prompt is
/// answered when its turn ends.
#[tokio::test]
async fn a_message_is_written_at_once_during_a_turn_too() {
    let server = server(opening());
    let sink = Arc::new(RecordingSink::default());
    let session = start_into(&server, trusted(), &sink).await.unwrap();

    for text in ["first", "second"] {
        let message = OutgoingMessage {
            text: text.into(),
            attachments: Vec::new(),
        };
        let send = session.send_message(&message);
        tokio::time::timeout(HANG, send).await.unwrap().unwrap();
    }

    let prompts = sent(&server).split_off(2);
    let prompt = |id: u64, text: &str| {
        let prompt = json!([{ "type": "text", "text": text }]);
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "session/prompt",
            "params": { "sessionId": session_id(), "prompt": prompt },
        })
    };
    assert_eq!(prompts, [prompt(3, "first"), prompt(4, "second")]);
    // The projector reads them from the sink.
    let lines = sink.lines.lock().unwrap();
    let host = lines.iter().filter(|(dir, _)| *dir == Direction::Host);
    assert_eq!(host.count(), 4);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R07
#[tokio::test]
async fn stopping_closes_stdin_and_waits_for_the_exit() {
    let server = server(opening());
    let sink = Arc::new(RecordingSink::default());
    let session = start_into(&server, trusted(), &sink).await.unwrap();

    session.stop().await.unwrap();

    // Its own exit code: a killed process has none.
    assert_eq!(*sink.exits.lock().unwrap(), [Some(0)]);
    let late = session.send_user("too late").await;
    assert!(matches!(late, Err(AdapterError::NotRunning)), "{late:?}");
}

// verifies: PROTO-ANTIGRAVITY-ACP-R07
#[tokio::test(start_paused = true)]
async fn stopping_kills_a_server_that_does_not_exit() {
    // It stops reading after the start, so the message holds its stdin.
    let server = server(opening()).wedge_stdin_after(2);
    let sink = Arc::new(RecordingSink::default());
    let session = start_into(&server, trusted(), &sink).await.unwrap();

    let stop = async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        session.stop().await
    };
    let both = async { tokio::join!(session.send_user("stuck"), stop) };
    let (stuck, stopped) = tokio::time::timeout(HANG, both).await.unwrap();

    assert!(stuck.is_err(), "it was never taken");
    stopped.unwrap();
    assert_eq!(*sink.exits.lock().unwrap(), [None], "it was killed");
}

/// A session whose first message is answered with a permission request for
/// the call `c`, offering `kinds`, each under an id of its own name; returns
/// once the adapter has the request.
async fn asking(kinds: &[&str]) -> (FakeTransport, Box<dyn AdapterSession>) {
    let option = |kind: &&str| json!({ "optionId": kind, "kind": kind });
    let options: Vec<Value> = kinds.iter().map(option).collect();
    let call = json!({ "toolCallId": "c", "name": "run_command" });
    let params = json!({ "sessionId": session_id(), "toolCall": call, "options": options });
    let method = "session/request_permission";
    let request = json!({ "jsonrpc": "2.0", "id": "1", "method": method, "params": params });
    let server = server(opening().into_iter().chain([request.to_string()]));
    let sink = Arc::new(RecordingSink::default());
    let session = start_into(&server, trusted(), &sink).await.unwrap();
    session.send_user("run it").await.unwrap();
    let asked = async {
        while !sink.server_lines().iter().any(|l| l.contains(method)) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    tokio::time::timeout(HANG, asked).await.unwrap();
    (server, session)
}

fn decision(behavior: PermissionBehavior) -> PermissionDecision {
    PermissionDecision {
        behavior,
        message: None,
        updated_input: None,
        apply_suggestions: Vec::new(),
    }
}

/// The adapter's answer to the request, when `option` is selected.
fn selected(option: &str) -> Value {
    let outcome = json!({ "outcome": "selected", "optionId": option });
    json!({ "jsonrpc": "2.0", "id": "1", "result": { "outcome": outcome } })
}

// verifies: PROTO-ANTIGRAVITY-ACP-R18
#[tokio::test]
async fn an_allow_that_changes_what_was_asked_is_refused_and_stays_pending() {
    let (server, session) = asking(&["allow_once", "reject_once"]).await;
    let mut edited = decision(PermissionBehavior::Allow);
    edited.updated_input = Some(serde_json::Map::new());
    let mut remembered = decision(PermissionBehavior::Allow);
    remembered.apply_suggestions = vec![0];

    for changed in [edited, remembered] {
        let refused = session.decide_permission("c/1", changed).await;
        assert!(
            matches!(refused, Err(AdapterError::Protocol(_))),
            "{refused:?}"
        );
    }

    let allow = decision(PermissionBehavior::Allow);
    session.decide_permission("c/1", allow).await.unwrap();
    assert_eq!(sent(&server)[3..], [selected("allow_once")]);
}

/// Allowing once is never turned into allowing from now on. A denial carries
/// nothing of the person's but the choice.
// verifies: PROTO-ANTIGRAVITY-ACP-R18
#[tokio::test]
async fn a_decision_with_no_option_of_its_kind_is_refused() {
    let (server, session) = asking(&["allow_always", "reject_once"]).await;

    let allow = decision(PermissionBehavior::Allow);
    let refused = session.decide_permission("c/1", allow).await;
    assert!(
        matches!(refused, Err(AdapterError::Protocol(_))),
        "{refused:?}"
    );

    let mut deny = decision(PermissionBehavior::Deny);
    deny.message = Some("use the other one".into());
    deny.updated_input = Some(serde_json::Map::new());
    session.decide_permission("c/1", deny).await.unwrap();
    assert_eq!(sent(&server)[3..], [selected("reject_once")]);
}

/// The `prompt` of each message `recording` sent with an attachment, without
/// the embedded `resource` block, which Ersa never sends.
fn recorded_prompts(recording: &str) -> Vec<Vec<Value>> {
    let lines = fixture(recording).into_iter();
    let prompts = lines.filter(|m| !m.from_server && m.message["method"] == "session/prompt");
    prompts
        .map(|m| m.message["params"]["prompt"].as_array().unwrap().clone())
        .filter(|blocks| blocks.len() > 1)
        .map(|blocks| {
            let kept = blocks.into_iter();
            kept.filter(|block| block["type"] != "resource").collect()
        })
        .collect()
}

/// The image block `block` as Core hands its image to the adapter.
fn image(block: &Value) -> OutgoingAttachment {
    OutgoingAttachment::Image {
        media_type: block["mimeType"].as_str().unwrap().into(),
        data: block["data"].as_str().unwrap().into(),
    }
}

/// The folder `recording` opened its session in.
fn result_cwd(recording: &str) -> String {
    let mut lines = fixture(recording).into_iter();
    let new = lines
        .find(|m| m.message["method"] == "session/new")
        .unwrap();
    new.message["params"]["cwd"].as_str().unwrap().into()
}

/// The blocks written for `message`.
async fn written(message: OutgoingMessage) -> Value {
    let server = server(opening());
    let session = start(&server, trusted()).await.unwrap();
    session.send_message(&message).await.unwrap();
    sent(&server).pop().unwrap()["params"]["prompt"].take()
}

// verifies: PROTO-ANTIGRAVITY-ACP-R25
#[tokio::test]
async fn images_are_written_as_the_recordings_sent_them() {
    let prompts = [
        recorded_prompts("09-question-and-attachments"),
        recorded_prompts("17-images"),
    ];
    let images = prompts
        .concat()
        .into_iter()
        .filter(|blocks| blocks[1..].iter().all(|block| block["type"] == "image"));
    let mut types = Vec::new();
    for blocks in images {
        let message = OutgoingMessage {
            text: blocks[0]["text"].as_str().unwrap().into(),
            attachments: blocks[1..].iter().map(image).collect(),
        };
        types.extend(blocks[1..].iter().map(|block| block["mimeType"].clone()));
        assert_eq!(written(message).await, json!(blocks));
    }
    // The big PNG and the GIF, then the JPEG and the WebP.
    assert_eq!(
        types,
        ["image/png", "image/gif", "image/jpeg", "image/webp"]
    );
}

fn file(path: &str) -> OutgoingAttachment {
    OutgoingAttachment::File { path: path.into() }
}

fn folder(path: &str) -> OutgoingAttachment {
    OutgoingAttachment::Folder { path: path.into() }
}

/// What a session in the folder `cwd` writes and projects for `message`.
async fn sent_in(cwd: &str, message: &OutgoingMessage) -> (Value, Value) {
    let server = server(opening());
    let sink = Arc::new(RecordingSink::default());
    let config = SessionConfig {
        cwd: cwd.into(),
        ..trusted()
    };
    let session = start_into(&server, config, &sink).await.unwrap();
    session.send_message(message).await.unwrap();

    let mut projector = AntigravityAdapter::with_program("never-run").projector();
    let lines = sink.lines.lock().unwrap().clone();
    let mut projected = Vec::new();
    for (index, (dir, line)) in lines.into_iter().enumerate() {
        let ts = "2026-12-24T10:00:00Z".into();
        let index = index as u64;
        projected.extend(projector.project(&RawLine {
            index,
            ts,
            dir,
            line,
        }));
    }
    let mut events = projected.iter().map(|one| json!(one.event));
    let user = events
        .find(|event| event["type"] == "user.message")
        .unwrap();
    (
        sent(&server).pop().unwrap()["params"]["prompt"].take(),
        user,
    )
}

// verifies: PROTO-ANTIGRAVITY-ACP-R25
#[tokio::test]
async fn files_and_folders_are_written_as_links_to_their_places() {
    let cwd = result_cwd("09-question-and-attachments");
    let mut recorded = recorded_prompts("09-question-and-attachments").remove(0);
    let message = OutgoingMessage {
        text: recorded[0]["text"].as_str().unwrap().into(),
        attachments: vec![image(&recorded[1]), file("note.txt"), folder("sub")],
    };
    // As recorded, but with no type claimed for a link, and a folder's
    // address ending in `/`.
    for link in &mut recorded[2..] {
        link.as_object_mut().unwrap().remove("mimeType");
    }
    let sub = format!("{}/", recorded[3]["uri"].as_str().unwrap());
    recorded[3]["uri"] = sub.into();

    let (blocks, _) = sent_in(&cwd, &message).await;

    assert_eq!(blocks, json!(recorded));
}

// verifies: PROTO-ANTIGRAVITY-ACP-R25
// verifies: PROTO-ANTIGRAVITY-ACP-R39
#[tokio::test]
async fn a_message_goes_in_order_by_escaped_addresses_and_reads_back_as_sent() {
    let png = OutgoingAttachment::Image {
        media_type: "image/png".into(),
        data: "AAAA".into(),
    };
    let message = OutgoingMessage {
        text: String::new(),
        attachments: vec![folder("a b/\u{f1}"), png, file("a b/caf\u{e9} 100% #1?.md")],
    };

    let (blocks, user) = sent_in("C:\\my work", &message).await;

    // No text block for a message without text.
    assert_eq!(
        blocks,
        json!([
            { "type": "resource_link", "uri": "file:///C:/my%20work/a%20b/%C3%B1/", "name": "\u{f1}" },
            { "type": "image", "data": "AAAA", "mimeType": "image/png" },
            {
                "type": "resource_link",
                "uri": "file:///C:/my%20work/a%20b/caf%C3%A9%20100%25%20%231%3F.md",
                "name": "caf\u{e9} 100% #1?.md",
            },
        ])
    );
    assert_eq!(user["text"], "");
    assert_eq!(
        user["attachments"],
        json!([
            { "kind": "folder", "path": "a b/\u{f1}" },
            { "kind": "image", "media_type": "image/png", "data": "AAAA" },
            { "kind": "file", "path": "a b/caf\u{e9} 100% #1?.md" },
        ])
    );

    // A path without a drive is a folder of its own root.
    let message = OutgoingMessage {
        text: "Look".into(),
        attachments: vec![file("a.md")],
    };
    let (blocks, _) = sent_in("/srv/work", &message).await;
    assert_eq!(blocks[1]["uri"], "file:///srv/work/a.md");

    // A network share's address names its server.
    let (blocks, _) = sent_in(r"\\nas\team\repo", &message).await;
    assert_eq!(blocks[1]["uri"], "file://nas/team/repo/a.md");
}

// verifies: PROTO-ANTIGRAVITY-ACP-R25
#[test]
fn the_images_taken_are_four_types_of_at_most_20_mib() {
    let limits = AntigravityAdapter::with_program("never-run").image_limits();
    let most = 20 * 1024 * 1024;
    for media_type in ["image/png", "image/gif", "image/jpeg", "image/webp"] {
        assert!(limits.allows(media_type, most), "{media_type}");
        assert!(!limits.allows(media_type, most + 1), "{media_type}");
    }
    assert!(!limits.allows("image/bmp", 1));
}
