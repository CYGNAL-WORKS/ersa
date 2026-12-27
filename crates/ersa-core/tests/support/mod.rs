//! A Core started in-process on a private endpoint and data directory, and a
//! client that talks to it over the real socket.
//!
//! Every response the client reads is validated against the Core API schema
//! before a test sees it (PROTO-CORE-API-R06), so each test checks the schema
//! for every method it calls.

// Each test file compiles this module separately and uses a different part of it.
#![allow(dead_code)]

pub mod backend_only;
pub mod clean_up;
pub mod deleting;
pub mod fake;
pub mod log;
pub mod procs;
pub mod put_away;
pub mod schedule;
pub mod sealed;
pub mod suite;
pub mod sweep;

use std::collections::VecDeque;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use ersa_adapter::{Process, ProcessSpec, Transport};
use ersa_core::platform::{self, BoxStream};
use ersa_core::replay::Replay;
use ersa_core::transport::LocalTreeTransport;
use ersa_core::{Adapter, CommandTransport, CoreConfig, Gate, Server};
use ersa_protocol::schema::{validate_notification, validate_response};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines, ReadHalf, WriteHalf};
use tokio::task::JoinHandle;

/// How long a test waits for any one line before failing instead of hanging.
const READ_TIMEOUT: Duration = Duration::from_secs(60);

/// A program name that exists nowhere, so backend detection is fast and the
/// same on every machine.
pub const NO_SUCH_BACKEND: &str = "ersa-test-no-such-backend";

pub struct TestCore {
    pub dir: tempfile::TempDir,
    pub endpoint: String,
    pub task: JoinHandle<io::Result<()>>,
    /// The Core the server runs, for what no request asks for yet; weak, so
    /// a test never keeps a stopped Core alive.
    pub core: std::sync::Weak<ersa_core::Core>,
}

/// A unique endpoint per test, labelled with the process id and a counter,
/// so parallel tests and a real Core never collide.
pub fn unique_endpoint() -> String {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    platform::labelled_endpoint(&format!(
        "test-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ))
    .expect("endpoint")
}

/// No stored search path: a test looks for a backend's command along the
/// path it was started with only, whatever the machine's own Path holds.
pub struct NothingStored;

impl ersa_core::search_path::StoredEnvironment for NothingStored {
    fn paths(&self) -> io::Result<Vec<String>> {
        Ok(Vec::new())
    }
    fn variable(&self, _name: &str) -> Option<String> {
        None
    }
}

pub fn test_config(data_dir: &Path, endpoint: &str) -> CoreConfig {
    let mut config = CoreConfig::new(data_dir.to_path_buf()).expect("config");
    config.endpoint = endpoint.to_string();
    config.backend_program_override = Some(NO_SUCH_BACKEND.to_string());
    config.stored_environment = ersa_core::StoredEnvironmentSource(Arc::new(NothingStored));
    // A sweep would put away the workspaces of sessions a test archives for
    // other reasons, beside whatever it does next. A test of the sweep sets
    // its own (tests/sweep.rs).
    config.sweeps = ersa_core::Sweeps::Never;
    // Core's 10 seconds for finding what a new workspace starts from count
    // starting each git, which on a loaded CI runner can take seconds (#877).
    // The limit's own tests use Core's value.
    config.git_query_limit = std::time::Duration::from_secs(60);
    config
}

/// Configures a test Core to detect backends by running their own version
/// commands, so a fake backend is found available and asked for its models.
pub fn detecting(config: &mut CoreConfig) {
    config.backend_program_override = None;
}

/// A new temporary directory, under the canonical form of the system's
/// temporary directory.
///
/// Core canonicalises the paths it stores, so tests compare against
/// canonical paths too. The system's own may not be: on Windows `TEMP` can
/// be an 8.3 short path (`C:\Users\RUNNER~1\...`, as GitHub's runners set
/// it), which Core stores as `C:\Users\runneradmin\...`.
pub fn tempdir() -> tempfile::TempDir {
    let base = platform::canonicalize(&std::env::temp_dir()).expect("canonical temp dir");
    tempfile::tempdir_in(base).expect("temp dir")
}

/// Starts a Core in a temporary data directory.
pub async fn start() -> TestCore {
    start_with(tempdir(), |_| {}).await
}

/// Starts a Core whose data directory is `dir/data`, with `configure`
/// applied to its configuration.
pub async fn start_with(
    dir: tempfile::TempDir,
    configure: impl FnOnce(&mut CoreConfig),
) -> TestCore {
    start_with_adapters(dir, configure, Vec::new()).await
}

/// Holds the next process Core starts, once armed, at its [`Gate`] until
/// the test lets it go: a git call or a backend's version command that does
/// not answer.
pub struct Stall {
    armed: AtomicBool,
    gate: Gate,
}

impl Stall {
    pub fn new() -> Arc<Stall> {
        Arc::new(Stall {
            armed: AtomicBool::new(false),
            gate: Gate::default(),
        })
    }

    /// The next process started waits until [`Stall::go`].
    pub fn arm(&self) {
        self.armed.store(true, Ordering::SeqCst);
    }

    /// Waits until a process is held, failing instead of hanging.
    pub async fn reached(&self) {
        tokio::time::timeout(READ_TIMEOUT, self.gate.reached())
            .await
            .expect("Core started the process in time");
    }

    pub fn go(&self) {
        self.gate.go();
    }
}

/// Core's command transport for a test ([`CoreConfig::command_transport`]):
/// the local one, behind a [`Stall`].
pub struct StallingTransport {
    pub stall: Arc<Stall>,
    pub inner: LocalTreeTransport,
}

#[ersa_adapter::async_trait]
impl Transport for StallingTransport {
    async fn spawn(&self, spec: ProcessSpec) -> io::Result<Box<dyn Process>> {
        if self.stall.armed.swap(false, Ordering::SeqCst) {
            self.stall.gate.stop().await;
        }
        self.inner.spawn(spec).await
    }
}

/// [`start_with`], with adapters registered.
pub async fn start_with_adapters(
    dir: tempfile::TempDir,
    configure: impl FnOnce(&mut CoreConfig),
    adapters: Vec<Arc<dyn Adapter>>,
) -> TestCore {
    let endpoint = unique_endpoint();
    let config = sealed_config(&dir.path().join("data"), &endpoint, configure);
    let server = Server::bind_with(config, adapters).await.expect("bind");
    let core = Arc::downgrade(&server.core());
    let task = tokio::spawn(server.run());
    TestCore {
        dir,
        endpoint,
        task,
        core,
    }
}

/// The configuration every test Core starts with: [`test_config`], then the
/// test's `configure`, then its git sealed ([`sealed`]). The command
/// transport the test chose, or Core's own local one, is wrapped so every
/// process it starts reads no global or system git configuration.
pub fn sealed_config(
    data_dir: &Path,
    endpoint: &str,
    configure: impl FnOnce(&mut CoreConfig),
) -> CoreConfig {
    let mut config = test_config(data_dir, endpoint);
    configure(&mut config);
    let inner = match config.command_transport.take() {
        Some(CommandTransport(chosen)) => chosen,
        None => Arc::new(LocalTreeTransport::for_commands()),
    };
    config.command_transport = Some(CommandTransport(Arc::new(sealed::SealedTransport {
        inner,
    })));
    config
}

/// Shuts `core` down as the Shell does and hands back its directory, for
/// the next Core to start over.
pub async fn shut_down(core: TestCore) -> tempfile::TempDir {
    let mut client = core.client().await;
    client.result("core.shutdown", json!({})).await;
    let TestCore { dir, task, .. } = core;
    task.await.unwrap().unwrap();
    dir
}

/// Restarts `core` on the same data directory with `adapter`, as a user
/// closing and opening Ersa would: the new Core knows only what its store,
/// and the adapter's records, kept.
pub async fn restarted(core: TestCore, adapter: impl Adapter + 'static) -> (TestCore, Client) {
    let dir = shut_down(core).await;
    let core = start_with_adapters(dir, |_| {}, vec![Arc::new(adapter)]).await;
    let client = core.client().await;
    (core, client)
}

/// The session's row in `session.list`, if it is listed.
pub async fn listed(client: &mut Client, id: &str) -> Option<Value> {
    let sessions = client.result("session.list", json!({})).await;
    sessions
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .cloned()
}

/// Waits until `session.list` reports the session in `state`, failing after
/// 10 seconds.
pub async fn wait_for_state(client: &mut Client, id: &str, state: &str) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let row = listed(client, id).await;
        if row.as_ref().is_some_and(|row| row["state"] == state) {
            return;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "session {id} never became {state}; last listed as {row:?}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// A replay server for `replay` in a temporary data directory, with
/// `configure` applied to its configuration.
pub async fn start_replay_of(replay: Replay, configure: impl FnOnce(&mut CoreConfig)) -> TestCore {
    let dir = tempdir();
    let endpoint = unique_endpoint();
    let config = sealed_config(&dir.path().join("data"), &endpoint, configure);
    let server = Server::bind_replay(config, replay).await.expect("bind");
    let core = Arc::downgrade(&server.core());
    let task = tokio::spawn(server.run());
    TestCore {
        dir,
        endpoint,
        task,
        core,
    }
}

/// The one session a replay server serves.
pub async fn the_session(client: &mut Client) -> Value {
    let sessions = client.result("session.list", json!({})).await;
    let sessions = sessions.as_array().expect("a list");
    assert_eq!(sessions.len(), 1, "{sessions:#?}");
    sessions[0].clone()
}

impl TestCore {
    /// A connected client that has already said hello.
    pub async fn client(&self) -> Client {
        let mut client = Client::connect(&self.endpoint).await;
        client.hello().await;
        client
    }

    pub fn data_dir(&self) -> PathBuf {
        self.dir.path().join("data")
    }

    /// The running Core.
    pub fn core(&self) -> Arc<ersa_core::Core> {
        self.core.upgrade().expect("the Core is running")
    }
}

/// Waits until session `id`'s backend is ready, failing after 10 seconds. A
/// line it writes says less: an adapter records lines before its start
/// returns, and a stop that comes before then cancels the start.
pub async fn until_ready(core: &TestCore, id: &str) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while !core.core().sessions.runs(id) {
        assert!(
            tokio::time::Instant::now() < deadline,
            "session {id}'s backend was never ready"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// Waits for the tile that carries `title`, which Core reads from session
/// `id`'s record once its run has ended, after the stop's answer. No list may
/// come before it: a list reads the record too, and then nothing says that
/// the read at the run's end is over.
pub async fn until_titled_at_the_end(client: &mut Client, id: &str, title: &str) {
    let titled = client.notification_where(|n| {
        n["method"] == "session.tile"
            && n["params"]["session_id"] == id
            && n["params"]["title"] == title
    });
    tokio::time::timeout(Duration::from_secs(10), titled)
        .await
        .expect("a tile with the record's title");
}

/// Waits until the `type`s of the app log's facts about session `id`, oldest
/// first, are exactly `expected`, and fails after about 10 s. Core hands
/// facts to the log's writer thread without waiting for the disk, so a test
/// polls the file, a bounded while, rather than reading it once and racing
/// the writer.
pub async fn app_log_facts(data_dir: &Path, id: &str, expected: &[&str]) {
    let mut seen = Vec::new();
    // The last read that failed, reported if the deadline passes. A read can
    // fail for a moment: on Windows a scanner holding the file without read
    // sharing gives os error 32, which is retried like a mismatch.
    let mut last_error = None;
    for _ in 0..100 {
        match ersa_core::app_log::read_entries(data_dir) {
            Ok(entries) => {
                seen = entries
                    .into_iter()
                    .filter(|e| e.session_id == id)
                    .map(|e| {
                        serde_json::to_value(&e.fact).unwrap()["type"]
                            .as_str()
                            .unwrap()
                            .to_string()
                    })
                    .collect::<Vec<String>>();
                if seen == expected {
                    return;
                }
            }
            Err(e) => last_error = Some(e),
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(
        seen, expected,
        "the app log's facts about {id}; last read error: {last_error:?}"
    );
}

pub struct Client {
    lines: Lines<BufReader<ReadHalf<BoxStream>>>,
    write: WriteHalf<BoxStream>,
    next_id: i64,
    /// Notifications that arrived while waiting for a response.
    notifications: VecDeque<Value>,
    /// Responses that arrived while waiting for another one, by id: Core
    /// may answer session requests out of order.
    responses: std::collections::HashMap<i64, Value>,
    /// The method of each request sent and not yet answered, by id.
    methods: std::collections::HashMap<i64, String>,
}

impl Client {
    pub async fn connect(endpoint: &str) -> Client {
        let stream = ersa_core::connect(endpoint).await.expect("connect");
        let (read, write) = tokio::io::split(stream);
        Client {
            lines: BufReader::new(read).lines(),
            write,
            next_id: 1,
            notifications: VecDeque::new(),
            responses: std::collections::HashMap::new(),
            methods: std::collections::HashMap::new(),
        }
    }

    pub async fn hello(&mut self) -> Value {
        self.result(
            "core.hello",
            json!({ "client": "ersa-core-tests", "client_version": "0", "api_versions": [9] }),
        )
        .await
    }

    /// Sends one line as is.
    pub async fn send_line(&mut self, line: &str) {
        self.send_bytes(format!("{line}\n").as_bytes()).await;
    }

    /// Sends raw bytes, which need not be a line or even text.
    pub async fn send_bytes(&mut self, bytes: &[u8]) {
        // Core may close the connection partway through a large write.
        if self.write.write_all(bytes).await.is_ok() {
            self.write.flush().await.ok();
        }
    }

    /// The next line from Core, or `None` once Core has closed the connection.
    pub async fn read_line(&mut self) -> Option<Value> {
        let line = tokio::time::timeout(READ_TIMEOUT, self.lines.next_line())
            .await
            .expect("Core answered in time");
        match line {
            Ok(Some(line)) => Some(serde_json::from_str(&line).expect("Core writes JSON")),
            Ok(None) => None,
            // A closed pipe can surface as an error rather than end-of-file.
            Err(_) => None,
        }
    }

    /// The next line as text, unparsed; `None` once Core has closed the
    /// connection. For connections Core may cut off mid-line.
    pub async fn read_raw(&mut self) -> Option<String> {
        let line = tokio::time::timeout(READ_TIMEOUT, self.lines.next_line())
            .await
            .expect("Core answered in time");
        line.ok().flatten()
    }

    /// Sends a request and returns the whole response, after checking it
    /// against the schema and that it answers this request.
    pub async fn call(&mut self, method: &str, params: Value) -> Value {
        let id = self.request(method, params).await;
        self.response(id).await
    }

    /// Sends a request without waiting for its answer; returns its id.
    pub async fn request(&mut self, method: &str, params: Value) -> i64 {
        let id = self.next_id;
        self.next_id += 1;
        let request = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        self.methods.insert(id, method.to_string());
        self.send_line(&request.to_string()).await;
        id
    }

    /// The response to request `id`, checked against the schema. Other
    /// responses and notifications that arrive first are kept.
    pub async fn response(&mut self, id: i64) -> Value {
        let response = loop {
            if let Some(response) = self.responses.remove(&id) {
                break response;
            }
            let line = self.read_line().await.expect("a response");
            match line.get("id").and_then(Value::as_i64) {
                Some(other) => {
                    self.responses.insert(other, line);
                }
                None if line.get("id").is_some() => panic!("a response without our id: {line:#}"),
                None => {
                    assert_valid_notification(&line);
                    self.notifications.push_back(line);
                }
            }
        };
        let method = self.methods.remove(&id).expect("a request we sent");
        assert_valid(&method, &response);
        response
    }

    /// How many responses arrived ahead of the one being waited for.
    pub fn responses_waiting(&self) -> usize {
        self.responses.len()
    }

    /// Forgets the notifications that arrived before the last response.
    pub fn clear_notifications(&mut self) {
        self.notifications.clear();
    }

    /// Takes the notifications kept so far, which arrived on the socket
    /// before the last response read, reading nothing more.
    pub fn take_notifications(&mut self) -> Vec<Value> {
        self.notifications.drain(..).collect()
    }

    /// The next notification, kept from earlier or read now; `None` once Core
    /// has closed the connection. Checked against the schema.
    pub async fn notification(&mut self) -> Option<Value> {
        if let Some(notification) = self.notifications.pop_front() {
            return Some(notification);
        }
        let line = self.read_line().await?;
        assert!(line.get("id").is_none(), "a notification, not {line:#}");
        assert_valid_notification(&line);
        Some(line)
    }

    /// Reads notifications until one satisfies `wanted`, and returns it;
    /// those before it are dropped.
    pub async fn notification_where(&mut self, wanted: impl Fn(&Value) -> bool) -> Value {
        loop {
            let notification = self
                .notification()
                .await
                .expect("the connection stays open");
            if wanted(&notification) {
                return notification;
            }
        }
    }

    /// Reads `session.event` notifications, skipping others, until one whose
    /// event has type `event_type`, and returns every event read up to and
    /// including it.
    pub async fn events_until(&mut self, event_type: &str) -> Vec<Value> {
        let mut events = Vec::new();
        loop {
            let notification = self
                .notification()
                .await
                .expect("the connection stays open");
            if notification["method"] != "session.event" {
                continue;
            }
            let event = notification["params"]["event"].clone();
            let done = event["event"]["type"] == event_type;
            events.push(event);
            if done {
                return events;
            }
        }
    }

    /// Calls and returns `result`, failing the test on an error.
    pub async fn result(&mut self, method: &str, params: Value) -> Value {
        let response = self.call(method, params).await;
        match response.get("result") {
            Some(result) => result.clone(),
            None => panic!("{method} failed: {response:#}"),
        }
    }

    /// Calls and returns `error`, failing the test on success.
    pub async fn error(&mut self, method: &str, params: Value) -> Value {
        let response = self.call(method, params).await;
        match response.get("error") {
            Some(error) => error.clone(),
            None => panic!("{method} unexpectedly succeeded: {response:#}"),
        }
    }
}

/// Checks a response against the schema (PROTO-CORE-API-R06).
pub fn assert_valid(method: &str, response: &Value) {
    if let Err(e) = validate_response(method, response) {
        panic!("{method} response does not match the schema:\n{e}\n{response:#}");
    }
}

/// Checks a notification against the schema (PROTO-CORE-API-R06).
pub fn assert_valid_notification(notification: &Value) {
    if let Err(e) = validate_notification(notification) {
        panic!(
            "notification does not match the schema:
{e}
{notification:#}"
        );
    }
}

/// `data.kind` of an application error.
pub fn kind(error: &Value) -> &str {
    error["data"]["kind"].as_str().unwrap_or("<none>")
}

// -- Git fixtures -------------------------------------------------------------

/// Runs git in `dir` and returns stdout; panics on failure. Tests may use
/// `std::process` directly: the rule that VCS commands go through the
/// transport is for Core.
pub fn git(dir: &Path, args: &[&str]) -> String {
    // Sealed from the user's git configuration, with the identity commits
    // need (support/sealed.rs).
    let output = sealed::git_command(dir)
        .args(args)
        .output()
        .expect("git runs");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

/// A git repository at `dir` with one commit on `main`, copied from the
/// template ([`git_repo_on`]).
pub fn git_repo(dir: &Path) {
    git_repo_on(dir, "main");
}

/// A git repository at `dir` with one commit on `branch`: a copy of the
/// template repository for `branch`, which is the same as one made with
/// [`fresh_git_repo_on`] (the same branch, configuration and files, and one
/// commit of the same tree and message) and shares nothing with any other
/// copy.
///
/// Copying costs a few file writes; making a repository costs three git
/// processes, about 300 ms on Windows. A test that checks how a repository
/// is made uses [`fresh_git_repo_on`].
pub fn git_repo_on(dir: &Path, branch: &str) {
    copy_tree(&template_repo(branch), dir);
}

/// A new git repository at `dir` with one commit on `main`, made for real.
pub fn fresh_git_repo(dir: &Path) {
    fresh_git_repo_on(dir, "main");
}

/// A git repository at `dir` with one commit on `branch`, made for real
/// with `git init`, `add` and `commit`.
pub fn fresh_git_repo_on(dir: &Path, branch: &str) {
    std::fs::create_dir_all(dir).expect("create repo dir");
    git(
        dir,
        &["init", "--quiet", &format!("--initial-branch={branch}")],
    );
    std::fs::write(dir.join("README.md"), "test repository\n").expect("write file");
    git(dir, &["add", "README.md"]);
    git(dir, &["commit", "--quiet", "-m", "initial"]);
}

/// The template repository for `branch`, made with [`fresh_git_repo_on`]
/// the first time any test binary run with this git asks for it, and kept in Cargo's
/// temporary folder for tests (`target/tmp`, which `cargo clean` removes)
/// for every later test and run ([`Templates`]).
fn template_repo(branch: &str) -> PathBuf {
    static TEMPLATES: std::sync::OnceLock<Templates> = std::sync::OnceLock::new();
    TEMPLATES
        .get_or_init(|| {
            Templates::in_folder(Path::new(env!("CARGO_TARGET_TMPDIR")).join("test-repos"))
        })
        .repo(branch)
}

/// A test binary's view of a folder of template repositories, which every
/// test binary shares and which outlives a run.
///
/// The first time a binary asks for a template, it checks it with git and
/// makes it again when it holds no commit: CI restores the build folder
/// from a cache, and a template can come back from it damaged. Later asks
/// in the same binary take it as it is.
pub struct Templates {
    folder: PathBuf,
    /// The templates this binary has checked. The lock also has one test
    /// at a time check for and make a template, so a binary's parallel
    /// tests do not all make the same one at its start.
    checked: std::sync::Mutex<Vec<PathBuf>>,
}

impl Templates {
    /// The templates in `folder`, none checked yet, as a binary starts.
    pub fn in_folder(folder: PathBuf) -> Templates {
        Templates {
            folder,
            checked: std::sync::Mutex::new(Vec::new()),
        }
    }

    /// The template repository for `branch`, with one commit on it.
    pub fn repo(&self, branch: &str) -> PathBuf {
        // Raise the number when the recipe in `fresh_git_repo_on`, or the
        // seal it makes the repository with (`sealed::SET`), changes, so
        // templates made by the old one are not used.
        const RECIPE: u32 = 1;
        let mut checked = self
            .checked
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let template = self
            .folder
            .join(format!("{RECIPE}-{}-{branch}", git_version()));
        if !checked.contains(&template) {
            self.ensure(&template, branch);
            checked.push(template.clone());
        }
        template
    }

    /// Makes `template`, a repository with one commit on `branch`, unless
    /// it is there and git finds a commit in it. One that is there but
    /// holds no commit is moved aside and removed first.
    ///
    /// Test binaries run side by side: one at a time checks and makes
    /// templates, holding a lock on a file in the folder, so none moves
    /// aside a template another has just made good and is copying from, and
    /// none finds a template another has put in place since it looked. A
    /// template is made in a folder of its own and renamed into place only
    /// when whole, so a test never copies a half-made one.
    fn ensure(&self, template: &Path, branch: &str) {
        let folder = &self.folder;
        std::fs::create_dir_all(folder).expect("create the templates' folder");
        let lock = std::fs::File::create(folder.join(".lock")).expect("open the templates' lock");
        // Let go when `lock` is dropped, or when the binary ends.
        lock.lock().expect("lock the templates");
        if template.exists() && !holds_a_commit(template) {
            // Moved before it is removed, so no binary copying from it finds
            // it half removed in its place; the temporary folder's clean-up
            // removes it.
            let aside = tempfile::tempdir_in(folder).expect("a folder to remove a template in");
            std::fs::rename(template, aside.path().join("damaged"))
                .expect("move the damaged template aside");
        }
        if !template.exists() {
            // On failure `making`'s clean-up removes what this binary made.
            let making = tempfile::tempdir_in(folder).expect("a folder to make a template in");
            fresh_git_repo_on(making.path(), branch);
            std::fs::rename(making.path(), template)
                .unwrap_or_else(|e| panic!("put the template for {branch} in place: {e}"));
        }
    }
}

/// Whether git finds a commit at `HEAD` in the repository at `dir`. Its
/// `.git` folder is named, so git never looks in the folders above it,
/// where the checkout the tests run in is.
fn holds_a_commit(dir: &Path) -> bool {
    sealed::git_command(dir)
        .arg("--git-dir")
        .arg(dir.join(".git"))
        .args(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
        .output()
        .expect("git runs")
        .status
        .success()
}

/// The version of the git tests run, as a folder name: a template made by
/// another git is not used, since `git init` writes what it writes by its
/// version. Asked once per test binary.
fn git_version() -> &'static str {
    static VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    VERSION.get_or_init(|| {
        let output = git(&std::env::temp_dir(), &["--version"]);
        // "git version 2.56.1.windows.1" becomes "2.56.1.windows.1".
        let version = output.trim().trim_start_matches("git version ");
        version
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '.' {
                    c
                } else {
                    '_'
                }
            })
            .collect()
    })
}

/// Copies the folder `from` to `to` file by file: no links, so a copy
/// shares no object store with its template.
fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).expect("create the copy's folder");
    for entry in std::fs::read_dir(from).expect("read the template") {
        let entry = entry.expect("read the template");
        let target = to.join(entry.file_name());
        if entry.file_type().expect("the entry's type").is_dir() {
            copy_tree(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), &target).expect("copy a template file");
        }
    }
}

/// The path as Core stores it: rebuilt from components, so separators are the
/// platform's own.
pub fn normalized(path: &Path) -> String {
    path.components().collect::<PathBuf>().display().to_string()
}

/// A git repository at `dir/repo` added as a project.
pub async fn project(client: &mut Client, dir: &Path) -> Value {
    let repo = dir.join("repo");
    git_repo(&repo);
    client
        .result(
            "project.add",
            json!({ "host_id": "local", "path": repo.display().to_string(), "trusted": false }),
        )
        .await
}

/// A git repository at `dir/repo` added as a project, with one workspace;
/// returns the workspace's id.
pub async fn workspace(client: &mut Client, dir: &Path) -> String {
    let project = project(client, dir).await;
    let workspace = client
        .result("workspace.create", json!({ "project_id": project["id"] }))
        .await;
    workspace["id"].as_str().expect("workspace id").to_string()
}

/// Lets every stop at a gate go when the test ends, passed or failed: work
/// left parked there would keep Core, or a blocking thread, from ending,
/// so a failing test would hang instead of failing.
pub struct LetGo(pub Arc<ersa_core::Gate>);

impl Drop for LetGo {
    fn drop(&mut self) {
        self.0.open();
    }
}

/// Waits until Core's work stops at `gate`, failing instead of hanging.
pub async fn reached(gate: &ersa_core::Gate) {
    tokio::time::timeout(Duration::from_secs(60), gate.reached())
        .await
        .expect("Core reached the gate in time");
}

/// Waits, up to a minute, until admission holds a request of session `id`
/// behind its run's end: a send's or a rename's look at the run, or a
/// start, each held while the run winds down.
pub async fn until_behind_the_run(core: &ersa_core::Core, id: &str) {
    use ersa_core::admission::Command;
    let behind = |command: &Command| match command {
        Command::AwaitRunEnd { session } | Command::BeginStart { session } => session == id,
        _ => false,
    };
    let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
    while !core.admission.snapshot().held().iter().any(behind) {
        assert!(
            tokio::time::Instant::now() < deadline,
            "nothing of {id} waited for its run to end"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// Makes `link` a link to the folder `target`: a junction on Windows,
/// which needs no privilege, a symbolic link elsewhere.
pub fn link_folder(target: &Path, link: &Path) {
    #[cfg(windows)]
    {
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .stdout(std::process::Stdio::null())
            .status()
            .expect("cmd runs");
        assert!(status.success(), "mklink /J failed");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).expect("symlink");
}
