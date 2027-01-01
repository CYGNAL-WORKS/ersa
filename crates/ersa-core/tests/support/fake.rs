//! A fake backend adapter, for testing the session manager without a CLI.
//!
//! Its "backend" lives in the adapter itself: each user message is answered
//! at once with backend lines recorded to the sink, so a test controls
//! exactly what the raw log holds. Like Claude Code, the backend also keeps
//! a session record ([`Records`]), which outlives any Core and which a test
//! can add to, as turns taken elsewhere would. Messages that start with a keyword ask
//! for something special:
//!
//! - `ask`: a permission request, answered with `session.decide_permission`.
//! - `question`: a question for the user.
//! - `burst <n>`: `n` replies at once, to flood subscribers.
//! - `work`: a turn that keeps working, the backend saying it is running,
//!   until it is interrupted, then ends with outcome `interrupted`. A
//!   message sent while it works waits in the backend, as Claude Code holds
//!   one (PROTO-CLAUDE-CODE-STREAM, Sequencing): its host line projects to a
//!   passthrough, and the projector counts it in [`Projector::waiting`].
//! - `take in`, sent while a turn works: the backend takes in every message
//!   waiting, this one included, echoing them as one message that joins the
//!   running turn, as Claude Code's echo does.
//! - `refused once answered`: the backend waits until a permission request
//!   has been answered, then refuses the message without recording it, as
//!   an adapter that found the session stopped before writing does.
//! - `exit`: the backend exits by itself, with code 0.
//! - `idle`: the backend says it is idle, as Claude Code does once a turn
//!   ends; the fake otherwise reports itself running from its start.
//! - `broken pipe`: the write fails halfway, so Core can't tell whether the
//!   backend has the message.
//! - `slow`: the backend takes [`SLOW_HAND_OVER`] to take the message, then
//!   answers it as any other.
//! - `stopped mid-write`: the line is recorded, then the session is found
//!   stopped, as a kill landing during the write would leave it.
//! - `announce <title>`: the backend announces a title for the session on
//!   the live stream, as Claude Code does as it takes a rename, then says it
//!   is idle.
//! - `report <model> <permission mode>`: the backend reports its model and
//!   permission mode on the live stream, as Claude Code's `init` and
//!   status lines do, then says it is idle.
//!
//! A change of a live session's model, effort or permission mode
//! ([`AdapterSession::change`]) is kept in [`Stats::changes`], and the
//! backend reports the new model, as the id it resolves to, or the new
//! permission mode on the live stream as it takes it, as Claude Code
//! answers `set_model` and `set_permission_mode`. With
//! [`Stats::refuse_changes`] set, it refuses every change.
//!
//! What a session's record says of its model, effort and permission mode is
//! [`FakeAdapter::recorded_settings`], which a test sets as turns taken
//! with other values would: the latest of each, which a listing and a
//! relaunch read, and the first turn after Core's request, which only a
//! relaunch reads.
//!
//! Every message is kept in [`Stats::messages`] as the fake was given it,
//! attachments and all; the fake takes PNG and GIF images of up to
//! [`IMAGE_MAX`] bytes.
//!
//! A rename keeps the new title in the record too, as a `custom-title`
//! entry, which titles the session ahead of its last prompt, as Claude
//! Code's does.
//!
//! Its sign-in ([`FakeSignIns`]) is the test's to drive: each start runs a
//! real process tree through the transport Core gives it, as a backend's
//! sign-in would, so a test sees that nothing it started is left; then it
//! starts, refuses, or never answers, as the test set it, and ends when the
//! test says how.
//!
//! Anything else gets a usage line and an echoed reply.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use ersa_adapter::recording::Recording;
use ersa_adapter::{
    Adapter, AdapterError, AdapterSession, AdapterSink, BackendChoices, CallOff, ConversationEnd,
    Direction, HarnessNeeds, ImageLimits, ModelReport, OpenElsewhere, OutgoingMessage,
    PermissionDecision, ProcessExit, ProcessSpec, Projected, Projector, RawLine, RecordDeletion,
    RecordEvent, RecordSummary, RelaunchSettings, Requested, SessionConfig, SessionControl, SignIn,
    SignInEnd, SignInStartError, StartedSignIn, TitleRules, Transport, async_trait,
};
use ersa_core::CoreConfig;
use ersa_core::replay::{Pace, Replay};
use ersa_protocol::core_api::{Choice, ModelChoice};
use ersa_protocol::events::{
    AssistantText, BackendPassthrough, DecidedBy, Event, LifecycleState, MessageOrigin, Peer,
    PermissionBehavior, PermissionDecided, PermissionFlags, PermissionRequested, Question,
    QuestionAsked, SessionStarted, SessionState, TurnCompleted, TurnOutcome, TurnStarted,
    TurnTrigger, UsageUpdated, UserMessage,
};
use serde_json::{Map, Value, json};

use super::schedule::Schedule;
use super::{TestCore, start_replay_of};

pub const BACKEND: &str = "fake";

/// The description the fake gives its `ask` permission mode.
pub const FAKE_ASK_DESCRIPTION: &str = "Ask before every action";

/// The largest image the fake takes.
pub const IMAGE_MAX: u64 = 1024;

/// How long the backend takes to take a `slow` message.
pub const SLOW_HAND_OVER: std::time::Duration = std::time::Duration::from_millis(400);

/// What the fake has been asked to do, shared with the test.
#[derive(Debug, Default)]
pub struct Stats {
    pub starts: AtomicUsize,
    /// How many times Core asked the backend for its models.
    pub model_probes: AtomicUsize,
    pub stops: AtomicUsize,
    /// The configuration of every session started, in order.
    pub configs: Mutex<Vec<SessionConfig>>,
    /// The harness tools server Core's sink offered each session started,
    /// in the same order.
    pub harness_tools: Mutex<Vec<Served>>,
    /// Whether a running backend refuses a rename.
    pub refuse_renames: AtomicBool,
    /// Renames sent to a running backend.
    pub live_renames: AtomicUsize,
    /// Renames written to a record.
    pub record_renames: AtomicUsize,
    /// How many times Core asked the backend for a folder's records.
    pub listings: AtomicUsize,
    /// Every folder Core asked the backend for the records of, in order,
    /// with when it asked on tokio's clock.
    pub folders_listed: Mutex<Vec<(String, tokio::time::Instant)>>,
    /// How many times Core asked the backend for a record's summary.
    pub summaries: AtomicUsize,
    /// For every time Core asked whether another process has a session
    /// open: the backend's id for it, and how many record renames had
    /// been written by then.
    pub open_checks: Mutex<Vec<(String, usize)>>,
    /// Registry checks that have come to `open_check_gate`, counted as
    /// each arrives there, before it waits.
    pub open_checks_arrived: AtomicUsize,
    /// Registry checks and record reads waiting now at the gate a test
    /// holds (`open_check_gate`, `read_gate`), so the test can wait for
    /// Core to get there.
    pub at_gate: AtomicUsize,
    /// For every read of a record's history, whether Core said the user
    /// trusts its project.
    pub reads_trusted: Mutex<Vec<bool>>,
    /// Every message the fake was given, in order.
    pub messages: Mutex<Vec<OutgoingMessage>>,
    /// Records deleted.
    pub record_deletes: AtomicUsize,
    /// Record deletions Core began, whether or not they deleted anything.
    pub record_deletion_calls: AtomicUsize,
    /// Told each time a record deletion ends, deleted, refused or called
    /// off, so a test can wait for one Core gave up on.
    pub record_deletion_ended: tokio::sync::Notify,
    /// Permission requests answered.
    pub decisions: AtomicUsize,
    /// Interrupts the backend was sent.
    pub interrupts: AtomicUsize,
    /// Every change of a live session's controls the backend took, in order.
    pub changes: Mutex<Vec<SessionControl>>,
    /// The backend refuses every change of a live session's controls.
    pub refuse_changes: AtomicBool,
    /// Reads of a record's settings for a relaunch that have come to
    /// `settings_gate`, counted as each arrives, before it waits: a start
    /// again is then between its view and its launch.
    pub settings_reads: AtomicUsize,
}

impl Stats {
    /// The configurations of the backend's first `n` starts, once there are
    /// as many. Core answers a resume before it starts the backend, so a
    /// start is counted some time after the answer.
    pub async fn started(&self, n: usize) -> Vec<SessionConfig> {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            let configs = self.configs.lock().unwrap().clone();
            if configs.len() >= n {
                return configs;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "{} starts",
                configs.len()
            );
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    }
}

/// A start part way through: dropped before it is disarmed, as a stop drops
/// a start, it takes `let_go` to let go and then reports its process's exit
/// to `sink`, when it has one.
struct HalfMade {
    armed: bool,
    sink: Option<Arc<dyn AdapterSink>>,
    let_go: std::time::Duration,
}

impl HalfMade {
    fn disarm(mut self) {
        self.armed = false;
    }
}

impl Drop for HalfMade {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        // Blocks the thread that drops it, as a start that is slow to let
        // go of what it made would: the drop has not ended until it wakes.
        std::thread::sleep(self.let_go);
        if let Some(sink) = self.sink.take() {
            sink.process_exited(Ok(ProcessExit { code: None }));
        }
    }
}

/// The harness tools server a start was offered, if any.
#[derive(Clone)]
pub struct Served(pub Option<Arc<dyn ersa_adapter::HarnessTools>>);

impl std::fmt::Debug for Served {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "Served({})",
            if self.0.is_some() { "a server" } else { "none" }
        )
    }
}

/// The kind of the record entry a rename adds.
const CUSTOM_TITLE: &str = "custom-title";

/// A title the user gave the session, as the fake's record keeps it.
pub fn recorded_title(title: &str) -> RecordEvent {
    RecordEvent {
        message_id: None,
        ts: None,
        backend_version: Some("1.0".into()),
        event: Event::BackendPassthrough(BackendPassthrough {
            backend: BACKEND.into(),
            kind: CUSTOM_TITLE.into(),
            payload: json!({ "title": title }),
        }),
    }
}

/// The title a record entry gives, when it is a rename.
fn title_of(event: &RecordEvent) -> Option<String> {
    match &event.event {
        Event::BackendPassthrough(p) if p.kind == CUSTOM_TITLE => {
            p.payload["title"].as_str().map(String::from)
        }
        _ => None,
    }
}

/// The fake backend's session records, by its own session id: what it
/// keeps of each session, as Claude Code keeps its session files. Share one
/// between the Cores of a test to have the record outlive a Core.
pub type Records = Arc<Mutex<HashMap<String, Vec<RecordEvent>>>>;

/// The title of the session the fake's recording replays as.
pub const RECORDING_TITLE: &str = "fake-recording";

/// A turn of the fake backend as a recording, in the fake's own line format:
/// it starts, takes a message, asks for a permission, is allowed, replies,
/// and goes idle. Core's replay server plays it with no backend behind it
/// (PROTO-CORE-API, Conformance: fixtures substituted for live backends).
pub fn recording() -> Recording {
    let stdout = [
        json!({ "t": "ready", "session_id": "fake-recorded" }),
        json!({ "t": "ask", "id": "r-1" }),
        json!({ "t": "done", "id": "r-1" }),
        json!({ "t": "reply", "id": "r-2", "text": "done" }),
        json!({ "t": "completed" }),
        json!({ "t": "idle" }),
    ]
    .map(|line| line.to_string())
    .join(
        "
",
    );
    let sent = [
        (0, json!({ "t": "hello", "cwd": "" })),
        (10, json!({ "t": "user", "text": "ask" })),
        (
            30,
            json!({ "t": "decide", "id": "r-1", "behavior": "allow" }),
        ),
    ]
    .map(|(t, line)| json!({ "t": t, "line": line.to_string() }));
    let meta = json!({
        "stdout_timing_ms": [5, 20, 40, 45, 50, 60],
        "sent": sent,
    });
    Recording::parse(&stdout, meta).expect("the fake's recording parses")
}

/// A replay server for the fake's [`recording`] in a temporary data
/// directory, with `configure` applied to its configuration.
pub async fn start_replay_with(configure: impl FnOnce(&mut CoreConfig), pace: Pace) -> TestCore {
    let replay = Replay {
        adapter: Arc::new(FakeAdapter::new(1)),
        recording: recording(),
        title: RECORDING_TITLE.to_string(),
        backend_version: String::new(),
        pace,
    };
    start_replay_of(replay, configure).await
}

/// Numbers the fake backend's sessions across every Core in the test run.
static NEXT_SESSION: AtomicUsize = AtomicUsize::new(1);

/// A user message as the fake's record keeps it.
pub fn recorded_user(id: &str, text: &str) -> RecordEvent {
    RecordEvent {
        message_id: Some(id.into()),
        ts: Some("2026-11-01T00:00:00.000Z".into()),
        backend_version: Some("1.0".into()),
        event: Event::UserMessage(UserMessage {
            text: text.into(),
            origin: MessageOrigin::Human,
            peer: None,
            attachments: Vec::new(),
        }),
    }
}

/// A message another session sent, from the address `sender`, as the fake's
/// record keeps it.
pub fn recorded_peer(id: &str, sender: &str) -> RecordEvent {
    RecordEvent {
        event: Event::UserMessage(peer_message(sender)),
        ..recorded_user(id, "")
    }
}

fn peer_message(sender: &str) -> UserMessage {
    UserMessage {
        text: "Hello from A".into(),
        origin: MessageOrigin::PeerSession,
        peer: Some(Peer {
            address: sender.into(),
            name: "scratch-a".into(),
            session_id: None,
        }),
        attachments: Vec::new(),
    }
}

/// A reply as the fake's record keeps it.
pub fn recorded_reply(id: &str, text: &str) -> RecordEvent {
    RecordEvent {
        message_id: Some(id.into()),
        ts: Some("2026-11-01T00:00:01.000Z".into()),
        backend_version: Some("1.0".into()),
        event: Event::AssistantText(AssistantText {
            block_id: format!("{id}/0"),
            text: text.into(),
            is_final: true,
        }),
    }
}

/// What the fake backend answers when asked for its models.
#[derive(Debug, Clone)]
pub enum ModelsAnswer {
    Listed(Vec<ModelChoice>),
    /// It lists these and says it is signed out.
    SignedOut(Vec<ModelChoice>),
    /// It is no longer on the host.
    Missing,
    /// It is there but cannot report them.
    Fails,
}

/// The fake backend's models: its default first, then one that names the
/// model a session of it reports and the efforts it takes.
pub fn fake_models() -> Vec<ModelChoice> {
    vec![
        ModelChoice {
            id: "model-a".into(),
            label: "MODEL-A".into(),
            default: true,
            resolved: None,
            efforts: None,
        },
        ModelChoice {
            id: "model-b".into(),
            label: "MODEL-B".into(),
            default: false,
            resolved: Some("model-b-1".into()),
            efforts: Some(vec!["low".into()]),
        },
    ]
}

pub struct FakeAdapter {
    projector_version: u32,
    /// While set, every backend exits during its handshake.
    pub fail_start: Arc<AtomicBool>,
    panic_start: bool,
    /// How long the handshake takes.
    start_delay: std::time::Duration,
    pub stats: Arc<Stats>,
    pub records: Records,
    /// What the fake's registry of open sessions answers.
    pub open_elsewhere: Arc<Mutex<OpenElsewhere>>,
    /// Held by a test to hold every registry check until it lets go.
    pub open_check_gate: Arc<tokio::sync::Mutex<()>>,
    /// Where a backend's start, a message to it, its stop and a record's
    /// deletion each wait for a test that orders them (`schedule`); a
    /// schedule that is off, as this one is until a test turns it on, lets
    /// them pass.
    pub schedule: Arc<Schedule>,
    /// When set, what deleting a record answers instead of deleting it: the
    /// registry saying so at the moment of deletion.
    pub delete_refusal: Arc<Mutex<Option<OpenElsewhere>>>,
    /// Held by a test to stall every record deletion, as a disk that stopped
    /// answering does, until it lets go.
    pub delete_gate: Arc<tokio::sync::Mutex<()>>,
    /// How the fake says every session's conversation ends; `None` is a
    /// backend that cannot fork.
    pub conversation_end: Arc<Mutex<Option<ConversationEnd>>>,
    /// Reading how a conversation ends fails, as an unreadable record does.
    pub conversation_end_fails: Arc<std::sync::atomic::AtomicBool>,
    /// Held by a test to hold every record read until it lets go.
    pub read_gate: Arc<tokio::sync::Mutex<()>>,
    /// Held by a test to hold every look at a record's version, which says
    /// whether there is a record, until it lets go.
    pub version_gate: Arc<tokio::sync::Mutex<()>>,
    /// Held by a test to hold every read of a record's settings for a
    /// relaunch until it lets go.
    pub settings_gate: Arc<tokio::sync::Mutex<()>>,
    /// Every read of a record fails, as on a disk that answers with errors.
    pub reads_fail: Arc<AtomicBool>,
    /// The same for every look at a record's version.
    pub versions_fail: Arc<AtomicBool>,
    /// When set, the id a new session is named on its stream in place of
    /// one of the fake's own: a backend that reports one id for two
    /// sessions (FLOW-RESUME-SESSION-R45).
    pub names_new: Arc<Mutex<Option<String>>>,
    /// When set, a new session's backend announces no id for it: it starts
    /// and takes messages, and never says what it calls the session.
    pub names_none: Arc<AtomicBool>,
    /// When set, a backend says it is idle in the line that names the
    /// session, as one that creates a session before any turn does.
    pub starts_idle: Arc<AtomicBool>,
    /// The same for every read of a record's settings for a relaunch.
    pub settings_fail: Arc<AtomicBool>,
    /// Held by a test to hold every backend's start, before it is ready,
    /// until it lets go.
    pub start_gate: Arc<tokio::sync::Mutex<()>>,
    /// A backend that, as Claude Code, says nothing on its stream when it
    /// resumes a session or forks one under an id Core chose, until its
    /// next message.
    quiet_restart: bool,
    /// A backend that takes a stop and never exits.
    stop_hangs: bool,
    /// A backend whose start, dropped part way, never reports its exit.
    withholds_exit: bool,
    /// How long a backend's start, dropped part way, takes to let go.
    let_go: std::time::Duration,
    /// How long a backend takes to exit once stopped.
    stop_delay: std::time::Duration,
    /// What the backend reports when asked for its models.
    pub models: Arc<Mutex<ModelsAnswer>>,
    /// The backend's name: [`BACKEND`] unless a test registers more than
    /// one fake.
    pub name: &'static str,
    /// The titles the backend takes: one line of at most 200 characters,
    /// as Claude Code's, unless a test says otherwise; `None` for a backend
    /// that can't rename a session.
    pub title_rules: Option<TitleRules>,
    /// What the fake needs of Ersa's own tools.
    pub harness_needs: HarnessNeeds,
    /// What each session's record says of its model, effort and permission
    /// mode, by the backend's id for it; none for a session not in it.
    pub recorded_settings: RecordedSettingsMap,
    /// Where the backend files each record, by its id for the session: the
    /// folder it lists the record under, and the working folder the record
    /// itself names. A record filed nowhere is listed under no folder.
    pub filed: Filed,
    /// The earlier records the backend reports with each record, by its id
    /// for the session: those whose conversation it carried on in that one
    /// (ADR 0042). A record none names is a conversation of its own.
    pub earlier: Earlier,
    /// Held by a test to hold every folder listing, once read, until it
    /// lets go.
    pub list_gate: Arc<tokio::sync::Mutex<()>>,
    /// The folders whose listing fails or is held, by path.
    pub folder_listings: FolderListings,
    /// Held by a test to hold every record summary, once read, until it
    /// lets go, as a slow file system would.
    pub summary_gate: Arc<tokio::sync::Mutex<()>>,
    /// The records whose summary can't be read: asked for, it fails, as a
    /// record the backend's tools can't read does.
    pub unreadable: Arc<Mutex<std::collections::HashSet<String>>>,
    /// The images the backend takes: PNG and GIF of at most [`IMAGE_MAX`]
    /// bytes, unless a test says otherwise.
    pub image_limits: ImageLimits,
    /// A command of the test's own that the backend is, as Claude Code is
    /// `claude`: its version command names it, and the probe for models and
    /// each start run it through the transport Core gives, keeping each
    /// line it printed after the first (see [`FakeAdapter::printed`]).
    /// `None`: the version command is the shell's `echo`, and nothing is run.
    pub command: Option<String>,
    /// What the command printed after its version, each time it ran, in
    /// order: `(why, line)`, `why` being `version`, `probe` or `start`.
    pub printed: Printed,
    /// Its sign-in, which the test drives.
    pub sign_ins: Arc<FakeSignIns>,
}

/// What the fake backend's sign-in does once its process runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignInMode {
    /// It starts, handing over this address of its page, or none, and runs
    /// until the test ends it ([`FakeSignIns::end`]).
    Starts(Option<String>),
    /// It refuses to start, for this reason.
    Refuses(String),
    /// The adapter tries to start it and cannot, saying so in these words
    /// of its own, as when the backend's process ends before handing over
    /// an address.
    CouldNotStart(String),
    /// It never says it started.
    NeverStarts,
    /// Its command is not on the host.
    NotFound,
}

/// The fake backend's sign-in, shared with the test.
#[derive(Debug)]
pub struct FakeSignIns {
    pub mode: Mutex<SignInMode>,
    /// How many sign-ins Core asked the fake to start.
    pub starts: AtomicUsize,
    /// The process each start left running beneath the one it started, in
    /// order, so a test can see it is gone.
    pub processes: Mutex<Vec<u32>>,
    /// How many times Core stopped a sign-in that started.
    pub stops: AtomicUsize,
    /// Held by a test to hold each start, once its process runs, until it
    /// lets go.
    pub start_gate: Arc<tokio::sync::Mutex<()>>,
    /// Held by a test to hold each stop, once counted, until it lets go.
    pub stop_gate: Arc<tokio::sync::Mutex<()>>,
    /// How the sign-in under way ends, once the test says.
    ending: tokio::sync::watch::Sender<Option<SignInEnd>>,
}

impl Default for FakeSignIns {
    fn default() -> Self {
        FakeSignIns {
            mode: Mutex::new(SignInMode::Starts(None)),
            starts: AtomicUsize::new(0),
            processes: Mutex::default(),
            stops: AtomicUsize::new(0),
            start_gate: Arc::default(),
            stop_gate: Arc::default(),
            ending: tokio::sync::watch::Sender::new(None),
        }
    }
}

impl FakeSignIns {
    /// Says how the sign-in under way ends.
    pub fn end(&self, end: SignInEnd) {
        self.ending.send_replace(Some(end));
    }

    /// The process the latest start left running, once it has one.
    pub async fn latest_process(&self) -> u32 {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
        loop {
            if let Some(&pid) = self.processes.lock().unwrap().last() {
                return pid;
            }
            assert!(tokio::time::Instant::now() < deadline, "no sign-in process");
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    }
}

/// A sign-in of the fake's that started.
struct FakeSignIn {
    process: Box<dyn ersa_adapter::Process>,
    ending: tokio::sync::watch::Receiver<Option<SignInEnd>>,
    sign_ins: Arc<FakeSignIns>,
}

#[async_trait]
impl SignIn for FakeSignIn {
    async fn finished(&mut self) -> SignInEnd {
        // The guard is let go of before any further wait.
        let end = match self.ending.wait_for(Option::is_some).await {
            Ok(end) => end.clone(),
            Err(_) => None,
        };
        match end {
            Some(end) => end,
            None => std::future::pending().await,
        }
    }

    async fn stop(&mut self) {
        self.sign_ins.stops.fetch_add(1, Ordering::SeqCst);
        drop(self.sign_ins.stop_gate.lock().await);
        let _ = self.process.kill().await;
    }
}

/// What a fake's [`FakeAdapter::command`] printed, shared with the test.
pub type Printed = Arc<Mutex<Vec<(String, String)>>>;

/// Where the fake files its records, shared like [`Records`].
pub type Filed = Arc<Mutex<HashMap<String, FiledRecord>>>;

/// Each record's earlier records, by the backend's id, shared like
/// [`Records`].
pub type Earlier = Arc<Mutex<HashMap<String, Vec<String>>>>;

/// How the listing of a folder goes, by its path, when not as usual.
#[derive(Debug, Clone)]
pub enum FolderListing {
    /// It fails, as a folder that can't be read does.
    Fails,
    /// It fails as it does while the backend's command is not on the host.
    NoBackend,
    /// It is read, then held until the test lets go of this gate, as on a
    /// file system that stopped answering.
    Held(Arc<tokio::sync::Mutex<()>>),
}

pub type FolderListings = Arc<Mutex<HashMap<String, FolderListing>>>;

/// Where one record is filed.
#[derive(Debug, Clone)]
pub struct FiledRecord {
    /// The folder the backend lists it under.
    pub under: String,
    /// The working folder the record names.
    pub cwd: String,
}

/// The fake records' settings, by backend session id, shared like
/// [`Records`] so they outlive a Core.
pub type RecordedSettingsMap = Arc<Mutex<HashMap<String, RelaunchSettings>>>;

impl FakeAdapter {
    pub fn new(projector_version: u32) -> Self {
        FakeAdapter {
            projector_version,
            fail_start: Arc::default(),
            panic_start: false,
            start_delay: std::time::Duration::ZERO,
            stats: Arc::default(),
            records: Arc::default(),
            open_elsewhere: Arc::new(Mutex::new(OpenElsewhere::No)),
            open_check_gate: Arc::default(),
            schedule: Arc::default(),
            delete_refusal: Arc::default(),
            delete_gate: Arc::default(),
            conversation_end: Arc::new(Mutex::new(Some(ConversationEnd::Finished))),
            models: Arc::new(Mutex::new(ModelsAnswer::Listed(fake_models()))),
            conversation_end_fails: Arc::default(),
            read_gate: Arc::default(),
            version_gate: Arc::default(),
            settings_gate: Arc::default(),
            reads_fail: Arc::default(),
            versions_fail: Arc::default(),
            names_new: Arc::default(),
            names_none: Arc::default(),
            starts_idle: Arc::default(),
            settings_fail: Arc::default(),
            start_gate: Arc::default(),
            quiet_restart: false,
            stop_hangs: false,
            withholds_exit: false,
            let_go: std::time::Duration::ZERO,
            stop_delay: std::time::Duration::ZERO,
            name: BACKEND,
            harness_needs: HarnessNeeds::default(),
            title_rules: Some(TitleRules {
                max_chars: 200,
                one_line: true,
            }),
            recorded_settings: Arc::default(),
            filed: Arc::default(),
            earlier: Arc::default(),
            list_gate: Arc::default(),
            folder_listings: Arc::default(),
            summary_gate: Arc::default(),
            unreadable: Arc::default(),
            image_limits: ImageLimits {
                media_types: &["image/png", "image/gif"],
                max_bytes: IMAGE_MAX,
            },
            command: None,
            printed: Arc::default(),
            sign_ins: Arc::default(),
        }
    }

    /// An adapter for the backend `name`.
    pub fn named(name: &'static str) -> Self {
        FakeAdapter {
            name,
            ..FakeAdapter::new(1)
        }
    }

    /// An adapter whose backend never exits when stopped.
    pub fn unstoppable() -> Self {
        FakeAdapter {
            stop_hangs: true,
            ..FakeAdapter::new(1)
        }
    }

    /// An adapter whose start, dropped part way as a stop drops it, takes
    /// `let_go` to let go and never reports its process's exit: for the wait
    /// Core gives that exit.
    pub fn withholding_exit(let_go: std::time::Duration) -> Self {
        FakeAdapter {
            withholds_exit: true,
            let_go,
            ..FakeAdapter::new(1)
        }
    }

    /// An adapter whose backend takes `delay` to exit once stopped.
    pub fn slow_stop(delay: std::time::Duration) -> Self {
        FakeAdapter {
            stop_delay: delay,
            ..FakeAdapter::new(1)
        }
    }

    /// An adapter whose backend keeps its records in `records`.
    pub fn with_records(records: Records) -> Self {
        FakeAdapter {
            records,
            ..FakeAdapter::new(1)
        }
    }

    /// An adapter whose backend keeps its records in `records` and what
    /// they say of each session's settings in `settings`.
    pub fn with_record_settings(records: Records, settings: RecordedSettingsMap) -> Self {
        FakeAdapter {
            recorded_settings: settings,
            ..FakeAdapter::with_records(records)
        }
    }

    /// An adapter whose backend keeps its records in `records` and, as
    /// Claude Code, reports nothing when it resumes or forks a session.
    pub fn quiet_restart(records: Records) -> Self {
        FakeAdapter {
            quiet_restart: true,
            ..FakeAdapter::with_records(records)
        }
    }

    /// An adapter whose backend takes `delay` to become ready.
    pub fn slow_start(delay: std::time::Duration) -> Self {
        FakeAdapter {
            start_delay: delay,
            ..FakeAdapter::new(1)
        }
    }

    /// An adapter with a bug: it panics while starting.
    pub fn panicking() -> Self {
        FakeAdapter {
            panic_start: true,
            ..FakeAdapter::new(1)
        }
    }

    /// An adapter whose backend exits with code 1 during the handshake.
    pub fn failing() -> Self {
        FakeAdapter {
            fail_start: Arc::new(AtomicBool::new(true)),
            ..FakeAdapter::new(1)
        }
    }
}

impl FakeAdapter {
    /// Runs [`FakeAdapter::command`], when the fake has one, through
    /// `transport`, as Claude Code's adapter runs `claude`, and keeps what
    /// it printed after its version as `why`. A command the transport
    /// cannot start fails as the adapter's would.
    async fn run_command(&self, why: &str, transport: &dyn Transport) -> Result<(), AdapterError> {
        let Some(command) = &self.command else {
            return Ok(());
        };
        let spec = ProcessSpec {
            program: command.clone(),
            args: vec![why.to_string()],
            ..ProcessSpec::default()
        };
        let output = ersa_core::transport::run(transport, spec, std::time::Duration::from_secs(60))
            .await
            .map_err(|e| match e {
                ersa_core::transport::RunError::Spawn(e) => AdapterError::Io(e),
                other => AdapterError::Protocol(other.to_string()),
            })?;
        self.keep_printed(why, output.stdout.get(1..).unwrap_or_default());
        Ok(())
    }

    fn keep_printed(&self, why: &str, lines: &[String]) {
        let mut printed = self.printed.lock().unwrap();
        printed.extend(lines.iter().map(|line| (why.to_string(), line.clone())));
    }
}

#[async_trait]
impl Adapter for FakeAdapter {
    fn backend(&self) -> &str {
        self.name
    }

    fn title_rules(&self) -> Option<TitleRules> {
        self.title_rules
    }

    fn harness_needs(&self) -> HarnessNeeds {
        self.harness_needs.clone()
    }

    /// A version command that runs on any host and prints `1.0.0`, so a test
    /// Core that detects with no program override finds the fake available
    /// ([`super::detecting`]). With the override, the program does not exist.
    fn version_command(&self) -> ProcessSpec {
        if let Some(command) = &self.command {
            return ProcessSpec {
                program: command.clone(),
                args: vec!["version".to_string()],
                ..ProcessSpec::default()
            };
        }
        let (program, args) = if cfg!(windows) {
            ("cmd", vec!["/C".to_string(), "echo 1.0.0".to_string()])
        } else {
            ("sh", vec!["-c".to_string(), "echo 1.0.0".to_string()])
        };
        ProcessSpec {
            program: program.into(),
            args,
            ..ProcessSpec::default()
        }
    }

    /// The first line, which is the version; the lines after
    /// it are kept in [`FakeAdapter::printed`].
    fn read_version(&self, stdout: &[String]) -> Option<String> {
        self.keep_printed("version", stdout.get(1..).unwrap_or_default());
        stdout
            .first()
            .map(|line| line.trim().to_string())
            .filter(|version| !version.is_empty())
    }

    /// The listed models, with `high` reported as the default effort.
    async fn models(&self, transport: Arc<dyn Transport>) -> Result<ModelReport, AdapterError> {
        self.stats.model_probes.fetch_add(1, Ordering::SeqCst);
        self.run_command("probe", transport.as_ref()).await?;
        match &*self.models.lock().unwrap() {
            ModelsAnswer::Listed(models) => Ok(ModelReport {
                models: models.clone(),
                default_effort: Some("high".into()),
                signed_out: false,
            }),
            ModelsAnswer::SignedOut(models) => Ok(ModelReport {
                models: models.clone(),
                default_effort: Some("high".into()),
                signed_out: true,
            }),
            ModelsAnswer::Missing => Err(AdapterError::Io(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "the fake backend is gone",
            ))),
            ModelsAnswer::Fails => Err(AdapterError::Protocol("the fake lists no models".into())),
        }
    }

    /// Two of each. The permission modes mark a default, as Claude Code's
    /// do; the effort's default is the backend's report ([`Adapter::models`]).
    /// `ask` carries a description and `auto` none, so a test sees Core
    /// carry one and leave the other out (PROTO-CORE-API-R142).
    fn choices(&self) -> BackendChoices {
        let list = |ids: [&str; 2], default: &str| -> Vec<Choice> {
            ids.iter()
                .map(|&id| Choice {
                    id: id.into(),
                    label: id.to_uppercase(),
                    default: id == default,
                    description: None,
                })
                .collect()
        };
        let mut permission_modes = list(["ask", "auto"], "ask");
        permission_modes[0].description = Some(FAKE_ASK_DESCRIPTION.into());
        BackendChoices {
            efforts: ["low", "high"]
                .iter()
                .map(|&id| ersa_adapter::Effort {
                    id: id.into(),
                    label: id.to_uppercase(),
                })
                .collect(),
            permission_modes,
        }
    }

    /// `ask` asks the person more than `auto`.
    fn asks_less(&self, mode: &str, than: &str) -> bool {
        mode == "auto" && than == "ask"
    }

    async fn start(
        &self,
        transport: Arc<dyn Transport>,
        config: SessionConfig,
        sink: Arc<dyn AdapterSink>,
    ) -> Result<Box<dyn AdapterSession>, AdapterError> {
        self.stats.starts.fetch_add(1, Ordering::SeqCst);
        self.stats.configs.lock().unwrap().push(config.clone());
        self.stats
            .harness_tools
            .lock()
            .unwrap()
            .push(Served(sink.harness_tools()));
        self.run_command("start", transport.as_ref()).await?;
        sink.record(
            Direction::Host,
            json!({ "t": "hello", "cwd": config.cwd }).to_string(),
        );
        if self.panic_start {
            panic!("the fake adapter has a bug");
        }
        // Dropped while it waits here, as a stop drops a start, its
        // process ends and the sink hears so, as a real adapter's half-made
        // session kills its process when dropped; a fake that withholds the
        // exit only lets go.
        let half_made = HalfMade {
            armed: true,
            sink: (!self.withholds_exit).then(|| Arc::clone(&sink)),
            let_go: self.let_go,
        };
        tokio::time::sleep(self.start_delay).await;
        drop(self.start_gate.lock().await);
        half_made.disarm();
        self.schedule.point("the backend's start").await;
        if self.fail_start.load(Ordering::SeqCst) {
            sink.process_exited(Ok(ProcessExit { code: Some(1) }));
            return Err(AdapterError::Protocol("the fake refused to start".into()));
        }
        // As Claude Code, a fork of a record that is gone fails to start.
        if let Some(fork_of) = &config.fork_of
            && !self.records.lock().unwrap().contains_key(&fork_of.original)
        {
            sink.process_exited(Ok(ProcessExit { code: Some(1) }));
            return Err(AdapterError::Protocol(format!(
                "the fake has no record {} to fork",
                fork_of.original
            )));
        }
        // Announces its id for the session, as Claude Code's `init` does: the
        // one it resumes, keeping that record, else the one Core chose, else
        // its own.
        let session_id = config
            .resume
            .clone()
            .or_else(|| config.backend_session_id.clone())
            .or_else(|| self.names_new.lock().unwrap().clone())
            .unwrap_or_else(|| format!("fake-{}", NEXT_SESSION.fetch_add(1, Ordering::SeqCst)));
        // Message ids go on from the record's, so a resumed session's are new.
        let kept = self
            .records
            .lock()
            .unwrap()
            .entry(session_id.clone())
            .or_default()
            .len();
        // Quiet only where Core already knows the id: this fake, unlike
        // Claude Code, chooses a new session's id itself and names it here.
        let restart = config.resume.is_some()
            || (config.fork_of.is_some() && config.backend_session_id.is_some());
        let unnamed = config.resume.is_none() && self.names_none.load(Ordering::SeqCst);
        if !(self.quiet_restart && restart) && !unnamed {
            let mut ready = json!({ "t": "ready", "session_id": session_id });
            if self.starts_idle.load(Ordering::SeqCst) {
                ready["idle"] = json!(true);
            }
            sink.record(Direction::Backend, ready.to_string());
        }
        Ok(Box::new(FakeSession {
            schedule: Arc::clone(&self.schedule),
            sink,
            stats: Arc::clone(&self.stats),
            records: Arc::clone(&self.records),
            session_id,
            stop_hangs: self.stop_hangs,
            stop_delay: self.stop_delay,
            inner: Mutex::new(Inner {
                next_message: u32::try_from(kept).unwrap(),
                ..Inner::default()
            }),
        }))
    }

    fn image_limits(&self) -> ImageLimits {
        self.image_limits
    }

    fn projector(&self) -> Box<dyn Projector> {
        Box::new(FakeProjector {
            version: self.projector_version,
            turn: 0,
            model: None,
            permission_mode: None,
            working: false,
            held: Vec::new(),
            announced: None,
            address: None,
        })
    }

    async fn read_record(
        &self,
        _transport: Arc<dyn Transport>,
        _cwd: &str,
        backend_session_id: &str,
        project_trusted: bool,
    ) -> Result<Arc<Vec<RecordEvent>>, AdapterError> {
        self.stats
            .reads_trusted
            .lock()
            .unwrap()
            .push(project_trusted);
        self.stats.at_gate.fetch_add(1, Ordering::SeqCst);
        drop(self.read_gate.lock().await);
        self.stats.at_gate.fetch_sub(1, Ordering::SeqCst);
        if self.reads_fail.load(Ordering::SeqCst) {
            return Err(AdapterError::Protocol(
                "the record could not be read".into(),
            ));
        }
        // A title is not part of the conversation, as Claude Code's
        // projection leaves its `custom-title` entries out.
        Ok(Arc::new(
            self.records
                .lock()
                .unwrap()
                .get(backend_session_id)
                .map(|record| {
                    record
                        .iter()
                        .filter(|e| title_of(e).is_none())
                        .cloned()
                        .collect()
                })
                .unwrap_or_default(),
        ))
    }

    async fn rename_record(
        &self,
        _transport: Arc<dyn Transport>,
        _cwd: &str,
        backend_session_id: &str,
        title: &str,
    ) -> Result<(), AdapterError> {
        let mut records = self.records.lock().unwrap();
        let Some(record) = records.get_mut(backend_session_id) else {
            return Err(AdapterError::Io(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "no record",
            )));
        };
        record.push(recorded_title(title));
        self.stats.record_renames.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    async fn open_elsewhere(
        &self,
        _transport: Arc<dyn Transport>,
        backend_session_id: &str,
    ) -> OpenElsewhere {
        self.stats
            .open_checks_arrived
            .fetch_add(1, Ordering::SeqCst);
        self.stats.at_gate.fetch_add(1, Ordering::SeqCst);
        drop(self.open_check_gate.lock().await);
        self.stats.at_gate.fetch_sub(1, Ordering::SeqCst);
        let renames = self.stats.record_renames.load(Ordering::SeqCst);
        self.stats
            .open_checks
            .lock()
            .unwrap()
            .push((backend_session_id.to_string(), renames));
        self.open_elsewhere.lock().unwrap().clone()
    }

    /// Deletes the record, as Claude Code's adapter deletes its file; one
    /// already gone counts as deleted. Called off before it deletes, it
    /// deletes nothing, as the adapter contract says.
    async fn delete_record(
        &self,
        _transport: Arc<dyn Transport>,
        _cwd: &str,
        backend_session_id: &str,
        call_off: &CallOff,
    ) -> Result<RecordDeletion, AdapterError> {
        self.stats
            .record_deletion_calls
            .fetch_add(1, Ordering::SeqCst);
        drop(self.delete_gate.lock().await);
        self.schedule.point("the record's deletion").await;
        let deletion = if let Some(refused) = self.delete_refusal.lock().unwrap().clone() {
            Ok(RecordDeletion::Refused(refused))
        } else if call_off.is_called_off() {
            Err(AdapterError::Io(std::io::Error::new(
                std::io::ErrorKind::Interrupted,
                "the deletion was called off",
            )))
        } else {
            self.records.lock().unwrap().remove(backend_session_id);
            self.stats.record_deletes.fetch_add(1, Ordering::SeqCst);
            Ok(RecordDeletion::Deleted)
        };
        self.stats.record_deletion_ended.notify_one();
        deletion
    }

    /// Runs a process that leaves one beneath it running, through
    /// `transport`, then does as [`FakeSignIns::mode`] says.
    async fn start_sign_in(
        &self,
        transport: Arc<dyn Transport>,
    ) -> Result<StartedSignIn, SignInStartError> {
        let sign_ins = Arc::clone(&self.sign_ins);
        sign_ins.starts.fetch_add(1, Ordering::SeqCst);
        sign_ins.ending.send_replace(None);
        let mode = sign_ins.mode.lock().unwrap().clone();
        let spec = match mode {
            SignInMode::NotFound => ProcessSpec {
                program: "ersa-test-no-such-sign-in".into(),
                ..ProcessSpec::default()
            },
            SignInMode::Starts(_)
            | SignInMode::Refuses(_)
            | SignInMode::CouldNotStart(_)
            | SignInMode::NeverStarts => super::procs::parent_of_a_grandchild(true),
        };
        // A command not on the host is the one failure the fake expects of
        // its own process; any other is the test machine's, not a backend's.
        let mut process = match transport.spawn(spec).await {
            Ok(process) => process,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(SignInStartError::NotFound);
            }
            Err(e) => panic!("the fake's sign-in process: {e}"),
        };
        let mut stdout = process.take_stdout().expect("stdout");
        let pid = super::procs::grandchild_pid(&mut *stdout)
            .await
            .expect("the process's output")
            .expect("the process's id");
        sign_ins.processes.lock().unwrap().push(pid);
        drop(sign_ins.start_gate.lock().await);
        match mode {
            SignInMode::Starts(url) => Ok(StartedSignIn {
                url,
                sign_in: Box::new(FakeSignIn {
                    process,
                    ending: sign_ins.ending.subscribe(),
                    sign_ins: Arc::clone(&sign_ins),
                }),
            }),
            SignInMode::Refuses(reason) => Err(SignInStartError::Refused(reason)),
            // The process is dropped with the start, and the transport ends
            // it, tree and all, as a real adapter's failed start leaves it.
            SignInMode::CouldNotStart(words) => Err(SignInStartError::CouldNotStart(words)),
            SignInMode::NeverStarts | SignInMode::NotFound => std::future::pending().await,
        }
    }

    async fn conversation_end(
        &self,
        _transport: Arc<dyn Transport>,
        _cwd: &str,
        _backend_session_id: &str,
    ) -> Result<Option<ConversationEnd>, AdapterError> {
        if self.conversation_end_fails.load(Ordering::SeqCst) {
            return Err(AdapterError::Protocol("the record is unreadable".into()));
        }
        Ok(*self.conversation_end.lock().unwrap())
    }

    /// Titled by its latest rename, else its last prompt, as Claude Code
    /// titles a print-mode session, and begun at its first entry.
    async fn record_version(
        &self,
        _transport: Arc<dyn Transport>,
        _cwd: &str,
        backend_session_id: &str,
    ) -> Result<Option<String>, AdapterError> {
        drop(self.version_gate.lock().await);
        if self.versions_fail.load(Ordering::SeqCst) {
            return Err(AdapterError::Protocol(
                "the record could not be read".into(),
            ));
        }
        let records = self.records.lock().unwrap();
        Ok(records.get(backend_session_id).map(|r| r.len().to_string()))
    }

    async fn list_records(
        &self,
        _transport: Arc<dyn Transport>,
        cwd: &str,
    ) -> Result<Vec<ersa_adapter::ListedRecord>, AdapterError> {
        self.stats.listings.fetch_add(1, Ordering::SeqCst);
        let now = tokio::time::Instant::now();
        self.stats
            .folders_listed
            .lock()
            .unwrap()
            .push((cwd.to_string(), now));
        let listing = self.folder_listings.lock().unwrap().get(cwd).cloned();
        if let Some(FolderListing::Fails) = listing {
            return Err(AdapterError::Protocol(format!("could not read {cwd}")));
        }
        if let Some(FolderListing::NoBackend) = listing {
            let kind = std::io::ErrorKind::NotFound;
            return Err(AdapterError::Io(kind.into()));
        }
        let mut listed: Vec<ersa_adapter::ListedRecord> = {
            let records = self.records.lock().unwrap();
            let earlier = self.earlier.lock().unwrap();
            self.filed
                .lock()
                .unwrap()
                .iter()
                // A record the backend no longer keeps is not listed.
                .filter(|(id, filed)| filed.under == cwd && records.contains_key(*id))
                .map(|(id, filed)| {
                    let mut earlier_records = earlier.get(id).cloned().unwrap_or_default();
                    earlier_records.sort();
                    ersa_adapter::ListedRecord {
                        backend_session_id: id.clone(),
                        cwd: filed.cwd.clone(),
                        earlier_records,
                    }
                })
                .collect()
        };
        // As a real adapter does, an earlier record of a record listed here
        // is left out: the conversation is offered once, on its current
        // record.
        let carried_on: std::collections::HashSet<String> = listed
            .iter()
            .flat_map(|record| record.earlier_records.iter().cloned())
            .collect();
        listed.retain(|record| !carried_on.contains(&record.backend_session_id));
        listed.sort_by(|a, b| a.backend_session_id.cmp(&b.backend_session_id));
        // Read, then held: what was listed may be gone by the time it is
        // answered, as on a slow file system.
        drop(self.list_gate.lock().await);
        // A folder held on its own holds no other folder's listing.
        if let Some(FolderListing::Held(gate)) = listing {
            drop(gate.lock().await);
        }
        Ok(listed)
    }

    async fn summarize_record(
        &self,
        _transport: Arc<dyn Transport>,
        _cwd: &str,
        backend_session_id: &str,
    ) -> Result<Option<RecordSummary>, AdapterError> {
        self.stats.summaries.fetch_add(1, Ordering::SeqCst);
        if self.unreadable.lock().unwrap().contains(backend_session_id) {
            return Err(AdapterError::Protocol(format!(
                "could not read {backend_session_id}"
            )));
        }
        let summary = self.summary_of(backend_session_id);
        // Read, then held: the record may have grown by the time it is
        // answered, as on a slow file system.
        let _held = self.summary_gate.lock().await;
        Ok(summary)
    }

    async fn record_settings(
        &self,
        _transport: Arc<dyn Transport>,
        _cwd: &str,
        backend_session_id: &str,
        _requested: Requested,
    ) -> Result<RelaunchSettings, AdapterError> {
        self.stats.settings_reads.fetch_add(1, Ordering::SeqCst);
        // A start again waits here between keeping its view and launching
        // the backend, for a test that orders it (PROTO-AGENT-EVENTS-R27).
        self.schedule.point("the record's settings").await;
        drop(self.settings_gate.lock().await);
        if self.settings_fail.load(Ordering::SeqCst) {
            return Err(AdapterError::Protocol(
                "the record could not be read".into(),
            ));
        }
        Ok(self
            .recorded_settings
            .lock()
            .unwrap()
            .get(backend_session_id)
            .cloned()
            .unwrap_or_default())
    }
}

impl FakeAdapter {
    /// What the record of `backend_session_id` says of the session; `None`
    /// when there is no record.
    fn summary_of(&self, backend_session_id: &str) -> Option<RecordSummary> {
        let records = self.records.lock().unwrap();
        let record = records.get(backend_session_id)?;
        let title = record.iter().rev().find_map(title_of).or_else(|| {
            record.iter().rev().find_map(|e| match &e.event {
                Event::UserMessage(user) => Some(user.text.clone()),
                _ => None,
            })
        });
        // The conversation is its prompts and replies; its times are all in
        // one form, so as text they sort as times.
        let last_activity_at = record
            .iter()
            .filter(|e| matches!(e.event, Event::UserMessage(_) | Event::AssistantText(_)))
            .filter_map(|e| e.ts.clone())
            .max();
        Some(RecordSummary {
            title,
            last_activity_at,
            created_at: record.iter().find_map(|e| e.ts.clone()),
            settings: self
                .recorded_settings
                .lock()
                .unwrap()
                .get(backend_session_id)
                .map(|settings| settings.latest.clone())
                .unwrap_or_default(),
        })
    }
}

struct FakeSession {
    schedule: Arc<Schedule>,
    sink: Arc<dyn AdapterSink>,
    stats: Arc<Stats>,
    records: Records,
    session_id: String,
    /// Takes a stop and never exits.
    stop_hangs: bool,
    /// Takes this long to exit once stopped.
    stop_delay: std::time::Duration,
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    next_message: u32,
    next_request: u32,
    pending: HashSet<String>,
    /// A `work` turn is running, and an interrupt ends it.
    working: bool,
    exited: bool,
}

impl FakeSession {
    fn backend(&self, line: Value) {
        self.sink.record(Direction::Backend, line.to_string());
    }

    /// Adds to this session's record, as the backend does as it goes.
    fn keep(&self, event: RecordEvent) {
        let mut records = self.records.lock().unwrap();
        records
            .entry(self.session_id.clone())
            .or_default()
            .push(event);
    }

    /// The next message id, unique within the session.
    fn next_id(&self, prefix: &str) -> String {
        let mut inner = self.inner.lock().unwrap();
        inner.next_message += 1;
        format!("{prefix}-{}", inner.next_message)
    }

    fn exit(&self, code: Option<i32>) {
        let mut inner = self.inner.lock().unwrap();
        if !inner.exited {
            inner.exited = true;
            self.sink.process_exited(Ok(ProcessExit { code }));
        }
    }

    fn running(&self) -> Result<(), AdapterError> {
        if self.inner.lock().unwrap().exited {
            Err(AdapterError::NotRunning)
        } else {
            Ok(())
        }
    }
}

impl Drop for FakeSession {
    fn drop(&mut self) {
        self.exit(None);
    }
}

#[async_trait]
impl AdapterSession for FakeSession {
    async fn send_message(&self, message: &OutgoingMessage) -> Result<(), AdapterError> {
        self.schedule.point("the message's hand-over").await;
        self.running()?;
        if message.text == "broken pipe" {
            return Err(AdapterError::Io(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "the backend stopped reading",
            )));
        }
        // A backend slow to take the message: it does once it was sent an
        // interrupt. Waits on state, bounded so a test still ends.
        if message.text == "taken once interrupted" {
            for _ in 0..500 {
                if self.stats.interrupts.load(Ordering::SeqCst) > 0 {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        }
        if message.text == "slow" {
            tokio::time::sleep(SLOW_HAND_OVER).await;
        }
        // The backend exited before the write, while Core still holds its run.
        if message.text == "stopped before the write" {
            return Err(AdapterError::NotRunning);
        }
        if message.text == "refused once answered" {
            // Waits on state, bounded so a test that never answers still ends.
            for _ in 0..500 {
                if self.stats.decisions.load(Ordering::SeqCst) > 0 {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
            return Err(AdapterError::NotRunning);
        }
        if message.text == "stopped mid-write" {
            self.sink.record(
                Direction::Host,
                json!({ "t": "user", "text": message.text }).to_string(),
            );
            return Err(AdapterError::NotRunning);
        }
        self.stats.messages.lock().unwrap().push(message.clone());
        self.send_user(&message.text).await
    }

    async fn send_user(&self, text: &str) -> Result<(), AdapterError> {
        self.running()?;
        self.sink.record(
            Direction::Host,
            json!({ "t": "user", "text": text }).to_string(),
        );
        // A turn is working: the backend holds the message until it takes
        // the waiting ones in.
        if self.inner.lock().unwrap().working {
            if text == "take in" {
                self.backend(json!({ "t": "echo" }));
            }
            return Ok(());
        }
        if let Some(count) = text.strip_prefix("burst ") {
            let count: usize = count.parse().expect("burst <n>");
            for i in 0..count {
                let id = self.next_id("r");
                self.backend(json!({ "t": "reply", "id": id, "text": format!("{i}") }));
            }
        } else if text == "work" {
            // The turn starts and keeps working: nothing more until an interrupt.
            self.inner.lock().unwrap().working = true;
            self.backend(json!({ "t": "working" }));
        } else if text == "finish" {
            // A turn that replies and ends, successfully.
            let id = self.next_id("r");
            self.backend(json!({ "t": "reply", "id": id, "text": "done" }));
            self.backend(json!({ "t": "completed" }));
        } else if text == "exit" {
            // The backend exits by itself, as one that crashed would.
            self.exit(Some(0));
        } else if text == "idle" {
            self.backend(json!({ "t": "idle" }));
        } else if let Some(name) = text.strip_prefix("name as ") {
            // The backend names the session anew, with nothing else.
            self.backend(json!({ "t": "named", "session_id": name }));
        } else if let Some(title) = text.strip_prefix("announce ") {
            self.backend(json!({ "t": "title", "title": title }));
            self.backend(json!({ "t": "idle" }));
        } else if let Some(report) = text.strip_prefix("report ") {
            let (model, mode) = report.split_once(' ').expect("report <model> <mode>");
            self.backend(json!({ "t": "settings", "model": model, "permission_mode": mode }));
            self.backend(json!({ "t": "idle" }));
        } else if let Some(address) = text.strip_prefix("address ") {
            // The backend says where other sessions reach this one.
            self.backend(json!({ "t": "address", "address": address }));
            self.backend(json!({ "t": "idle" }));
        } else if let Some(sender) = text.strip_prefix("hear from ") {
            // Another session's message arrives, on the stream and in the record.
            self.keep(recorded_peer(&self.next_id("p"), sender));
            self.backend(json!({ "t": "peer", "from": sender }));
            self.backend(json!({ "t": "idle" }));
        } else if text == "question" {
            self.backend(json!({ "t": "question", "id": "q-1" }));
        } else if text == "ask" {
            let id = {
                let mut inner = self.inner.lock().unwrap();
                inner.next_request += 1;
                let id = format!("r-{}", inner.next_request);
                inner.pending.insert(id.clone());
                id
            };
            self.backend(json!({ "t": "ask", "id": id }));
        } else {
            self.keep(recorded_user(&self.next_id("u"), text));
            self.backend(json!({ "t": "usage", "tokens": text.len() * 10 }));
            let id = self.next_id("r");
            let reply = format!("echo: {text}");
            self.backend(json!({ "t": "reply", "id": id, "text": reply }));
            self.keep(recorded_reply(&id, &reply));
        }
        Ok(())
    }

    async fn decide_permission(
        &self,
        request_id: &str,
        decision: PermissionDecision,
    ) -> Result<(), AdapterError> {
        self.running()?;
        if !self.inner.lock().unwrap().pending.remove(request_id) {
            return Err(AdapterError::UnknownRequest(request_id.to_string()));
        }
        let behavior = match decision.behavior {
            PermissionBehavior::Allow => "allow",
            PermissionBehavior::Deny => "deny",
        };
        self.sink.record(
            Direction::Host,
            json!({ "t": "decide", "id": request_id, "behavior": behavior }).to_string(),
        );
        self.stats.decisions.fetch_add(1, Ordering::SeqCst);
        self.backend(json!({ "t": "done", "id": request_id }));
        Ok(())
    }

    async fn interrupt(&self) -> Result<(), AdapterError> {
        self.running()?;
        self.sink
            .record(Direction::Host, json!({ "t": "interrupt" }).to_string());
        self.stats.interrupts.fetch_add(1, Ordering::SeqCst);
        // A working turn ends as interrupted; with none, the interrupt has no effect.
        let working = std::mem::take(&mut self.inner.lock().unwrap().working);
        if working {
            self.backend(json!({ "t": "interrupted" }));
        }
        Ok(())
    }

    /// Takes the title and keeps it in the record, as Claude Code does.
    async fn rename(&self, backend_session_id: &str, title: &str) -> Result<(), AdapterError> {
        self.running()?;
        assert_eq!(
            backend_session_id, self.session_id,
            "renamed the wrong session"
        );
        if self.stats.refuse_renames.load(Ordering::SeqCst) {
            return Err(AdapterError::Protocol("the fake takes no name.".into()));
        }
        self.sink.record(
            Direction::Host,
            json!({ "t": "rename", "title": title }).to_string(),
        );
        self.keep(recorded_title(title));
        self.stats.live_renames.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    /// Takes the change and reports the new model or permission mode on the
    /// stream, the model as the id it resolves to.
    async fn change(&self, control: SessionControl) -> Result<(), AdapterError> {
        self.running()?;
        self.sink.record(
            Direction::Host,
            json!({ "t": "change", control.name(): control.value() }).to_string(),
        );
        if self.stats.refuse_changes.load(Ordering::SeqCst) {
            return Err(AdapterError::Protocol(
                "the backend refused the change".into(),
            ));
        }
        match &control {
            SessionControl::Model(model) => {
                let resolved = fake_models()
                    .into_iter()
                    .find(|m| &m.id == model)
                    .and_then(|m| m.resolved)
                    .unwrap_or_else(|| model.clone());
                self.backend(json!({ "t": "settings", "model": resolved }));
            }
            SessionControl::PermissionMode(mode) => {
                self.backend(json!({ "t": "settings", "permission_mode": mode }));
            }
            // The stream says nothing of effort.
            SessionControl::Effort(_) => {}
        }
        self.stats.changes.lock().unwrap().push(control);
        Ok(())
    }

    async fn stop(&self) -> Result<(), AdapterError> {
        self.schedule.point("the backend's stop").await;
        self.stats.stops.fetch_add(1, Ordering::SeqCst);
        tokio::time::sleep(self.stop_delay).await;
        if !self.stop_hangs {
            self.exit(Some(0));
        }
        Ok(())
    }
}

/// Projects the fake's lines. Pure: the same log always gives the same
/// events, whatever `version` says.
struct FakeProjector {
    version: u32,
    turn: u32,
    /// The model and permission mode the stream last reported.
    model: Option<String>,
    permission_mode: Option<String>,
    /// A turn is working: a message sent now waits in the backend.
    working: bool,
    /// The texts of the messages waiting in the backend, in the order sent.
    held: Vec<String>,
    /// The titles the stream announced: how many, and the latest.
    announced: Option<(u64, String)>,
    /// Where other sessions reach this one, as the stream last said.
    address: Option<String>,
}

impl Projector for FakeProjector {
    fn version(&self) -> u32 {
        self.version
    }

    fn reported_model(&self) -> Option<&str> {
        self.model.as_deref()
    }

    fn reported_permission_mode(&self) -> Option<&str> {
        self.permission_mode.as_deref()
    }

    fn announced_title(&self) -> Option<(u64, &str)> {
        self.announced
            .as_ref()
            .map(|(count, title)| (*count, title.as_str()))
    }

    fn messaging_address(&self) -> Option<&str> {
        self.address.as_deref()
    }

    fn waiting(&self) -> u32 {
        u32::try_from(self.held.len()).unwrap()
    }

    fn project(&mut self, line: &RawLine) -> Vec<Projected> {
        let value: Value = serde_json::from_str(&line.line).unwrap_or(Value::Null);
        let text = |key: &str| value[key].as_str().unwrap_or_default().to_string();
        if (line.dir, value["t"].as_str()) == (Direction::Backend, Some("title")) {
            let count = self.announced.as_ref().map_or(0, |(count, _)| *count);
            self.announced = Some((count + 1, text("title")));
            return Vec::new();
        }
        if (line.dir, value["t"].as_str()) == (Direction::Backend, Some("address")) {
            self.address = Some(text("address"));
            return Vec::new();
        }
        if (line.dir, value["t"].as_str()) == (Direction::Backend, Some("settings")) {
            // A report names what changed, and leaves the rest as it was.
            if value.get("model").is_some() {
                self.model = Some(text("model"));
            }
            if value.get("permission_mode").is_some() {
                self.permission_mode = Some(text("permission_mode"));
            }
            return Vec::new();
        }
        match (line.dir, value["t"].as_str()) {
            (Direction::Backend, Some("working")) => self.working = true,
            (Direction::Backend, Some("interrupted" | "completed" | "idle")) => {
                self.working = false;
            }
            (Direction::Host, Some("user")) if self.working => {
                self.held.push(text("text"));
                return vec![Projected::from_line(
                    line,
                    Event::BackendPassthrough(BackendPassthrough {
                        backend: BACKEND.into(),
                        kind: "fake/user".into(),
                        payload: value.clone(),
                    }),
                )];
            }
            // Every waiting message, joined, in the running turn.
            (Direction::Backend, Some("echo")) if !self.held.is_empty() => {
                let text = std::mem::take(&mut self.held).join(
                    "
",
                );
                return vec![Projected::from_line(
                    line,
                    Event::UserMessage(UserMessage {
                        text,
                        origin: MessageOrigin::Human,
                        peer: None,
                        attachments: Vec::new(),
                    }),
                )];
            }
            _ => {}
        }
        let events = match (line.dir, value["t"].as_str()) {
            (Direction::Host, Some("user")) => {
                self.turn += 1;
                vec![
                    Event::TurnStarted(TurnStarted {
                        turn: self.turn,
                        trigger: TurnTrigger::User,
                    }),
                    Event::UserMessage(UserMessage {
                        text: text("text"),
                        origin: MessageOrigin::Human,
                        peer: None,
                        attachments: Vec::new(),
                    }),
                ]
            }
            (Direction::Backend, Some("ready")) => vec![
                Event::SessionStarted(SessionStarted {
                    backend: BACKEND.into(),
                    backend_version: "1.0".into(),
                    model: "fake".into(),
                    cwd: String::new(),
                    capabilities: Vec::new(),
                    backend_session_id: Some(text("session_id")),
                }),
                Event::SessionState(SessionState {
                    state: if value["idle"] == true {
                        LifecycleState::Idle
                    } else {
                        LifecycleState::Running
                    },
                    reason: None,
                }),
            ],
            (Direction::Backend, Some("named")) => vec![Event::SessionStarted(SessionStarted {
                backend: BACKEND.into(),
                backend_version: "1.0".into(),
                model: "fake".into(),
                cwd: String::new(),
                capabilities: Vec::new(),
                backend_session_id: Some(text("session_id")),
            })],
            (Direction::Backend, Some("peer")) => {
                vec![Event::UserMessage(peer_message(&text("from")))]
            }
            (Direction::Backend, Some("idle")) => vec![Event::SessionState(SessionState {
                state: LifecycleState::Idle,
                reason: None,
            })],
            (Direction::Backend, Some("working")) => vec![Event::SessionState(SessionState {
                state: LifecycleState::Running,
                reason: None,
            })],
            (Direction::Backend, Some(ended @ ("interrupted" | "completed"))) => {
                let interrupted = ended == "interrupted";
                vec![Event::TurnCompleted(TurnCompleted {
                    turn: Some(self.turn),
                    outcome: if interrupted {
                        TurnOutcome::Interrupted
                    } else {
                        TurnOutcome::Success
                    },
                    duration_ms: Some(0),
                    is_error: interrupted,
                    final_text: None,
                })]
            }
            (Direction::Backend, Some("usage")) => {
                let tokens = value["tokens"].as_u64().unwrap_or(0);
                vec![Event::UsageUpdated(UsageUpdated {
                    context_tokens: Some(tokens),
                    context_window: Some(200_000),
                    cost_usd_total: Some(tokens as f64 / 1000.0),
                    ..UsageUpdated::default()
                })]
            }
            // The record keeps replies under the same id, so Core shows a
            // reply in both once.
            (Direction::Backend, Some("reply")) => {
                let id = text("id");
                return vec![Projected::of_message(
                    Some(id.clone()),
                    Event::AssistantText(AssistantText {
                        block_id: format!("{id}/0"),
                        text: text("text"),
                        is_final: true,
                    }),
                )];
            }
            (Direction::Backend, Some("ask")) => {
                vec![Event::PermissionRequested(PermissionRequested {
                    request_id: text("id"),
                    tool_use_id: format!("tu-{}", line.index),
                    tool_name: "Bash".into(),
                    display_name: None,
                    description: None,
                    input: Map::new(),
                    blocked_path: None,
                    suggestions: Vec::new(),
                    flags: PermissionFlags::default(),
                    reason: None,
                })]
            }
            (Direction::Backend, Some("question")) => vec![Event::QuestionAsked(QuestionAsked {
                request_id: text("id"),
                questions: vec![Question {
                    id: "q".into(),
                    text: "Which one?".into(),
                    header: None,
                    options: None,
                    multi_select: false,
                    takes_text: true,
                }],
            })],
            (Direction::Host, Some("decide")) => {
                vec![Event::PermissionDecided(PermissionDecided {
                    request_id: text("id"),
                    behavior: if value["behavior"] == "allow" {
                        PermissionBehavior::Allow
                    } else {
                        PermissionBehavior::Deny
                    },
                    decided_by: DecidedBy::User,
                    message: None,
                    applied_suggestions: None,
                })]
            }
            (_, kind) => vec![Event::BackendPassthrough(BackendPassthrough {
                backend: BACKEND.into(),
                kind: format!("fake/{}", kind.unwrap_or("unknown")),
                payload: value.clone(),
            })],
        };
        events
            .into_iter()
            .map(|event| Projected::from_line(line, event))
            .collect()
    }
}
