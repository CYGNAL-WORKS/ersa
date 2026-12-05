//! Helpers shared by this crate's integration tests: the recorded fixtures as
//! raw logs, a sink that stamps lines the way Core's raw log does, and the
//! log the binary's warnings go to.

// Each test binary compiles this module and uses a different part of it.
#![allow(dead_code)]

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use ersa_adapter::recording::Recording;
use ersa_adapter::{
    AdapterSink, Direction, HarnessTools, ProcessExit, Projected, Projector, RawLine,
};
use ersa_adapter_claude::ClaudeProjector;
use serde_json::Value;
use tokio::sync::watch;

pub mod stand_in;

/// One recorded fixture: the CLI's stdout lines and what was written to its stdin.
pub struct Fixture {
    /// `<version>/<file stem>`, such as `2.1.302/01-hello`.
    pub name: String,
    pub stdout: Vec<String>,
    recording: Recording,
}

/// `docs/briefs/protocol/fixtures/claude-code`; the crate sits two levels
/// below the workspace root.
pub fn fixtures_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .expect("the crate sits two levels below the workspace root")
        .join("docs/briefs/protocol/fixtures/claude-code")
}

/// Every fixture of every recorded version, in name order.
pub fn fixtures() -> Vec<Fixture> {
    let mut found = Vec::new();
    for version in fs::read_dir(fixtures_root()).expect("fixtures directory exists") {
        let version = version.unwrap().path();
        if !version.is_dir() {
            continue;
        }
        let version_name = version.file_name().unwrap().to_string_lossy().into_owned();
        for file in fs::read_dir(&version).unwrap() {
            let file = file.unwrap().path();
            let Some(stem) = file
                .file_name()
                .unwrap()
                .to_str()
                .and_then(|n| n.strip_suffix(".jsonl"))
            else {
                continue;
            };
            let name = format!("{version_name}/{stem}");
            let recording = Recording::load(&file).unwrap_or_else(|e| panic!("{name}: {e}"));
            found.push(Fixture {
                name,
                stdout: recording.stdout(),
                recording,
            });
        }
    }
    found.sort_by(|a, b| a.name.cmp(&b.name));
    assert!(!found.is_empty(), "no fixtures found");
    found
}

/// A sign-in recording: `<version>/sign-in/<name>`, which [`fixtures`]
/// does not read, a sign-in being no session (PROTO-CLAUDE-CODE-STREAM,
/// Conformance).
pub fn sign_in_recording(version: &str, name: &str) -> Recording {
    let file = fixtures_root()
        .join(version)
        .join("sign-in")
        .join(format!("{name}.jsonl"));
    Recording::load(&file).unwrap_or_else(|e| panic!("{version}/sign-in/{name}: {e}"))
}

pub fn fixture(name: &str) -> Fixture {
    fixtures()
        .into_iter()
        .find(|f| f.name.ends_with(name))
        .unwrap_or_else(|| panic!("no fixture {name}"))
}

/// The recorded answer to the model probe's `get_settings`
/// (`2.1.330/00-probe-get-settings`), its `response` object changed by
/// `change` and its `request_id` set to the one the probe sends: its second
/// request, after `initialize`.
pub fn settings_answer(change: impl FnOnce(&mut Value)) -> String {
    let mut answer = fixture("2.1.330/00-probe-get-settings")
        .stdout
        .iter()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .find(|m| m["response"]["response"]["applied"].is_object())
        .expect("the recording answers get_settings");
    answer["response"]["request_id"] = "ersa-get_settings-2".into();
    change(&mut answer["response"]);
    answer.to_string()
}

impl Fixture {
    /// The lines written to stdin, in order.
    pub fn sent(&self) -> Vec<String> {
        self.recording.sent()
    }

    /// The session's raw log as Core would have recorded it (see
    /// [`Recording::lines`] for the order).
    pub fn raw_log(&self) -> Vec<RawLine> {
        self.recording.raw_log()
    }
}

/// Runs a fresh projector over `lines`, as Core does on each projection pass,
/// pairing each event with the index of the line that completed it (the
/// envelope's `raw_to`).
pub fn project(lines: &[RawLine]) -> Vec<(u64, Projected)> {
    let mut projector = ClaudeProjector::new();
    lines
        .iter()
        .flat_map(|line| {
            projector
                .project(line)
                .into_iter()
                .map(|projected| (line.index, projected))
        })
        .collect()
}

/// Just the events of a projection.
pub fn events(lines: &[RawLine]) -> Vec<ersa_protocol::events::Event> {
    project(lines).into_iter().map(|(_, p)| p.event).collect()
}

/// A raw log from `(direction, line)` pairs, for hand-written cases.
pub fn log(entries: &[(Direction, &str)]) -> Vec<RawLine> {
    entries
        .iter()
        .enumerate()
        .map(|(index, (dir, line))| RawLine {
            index: index as u64,
            ts: "2026-10-31T12:00:00Z".into(),
            dir: *dir,
            line: line.to_string(),
        })
        .collect()
}

/// Core's side for tests: stamps each recorded line with the next index, and
/// lets a test wait until some line has arrived.
pub struct RecordingSink {
    lines: Mutex<Vec<RawLine>>,
    exits: Mutex<Vec<io::Result<ProcessExit>>>,
    stderr: Mutex<Vec<String>>,
    /// Bumped on every record and exit, so waiters wake to re-check.
    changed: watch::Sender<u64>,
    /// The harness tools server it offers the adapter, as Core's sink
    /// offers every session one; none unless a test gives one.
    harness: Option<Arc<dyn HarnessTools>>,
}

impl RecordingSink {
    pub fn new() -> Self {
        RecordingSink {
            lines: Mutex::default(),
            exits: Mutex::default(),
            stderr: Mutex::default(),
            changed: watch::channel(0).0,
            harness: None,
        }
    }

    /// A sink that offers the adapter `server` as the session's harness
    /// tools server.
    pub fn serving(server: Arc<dyn HarnessTools>) -> Self {
        RecordingSink {
            harness: Some(server),
            ..RecordingSink::new()
        }
    }

    pub fn lines(&self) -> Vec<RawLine> {
        self.lines.lock().unwrap().clone()
    }

    pub fn exit_codes(&self) -> Vec<Option<i32>> {
        self.exits
            .lock()
            .unwrap()
            .iter()
            .map(|e| e.as_ref().expect("exit").code)
            .collect()
    }

    pub fn stderr(&self) -> Vec<String> {
        self.stderr.lock().unwrap().clone()
    }

    /// Waits until a recorded line matches `wanted` and returns it, failing
    /// the test after `timeout`.
    pub async fn wait_for_line(
        &self,
        timeout: Duration,
        wanted: impl Fn(&RawLine) -> bool,
    ) -> RawLine {
        let mut changed = self.changed.subscribe();
        let found = tokio::time::timeout(timeout, async {
            loop {
                if let Some(line) = self.lines().into_iter().find(|l| wanted(l)) {
                    return line;
                }
                changed.changed().await.expect("sink alive");
            }
        })
        .await;
        found.unwrap_or_else(|_| {
            panic!(
                "no matching line within {timeout:?}; log: {:#?}",
                self.lines()
            )
        })
    }

    /// Waits until the process exit has been reported.
    pub async fn wait_for_exit(&self, timeout: Duration) {
        let mut changed = self.changed.subscribe();
        let exited = tokio::time::timeout(timeout, async {
            while self.exits.lock().unwrap().is_empty() {
                changed.changed().await.expect("sink alive");
            }
        })
        .await;
        exited.unwrap_or_else(|_| panic!("no exit within {timeout:?}"));
    }
}

impl AdapterSink for RecordingSink {
    fn record(&self, dir: Direction, line: String) {
        let mut lines = self.lines.lock().unwrap();
        let index = lines.len() as u64;
        lines.push(RawLine {
            index,
            // A fixed time keeps projections deterministic; Core uses the clock.
            ts: "2026-10-31T12:00:00Z".into(),
            dir,
            line,
        });
        drop(lines);
        self.changed.send_modify(|n| *n += 1);
    }

    fn stderr_line(&self, line: String) {
        self.stderr.lock().unwrap().push(line);
    }

    fn process_exited(&self, exit: io::Result<ProcessExit>) {
        self.exits.lock().unwrap().push(exit);
        self.changed.send_modify(|n| *n += 1);
    }

    fn harness_tools(&self) -> Option<Arc<dyn HarnessTools>> {
        self.harness.clone()
    }
}

/// Whether a raw line is a JSON object of the given `type` (and, for control
/// requests, `request.subtype`).
pub fn is_kind(line: &RawLine, kind: &str) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(&line.line) else {
        return false;
    };
    match kind.split_once('/') {
        Some(("control_request", subtype)) => {
            value["type"] == "control_request" && value["request"]["subtype"] == subtype
        }
        Some((ty, subtype)) => value["type"] == ty && value["subtype"] == subtype,
        None => value["type"] == kind,
    }
}

/// What the test binary's subscriber wrote, every test's together: each
/// test picks its own lines by something only it logs, such as a path.
#[derive(Clone, Default)]
pub struct Log(Arc<Mutex<Vec<u8>>>);

impl Log {
    /// The log, its subscriber installed as the binary's global default on
    /// first use. Global, not per thread: `tracing` caches whether an event
    /// is wanted across threads, so a per-thread subscriber misses the event
    /// when another test's thread, with no subscriber, reached it first.
    pub fn installed() -> Log {
        static LOG: OnceLock<Log> = OnceLock::new();
        LOG.get_or_init(|| {
            let log = Log::default();
            let subscriber = tracing_subscriber::fmt()
                .with_writer(log.clone())
                .with_ansi(false)
                .finish();
            tracing::subscriber::set_global_default(subscriber).unwrap();
            log
        })
        .clone()
    }

    /// The lines written that hold `text`.
    pub fn lines_with(&self, text: &str) -> Vec<String> {
        String::from_utf8_lossy(&self.0.lock().unwrap())
            .lines()
            .filter(|line| line.contains(text))
            .map(str::to_string)
            .collect()
    }

    /// Whether anything written holds `text`.
    pub fn contains(&self, text: &str) -> bool {
        String::from_utf8_lossy(&self.0.lock().unwrap()).contains(text)
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Log {
    type Writer = Log;
    fn make_writer(&'a self) -> Log {
        self.clone()
    }
}

impl io::Write for Log {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
