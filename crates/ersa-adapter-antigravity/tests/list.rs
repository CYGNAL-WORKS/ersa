//! What the adapter reads of sessions no process of Ersa's has open, against
//! stand-ins that answer `session/list` as the recordings do.

mod common;

use std::collections::VecDeque;
use std::io;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{answer, fixture, recorded_session, refusal, result_of, sent};
use ersa_adapter::fake::FakeTransport;
use ersa_adapter::{
    Adapter, AdapterError, LineReader, LineWriter, ListedRecord, Process, ProcessExit, ProcessSpec,
    Transport, async_trait,
};
use ersa_adapter_antigravity::AntigravityAdapter;
use serde_json::{Value, json};

/// Fixture 03's folder, as a project's path spells it on this host.
const FOLDER: &str = if cfg!(windows) {
    r"C:\Users\user\AppData\Local\Temp\ersa-rec-rrGqtp"
} else {
    "/C:/Users/user/AppData/Local/Temp/ersa-rec-rrGqtp"
};

/// Fixture 03's session and its fork.
const SESSION: &str = "73ebfc9f-8041-4abd-a110-79dda0d4b56b";
const FORK: &str = "f4d6e51c-e7ea-4188-b051-34c57e308af6";

/// A CLI whose servers are each played by a script of their own, in turn. It
/// notes how many files each one's folder held as it started, and which
/// folders' servers have ended.
struct Servers {
    next: Mutex<VecDeque<FakeTransport>>,
    files_in_folder: Mutex<Vec<usize>>,
    ended: Arc<Mutex<Vec<String>>>,
}

impl Servers {
    fn new(servers: impl IntoIterator<Item = FakeTransport>) -> Arc<Servers> {
        Arc::new(Servers {
            next: Mutex::new(servers.into_iter().collect()),
            files_in_folder: Mutex::default(),
            ended: Arc::default(),
        })
    }

    /// How many were started.
    fn started(&self) -> usize {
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

/// A host without the CLI.
struct NoCli;

#[async_trait]
impl Transport for NoCli {
    async fn spawn(&self, _spec: ProcessSpec) -> io::Result<Box<dyn Process>> {
        Err(io::ErrorKind::NotFound.into())
    }
}

/// A server that has answered `initialize` as recorded and stays until its
/// stdin closes.
fn initialized() -> FakeTransport {
    let result = result_of(&fixture("00-probe"), |m| m["method"] == "initialize");
    FakeTransport::new(Vec::<String>::new())
        .hold_open()
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([answer(1, result)])
}

/// A server that answers `session/list` with `line`, as long after it as the
/// first list of fixture 03 took.
fn answering(line: String) -> FakeTransport {
    initialized()
        .wait_for_stdin(|_| Ok(()))
        .then_pause(Duration::from_millis(1352))
        .then_stdout([line])
}

fn listing(sessions: Value) -> FakeTransport {
    answering(answer(2, json!({ "sessions": sessions })))
}

/// The last list of fixture 03, which holds the session and its fork.
fn recorded_list() -> Vec<Value> {
    let mut recording = fixture("03-history-and-list");
    recording.reverse();
    let list = result_of(&recording, |m| m["method"] == "session/list");
    list["sessions"].as_array().unwrap().clone()
}

/// An entry as the server gives one.
fn entry(id: &str, cwd: &str) -> Value {
    json!({ "sessionId": id, "cwd": cwd, "title": id, "updatedAt": "2026-12-22T01:45:41Z" })
}

fn adapter() -> AntigravityAdapter {
    AntigravityAdapter::with_program("stand-in")
}

/// The ids of the sessions listed for `folder` when the server's list is
/// `sessions`.
async fn ids_in(folder: &str, sessions: &[Value]) -> Vec<String> {
    let servers = Servers::new([listing(json!(sessions))]);
    let listed = adapter().list_records(servers, folder).await.unwrap();
    listed.into_iter().map(|l| l.backend_session_id).collect()
}

// verifies: PROTO-ANTIGRAVITY-ACP-R13
// verifies: PROTO-ANTIGRAVITY-ACP-R26
#[tokio::test(start_paused = true)]
async fn a_folders_sessions_are_picked_from_the_whole_list() {
    let mut sessions = recorded_list();
    assert_eq!(sessions.len(), 2);
    sessions.insert(1, entry("elsewhere", "/C:/Users/user/farm"));
    sessions.push(entry(
        "beneath",
        "/C:/Users/user/AppData/Local/Temp/ersa-rec-rrGqtp/crates",
    ));
    sessions.push(json!({ "sessionId": "nowhere", "title": "No folder" }));
    let server = listing(json!(sessions));
    let servers = Servers::new([server.clone()]);

    let listed = adapter()
        .list_records(Arc::clone(&servers) as Arc<dyn Transport>, FOLDER)
        .await
        .unwrap();

    let expected = [FORK, SESSION].map(|id| ListedRecord {
        backend_session_id: id.into(),
        // The host's own form, where the entries begin with `/C:/`.
        cwd: FOLDER.into(),
        earlier_records: vec![],
    });
    assert_eq!(listed, expected);
    let requests: Vec<_> = sent(&server)
        .into_iter()
        .map(|mut m| (m["method"].take(), m["params"].take()))
        .collect();
    assert_eq!(requests.len(), 2, "{requests:?}");
    assert_eq!(requests[0].0, "initialize");
    assert_eq!(requests[1], (json!("session/list"), json!({})));
}

/// Fixture 00's list, after a session closed before its first message.
// verifies: PROTO-ANTIGRAVITY-ACP-R26
#[tokio::test(start_paused = true)]
async fn an_empty_list_holds_no_session_of_any_folder() {
    let list = result_of(&fixture("00-probe"), |m| m["method"] == "session/list");
    let servers = Servers::new([answering(answer(2, list))]);

    let listed = adapter().list_records(servers, FOLDER).await.unwrap();

    assert_eq!(listed, []);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R13
// verifies: PROTO-ANTIGRAVITY-ACP-R26
#[cfg(windows)]
#[tokio::test(start_paused = true)]
async fn on_windows_every_spelling_of_a_folder_is_that_folder() {
    for spelled in ["/C:/Work/Repo", r"C:\Work\Repo", "c:/work/repo"] {
        for asked in [r"C:\Work\Repo", "C:/Work/Repo", r"c:\WORK\repo\"] {
            let ids = ids_in(asked, &[entry("one", spelled)]).await;
            assert_eq!(ids, ["one"], "{spelled} asked as {asked}");
        }
    }
    let servers = Servers::new([listing(json!([entry("one", "/c:/work/Repo")]))]);
    let listed = adapter()
        .list_records(servers, r"C:\Work\Repo")
        .await
        .unwrap();
    assert_eq!(listed[0].cwd, r"c:\work\Repo");
}

// verifies: PROTO-ANTIGRAVITY-ACP-R26
#[cfg(unix)]
#[tokio::test(start_paused = true)]
async fn on_unix_a_folder_in_another_case_is_another_folder() {
    let sessions = [entry("one", "/work/repo"), entry("two", "/work/Repo")];
    assert_eq!(ids_in("/work/repo/", &sessions).await, ["one"]);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R28
#[tokio::test(start_paused = true)]
async fn title_last_activity_and_version_are_the_entrys() {
    let mut sessions = recorded_list();
    let mut untitled = entry("untitled", "/C:/Users/user/farm");
    untitled["title"] = Value::Null;
    sessions.push(untitled);
    let servers = Servers::new((0..3).map(|_| listing(json!(sessions))));
    let adapter = adapter();
    let summarize = |id: &'static str| {
        let (adapter, servers) = (adapter.clone(), Arc::clone(&servers));
        async move { adapter.summarize_record(servers, FOLDER, id).await }
    };

    let summary = summarize(SESSION).await.unwrap().unwrap();
    assert_eq!(
        summary.title.as_deref(),
        Some("Execute Echo History Command")
    );
    assert_eq!(
        summary.last_activity_at.as_deref(),
        Some("2026-12-22T01:46:06Z")
    );
    // The list has no creation time, model, level or mode.
    assert_eq!(summary.created_at, None);
    assert_eq!(summary.settings, Default::default());

    let summary = summarize("untitled").await.unwrap().unwrap();
    assert_eq!(summary.title, None);

    let version = adapter.record_version(servers, FOLDER, FORK).await.unwrap();
    assert_eq!(version.as_deref(), Some("2026-12-22T01:46:14Z"));
}

/// No version would mean no record, and the session replaced by a new one.
// verifies: PROTO-ANTIGRAVITY-ACP-R28
#[tokio::test(start_paused = true)]
async fn a_listed_session_with_no_last_activity_has_an_empty_version() {
    let undated = json!([{ "sessionId": "undated", "cwd": "/C:/work" }]);
    let servers = Servers::new([listing(undated)]);

    let version = adapter().record_version(servers, FOLDER, "undated").await;

    assert_eq!(version.unwrap().as_deref(), Some(""));
}

/// Its history is empty too (`history.rs`).
// verifies: PROTO-ANTIGRAVITY-ACP-R30
#[tokio::test(start_paused = true)]
async fn a_session_the_list_does_not_hold_has_no_summary_and_no_version() {
    let servers = Servers::new((0..2).map(|_| listing(json!(recorded_list()))));
    let transport = || Arc::clone(&servers) as Arc<dyn Transport>;
    let adapter = adapter();

    let summary = adapter.summarize_record(transport(), FOLDER, "gone").await;
    assert_eq!(summary.unwrap(), None);
    let version = adapter.record_version(transport(), FOLDER, "gone").await;
    assert_eq!(version.unwrap(), None);
}

/// Taken for the whole list, the first page would say that the session has no
/// record, and resuming it would start another in its place.
// verifies: PROTO-ANTIGRAVITY-ACP-R26
#[tokio::test(start_paused = true)]
async fn a_list_in_pages_is_read_to_its_last() {
    let page = |id, sessions: &[Value], next: Option<&str>| {
        let mut page = json!({ "sessions": sessions });
        if let Some(next) = next {
            page["nextCursor"] = json!(next);
        }
        answer(id, page)
    };
    let sessions = recorded_list();
    let server = answering(page(2, &sessions[..1], Some("page two")))
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([page(3, &[], Some("page three"))])
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([page(4, &sessions[1..], None)]);
    let servers = Servers::new([server.clone()]);

    let listed = adapter().list_records(servers, FOLDER).await.unwrap();

    assert_eq!(listed.len(), 2, "{listed:?}");
    let asked: Vec<Value> = sent(&server)[1..]
        .iter()
        .map(|m| m["params"].clone())
        .collect();
    assert_eq!(
        asked,
        [
            json!({}),
            json!({ "cursor": "page two" }),
            json!({ "cursor": "page three" }),
        ]
    );
}

/// Six asks at once and one more while the server is still working share one
/// process; an ask made as soon as they have their answer, that process still
/// closing, gets one of its own, and what the list holds by then.
// verifies: PROTO-ANTIGRAVITY-ACP-R27
#[tokio::test(start_paused = true)]
async fn one_answer_serves_every_ask_made_while_it_is_on_its_way_and_none_after() {
    let mut later = recorded_list();
    later[1]["title"] = json!("Renamed since");
    let slow_to_close = listing(json!(recorded_list())).stdout_outlives_process();
    let servers = Servers::new([slow_to_close, listing(json!(later))]);
    let transport = || Arc::clone(&servers) as Arc<dyn Transport>;
    let adapter = adapter();
    let title = async || {
        let summary = adapter.summarize_record(transport(), FOLDER, SESSION).await;
        summary.unwrap().unwrap().title.unwrap()
    };
    let list = async |folder| adapter.list_records(transport(), folder).await.unwrap();

    let (here, elsewhere, again, first, second, third, late) = tokio::join!(
        list(FOLDER),
        list("/another/folder"),
        list(FOLDER),
        title(),
        title(),
        title(),
        async {
            tokio::time::sleep(Duration::from_millis(1000)).await;
            title().await
        },
    );

    assert_eq!((here.len(), elsewhere.len(), again.len()), (2, 0, 2));
    for title in [first, second, third, late] {
        assert_eq!(title, "Execute Echo History Command");
    }
    assert_eq!(servers.started(), 1);

    assert_eq!(title().await, "Renamed since");
    assert_eq!(servers.started(), 2);
}

/// The limit is on the whole listing, from its process's start, and its
/// process does not outlive it. The next ask starts again.
#[tokio::test(start_paused = true)]
async fn a_listing_not_finished_in_30_seconds_is_ended_with_its_process() {
    let silent = initialized();
    let servers = Servers::new([silent.clone(), listing(json!(recorded_list()))]);
    let transport = || Arc::clone(&servers) as Arc<dyn Transport>;
    let adapter = adapter();
    let began = tokio::time::Instant::now();

    let (listed, summary) = tokio::join!(
        adapter.list_records(transport(), FOLDER),
        adapter.summarize_record(transport(), FOLDER, SESSION),
    );

    assert_eq!(began.elapsed(), Duration::from_secs(30));
    for error in [listed.unwrap_err(), summary.unwrap_err()] {
        assert_eq!(
            error.to_string(),
            "protocol error: agy did not answer session/list in time"
        );
    }
    ends(&servers, &silent).await;
    let listed = adapter.list_records(transport(), FOLDER).await.unwrap();
    assert_eq!(listed.len(), 2);
}

/// The CLI runs the hooks of the folder it works in, so it is given an empty
/// one, which goes once the process has ended.
#[tokio::test(start_paused = true)]
async fn a_listing_runs_in_an_empty_folder_that_is_removed_after() {
    let server = listing(json!([]));
    let servers = Servers::new([server.clone()]);

    let listed = adapter()
        .list_records(Arc::clone(&servers) as Arc<dyn Transport>, FOLDER)
        .await;

    assert_eq!(listed.unwrap(), []);
    assert_eq!(*servers.files_in_folder.lock().unwrap(), [0]);
    ends(&servers, &server).await;
}

/// Waits until the process of `server` has ended and its folder is removed.
async fn ends(servers: &Servers, server: &FakeTransport) {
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

/// A list that can't be read is never taken for an empty one.
#[tokio::test(start_paused = true)]
async fn a_listing_that_goes_wrong_is_an_error_that_says_so() {
    let ended = FakeTransport::new(Vec::<String>::new()).wait_for_stdin(|_| Ok(()));
    for (server, says) in [
        (
            answering(refusal(2, -32000, "Authentication required")),
            "agy refused session/list: Authentication required (-32000)",
        ),
        (
            answering(answer(2, recorded_session())),
            "agy answered session/list without a list of sessions",
        ),
        (ended, "agy ended before answering initialize"),
    ] {
        let servers = Servers::new([server]);
        let error = adapter().list_records(servers, FOLDER).await.unwrap_err();
        assert!(error.to_string().contains(says), "{error}");
    }
}

/// Every asker of one failed listing gets the kind Core reads as a missing
/// backend.
#[tokio::test]
async fn a_missing_cli_keeps_the_kind_core_reads_as_missing() {
    let adapter = adapter();
    let (listed, summary) = tokio::join!(
        adapter.list_records(Arc::new(NoCli), FOLDER),
        adapter.summarize_record(Arc::new(NoCli), FOLDER, SESSION),
    );

    for error in [listed.unwrap_err(), summary.unwrap_err()] {
        assert!(matches!(&error, AdapterError::Io(e) if e.kind() == io::ErrorKind::NotFound));
        assert!(error.to_string().contains("`stand-in`"), "{error}");
    }
}
