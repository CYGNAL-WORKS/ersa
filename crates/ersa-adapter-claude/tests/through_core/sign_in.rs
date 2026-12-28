//! Claude Code's sign-in through Core: the real adapter on a stand-in CLI
//! playing the recorded lines, over Core's real socket, so the adapter and
//! Core agree about when a sign-in has started and when it has ended.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use ersa_adapter::fake::FakeTransport;
use ersa_adapter::recording::Recording;
use ersa_adapter::{
    Adapter, AdapterError, AdapterSession, AdapterSink, BackendChoices, ModelReport, ProcessSpec,
    Projector, RecordEvent, RecordSummary, SessionConfig, SignInStartError, StartedSignIn,
    TitleRules, Transport, async_trait,
};
use ersa_adapter_claude::record::encoded_cwd;
use ersa_adapter_claude::{ClaudeAdapter, read_models};
use ersa_core::{CommandTransport, CoreConfig};
use serde_json::{Value, json};

use crate::common::stand_in::{Script, StandIn, Step, parse, without_id};
use crate::common::{fixtures_root, sign_in_recording};
use crate::support::{
    Client, TestCore, detecting, shut_down, start_with_adapters, tempdir, workspace,
};

/// The real Claude adapter, its model probe and its sign-in run on the
/// stand-in instead of the transport Core hands it. It starts no session.
struct OnStandIn {
    adapter: ClaudeAdapter,
    stand_in: StandIn,
}

#[async_trait]
impl Adapter for OnStandIn {
    fn backend(&self) -> &str {
        self.adapter.backend()
    }

    fn label(&self) -> &str {
        self.adapter.label()
    }

    fn tested_versions(&self) -> Option<(&'static str, &'static str)> {
        self.adapter.tested_versions()
    }

    fn choices(&self) -> BackendChoices {
        self.adapter.choices()
    }

    fn set_environment(&self, spec: &mut ProcessSpec) {
        self.adapter.set_environment(spec)
    }

    /// The test binary itself, a file that is surely there, so Core's look
    /// for the command finds it; the version check then runs on the
    /// command transport the test gives Core, which prints the version.
    fn version_command(&self) -> ProcessSpec {
        ProcessSpec {
            program: std::env::current_exe()
                .expect("the test binary's path")
                .to_string_lossy()
                .into_owned(),
            args: vec!["--version".into()],
            ..ProcessSpec::default()
        }
    }

    fn title_rules(&self) -> Option<TitleRules> {
        self.adapter.title_rules()
    }

    fn projector(&self) -> Box<dyn Projector> {
        self.adapter.projector()
    }

    async fn start(
        &self,
        _: Arc<dyn Transport>,
        _: SessionConfig,
        _: Arc<dyn AdapterSink>,
    ) -> Result<Box<dyn AdapterSession>, AdapterError> {
        Err(AdapterError::Protocol("this test starts no session".into()))
    }

    async fn models(&self, _: Arc<dyn Transport>) -> Result<ModelReport, AdapterError> {
        self.adapter.models(Arc::new(self.stand_in.clone())).await
    }

    async fn start_sign_in(
        &self,
        _: Arc<dyn Transport>,
    ) -> Result<StartedSignIn, SignInStartError> {
        self.adapter
            .start_sign_in(Arc::new(self.stand_in.clone()))
            .await
    }
}

fn probe(name: &str) -> Recording {
    Recording::load(
        &fixtures_root()
            .join("2.1.330")
            .join(format!("{name}.jsonl")),
    )
    .expect("the probe recording loads")
}

/// The model ids a probe recording's `initialize` answer lists.
fn models_of(recording: &Recording) -> Vec<String> {
    let answer = recording
        .stdout()
        .iter()
        .map(|line| parse(line))
        .find(|line| line["response"]["response"]["models"].is_array())
        .expect("the probe lists models");
    read_models(&answer["response"]["response"])
        .expect("models")
        .into_iter()
        .map(|model| model.id)
        .collect()
}

/// `backend.sign_in` answers with the recorded address once the adapter has
/// started the sign-in; once the stand-in answers the wait,
/// `backend.sign_in_ended` says `signed_in`, and the listing read after it
/// reports the backend as the next probe answers, signed in as fixture
/// 08-sign-in-finished-probe is. Nothing is left running, and Core's
/// folder holds nothing of the address.
// verifies: PROTO-CLAUDE-CODE-STREAM-R85
// verifies: PROTO-CLAUDE-CODE-STREAM-R87
#[tokio::test(flavor = "multi_thread")]
async fn a_recorded_sign_in_through_core_starts_and_ends_signed_in() {
    let signed_out = probe("00-probe-get-settings");
    let signed_in_recording = sign_in_recording("2.1.330", "08-sign-in-finished-probe");
    let finished = sign_in_recording("2.1.330", "06-sign-in-finished");
    // The wait's answer is held until the test has read Core's answer.
    let sign_in =
        Script::recorded(&finished).before_answer("claude_oauth_wait_for_completion", [Step::Gate]);
    let stand_in = StandIn::new([
        Script::recorded(&signed_out),
        sign_in,
        Script::recorded(&signed_in_recording),
    ]);
    let claude: Arc<dyn Adapter> = Arc::new(OnStandIn {
        adapter: ClaudeAdapter::new(),
        stand_in: stand_in.clone(),
    });
    let configure = |config: &mut CoreConfig| {
        detecting(config);
        config.command_transport = Some(CommandTransport(Arc::new(FakeTransport::new([
            "2.1.330 (Claude Code)",
        ]))));
    };
    let core = start_with_adapters(tempdir(), configure, vec![claude]).await;
    let mut client = core.client().await;
    let local = json!({ "host_id": "local" });
    let claude_code = json!({ "host_id": "local", "name": "claude-code" });

    let listed = client.result("backend.list", local.clone()).await;
    assert_eq!(listed[0]["status"], "signed_out", "{listed:#}");

    let address = Script::recorded(&finished).answer("claude_authenticate", |_| {});
    let address = parse(&address)["response"]["response"]["automaticUrl"].clone();
    let started = client.result("backend.sign_in", claude_code.clone()).await;
    assert_eq!(started, json!({ "url": address }));

    stand_in.release(1);
    let ended = client
        .notification_where(|n| n["method"] == "backend.sign_in_ended")
        .await;
    assert_eq!(
        ended["params"],
        json!({ "host_id": "local", "name": "claude-code", "outcome": "signed_in" })
    );

    let listed = client.result("backend.list", local).await;
    assert_eq!(listed[0]["status"], "available", "{listed:#}");
    assert!(listed[0].get("signing_in").is_none(), "{listed:#}");
    let ids: Vec<String> = listed[0]["models"]
        .as_array()
        .expect("models")
        .iter()
        .map(|m| m["id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(ids, models_of(&signed_in_recording));

    assert_eq!(stand_in.spawned().len(), 3);
    assert_eq!(stand_in.running(), 0);
    assert!(stand_in.failures().is_empty(), "{:#?}", stand_in.failures());

    drop(client);
    let data = core.data_dir();
    let _dir = shut_down(core).await;
    let address = address.as_str().unwrap().as_bytes().to_vec();
    let mut folders = vec![data];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(&folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                folders.push(path);
                continue;
            }
            let bytes = std::fs::read(&path).unwrap();
            let holds = bytes.windows(address.len()).any(|w| w == address);
            assert!(!holds, "{} holds the address", path.display());
        }
    }
}

/// A recorded `finished` sign-in (`scripts/record-claude-sign-in.mjs`): a
/// session whose message failed as not signed in, a sign-in that ended
/// signed in, and that session's next message, answered on the process that
/// ran all along; then the same session stopped and resumed. Each name is a
/// file stem under `<version>/sign-in/`.
struct Finished {
    version: String,
    /// The sign-in's process.
    sign_in: String,
    /// The session that ran all along.
    running: String,
    /// That session, stopped and resumed.
    resumed: String,
    /// The running session's record as it stood when it stopped, which the
    /// recorder keeps beside its recording and names in its meta's
    /// `session_record`; None for a recording made before it kept one.
    record: Option<PathBuf>,
}

/// The newest complete `finished` recording under `root`: the highest
/// version, then the highest number. The recorder writes a set's files in
/// turn, so the sign-in is numbered just before the running session and its
/// resume just after. The owner records a new one with
/// `node scripts/record-claude-sign-in.mjs --ending finished`, which the
/// replay then reads with no change here.
fn newest_finished(root: &Path) -> Finished {
    // A version folder's name as numbers, so 2.1.330 is newer than 2.1.99.
    let version_of = |name: &str| -> Option<Vec<u64>> {
        name.split('.').map(|part| part.parse().ok()).collect()
    };
    const RUNNING: &str = "-sign-in-finished-running.meta.json";
    let mut best: Option<(Vec<u64>, u32, Finished)> = None;
    for entry in std::fs::read_dir(root).expect("the fixtures folder") {
        let version = entry.unwrap().file_name().to_string_lossy().into_owned();
        let (Some(order), folder) = (version_of(&version), root.join(&version).join("sign-in"))
        else {
            continue;
        };
        let Ok(files) = std::fs::read_dir(&folder) else {
            continue;
        };
        for file in files {
            let name = file.unwrap().file_name().to_string_lossy().into_owned();
            let Some(number) = name
                .strip_suffix(RUNNING)
                .and_then(|n| n.parse::<u32>().ok())
            else {
                continue;
            };
            let Some(before) = number.checked_sub(1) else {
                continue;
            };
            let sign_in = format!("{before:02}-sign-in-finished");
            let running = format!("{number:02}-sign-in-finished-running");
            let resumed = format!("{:02}-sign-in-finished-resumed", number + 1);
            // The recorder writes a run's files whether or not it went as
            // asked, so a set counts only when its sign-in finished and its
            // resumed session answered `initialize`.
            let meta_of = |stem: &str| -> Value {
                std::fs::read_to_string(folder.join(format!("{stem}.meta.json")))
                    .ok()
                    .and_then(|text| serde_json::from_str(&text).ok())
                    .unwrap_or(Value::Null)
            };
            let complete = meta_of(&sign_in)["outcome"] == "finished"
                && meta_of(&resumed)["answered_initialize"] == true;
            let newer = best
                .as_ref()
                .is_none_or(|(v, n, _)| (&order, number) > (v, *n));
            if !complete || !newer {
                continue;
            }
            let meta: Value = serde_json::from_str(
                &std::fs::read_to_string(folder.join(&name)).expect("the running meta"),
            )
            .expect("the running meta is JSON");
            let record = meta["session_record"]
                .as_str()
                .map(|path| folder.join(path));
            let set = Finished {
                version: version.clone(),
                sign_in,
                running,
                resumed,
                record,
            };
            best = Some((order.clone(), number, set));
        }
    }
    best.expect("a recorded finished sign-in").2
}

/// The set the replays below read.
fn finished() -> Finished {
    newest_finished(&fixtures_root())
}

/// The real Claude adapter, starting its sessions on one stand-in and its
/// sign-in on another, so a test can tell the session's processes from the
/// sign-in's. It starts each new session under the recorded session's id,
/// which every recorded line names.
struct SessionsAndSignIn {
    adapter: ClaudeAdapter,
    sessions: StandIn,
    sign_ins: StandIn,
    session_id: String,
}

#[async_trait]
impl Adapter for SessionsAndSignIn {
    fn backend(&self) -> &str {
        self.adapter.backend()
    }

    fn label(&self) -> &str {
        self.adapter.label()
    }

    fn tested_versions(&self) -> Option<(&'static str, &'static str)> {
        self.adapter.tested_versions()
    }

    fn choices(&self) -> BackendChoices {
        self.adapter.choices()
    }

    fn set_environment(&self, spec: &mut ProcessSpec) {
        self.adapter.set_environment(spec)
    }

    fn title_rules(&self) -> Option<TitleRules> {
        self.adapter.title_rules()
    }

    fn projector(&self) -> Box<dyn Projector> {
        self.adapter.projector()
    }

    fn new_session_id(&self) -> Option<String> {
        Some(self.session_id.clone())
    }

    async fn start(
        &self,
        _: Arc<dyn Transport>,
        config: SessionConfig,
        sink: Arc<dyn AdapterSink>,
    ) -> Result<Box<dyn AdapterSession>, AdapterError> {
        self.adapter
            .start(Arc::new(self.sessions.clone()), config, sink)
            .await
    }

    async fn start_sign_in(
        &self,
        _: Arc<dyn Transport>,
    ) -> Result<StartedSignIn, SignInStartError> {
        self.adapter
            .start_sign_in(Arc::new(self.sign_ins.clone()))
            .await
    }

    // The session records, the adapter's own, read from its Claude home:
    // whether there is one decides whether Core resumes the session.

    async fn read_record(
        &self,
        transport: Arc<dyn Transport>,
        cwd: &str,
        backend_session_id: &str,
        project_trusted: bool,
    ) -> Result<Arc<Vec<RecordEvent>>, AdapterError> {
        self.adapter
            .read_record(transport, cwd, backend_session_id, project_trusted)
            .await
    }

    async fn record_version(
        &self,
        transport: Arc<dyn Transport>,
        cwd: &str,
        backend_session_id: &str,
    ) -> Result<Option<String>, AdapterError> {
        self.adapter
            .record_version(transport, cwd, backend_session_id)
            .await
    }

    async fn summarize_record(
        &self,
        transport: Arc<dyn Transport>,
        cwd: &str,
        backend_session_id: &str,
    ) -> Result<Option<RecordSummary>, AdapterError> {
        self.adapter
            .summarize_record(transport, cwd, backend_session_id)
            .await
    }
}

fn recording_of(version: &str, name: &str) -> Recording {
    Recording::load(&fixtures_root().join(version).join(format!("{name}.jsonl")))
        .expect("the recording loads")
}

/// A recorded session's script, with what Ersa's adapter sends that the
/// recorder did not: an `initialize` with more fields, matched by its
/// subtype, and the request for the session's context
/// (PROTO-CLAUDE-CODE-STREAM-R72), answered as the CLI answered it in
/// `2.1.316/44-context-usage`.
fn session_script(recording: &Recording) -> Script {
    let context = Script::recorded(&recording_of("2.1.316", "44-context-usage"));
    Script::recorded(recording)
        .loosely("initialize")
        .after_answer(
            "initialize",
            context.request_and_answer("get_context_usage"),
        )
}

/// The text of each message `recording`'s host sent, in order.
fn messages_sent(recording: &Recording) -> Vec<String> {
    recording
        .sent()
        .iter()
        .map(|line| parse(line))
        .filter(|line| line["type"] == "user")
        .map(|line| {
            line["message"]["content"][0]["text"]
                .as_str()
                .expect("a message of text")
                .to_string()
        })
        .collect()
}

/// The user lines `recording`'s host sent, their ids aside.
fn user_lines_sent(recording: &Recording) -> Vec<Value> {
    recording
        .sent()
        .iter()
        .map(|line| without_id(line))
        .filter(|line| line["type"] == "user")
        .collect()
}

/// The user lines process `n` of `stand_in` was sent, their ids aside.
fn user_lines(stand_in: &StandIn, n: usize) -> Vec<Value> {
    stand_in
        .host_lines(n)
        .iter()
        .map(|line| without_id(line))
        .filter(|line| line["type"] == "user")
        .collect()
}

/// The session id the recorded lines name.
fn recorded_session_id(recording: &Recording) -> String {
    recording
        .stdout()
        .iter()
        .map(|line| parse(line))
        .find(|line| line["type"] == "system" && line["subtype"] == "init")
        .and_then(|line| line["session_id"].as_str().map(String::from))
        .expect("the recording names its session")
}

/// The events among `events` whose type is `kind`.
fn of_kind<'a>(events: &'a [Value], kind: &str) -> Vec<&'a Value> {
    events
        .iter()
        .filter(|e| e["event"]["type"] == kind)
        .collect()
}

/// The final assistant text among `events`, in order.
fn replies(events: &[Value]) -> Vec<String> {
    of_kind(events, "assistant.text")
        .into_iter()
        .filter(|e| e["event"]["final"] == true)
        .map(|e| {
            e["event"]["text"]
                .as_str()
                .unwrap_or_default()
                .trim()
                .to_string()
        })
        .collect()
}

/// Where a replay stands once the sign-in has ended signed in: the
/// session's first message failed as not signed in, and nothing more has
/// been sent.
struct AfterSignIn {
    core: TestCore,
    client: Client,
    sessions: StandIn,
    sign_ins: StandIn,
    id: String,
    /// What fixture 30's host sent: before the sign-in, then after it.
    messages: Vec<String>,
    /// Every event of the session read so far.
    events: Vec<Value>,
    /// The adapter's Claude home, where the CLI keeps its session records.
    home: tempfile::TempDir,
}

/// Replays fixture 30's first turn and fixture 29's sign-in through Core.
/// The session's stand-in plays fixture 30 for the session's first process
/// and `then` for any started after it.
async fn after_sign_in(then: Vec<Script>) -> AfterSignIn {
    let set = finished();
    let running = sign_in_recording(&set.version, &set.running);
    let finished = sign_in_recording(&set.version, &set.sign_in);
    let title = Script::recorded(&recording_of("2.1.316", "43-session-title"));
    // A new session's first message is followed by the request to name it
    // (PROTO-CLAUDE-CODE-STREAM-R49), which the recorder did not send.
    let session = session_script(&running)
        .after_message(1, title.request_and_answer("generate_session_title"));
    let sessions = StandIn::new(std::iter::once(session).chain(then));
    // The wait's answer is held until the test has read Core's answer.
    let sign_ins =
        StandIn::new([Script::recorded(&finished)
            .before_answer("claude_oauth_wait_for_completion", [Step::Gate])]);
    // A Claude home of the test's own, so nothing reads the user's session
    // records.
    let home = tempdir();
    let claude: Arc<dyn Adapter> = Arc::new(SessionsAndSignIn {
        adapter: ClaudeAdapter::new().with_claude_home(home.path().to_path_buf()),
        sessions: sessions.clone(),
        sign_ins: sign_ins.clone(),
        session_id: recorded_session_id(&running),
    });
    // Detection is left off: whether the backend is found is not what this
    // replays, and a probe would take a process from neither stand-in.
    let core = start_with_adapters(tempdir(), |_| {}, vec![claude]).await;
    let mut client = core.client().await;
    let workspace_id = workspace(&mut client, core.dir.path()).await;
    let id = client
        .result(
            "session.create",
            json!({ "workspace_id": workspace_id, "backend": "claude-code" }),
        )
        .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;

    // The first message fails as not signed in, the CLI still running.
    let messages = messages_sent(&running);
    assert_eq!(messages.len(), 2, "{messages:?}");
    client
        .result("session.send", json!({ "id": id, "text": messages[0] }))
        .await;
    let events = client.events_until("turn.completed").await;
    let errors = of_kind(&events, "error");
    assert_eq!(errors.len(), 1, "{events:#?}");
    assert_eq!(errors[0]["event"]["code"], "authentication_failed");
    assert!(replies(&events).is_empty(), "{events:#?}");

    // The person signs in, and the sign-in ends signed in.
    let started = client
        .result(
            "backend.sign_in",
            json!({ "host_id": "local", "name": "claude-code" }),
        )
        .await;
    assert!(started["url"].is_string(), "{started:#}");
    sign_ins.release(0);
    let ended = client
        .notification_where(|n| n["method"] == "backend.sign_in_ended")
        .await;
    assert_eq!(
        ended["params"],
        json!({ "host_id": "local", "name": "claude-code", "outcome": "signed_in" })
    );
    sign_ins.exited(0).await;

    AfterSignIn {
        core,
        client,
        sessions,
        sign_ins,
        id,
        messages,
        events,
        home,
    }
}

/// After a sign-in that ends signed in, the next message in a session whose
/// message had failed as not signed in goes to the process that session
/// was already running, neither stopped nor started first, and is answered
/// with the recorded lines (fixtures 29 and 30): the session's stand-in
/// starts one process all through, the second message is written to it,
/// and nothing ends the session in between.
// verifies: FLOW-SIGN-IN-R20
#[tokio::test(flavor = "multi_thread")]
async fn a_message_after_signing_in_goes_to_the_backend_that_was_running() {
    let mut replay = after_sign_in(Vec::new()).await;
    let sessions = replay.sessions.clone();

    // The sign-in left the session's backend as it was.
    sessions.settled(0).await;
    assert_eq!(sessions.spawned().len(), 1);
    assert_eq!(sessions.exit(0), None, "the session's backend was stopped");
    assert_eq!(user_lines(&sessions, 0).len(), 1);

    // The next message goes to that same process, and is answered.
    let second = replay.send_second().await;
    assert_eq!(replies(&second), ["ok"], "{second:#?}");
    assert!(of_kind(&second, "error").is_empty(), "{second:#?}");
    let all = &replay.events;
    assert!(of_kind(all, "session.ended").is_empty(), "{all:#?}");

    let set = finished();
    let running = sign_in_recording(&set.version, &set.running);
    assert_eq!(user_lines(&sessions, 0), user_lines_sent(&running));
    sessions.settled(0).await;
    assert_eq!(sessions.spawned().len(), 1);
    assert_eq!(sessions.exit(0), None);
    assert_eq!(replay.sign_ins.spawned().len(), 1);
    replay.no_failures();

    replay.end().await;
    assert_eq!(sessions.running(), 0);
}

/// The same session, stopped after the sign-in and the message answered
/// after it, and then sent a message, resumes under its own id and answers
/// with the recorded lines (fixture 31): Ersa neither refuses the resume
/// nor loses what the transcript held before it.
// verifies: FLOW-RESUME-SESSION-R02
#[tokio::test(flavor = "multi_thread")]
async fn the_session_stopped_after_signing_in_resumes_and_answers() {
    let set = finished();
    let resumed = sign_in_recording(&set.version, &set.resumed);
    let mut replay = after_sign_in(vec![session_script(&resumed)]).await;
    let sessions = replay.sessions.clone();
    replay.send_second().await;

    let id = replay.id.clone();
    replay
        .client
        .result("session.stop", json!({ "id": id }))
        .await;
    sessions.exited(0).await;

    // The CLI wrote a record of the session as it ran, which a resume needs:
    // the one the recorder kept beside the recording, put where the adapter
    // looks for it. It is the resumed session's own, so it is written as it
    // was kept.
    let cwd = sessions.spawned()[0]
        .cwd
        .clone()
        .expect("the session's folder");
    let folder = replay.home.path().join("projects").join(encoded_cwd(&cwd));
    std::fs::create_dir_all(&folder).unwrap();
    let session_id = recorded_session_id(&resumed);
    let record = match &set.record {
        Some(kept) => {
            let record = std::fs::read_to_string(kept).expect("the kept record");
            for entry in record.lines().map(parse) {
                if let Some(id) = entry["sessionId"].as_str() {
                    assert_eq!(id, session_id, "the kept record is another session's");
                }
            }
            record
        }
        // A recording made before the recorder kept the record (2.1.330's of
        // 2026-11-28, `notes-2026-11-28.txt`, Session records): 2.1.316's
        // resume recording's record stands in, under this session's id.
        None => {
            std::fs::read_to_string(fixtures_root().join("2.1.316/record/28-resume-original.jsonl"))
                .unwrap()
                .replace("c40e1ae0-6180-4454-acae-6cbc509f659b", &session_id)
        }
    };
    std::fs::write(folder.join(format!("{session_id}.jsonl")), record).unwrap();

    let message = messages_sent(&resumed).remove(0);
    replay
        .client
        .result("session.send", json!({ "id": id, "text": message }))
        .await;
    let third = replay.client.events_until("turn.completed").await;
    assert_eq!(replies(&third), ["ok"], "{third:#?}");
    assert!(of_kind(&third, "error").is_empty(), "{third:#?}");

    // Resumed by the session's own id, as the recording's host resumed it.
    assert_eq!(sessions.spawned().len(), 2);
    let args = &sessions.spawned()[1].args;
    let at = args.iter().position(|a| a == "--resume").expect("--resume");
    assert_eq!(args[at + 1], recorded_session_id(&resumed));
    assert_eq!(sessions.spawned()[1].cwd.as_deref(), Some(cwd.as_str()));
    assert_eq!(user_lines(&sessions, 1), user_lines_sent(&resumed));

    // The transcript still holds everything before the resume, in order.
    replay
        .client
        .result("session.subscribe", json!({ "id": id, "from_seq": 0 }))
        .await;
    // Three turns: the failed one, the one after the sign-in, the resumed
    // one. Live events still on their way when the test subscribed again
    // come first, and are not the transcript from its start.
    let mut again: Vec<Value> = Vec::new();
    while of_kind(&again, "turn.completed").len() < 3 {
        let read = replay.client.events_until("turn.completed").await;
        again.extend(read);
        if let Some(start) = again.iter().position(|e| e["seq"] == 0) {
            again.drain(..start);
        } else {
            again.clear();
        }
    }
    let seqs: Vec<u64> = again.iter().map(|e| e["seq"].as_u64().unwrap()).collect();
    assert_eq!(seqs, (0..again.len() as u64).collect::<Vec<_>>());
    assert_eq!(replies(&again), ["ok", "ok"], "{again:#?}");
    let errors = of_kind(&again, "error");
    assert_eq!(errors.len(), 1, "{again:#?}");
    assert_eq!(errors[0]["event"]["code"], "authentication_failed");
    // Every event read live before the stop is in the transcript, under
    // its own seq, unchanged.
    for event in &replay.events {
        let seq = event["seq"].as_u64().unwrap() as usize;
        assert_eq!(&again[seq], event, "{again:#?}");
    }
    replay.no_failures();

    replay.end().await;
    assert_eq!(sessions.running(), 0);
}

impl AfterSignIn {
    /// Sends fixture 30's second message and returns the session's events
    /// through the end of its turn, which are also kept in `events`.
    async fn send_second(&mut self) -> Vec<Value> {
        let text = self.messages[1].clone();
        self.client
            .result("session.send", json!({ "id": self.id, "text": text }))
            .await;
        let second = self.client.events_until("turn.completed").await;
        self.events.extend(second.iter().cloned());
        second
    }

    /// Every line either stand-in was sent was one its script expected.
    fn no_failures(&self) {
        let failures = [self.sessions.failures(), self.sign_ins.failures()].concat();
        assert!(failures.is_empty(), "{failures:#?}");
    }

    /// Shuts Core down, which ends every process it started.
    async fn end(self) {
        drop(self.client);
        let _dir = shut_down(self.core).await;
    }
}

/// `backend.cancel_sign_in` ends a sign-in under way `canceled` and leaves
/// no process: the adapter withdraws the wait, as fixture
/// 00-sign-in-stopped's host did, and the stand-in exits 0 by itself about
/// a quarter of a second after its stdin closes, as fixture
/// 10-sign-in-closed-after-cancel's CLI did. A stop on which Core and the
/// adapter each waited on the other would end with Core giving up and the
/// process killed, with no exit code.
// verifies: PROTO-CLAUDE-CODE-STREAM-R89
#[tokio::test(flavor = "multi_thread")]
async fn a_canceled_sign_in_through_core_withdraws_the_wait_and_leaves_nothing() {
    let signed_out = probe("00-probe-get-settings");
    let stopped = sign_in_recording("2.1.330", "00-sign-in-stopped");
    let sign_in = Script::recorded(&stopped).exiting_after_stdin_closed(Duration::from_millis(250));
    let stand_in = StandIn::new([Script::recorded(&signed_out), sign_in]);
    let claude: Arc<dyn Adapter> = Arc::new(OnStandIn {
        adapter: ClaudeAdapter::new(),
        stand_in: stand_in.clone(),
    });
    let configure = |config: &mut CoreConfig| {
        detecting(config);
        config.command_transport = Some(CommandTransport(Arc::new(FakeTransport::new([
            "2.1.330 (Claude Code)",
        ]))));
    };
    let core = start_with_adapters(tempdir(), configure, vec![claude]).await;
    let mut client = core.client().await;
    let claude_code = json!({ "host_id": "local", "name": "claude-code" });

    let listed = client
        .result("backend.list", json!({ "host_id": "local" }))
        .await;
    assert_eq!(listed[0]["status"], "signed_out", "{listed:#}");
    client.result("backend.sign_in", claude_code.clone()).await;
    stand_in.settled(1).await;

    let canceled = client
        .result("backend.cancel_sign_in", claude_code.clone())
        .await;
    assert_eq!(canceled, json!({}));
    let ended = client
        .notification_where(|n| n["method"] == "backend.sign_in_ended")
        .await;
    assert_eq!(
        ended["params"],
        json!({ "host_id": "local", "name": "claude-code", "outcome": "canceled" })
    );

    // The recorder's lines, the cancel last, naming the adapter's wait.
    let sent: Vec<serde_json::Value> = stand_in.host_lines(1).iter().map(|l| parse(l)).collect();
    assert_eq!(
        sent.len(),
        Script::recorded(&stopped).expected().len(),
        "{sent:#?}"
    );
    assert_eq!(
        sent[3],
        json!({ "type": "control_cancel_request", "request_id": sent[2]["request_id"] })
    );
    assert_eq!(
        sent[2]["request"]["subtype"],
        "claude_oauth_wait_for_completion"
    );
    assert!(stand_in.failures().is_empty(), "{:#?}", stand_in.failures());
    assert_eq!(
        stand_in.running(),
        0,
        "the sign-in's process is still running"
    );
    assert_eq!(stand_in.exit(1).and_then(|e| e.code), Some(0));
    assert_eq!(
        stand_in.killed_at(1),
        None,
        "the process was killed, not stopped"
    );

    drop(client);
    let _dir = shut_down(core).await;
}

/// The replays read the newest complete `finished` recording, by version
/// number and then by its own, and the record its running meta names: once
/// the owner records one with the recorder that keeps the record, the resume
/// replay reads that record rather than 2.1.316's.
#[test]
fn the_replay_reads_the_newest_finished_sign_in_and_the_record_it_kept() {
    let root = tempdir();
    let put = |path: &str, text: &str| {
        let file = root.path().join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text).unwrap();
    };
    let set = |version: &str, first: u32, meta: &str| {
        let folder = format!("{version}/sign-in");
        put(
            &format!("{folder}/{first:02}-sign-in-finished.meta.json"),
            FINISHED,
        );
        put(
            &format!(
                "{folder}/{:02}-sign-in-finished-running.meta.json",
                first + 1
            ),
            meta,
        );
        put(
            &format!(
                "{folder}/{:02}-sign-in-finished-resumed.meta.json",
                first + 2
            ),
            RESUMED,
        );
    };
    const FINISHED: &str = r#"{ "outcome": "finished" }"#;
    const RESUMED: &str = r#"{ "answered_initialize": true }"#;
    let kept = |n: u32| {
        format!(r#"{{ "session_record": "record/{n:02}-sign-in-finished-running.jsonl" }}"#)
    };
    // 2.1.99 sorts after 2.1.330 as text, and holds the highest number.
    set("2.1.99", 20, &kept(21));
    // An older set, before the recorder kept a record.
    set("2.1.330", 0, "{}");
    set("2.1.330", 3, &kept(4));
    // A running session with no resume recorded beside it.
    put("2.1.330/sign-in/09-sign-in-finished.meta.json", FINISHED);
    put(
        "2.1.330/sign-in/10-sign-in-finished-running.meta.json",
        &kept(10),
    );

    let newest = newest_finished(root.path());
    assert_eq!(newest.version, "2.1.330");
    assert_eq!(
        [newest.sign_in, newest.running, newest.resumed],
        [
            "03-sign-in-finished",
            "04-sign-in-finished-running",
            "05-sign-in-finished-resumed"
        ]
    );
    assert_eq!(
        newest.record,
        Some(
            root.path()
                .join("2.1.330/sign-in/record/04-sign-in-finished-running.jsonl")
        )
    );

    // A newer set whose sign-in did not finish, or whose resume the CLI
    // refused, is no recording of this case.
    set("2.1.330", 11, &kept(12));
    put(
        "2.1.330/sign-in/11-sign-in-finished.meta.json",
        r#"{ "outcome": "stopped by the host after 600 s" }"#,
    );
    set("2.1.330", 14, &kept(15));
    put(
        "2.1.330/sign-in/16-sign-in-finished-resumed.meta.json",
        r#"{ "answered_initialize": false }"#,
    );
    assert_eq!(
        newest_finished(root.path()).running,
        "04-sign-in-finished-running"
    );

    // A newer set whose session left no record names none.
    set("2.1.330", 17, r#"{ "session_record": null }"#);
    let newest = newest_finished(root.path());
    assert_eq!(newest.running, "18-sign-in-finished-running");
    assert_eq!(newest.record, None);
}
