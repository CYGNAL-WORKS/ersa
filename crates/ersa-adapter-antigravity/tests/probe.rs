//! What the adapter asks the CLI for `backend.list`, against a stand-in that
//! answers as the recordings do.

mod common;

use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use common::{
    StandInCli, answer, fixture, login_status, recorded_session, refusal, result_of, sent,
};
use ersa_adapter::fake::FakeTransport;
use ersa_adapter::{
    Adapter, AdapterError, LineReader, LineWriter, ModelReport, Process, ProcessExit, ProcessSpec,
    Transport, async_trait,
};
use ersa_adapter_antigravity::AntigravityAdapter;
use serde_json::{Value, json};
use tokio::sync::watch;

const SESSION: &str = "session-1";

async fn probe(cli: &StandInCli) -> Result<ModelReport, AdapterError> {
    AntigravityAdapter::with_program("stand-in")
        .models(Arc::new(cli.clone()))
        .await
}

/// A server that has read nothing yet and stays until its stdin closes.
fn server() -> FakeTransport {
    FakeTransport::new(Vec::<String>::new()).hold_open()
}

/// `server`, answering its next request with each of `lines` in turn.
fn answering(server: FakeTransport, lines: impl IntoIterator<Item = String>) -> FakeTransport {
    lines.into_iter().fold(server, |server, line| {
        server.wait_for_stdin(|_| Ok(())).then_stdout([line])
    })
}

/// The recorded answer to `initialize`, for request 1.
fn initialized() -> String {
    answer(
        1,
        result_of(&fixture("00-probe"), |m| m["method"] == "initialize"),
    )
}

/// The recorded answer to `session/new`, for request 2 and [`SESSION`].
fn opened() -> String {
    let mut session = recorded_session();
    session["sessionId"] = json!(SESSION);
    answer(2, session)
}

/// The models in the order the server lists them, with the levels fixture 07
/// records for each.
const MODELS: [(&str, &str, Option<&[&str]>); 8] = {
    const FOUR: Option<&[&str]> = Some(&["low", "medium", "high", "xhigh"]);
    const THREE: Option<&[&str]> = Some(&["low", "medium", "high"]);
    [
        ("gemini-4-neon", "Gemini Neon", FOUR),
        ("gemini-4-carbon", "Gemini Carbon", THREE),
        ("gemini-helium", "Gemini Helium", FOUR),
        ("gemini-4-hydrogen", "Gemini Hydrogen", FOUR),
        ("gemini-pro-orchestrator-neon", "Orchestrator (Neon)", None),
        ("gemini-pro-orchestrator", "Orchestrator (Carbon)", None),
        ("claude-opus-5-5", "Claude Opus 5.5", THREE),
        ("claude-sonnet-5-5", "Claude Sonnet 5.5", THREE),
    ]
};

/// A server that answers the whole probe as recorded.
fn recorded_server() -> FakeTransport {
    let recording = fixture("07-models");
    let levels = MODELS.iter().zip(3..).map(|((model, _, _), id)| {
        answer(
            id,
            result_of(&recording, |m| m["params"]["value"] == *model),
        )
    });
    let closed = answer(11, json!({}));
    answering(
        server(),
        [initialized(), opened()]
            .into_iter()
            .chain(levels)
            .chain([closed]),
    )
}

// verifies: PROTO-ANTIGRAVITY-ACP-R22
#[tokio::test]
async fn the_probe_reports_each_model_with_its_own_levels() {
    let cli = StandInCli::new(recorded_server());

    let report = probe(&cli).await.unwrap();

    let models: Vec<_> = report
        .models
        .iter()
        .map(|m| {
            let levels = m.efforts.as_ref();
            let levels = levels.map(|l| l.iter().map(String::as_str).collect::<Vec<_>>());
            (m.id.as_str(), m.label.as_str(), levels)
        })
        .collect();
    let recorded = MODELS.map(|(id, label, levels)| (id, label, levels.map(<[_]>::to_vec)));
    assert_eq!(models, recorded);
    let default: Vec<_> = report.models.iter().filter(|m| m.default).collect();
    assert_eq!(default.len(), 1);
    assert_eq!(default[0].id, "gemini-4-neon");
    assert_eq!(report.default_effort.as_deref(), Some("high"));
    assert!(!report.signed_out);
}

/// The requests are these and no others, so no prompt is sent, and the folder
/// is one made for the probe.
// verifies: PROTO-ANTIGRAVITY-ACP-R22
#[tokio::test]
async fn the_probe_opens_one_session_in_an_empty_folder_and_closes_it() {
    let login = login_status(0);
    let cli = StandInCli::with_login(login.clone(), recorded_server());

    probe(&cli).await.unwrap();

    let started = cli.acp.spawned();
    assert_eq!(started.len(), 1);
    assert_eq!(started[0].program, "stand-in");
    let folder = started[0].cwd.clone().expect("a folder of its own");
    // The status command runs in it too, never in Core's.
    assert_eq!(login.spawned()[0].cwd.as_ref(), Some(&folder));
    let requests: Vec<(Value, Value)> = sent(&cli.acp)
        .into_iter()
        .map(|mut m| (m["method"].take(), m["params"].take()))
        .collect();
    let mut expected = vec![
        (
            json!("initialize"),
            json!({
                "protocolVersion": 1,
                "clientCapabilities": { "elicitation": { "form": {} } },
                "clientInfo": { "name": "ersa", "version": env!("CARGO_PKG_VERSION") },
            }),
        ),
        (
            json!("session/new"),
            json!({ "cwd": folder, "mcpServers": [] }),
        ),
    ];
    expected.extend(MODELS.iter().map(|(model, _, _)| {
        (
            json!("session/set_config_option"),
            json!({ "sessionId": SESSION, "configId": "model", "value": model }),
        )
    }));
    expected.push((json!("session/close"), json!({ "sessionId": SESSION })));
    assert_eq!(requests, expected);

    assert_eq!(*cli.files_in_folder.lock().unwrap(), [0]);
    assert!(!std::path::Path::new(&folder).exists(), "{folder} is left");
}

// verifies: PROTO-ANTIGRAVITY-ACP-R23
#[tokio::test]
async fn a_login_status_of_1_is_signed_out_and_starts_no_server() {
    let cli = StandInCli::with_login(login_status(1), recorded_server());

    let report = probe(&cli).await.unwrap();

    assert!(report.signed_out);
    assert_eq!(report.models, []);
    assert_eq!(report.default_effort, None);
    assert_eq!(cli.acp.spawned().len(), 0);
}

/// Only 1 says signed out; the server has the last word on anything else.
// verifies: PROTO-ANTIGRAVITY-ACP-R23
#[tokio::test]
async fn any_other_login_status_leaves_it_to_the_server() {
    for code in [Some(2), None] {
        let login = FakeTransport::new(["unknown command"]).with_exit_code(code);
        let cli = StandInCli::with_login(login, recorded_server());

        let report = probe(&cli).await.unwrap();

        assert!(!report.signed_out, "{code:?}");
        assert_eq!(report.models.len(), 8, "{code:?}");
    }
}

/// Whichever request the server refuses for want of a sign-in.
// verifies: PROTO-ANTIGRAVITY-ACP-R23
#[tokio::test]
async fn authentication_required_is_signed_out() {
    let refused = |id| refusal(id, -32000, "Authentication required");
    let at_new = answering(server(), [initialized(), refused(2)]);
    let at_model = answering(
        server(),
        [initialized(), opened(), refused(3), answer(4, json!({}))],
    );
    for server in [at_new, at_model] {
        let cli = StandInCli::new(server);

        let report = probe(&cli).await.unwrap();

        assert!(report.signed_out);
        assert_eq!(report.models, []);
    }
}

/// What went wrong is said, never an empty list of models.
#[tokio::test]
async fn a_probe_that_goes_wrong_is_an_error_that_says_so() {
    let no_models = {
        let mut session = recorded_session();
        session["sessionId"] = json!(SESSION);
        session["configOptions"] = json!([{ "id": "model", "category": "model", "options": [] }]);
        answering(
            server(),
            [initialized(), answer(2, session), answer(3, json!({}))],
        )
    };
    let refused = answering(
        server(),
        [
            initialized(),
            opened(),
            refusal(3, -32603, "Internal error"),
            answer(4, json!({})),
        ],
    );
    let ended = FakeTransport::new([initialized()]).wait_for_stdin(|_| Ok(()));
    for (server, says) in [
        (
            no_models,
            "agy answered session/new without a list of models",
        ),
        (
            refused,
            "agy refused session/set_config_option: Internal error (-32603)",
        ),
        (ended, "agy ended before answering session/new"),
    ] {
        let cli = StandInCli::new(server);
        let error = probe(&cli).await.unwrap_err().to_string();
        assert!(error.contains(says), "{error}");
        // The session it opened is closed all the same.
        if says.contains("refused") {
            let last = sent(&cli.acp).pop().unwrap();
            assert_eq!(last["method"], "session/close");
        }
    }
}

/// The limit is on the whole probe, however far it got: the process is ended
/// and the probe fails.
#[tokio::test(start_paused = true)]
async fn a_server_that_falls_silent_is_ended_after_a_minute() {
    let silent = answering(server(), [initialized(), opened()]);
    let cli = StandInCli::new(silent);
    let began = tokio::time::Instant::now();

    let error = probe(&cli).await.unwrap_err().to_string();

    assert!(
        error.contains("agy did not answer session/set_config_option in time"),
        "{error}"
    );
    assert_eq!(began.elapsed(), Duration::from_secs(60));
    let folder = cli.acp.spawned()[0].cwd.clone().unwrap();
    assert!(!std::path::Path::new(&folder).exists(), "{folder} is left");
}

#[tokio::test(start_paused = true)]
async fn a_login_status_that_never_ends_is_killed_after_a_minute() {
    let stuck = Stuck::default();
    let cli = StandInCli::with_login(stuck.clone(), recorded_server());
    let began = tokio::time::Instant::now();

    let error = probe(&cli).await.unwrap_err().to_string();

    assert!(
        error.contains("agy login --status did not end in time"),
        "{error}"
    );
    assert_eq!(began.elapsed(), Duration::from_secs(60));
    assert_eq!(stuck.kills.load(Ordering::SeqCst), 1);
    assert_eq!(cli.acp.spawned().len(), 0);
}

#[tokio::test]
async fn a_missing_cli_keeps_the_kind_core_reads_as_missing() {
    struct Missing;
    #[async_trait]
    impl Transport for Missing {
        async fn spawn(&self, _spec: ProcessSpec) -> io::Result<Box<dyn Process>> {
            Err(io::ErrorKind::NotFound.into())
        }
    }
    let cli = StandInCli::with_login(Missing, recorded_server());

    let error = probe(&cli).await.unwrap_err();

    assert!(matches!(&error, AdapterError::Io(e) if e.kind() == io::ErrorKind::NotFound));
    assert!(error.to_string().contains("`stand-in`"), "{error}");
}

/// A process that says nothing and ends only when it is killed, whatever
/// becomes of its stdin. `FakeTransport`'s ends when its stdin closes.
#[derive(Clone, Default)]
struct Stuck {
    kills: Arc<AtomicUsize>,
}

struct StuckProcess {
    kills: Arc<AtomicUsize>,
    killed: watch::Sender<bool>,
}

struct Silence(watch::Receiver<bool>);

#[async_trait]
impl Transport for Stuck {
    async fn spawn(&self, _spec: ProcessSpec) -> io::Result<Box<dyn Process>> {
        Ok(Box::new(StuckProcess {
            kills: Arc::clone(&self.kills),
            killed: watch::channel(false).0,
        }))
    }
}

#[async_trait]
impl Process for StuckProcess {
    fn take_stdin(&mut self) -> Option<Box<dyn LineWriter>> {
        None
    }

    fn take_stdout(&mut self) -> Option<Box<dyn LineReader>> {
        Some(Box::new(Silence(self.killed.subscribe())))
    }

    fn take_stderr(&mut self) -> Option<Box<dyn LineReader>> {
        None
    }

    async fn wait(&mut self) -> io::Result<ProcessExit> {
        let _ = self.killed.subscribe().wait_for(|killed| *killed).await;
        Ok(ProcessExit { code: None })
    }

    async fn kill(&mut self) -> io::Result<()> {
        self.kills.fetch_add(1, Ordering::SeqCst);
        self.killed.send_replace(true);
        Ok(())
    }
}

#[async_trait]
impl LineReader for Silence {
    async fn next_line(&mut self) -> io::Result<Option<String>> {
        let _ = self.0.wait_for(|killed| *killed).await;
        Ok(None)
    }
}
