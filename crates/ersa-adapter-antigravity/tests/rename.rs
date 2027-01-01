//! Renaming a session through the CLI's hub (PROTO-ANTIGRAVITY-ACP, Session
//! record, Renaming), against a stand-in that listens where the adapter tells
//! it to and answers as the recorded one did.

mod common;

use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{RecordingSink, Servers, Stuck, answer, lists, lists_at, recorded_session};
use ersa_adapter::fake::FakeTransport;
use ersa_adapter::{
    Adapter, AdapterError, Process, ProcessSpec, SessionConfig, TitleRules, Transport, async_trait,
};
use ersa_adapter_antigravity::AntigravityAdapter;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const FOLDER: &str = r"C:\work";
const TOKEN: &str = "ANTIGRAVITY_SERVER_CSRF_TOKEN";

/// The second command of the recording: a hub that names a closed session.
/// Its second call is the rename, with what it answered.
fn recorded_rename() -> Value {
    let meta = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../docs/briefs/protocol/fixtures/antigravity/1.6.7/01-rename-ways.meta.json");
    let meta: Value = serde_json::from_str(&std::fs::read_to_string(meta).unwrap()).unwrap();
    let hub = &meta["commands"][1];
    assert_eq!(hub["args"][0], "--hub");
    assert_eq!(hub["calls"][1]["method"], "UpdateConversation");
    hub["calls"][1].clone()
}

/// What the stand-in hub does.
#[derive(Clone)]
enum Hub {
    /// Is ready at the second time of asking, then answers a call with this
    /// status and body.
    Answers(u16, String),
    /// Takes connections and never answers.
    Silent,
    /// Exits at once, as a CLI that has no hub.
    Exits,
}

/// A CLI with a script for each of its servers in turn, and a hub.
struct Cli {
    servers: Arc<Servers>,
    hub: Hub,
    process: Stuck,
    /// The hubs started.
    hubs: Mutex<Vec<ProcessSpec>>,
    /// The calls they were sent, whole.
    calls: Arc<Mutex<Vec<String>>>,
}

impl Cli {
    fn new(servers: impl IntoIterator<Item = FakeTransport>, hub: Hub) -> Arc<Cli> {
        Arc::new(Cli {
            servers: Servers::new(servers),
            hub,
            process: Stuck::default(),
            hubs: Mutex::default(),
            calls: Arc::default(),
        })
    }

    fn hubs(&self) -> Vec<ProcessSpec> {
        self.hubs.lock().unwrap().clone()
    }

    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }

    /// The one hub started was killed, and its folder is gone.
    fn left_nothing(&self) {
        let hubs = self.hubs();
        assert_eq!(hubs.len(), 1);
        assert_eq!(self.process.kills.load(Ordering::SeqCst), 1);
        let folder = hubs[0].cwd.as_deref().unwrap();
        assert!(!Path::new(folder).exists(), "{folder} is left");
    }
}

#[async_trait]
impl Transport for Cli {
    async fn spawn(&self, spec: ProcessSpec) -> io::Result<Box<dyn Process>> {
        if spec.args == ["acp"] {
            return self.servers.spawn(spec).await;
        }
        let folder = spec.cwd.as_deref().expect("a folder to run in");
        assert_ne!(folder, FOLDER);
        assert_eq!(std::fs::read_dir(folder)?.count(), 0);
        let port: u16 = spec.args[2].parse().unwrap();
        self.hubs.lock().unwrap().push(spec.clone());
        if matches!(self.hub, Hub::Exits) {
            let exits = FakeTransport::new(["unknown flag"]).with_exit_code(2);
            return exits.spawn(spec).await;
        }
        let listener = TcpListener::bind(("127.0.0.1", port)).await?;
        tokio::spawn(serve(listener, self.hub.clone(), Arc::clone(&self.calls)));
        self.process.spawn(spec).await
    }
}

async fn serve(listener: TcpListener, hub: Hub, calls: Arc<Mutex<Vec<String>>>) {
    let asked = AtomicUsize::new(0);
    let mut held = Vec::new();
    loop {
        let (mut stream, _) = listener.accept().await.unwrap();
        let Hub::Answers(status, body) = &hub else {
            held.push(stream);
            continue;
        };
        let request = read_request(&mut stream).await;
        let (status, body) = if request.starts_with("GET /healthz ") {
            let ready = asked.fetch_add(1, Ordering::SeqCst) > 0;
            (if ready { 200 } else { 503 }, "ok")
        } else {
            calls.lock().unwrap().push(request);
            // Not ready, it can name nothing yet.
            let ready = asked.load(Ordering::SeqCst) > 1;
            (if ready { *status } else { 503 }, body.as_str())
        };
        // In chunks, as a server that does not know the length sends it.
        let answer = format!(
            "HTTP/1.1 {status} Said\r\nContent-Type: application/json\r\n\
             Transfer-Encoding: chunked\r\n\r\n{:x}\r\n{body}\r\n0\r\n\r\n",
            body.len()
        );
        stream.write_all(answer.as_bytes()).await.unwrap();
    }
}

/// One request: its head, and as much body as the head says.
async fn read_request(stream: &mut tokio::net::TcpStream) -> String {
    let mut read = Vec::new();
    loop {
        let text = String::from_utf8_lossy(&read).into_owned();
        if let Some((head, _)) = text.split_once("\r\n\r\n") {
            let length = head
                .lines()
                .find_map(|l| l.strip_prefix("Content-Length: "));
            let length: usize = length.map_or(0, |l| l.parse().unwrap());
            if read.len() >= head.len() + 4 + length {
                return text;
            }
        }
        let mut part = [0; 4096];
        let n = stream.read(&mut part).await.unwrap();
        assert_ne!(n, 0, "the request was cut off: {text}");
        read.extend_from_slice(&part[..n]);
    }
}

async fn rename(cli: &Arc<Cli>, session: &str, title: &str) -> Result<(), AdapterError> {
    AntigravityAdapter::with_program("stand-in")
        .rename_record(Arc::clone(cli) as _, FOLDER, session, title)
        .await
}

/// The head's lines and the body of a call.
fn parts(call: &str) -> (Vec<&str>, Value) {
    let (head, body) = call.split_once("\r\n\r\n").unwrap();
    (head.lines().collect(), serde_json::from_str(body).unwrap())
}

/// A stopped session's rename is the recorded one: the same call, to a hub
/// run for it alone, with a token that is in no argument.
// verifies: PROTO-ANTIGRAVITY-ACP-R50
// verifies: PROTO-ANTIGRAVITY-ACP-R51
#[tokio::test]
async fn a_stopped_session_is_renamed_by_a_hub_run_for_it_alone() {
    let recorded = recorded_rename();
    let session = recorded["body"]["conversationId"].as_str().unwrap();
    let title = recorded["body"]["annotations"]["title"].as_str().unwrap();
    let status = recorded["status"].as_u64().unwrap() as u16;
    let hub = Hub::Answers(status, recorded["answer"].to_string());
    let cli = Cli::new([lists(&["another", session])], hub);

    rename(&cli, session, title).await.unwrap();

    cli.left_nothing();
    let started = &cli.hubs()[0];
    assert_eq!(started.program, "stand-in");
    assert_eq!(started.args[..2], ["--hub", "--hub-port"]);
    assert_eq!(started.args.len(), 3);
    let token = &started.env[TOKEN];
    assert_eq!(started.env.len(), 1);
    assert!(token.len() >= 32, "{token}");

    let calls = cli.calls();
    assert_eq!(calls.len(), 1, "{calls:?}");
    let (head, body) = parts(&calls[0]);
    assert_eq!(
        head[0],
        "POST /product.v1.ConversationService/UpdateConversation HTTP/1.1"
    );
    for header in [
        &format!("Host: localhost:{}", started.args[2]),
        "Content-Type: application/json",
        "Connect-Protocol-Version: 1",
        &format!("x-antigravity-csrf-token: {token}"),
    ] {
        assert!(head.contains(&header), "{header} in {head:?}");
    }
    assert_eq!(body, recorded["body"]);
}

/// Each rename has a token of its own, and a title reaches the hub whole
/// whatever it holds.
// verifies: PROTO-ANTIGRAVITY-ACP-R50
#[tokio::test]
async fn each_rename_has_its_own_token_and_keeps_every_character() {
    let title = "Naïve \"quotes\" \\ 名前 🪐";
    let mut tokens = Vec::new();
    for _ in 0..2 {
        let cli = Cli::new([lists(&["s-1"])], Hub::Answers(200, "{}".into()));
        rename(&cli, "s-1", title).await.unwrap();
        let calls = cli.calls();
        assert_eq!(parts(&calls[0]).1["annotations"], json!({ "title": title }));
        tokens.push(cli.hubs()[0].env[TOKEN].clone());
    }
    assert_ne!(tokens[0], tokens[1]);
}

/// A session with its process open is renamed by a hub too, before its first
/// message as well: its own server is asked nothing.
// verifies: PROTO-ANTIGRAVITY-ACP-R50
#[tokio::test]
async fn a_live_session_is_renamed_beside_its_own_server() {
    let handshake = common::result_of(&common::fixture("00-probe"), |m| {
        m["method"] == "initialize"
    });
    let server = FakeTransport::new(Vec::<String>::new())
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([answer(1, handshake)])
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([answer(2, recorded_session())])
        .hold_open();
    // The session's own folder is the one it names; the server starts there.
    let folder = tempfile::tempdir().unwrap();
    let config = SessionConfig {
        cwd: folder.path().to_string_lossy().into_owned(),
        project_trusted: true,
        ..SessionConfig::default()
    };
    let cli = Cli::new([server.clone()], Hub::Answers(200, "{}".into()));
    let adapter = AntigravityAdapter::with_program("stand-in");
    let sink = Arc::new(RecordingSink::default());
    let session = adapter.start(Arc::clone(&cli) as _, config, sink);
    let session = session.await.unwrap();

    session.rename("s-live", "Named").await.unwrap();

    cli.left_nothing();
    assert_eq!(cli.servers.started(), 1);
    assert_eq!(common::sent(&server).len(), 2, "its start alone");
    let calls = cli.calls();
    let named = json!({ "conversationId": "s-live", "annotations": { "title": "Named" } });
    assert_eq!(parts(&calls[0]).1, named);
}

/// It is listed, though it has no record to read.
// verifies: PROTO-ANTIGRAVITY-ACP-R55
#[tokio::test]
async fn a_stopped_session_that_had_no_turn_can_be_renamed_again() {
    let server = lists_at(&["s-1"], "0001-01-01T00:00:00Z");
    let cli = Cli::new([server], Hub::Answers(200, "{}".into()));

    rename(&cli, "s-1", "Named again").await.unwrap();

    assert_eq!(cli.calls().len(), 1);
}

/// Said in the hub's own words where it has some.
// verifies: PROTO-ANTIGRAVITY-ACP-R51
#[tokio::test]
async fn a_rename_the_hub_refuses_fails_with_its_reason() {
    let refused = r#"{"code":"not_found","message":"conversation not found"}"#;
    for (status, body, why) in [
        (404, refused, "conversation not found"),
        (403, "no", "its web service answered with status 403"),
    ] {
        let cli = Cli::new([lists(&["s-1"])], Hub::Answers(status, body.into()));

        let error = rename(&cli, "s-1", "Named").await.unwrap_err();

        let said = error.to_string();
        assert!(
            said.ends_with(&format!("rename the session: {why}")),
            "{said}"
        );
        cli.left_nothing();
    }
}

// verifies: PROTO-ANTIGRAVITY-ACP-R51
#[tokio::test(start_paused = true)]
async fn a_rename_not_done_in_25_seconds_fails_and_its_hub_is_ended() {
    let cli = Cli::new([lists(&["s-1"])], Hub::Silent);
    let began = tokio::time::Instant::now();

    let error = rename(&cli, "s-1", "Named").await.unwrap_err();

    let took = began.elapsed();
    let limit = Duration::from_secs(25);
    assert!(
        took >= limit && took < limit + Duration::from_secs(1),
        "{took:?}"
    );
    assert!(error.to_string().contains("within 25 seconds"), "{error}");
    cli.left_nothing();
}

// verifies: PROTO-ANTIGRAVITY-ACP-R51
#[tokio::test]
async fn a_cli_with_no_hub_says_which_version_has_one() {
    let cli = Cli::new([lists(&["s-1"])], Hub::Exits);

    let error = rename(&cli, "s-1", "Named").await.unwrap_err();

    let said = error.to_string();
    assert!(said.contains("needs Antigravity 1.6.0 or later"), "{said}");
}

/// Core reads `NotFound` as a session with no record. A CLI that is not
/// there is another matter.
// verifies: PROTO-ANTIGRAVITY-ACP-R52
#[tokio::test]
async fn only_a_stopped_session_the_server_does_not_list_has_no_record() {
    let cli = Cli::new([lists(&["another"])], Hub::Silent);

    let error = rename(&cli, "s-1", "Named").await.unwrap_err();

    assert!(
        matches!(&error, AdapterError::Io(e) if e.kind() == io::ErrorKind::NotFound),
        "{error:?}"
    );
    assert!(cli.hubs().is_empty());

    struct NoCli;
    #[async_trait]
    impl Transport for NoCli {
        async fn spawn(&self, _spec: ProcessSpec) -> io::Result<Box<dyn Process>> {
            Err(io::ErrorKind::NotFound.into())
        }
    }
    let renamed = AntigravityAdapter::with_program("no-such-cli")
        .rename_record(Arc::new(NoCli), FOLDER, "s-1", "Named")
        .await;
    let error = renamed.unwrap_err();
    assert!(matches!(&error, AdapterError::NotStarted(_)), "{error:?}");
    assert!(error.to_string().contains("no-such-cli"), "{error}");
}

// verifies: PROTO-ANTIGRAVITY-ACP-R53
#[test]
fn a_title_is_one_line_of_at_most_300_characters() {
    let rules = AntigravityAdapter::with_program("never-run").title_rules();
    let expected = TitleRules {
        max_chars: 300,
        one_line: true,
    };
    assert_eq!(rules, Some(expected));
}
