//! What the test targets share: the recordings, a sink that remembers, and a
//! stand-in CLI that plays one script for `login --status` and another for
//! `acp`.

// Each test target compiles its own copy and uses part of it.
#![allow(dead_code)]

use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex};

use ersa_adapter::fake::FakeTransport;
use ersa_adapter::{
    AdapterSink, Direction, Process, ProcessExit, ProcessSpec, Transport, async_trait,
};
use serde_json::{Value, json};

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
    let file = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../docs/briefs/protocol/fixtures/antigravity/1.5.31")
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
