//! Helpers shared by the Shell's integration tests. A `tests/common/`
//! module is Cargo's convention for code several test files include
//! (`mod common;`) without becoming a test binary of its own.

#![allow(dead_code)] // each test file uses only some of these

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use ersa_shell::bridge::{CoreLink, LinkEvent, LinkOptions};
use ersa_shell::launch::{self, CoreLocation, How};
use ersa_shell::quit::{self, QUIT_LIMIT};
use serde_json::Value;
use tokio::sync::mpsc;

/// Bounds on what a test waits for, well above what each takes.
pub const OPEN: Duration = Duration::from_secs(90);
pub const CLEANUP: Duration = Duration::from_secs(30);

/// The `ersa-core` executable: `ERSA_CORE_BIN`, or the root workspace's
/// debug build (`cargo build -p ersa-cli` at the repository root).
pub fn core_program() -> PathBuf {
    let program = std::env::var_os("ERSA_CORE_BIN")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            repo_root()
                .join("target/debug")
                .join(format!("ersa-core{}", std::env::consts::EXE_SUFFIX))
        });
    assert!(
        program.exists(),
        "no ersa-core at {}: run `cargo build -p ersa-cli` at the repository root, or set ERSA_CORE_BIN",
        program.display()
    );
    program
}

/// The repository root. CARGO_MANIFEST_DIR is apps/shell/src-tauri.
pub fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

/// An endpoint label no other test, and no Core of the user's, serves: the
/// process id and a counter.
pub fn unique_label(prefix: &str) -> String {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    format!(
        "{prefix}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

/// A Core location private to a test: the user's endpoint labelled with the
/// process id and a counter (`serve --endpoint <label>`), and a data
/// directory and log in `dir`.
pub fn private_location(dir: &Path) -> CoreLocation {
    end_with_this_run();
    location_labelled(dir, &unique_label("shell-test"))
}

/// [`private_location`] on the endpoint labelled `label`, without joining
/// the run's job: for a test whose Core must be free to leave a job, and
/// for a helper process that names the location its test chose.
pub fn location_labelled(dir: &Path, label: &str) -> CoreLocation {
    let endpoint = ersa_core::platform::labelled_endpoint(label).expect("an endpoint");
    CoreLocation {
        program: core_program(),
        endpoint,
        serve_args: vec![
            "--endpoint".into(),
            label.into(),
            "--data-dir".into(),
            dir.join("data").into_os_string(),
        ],
        env: sealed_core_env(),
        log_file: Some(dir.join("core.log")),
        start_timeout: Duration::from_secs(60),
        launch: true,
    }
}

/// Puts this test process in a job object that ends every process in it
/// when the process ends, however it ends: a panic, a timeout, Ctrl+C. A
/// Core the tests launch asks to leave the Shell's job; this job does not
/// allow that, so Core starts inside it (the launcher's fallback for such a
/// job) and cannot outlive the run. Unix has no such job; there, each test
/// stops its own Core when it ends.
#[cfg(windows)]
pub fn end_with_this_run() {
    use std::sync::Once;
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        join_a_job(0);
    });
}

/// Makes a job that ends every process in it when its last handle closes,
/// with `more_limits` as well, puts this process in it, and returns the
/// job's handle. The handle is left open on purpose: this process ending
/// closes it, and that is what ends the job's processes.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn join_a_job(more_limits: u32) -> windows_sys::Win32::Foundation::HANDLE {
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    // SAFETY: plain calls with valid arguments; `limits` outlives the call
    // that reads it.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        assert!(!job.is_null(), "create a job object");
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | more_limits;
        let set = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        assert!(set != 0, "set the job's limits");
        let joined = AssignProcessToJobObject(job, GetCurrentProcess());
        assert!(joined != 0, "join the job");
        job
    }
}

#[cfg(unix)]
pub fn end_with_this_run() {}

/// The stand-in backend CLI (examples/stand_in_backend.rs), which `cargo
/// test` builds into `target/<profile>/examples/`. Cargo tells a test
/// neither that directory nor the profile, and where the test binary sits
/// below it depends on the Cargo version (`<profile>/deps/` before 1.100,
/// `<profile>/build/<package>/<hash>/out/` since), so this takes the
/// nearest directory above the test binary that holds the example.
pub fn stand_in_backend() -> PathBuf {
    let exe = std::env::current_exe().expect("this test binary");
    let name = format!("stand_in_backend{}", std::env::consts::EXE_SUFFIX);
    exe.ancestors()
        .map(|dir| dir.join("examples").join(&name))
        .find(|path| path.is_file())
        .unwrap_or_else(|| {
            panic!(
                "no examples/{name} in any directory above {}",
                exe.display()
            )
        })
}

pub async fn open(location: &CoreLocation) -> (CoreLink, How, mpsc::UnboundedReceiver<LinkEvent>) {
    let opening = async {
        let (stream, how) = launch::attach_or_launch(location)
            .await
            .unwrap_or_else(|e| panic!("attach or launch: {e}"));
        let (events, received) = mpsc::unbounded_channel();
        let link = CoreLink::open(stream, LinkOptions::default(), move |batch| {
            // One event at a time, as this test reads them; the batching has its own tests.
            for event in batch {
                let _ = events.send(event);
            }
        })
        .await
        .unwrap_or_else(|e| panic!("handshake: {e}"));
        (link, how, received)
    };
    tokio::time::timeout(OPEN, opening)
        .await
        .unwrap_or_else(|_| panic!("no Core answered at {}", location.endpoint))
}

pub async fn request(link: &CoreLink, method: &str, params: Value) -> Value {
    link.request(method, Some(params))
        .await
        .unwrap_or_else(|e| panic!("{method}: {e}"))
}

/// Waits for `checks`, then stops whatever Core still serves the location,
/// however the checks ended: a launched Core is detached, so nothing else
/// would stop it.
pub async fn finish(checks: tokio::task::JoinHandle<()>, location: &CoreLocation) {
    let outcome = checks.await;
    if tokio::time::timeout(
        CLEANUP,
        quit::shut_down(&location.endpoint, QUIT_LIMIT, None),
    )
    .await
    .is_err()
    {
        eprintln!("could not stop the Core at {}", location.endpoint);
    }
    if let Err(failed) = outcome {
        std::panic::resume_unwind(failed.into_panic());
    }
}

/// The variables that seal git from the configuration of whoever runs the
/// tests, so their hooks, file-system monitor and commit signing never reach
/// a test repository: the same values as Core's test support
/// (`crates/ersa-core/tests/support/sealed.rs`), which this crate cannot
/// import. The global configuration is empty (Git for Windows reads
/// `/dev/null` as its null device too), the system configuration and
/// attributes are not read, a commit's identity comes from git's own
/// identity variables, and git starts no automatic maintenance.
pub const SEALED_GIT: [(&str, &str); 10] = [
    ("GIT_CONFIG_GLOBAL", "/dev/null"),
    ("GIT_CONFIG_NOSYSTEM", "1"),
    ("GIT_ATTR_NOSYSTEM", "1"),
    ("GIT_AUTHOR_NAME", "Ersa Tests"),
    ("GIT_AUTHOR_EMAIL", "tests@ersa.invalid"),
    ("GIT_COMMITTER_NAME", "Ersa Tests"),
    ("GIT_COMMITTER_EMAIL", "tests@ersa.invalid"),
    // Git's automatic maintenance off, as configuration from the
    // environment: removals run first, so this count replaces any inherited.
    ("GIT_CONFIG_COUNT", "1"),
    ("GIT_CONFIG_KEY_0", "maintenance.auto"),
    ("GIT_CONFIG_VALUE_0", "false"),
];

/// Variables that would carry configuration in from the environment the
/// tests run in (a git hook running `cargo test` exports them), removed.
pub const UNSEALING_GIT: [&str; 2] = ["GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT"];

/// The environment a test's Core gets, so its own git (the worktrees it
/// makes) is sealed too. A launched Core's environment can only be added to,
/// so the variables that would carry configuration in are set to carry only
/// the seal's own: its count (in `SEALED_GIT`), and no parameters.
///
/// And no installed Antigravity: a Core that lists its backends would start
/// it, so it is looked for where nothing is. A test that lists them names a
/// stand-in for Claude Code itself.
fn sealed_core_env() -> Vec<(std::ffi::OsString, std::ffi::OsString)> {
    SEALED_GIT
        .iter()
        .chain(&[
            ("GIT_CONFIG_PARAMETERS", ""),
            ("ERSA_AGY", "no-antigravity-in-tests"),
        ])
        .map(|(name, value)| (name.into(), value.into()))
        .collect()
}

/// A git repository with one commit, for a project whose workspace is a
/// worktree.
pub fn git_repo(dir: &Path) {
    std::fs::create_dir_all(dir).expect("create the repository");
    let git = |args: &[&str]| {
        let mut command = Command::new("git");
        for name in UNSEALING_GIT {
            command.env_remove(name);
        }
        let status = command
            .args(args)
            .current_dir(dir)
            .envs(SEALED_GIT)
            .status()
            .expect("git runs");
        assert!(status.success(), "git {args:?}");
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    std::fs::write(dir.join("README.md"), "test repository\n").expect("write a file");
    git(&["add", "README.md"]);
    git(&["commit", "--quiet", "-m", "initial"]);
}
