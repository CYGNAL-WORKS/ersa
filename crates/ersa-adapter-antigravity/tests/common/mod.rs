//! What the test targets share: the recordings, a sink that remembers, and a
//! stand-in CLI that plays one script for `login --status` and another for
//! `acp`.

// Each test target compiles its own copy and uses part of it.
#![allow(dead_code)]

use std::collections::VecDeque;
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ersa_adapter::fake::FakeTransport;
use ersa_adapter::{
    AdapterSink, Direction, HarnessTools, LineReader, LineWriter, Process, ProcessExit,
    ProcessSpec, ToolCommand, Transport, async_trait,
};
use serde_json::{Value, json};
use tokio::sync::watch;

/// One message of a recording.
pub struct Recorded {
    /// Which of the recording's server processes, counted from 1.
    pub process: u64,
    /// When it was recorded, in milliseconds from the recording's start.
    pub at: u64,
    pub from_server: bool,
    pub message: Value,
}

/// The messages of `name`, one of the recordings of CLI 1.5.31.
pub fn fixture(name: &str) -> Vec<Recorded> {
    fixture_of("1.5.31", name)
}

/// The messages of `name`, one of the recordings of CLI `version`.
pub fn fixture_of(version: &str, name: &str) -> Vec<Recorded> {
    let file = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../docs/briefs/protocol/fixtures/antigravity")
        .join(version)
        .join(format!("{name}.jsonl"));
    std::fs::read_to_string(&file)
        .unwrap_or_else(|e| panic!("{}: {e}", file.display()))
        .lines()
        .map(|line| {
            let mut line: Value = serde_json::from_str(line).unwrap();
            Recorded {
                process: line["process"].as_u64().unwrap(),
                at: line["t"].as_u64().unwrap(),
                from_server: line["from"] == "server",
                message: line["message"].take(),
            }
        })
        .collect()
}

/// The result the server gave, in `recording`, to the first request that
/// `asked` picks.
pub fn result_of(recording: &[Recorded], asked: impl Fn(&Value) -> bool) -> Value {
    let request = recording
        .iter()
        .find(|m| !m.from_server && asked(&m.message))
        .expect("the request is in the recording");
    let id = &request.message["id"];
    recording
        .iter()
        .find(|m| m.from_server && m.message["id"] == *id && m.message.get("method").is_none())
        .expect("the server answered it")
        .message["result"]
        .clone()
}

/// The recorded answer to `session/new`: the models, levels and modes.
pub fn recorded_session() -> Value {
    result_of(&fixture("00-probe"), |m| m["method"] == "session/new")
}

/// An answer to the adapter's request `id`.
pub fn answer(id: u64, result: Value) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string()
}

/// A refusal of the adapter's request `id`.
pub fn refusal(id: u64, code: i64, message: &str) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }).to_string()
}

/// Each line a stand-in was sent, parsed.
pub fn sent(transport: &FakeTransport) -> Vec<Value> {
    let lines = transport.stdin_lines();
    lines
        .iter()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

/// Remembers the lines and the exits it is given.
#[derive(Default)]
pub struct RecordingSink {
    pub lines: Mutex<Vec<(Direction, String)>>,
    pub exits: Mutex<Vec<Option<i32>>>,
    /// What it offers as Ersa's own tools.
    pub tools: Option<Arc<dyn HarnessTools>>,
}

/// Ersa's own tools, reached by the program the test names.
pub struct ToolsBy(pub ToolCommand);

#[async_trait]
impl HarnessTools for ToolsBy {
    async fn message(&self, _message: Value) -> Option<Value> {
        None
    }

    async fn command(&self) -> Option<ToolCommand> {
        Some(self.0.clone())
    }
}

impl RecordingSink {
    /// The lines the server wrote, in order.
    pub fn server_lines(&self) -> Vec<String> {
        let lines = self.lines.lock().unwrap();
        lines
            .iter()
            .filter(|(dir, _)| *dir == Direction::Backend)
            .map(|(_, line)| line.clone())
            .collect()
    }
}

impl AdapterSink for RecordingSink {
    fn record(&self, dir: Direction, line: String) {
        self.lines.lock().unwrap().push((dir, line));
    }

    fn stderr_line(&self, _line: String) {}

    fn harness_tools(&self) -> Option<Arc<dyn HarnessTools>> {
        self.tools.clone()
    }

    fn process_exited(&self, exit: io::Result<ProcessExit>) {
        self.exits.lock().unwrap().push(exit.unwrap().code);
    }
}

/// A stand-in for the CLI: `login --status` plays one transport and `acp`
/// another, and it looks at the folder each server is started in.
#[derive(Clone)]
pub struct StandInCli {
    pub login: Arc<dyn Transport>,
    pub acp: FakeTransport,
    /// For each server started, how many files its folder held then.
    pub files_in_folder: Arc<Mutex<Vec<usize>>>,
}

impl StandInCli {
    /// Signed in, with `acp` as its server.
    pub fn new(acp: FakeTransport) -> StandInCli {
        StandInCli::with_login(login_status(0), acp)
    }

    pub fn with_login(login: impl Transport + 'static, acp: FakeTransport) -> StandInCli {
        StandInCli {
            login: Arc::new(login),
            acp,
            files_in_folder: Arc::default(),
        }
    }
}

/// A `login --status` that exits with `code`.
pub fn login_status(code: i32) -> FakeTransport {
    FakeTransport::new(["Signed in as someone"]).with_exit_code(code)
}

#[async_trait]
impl Transport for StandInCli {
    async fn spawn(&self, spec: ProcessSpec) -> io::Result<Box<dyn Process>> {
        let args: Vec<&str> = spec.args.iter().map(String::as_str).collect();
        match args[..] {
            ["login", "--status"] => self.login.spawn(spec).await,
            ["acp"] => {
                let folder = spec.cwd.as_deref().expect("the server is given a folder");
                let files = std::fs::read_dir(folder)?.count();
                self.files_in_folder.lock().unwrap().push(files);
                self.acp.spawn(spec).await
            }
            _ => panic!("the stand-in CLI was started with {args:?}"),
        }
    }
}

/// A CLI whose servers are each played by a script of their own, in turn. It
/// notes how many files each one's folder held as it started, and which
/// folders' servers have ended.
pub struct Servers {
    next: Mutex<VecDeque<FakeTransport>>,
    pub files_in_folder: Mutex<Vec<usize>>,
    pub ended: Arc<Mutex<Vec<String>>>,
}

impl Servers {
    pub fn new(servers: impl IntoIterator<Item = FakeTransport>) -> Arc<Servers> {
        Arc::new(Servers {
            next: Mutex::new(servers.into_iter().collect()),
            files_in_folder: Mutex::default(),
            ended: Arc::default(),
        })
    }

    /// How many were started.
    pub fn started(&self) -> usize {
        self.files_in_folder.lock().unwrap().len()
    }
}

#[async_trait]
impl Transport for Servers {
    async fn spawn(&self, spec: ProcessSpec) -> io::Result<Box<dyn Process>> {
        assert_eq!(spec.args, ["acp"]);
        let folder = spec.cwd.clone().expect("the server is given a folder");
        let files = std::fs::read_dir(&folder)?.count();
        self.files_in_folder.lock().unwrap().push(files);
        let server = self.next.lock().unwrap().pop_front();
        let server = server.expect("a script for this server");
        Ok(Box::new(Watched {
            process: server.spawn(spec).await?,
            folder,
            ended: Arc::clone(&self.ended),
        }))
    }
}

/// A server's process, which notes its folder in `ended` as it ends.
struct Watched {
    process: Box<dyn Process>,
    folder: String,
    ended: Arc<Mutex<Vec<String>>>,
}

#[async_trait]
impl Process for Watched {
    fn take_stdin(&mut self) -> Option<Box<dyn LineWriter>> {
        self.process.take_stdin()
    }

    fn take_stdout(&mut self) -> Option<Box<dyn LineReader>> {
        self.process.take_stdout()
    }

    fn take_stderr(&mut self) -> Option<Box<dyn LineReader>> {
        self.process.take_stderr()
    }

    async fn wait(&mut self) -> io::Result<ProcessExit> {
        let exit = self.process.wait().await;
        self.ended.lock().unwrap().push(self.folder.clone());
        exit
    }

    async fn kill(&mut self) -> io::Result<()> {
        self.process.kill().await
    }
}

/// Waits until the process of `server` has ended and its folder is removed.
pub async fn ends(servers: &Servers, server: &FakeTransport) {
    let folder = server.spawned()[0].cwd.clone().unwrap();
    let gone = async {
        while std::path::Path::new(&folder).exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    let waited = tokio::time::timeout(Duration::from_secs(60), gone).await;
    assert!(waited.is_ok(), "{folder} is left");
    assert_eq!(*servers.ended.lock().unwrap(), [folder]);
}

/// A server that answers the handshake, then the list with `sessions`, all of the
/// folder `C:\work`.
pub fn lists(sessions: &[&str]) -> FakeTransport {
    lists_at(sessions, "2026-12-22T01:45:41Z")
}

/// [`lists`], with the time of each one's last turn.
pub fn lists_at(sessions: &[&str], updated_at: &str) -> FakeTransport {
    let handshake = result_of(&fixture("00-probe"), |m| m["method"] == "initialize");
    let entries: Vec<Value> = sessions
        .iter()
        .map(|id| json!({ "sessionId": id, "cwd": "/C:/work", "updatedAt": updated_at }))
        .collect();
    FakeTransport::new(Vec::<String>::new())
        .hold_open()
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([answer(1, handshake)])
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([answer(2, json!({ "sessions": entries }))])
}

/// A process that says nothing and ends only when it is killed, whatever
/// becomes of its stdin. `FakeTransport`'s ends when its stdin closes.
#[derive(Clone, Default)]
pub struct Stuck {
    pub kills: Arc<AtomicUsize>,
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
