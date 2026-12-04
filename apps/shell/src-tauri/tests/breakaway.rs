//! Windows: a Core the Shell launches leaves the Shell's job, so it keeps
//! running when a job that ends its processes on close ends the Shell
//! (FLOW-CLOSE-AND-QUIT-R07). Some terminals and launchers start the Shell
//! in such a job.
//!
//! A test binary of its own, because every other Shell test joins the run's
//! job (`common::end_with_this_run`), which forbids leaving it: there the
//! launcher's fallback starts Core inside the job, and this would go
//! unchecked. Nothing here joins that job, so this test stops what it
//! starts itself, however it ends.
//!
//! Out of the owner's sight: the helper Shell is a console child of the test
//! (no window of its own), and Core is launched with no console window.

#![cfg(windows)]
#![allow(unsafe_code)] // the job object and the process query are system calls

mod common;

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use common::{OPEN, finish, location_labelled, open, unique_label};
use ersa_shell::bridge::{self, CoreLink, LinkOptions};
use ersa_shell::launch::{self, How};
use ersa_shell::process::CoreProcess;

const HELPER: &str = "ERSA_BREAKAWAY_TEST_HELPER";
const HELPER_DIR: &str = "ERSA_BREAKAWAY_TEST_DIR";
const HELPER_LABEL: &str = "ERSA_BREAKAWAY_TEST_LABEL";

// verifies: FLOW-CLOSE-AND-QUIT-R07
#[tokio::test]
async fn a_core_launched_from_a_shell_in_a_job_outlives_the_job() {
    let dir = tempfile::tempdir().expect("temp dir");
    let label = unique_label("breakaway-test");
    let location = location_labelled(dir.path(), &label);

    // A Shell in a job that ends every process in it once the job's last
    // handle closes, and that lets a process leave it. The helper makes the
    // job and holds its only handle, so ending the helper ends the job.
    let mut shell = Command::new(std::env::current_exe().expect("this test binary"))
        .args([
            "helper_shell_in_a_job",
            "--exact",
            "--ignored",
            "--nocapture",
        ])
        .env(HELPER, "1")
        .env(HELPER_DIR, dir.path())
        .env(HELPER_LABEL, &label)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .expect("start the Shell");
    let report = launched(&mut shell);
    let _ = shell.kill();
    let _ = shell.wait();

    let checks = tokio::spawn({
        let location = location.clone();
        async move {
            let Some((core, in_job)) = report else {
                panic!("the Shell did not launch Core");
            };
            assert!(
                !in_job,
                "Core {core} started inside the Shell's job: the launch asked to leave it and was refused, \
                 or did not ask (is this test itself in a job that forbids leaving?)"
            );
            assert!(
                bridge::alive(&location.endpoint).await,
                "Core stopped when the Shell's job ended"
            );
            let (_link, how, _events) = open(&location).await;
            assert_eq!(how, How::Attached, "the next launch attaches to that Core");
        }
    });
    let pid = report.map(|(pid, _)| pid);
    finish(checks, &location).await;
    // Should the shutdown above not reach it, Core is outside every job
    // that would end it: end it by its process id.
    if let Some(pid) = pid
        && let Ok(core) = CoreProcess::open(pid)
        && !core.has_exited()
    {
        let _ = core.kill_tree();
    }
}

/// The helper's `launched <core pid> <in job>` line, or `None` if it ends
/// without one or none comes within [`OPEN`].
fn launched(shell: &mut Child) -> Option<(u32, bool)> {
    let stdout = shell.stdout.take().expect("piped stdout");
    let (found, result) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let report = BufReader::new(stdout)
            .lines()
            .map_while(Result::ok)
            .find_map(|line| {
                let mut words = line.strip_prefix("launched ")?.split(' ');
                let pid = words.next()?.parse().ok()?;
                let in_job = words.next()?.parse().ok()?;
                Some((pid, in_job))
            });
        let _ = found.send(report);
    });
    result.recv_timeout(OPEN).ok().flatten()
}

/// A Shell started in a job that ends its processes on close and lets them
/// leave: it makes and joins the job, launches Core as the Shell does,
/// completes a handshake (so Core is serving, not still starting), asks
/// Windows whether Core is in the job, says `launched <core pid> <in job>`,
/// and waits to be killed.
#[tokio::test]
#[ignore = "a helper process for a_core_launched_from_a_shell_in_a_job_outlives_the_job"]
async fn helper_shell_in_a_job() {
    if std::env::var(HELPER).as_deref() != Ok("1") {
        return;
    }
    let dir = std::env::var_os(HELPER_DIR).expect("a folder");
    let label = std::env::var(HELPER_LABEL).expect("a label");
    let location = location_labelled(std::path::Path::new(&dir), &label);
    let job = join_a_job_that_lets_processes_leave();

    let (stream, how, pid) =
        tokio::time::timeout(OPEN, launch::attach_or_launch_tracked(&location))
            .await
            .expect("the launch finishes")
            .unwrap_or_else(|e| panic!("attach or launch: {e}"));
    assert_eq!(how, How::Launched);
    let pid = pid.expect("a launched Core's process id");
    let _link = CoreLink::open(stream, LinkOptions::default(), |_| {})
        .await
        .unwrap_or_else(|e| panic!("handshake: {e}"));
    println!("launched {pid} {}", in_job(pid, job));
    tokio::time::sleep(Duration::from_secs(600)).await;
}

/// Makes a job that ends every process in it when its last handle closes,
/// and lets a process start a child outside it, and puts this process in
/// it. The handle is left open on purpose: this process ending closes it.
fn join_a_job_that_lets_processes_leave() -> windows_sys::Win32::Foundation::HANDLE {
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_BREAKAWAY_OK,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectExtendedLimitInformation, SetInformationJobObject,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    // SAFETY: plain calls with valid arguments; `limits` outlives the call
    // that reads it.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        assert!(!job.is_null(), "create a job object");
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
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

/// Whether process `pid` is in `job`, as Windows says.
fn in_job(pid: u32, job: windows_sys::Win32::Foundation::HANDLE) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::JobObjects::IsProcessInJob;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: plain calls with valid arguments; the process handle is
    // checked before use and closed after.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        assert!(!process.is_null(), "open Core's process");
        let mut result = 0;
        let asked = IsProcessInJob(process, job, &mut result);
        CloseHandle(process);
        assert!(asked != 0, "ask whether Core is in the job");
        result != 0
    }
}
