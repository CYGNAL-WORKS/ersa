//! Windows: named pipes that only the current user can open, and clients that
//! talk only to a pipe the current user serves (`PROTO-CORE-API`, Transport
//! and framing).
//!
//! Two protections, one per direction:
//!
//! - The server gives the pipe a security descriptor granting the current
//!   user alone. Without one, Windows' default descriptor lets other accounts
//!   on the machine open the pipe for reading.
//! - The client checks who serves the pipe before sending anything. Another
//!   account could create a pipe with Core's name before Core starts (pipe
//!   names are a machine-wide namespace); the client would then hand that
//!   account its requests. So the client asks Windows for the serving
//!   process and compares that process's user with its own.
//!
//! The pipe's name carries the user's SID rather than the user name, because
//! the user name comes from the environment, which anything can set.

// Calling Win32 functions is `unsafe`; the workspace denies unsafe code
// everywhere except where a platform module opts in, as this one does.
#![allow(unsafe_code)]

use std::ffi::c_void;
use std::io;
use std::os::windows::io::AsRawHandle;
use std::path::{Component, Path, PathBuf, Prefix};
use std::ptr;
use std::time::Duration;

use tokio::net::windows::named_pipe::{
    ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
};
use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_PIPE_BUSY,
    ERROR_SUCCESS, HANDLE, LocalFree,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::{
    GetTokenInformation, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
    TokenUser,
};
use windows_sys::Win32::Storage::FileSystem::SECURITY_IDENTIFICATION;
use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;
use windows_sys::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    RegGetValueW,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
};

use super::BoxStream;

/// How long `connect` keeps retrying while every pipe instance is busy.
const CONNECT_DEADLINE: Duration = Duration::from_secs(5);

/// `\\.\pipe\ersa-core-<user SID>`.
pub fn default_endpoint() -> io::Result<String> {
    Ok(format!(r"\\.\pipe\ersa-core-{}", current_user_sid()?))
}

/// `\\.\pipe\ersa-core-<user SID>-<label>`: an endpoint of this user's that
/// is not the default, for tests and a second Core. See
/// [`super::check_label`] for what `label` may hold.
pub fn labelled_endpoint(label: &str) -> io::Result<String> {
    super::check_label(label)?;
    Ok(format!("{}-{label}", default_endpoint()?))
}

/// `%LOCALAPPDATA%\Ersa`. Local rather than roaming app data, because the
/// database holds paths and raw logs specific to this machine.
pub fn default_data_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|dir| PathBuf::from(dir).join("Ersa"))
}

/// The computer name.
pub fn host_name() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_else(|_| "localhost".to_string())
}

/// Whether `path` names a named pipe or a device: one in the `\\.\` or
/// non-drive `\\?\` namespaces, any host's `pipe` share
/// (`\\localhost\pipe\x`), or a reserved device name (`NUL`, `COM1`, `NUL:`,
/// with any extension) in any folder. Windows reports such a path as a
/// file, and asking about it connects to whatever serves it, so it is told
/// by its name alone.
pub fn names_device(path: &Path) -> bool {
    path.components().any(|component| match component {
        Component::Prefix(prefix) => match prefix.kind() {
            Prefix::DeviceNS(_) | Prefix::Verbatim(_) => true,
            Prefix::UNC(_, share) | Prefix::VerbatimUNC(_, share) => {
                share.eq_ignore_ascii_case("pipe")
            }
            _ => false,
        },
        Component::Normal(part) => {
            let part = part.to_string_lossy().to_uppercase();
            // The name before any extension or stream, without the spaces
            // Windows ignores.
            let stem = part.split(['.', ':']).next().unwrap_or("").trim_end();
            // COM and LPT take 1 to 9, and the superscripts 1, 2 and 3.
            let numbered = |name: &str| {
                stem.strip_prefix(name).is_some_and(|digit| {
                    let mut chars = digit.chars();
                    matches!(
                        (chars.next(), chars.next()),
                        (Some('1'..='9' | '\u{b9}' | '\u{b2}' | '\u{b3}'), None)
                    )
                })
            };
            matches!(stem, "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
                || numbered("COM")
                || numbered("LPT")
        }
        _ => false,
    })
}

/// The canonical form of an existing path: absolute, with `.`, `..`, and
/// links resolved, and the letter case the file system stores.
///
/// `std::fs::canonicalize` returns Windows' verbatim form (`\\?\C:\repo`,
/// `\\?\UNC\server\share\repo`), which many tools, git among them, do not
/// accept. This turns it back into the ordinary form (`C:\repo`,
/// `\\server\share\repo`).
pub fn canonicalize(path: &Path) -> io::Result<PathBuf> {
    let verbatim = std::fs::canonicalize(path)?;
    let mut components = verbatim.components();
    let ordinary = match components.next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::VerbatimDisk(letter) => {
                let mut out = PathBuf::from(format!("{}:\\", letter as char));
                out.extend(components.skip(1)); // skip the root after the prefix
                out
            }
            Prefix::VerbatimUNC(server, share) => {
                let mut out = PathBuf::from(format!(
                    r"\\{}\{}\",
                    server.to_string_lossy(),
                    share.to_string_lossy()
                ));
                out.extend(components.skip(1));
                out
            }
            _ => verbatim.clone(),
        },
        _ => verbatim.clone(),
    };
    Ok(ordinary)
}

/// The key two spellings of one path share. Windows file systems ignore
/// case, so `D:\Repo` and `d:\repo` are one folder; separators are unified
/// too, since git writes `D:/repo`.
pub fn path_key(path: &str) -> String {
    let unified = path.replace('/', "\\");
    unified.trim_end_matches('\\').to_lowercase()
}

/// Accepts connections on one named pipe.
///
/// A named pipe server is a set of pipe instances, one per client. Each
/// instance waits for one client; once a client connects, the next instance
/// must already exist or a second client finds the pipe busy. So a task the
/// listener starts as it binds always holds one unconnected instance, and
/// creates the next as soon as a client takes it, whether or not anything is
/// accepting yet: Core claims its endpoint before it opens its database and
/// ends the sessions a previous Core left running, which can take seconds on
/// a busy machine, and a client that attaches meanwhile waits in
/// [`ACCEPTED_BACKLOG`] as a socket's backlog would hold it (#712).
pub struct Listener {
    /// The instances clients connected to, in order, for
    /// [`Listener::accept`].
    accepted: tokio::sync::mpsc::Receiver<NamedPipeServer>,
    /// The task holding the instance that listens. Ending it drops that
    /// instance and every one connected and not yet accepted.
    listening: tokio::task::JoinHandle<()>,
}

/// How many connected clients wait for Core to accept them before the pipe
/// stops creating instances for more: as many as a Linux socket's backlog
/// holds by default.
const ACCEPTED_BACKLOG: usize = 128;

impl Listener {
    /// Creates the first instance of the pipe, and starts the task that
    /// keeps one listening.
    ///
    /// When the name is taken, fails with `io::ErrorKind::AddrInUse` if the
    /// owner runs as this user (another Core, most likely), and with
    /// `io::ErrorKind::PermissionDenied` otherwise: someone else holds the
    /// name, and starting anyway would let them receive this user's clients.
    pub async fn bind(endpoint: &str) -> io::Result<Listener> {
        let security = SecurityDescriptor::current_user_only()?;
        let first = match create_instance(endpoint, &security, true) {
            Ok(first) => first,
            // With `first_pipe_instance`, an existing pipe of the same name
            // makes creation fail with ERROR_ACCESS_DENIED, whoever owns it.
            Err(e) if e.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => {
                return Err(match connect(endpoint).await {
                    Ok(_) => io::Error::new(
                        io::ErrorKind::AddrInUse,
                        format!("a process running as this user already serves {endpoint}"),
                    ),
                    Err(e) => io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        format!("{endpoint} is held by a process that is not this user's ({e})"),
                    ),
                });
            }
            Err(e) => return Err(e),
        };
        let (connected, accepted) = tokio::sync::mpsc::channel(ACCEPTED_BACKLOG);
        let listening = tokio::spawn(listen(endpoint.to_string(), security, first, connected));
        Ok(Listener {
            accepted,
            listening,
        })
    }

    /// Waits for the next client.
    pub async fn accept(&mut self) -> io::Result<BoxStream> {
        match self.accepted.recv().await {
            Some(connected) => Ok(Box::new(connected)),
            // The task ends only when this listener drops its receiver, or
            // if it panicked.
            None => Err(io::Error::other("the pipe stopped listening")),
        }
    }

    /// Stops listening: waits until the task holding the pipe's instances
    /// has dropped them, as dropping the listener used to drop its one
    /// instance. Windows then closes an instance still waiting for a client
    /// once its cancelled wait completes, a moment later.
    pub async fn close(mut self) {
        self.listening.abort();
        // The error says only that the task was aborted.
        let _ = (&mut self.listening).await;
    }
}

impl Drop for Listener {
    /// A listener dropped without [`Listener::close`] still ends its task,
    /// as soon as the runtime gets to it.
    fn drop(&mut self) {
        self.listening.abort();
    }
}

/// Keeps an instance of the pipe at `endpoint` listening, and hands each one
/// a client connected to on to `connected`, until the listener is gone.
async fn listen(
    endpoint: String,
    security: SecurityDescriptor,
    mut next: NamedPipeServer,
    connected: tokio::sync::mpsc::Sender<NamedPipeServer>,
) {
    loop {
        let result = next.connect().await;
        // Whether or not the client got through (one that disconnects at
        // once makes `connect` fail), this instance is used up. Put a fresh
        // one in its place first, so the pipe always has an instance
        // listening. One that cannot be made is tried again after a pause,
        // so a failure that repeats does not become a busy loop.
        let fresh = loop {
            match create_instance(&endpoint, &security, false) {
                Ok(fresh) => break fresh,
                Err(e) => {
                    tracing::warn!(error = %e, "could not create the next pipe instance");
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            }
        };
        let used = std::mem::replace(&mut next, fresh);
        // A client that left before it was connected has nothing to serve,
        // and is not passed on: the clients queued behind it are served as
        // soon as Core accepts them.
        match result {
            Ok(()) => {
                if connected.send(used).await.is_err() {
                    return;
                }
            }
            Err(e) => tracing::debug!(error = %e, "a client left before it was connected"),
        }
    }
}

fn create_instance(
    endpoint: &str,
    security: &SecurityDescriptor,
    first: bool,
) -> io::Result<NamedPipeServer> {
    let mut attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: security.0,
        bInheritHandle: 0,
    };
    let mut options = ServerOptions::new();
    options
        .first_pipe_instance(first)
        // The Core API is local; remote access goes through an SSH tunnel.
        .reject_remote_clients(true);
    // SAFETY: `attributes` points at a valid security descriptor that
    // `security` keeps alive, and Windows copies what it needs during the call.
    unsafe {
        options.create_with_security_attributes_raw(
            endpoint,
            (&mut attributes as *mut SECURITY_ATTRIBUTES).cast::<c_void>(),
        )
    }
}

/// Opens a client connection to `endpoint` and checks that the process
/// serving it runs as the current user, before anything is sent. Retries
/// for a few seconds while every instance is busy.
pub async fn connect(endpoint: &str) -> io::Result<BoxStream> {
    let deadline = tokio::time::Instant::now() + CONNECT_DEADLINE;
    let client = loop {
        let opened = ClientOptions::new()
            // Identification level: the server may learn who we are but can
            // never act as us.
            .security_qos_flags(SECURITY_IDENTIFICATION)
            .open(endpoint);
        match opened {
            Ok(client) => break client,
            // All instances are taken for a moment, between a client
            // connecting and the listener creating the next instance.
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
                if tokio::time::Instant::now() >= deadline {
                    return Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        format!("{endpoint} stayed busy for {CONNECT_DEADLINE:?}"),
                    ));
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            Err(e) => return Err(e),
        }
    };
    verify_server(&client, endpoint)?;
    Ok(Box::new(client))
}

/// Fails with `PermissionDenied` unless the process serving `client` runs as
/// the current user.
fn verify_server(client: &NamedPipeClient, endpoint: &str) -> io::Result<()> {
    let denied = |why: String| {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("refusing {endpoint}: {why}"),
        )
    };
    let pipe = client.as_raw_handle() as HANDLE;
    let mut pid = 0u32;
    // SAFETY: `pipe` is the open client handle `client` owns.
    if unsafe { GetNamedPipeServerProcessId(pipe, &mut pid) } == 0 {
        let e = io::Error::last_os_error();
        return Err(denied(format!("cannot tell which process serves it ({e})")));
    }
    // SAFETY: a plain query; a null result is checked below.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        let e = io::Error::last_os_error();
        return Err(denied(cannot_inspect(e)));
    }
    let mut token: HANDLE = ptr::null_mut();
    // SAFETY: `process` is the handle opened above, closed right after.
    let opened = unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) };
    // SAFETY: closed once.
    unsafe { CloseHandle(process) };
    if opened == 0 {
        let e = io::Error::last_os_error();
        return Err(denied(cannot_inspect(e)));
    }
    let server_sid = sid_of_token(token);
    // SAFETY: `token` is the handle opened above.
    unsafe { CloseHandle(token) };
    if server_sid? != current_user_sid()? {
        return Err(denied("it is served by another user's process".into()));
    }
    Ok(())
}

/// Why the serving process could not be inspected. Access denied almost
/// always means it runs elevated (as administrator) while this client does
/// not: an elevated process's token is closed to unelevated processes, even
/// the same user's. The check stays strict; the message says what to do.
fn cannot_inspect(e: io::Error) -> String {
    if e.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) {
        "Core is running elevated; run the Shell elevated too, or restart Core normally".into()
    } else {
        format!("cannot read the serving process's user ({e})")
    }
}

/// A security descriptor allocated by Windows, freed on drop.
struct SecurityDescriptor(PSECURITY_DESCRIPTOR);

// SAFETY: the descriptor is never modified after creation, and Windows only
// reads it, so sharing or moving it between threads is fine. Without these,
// the raw pointer would stop `Listener` from moving into a Tokio task.
unsafe impl Send for SecurityDescriptor {}
unsafe impl Sync for SecurityDescriptor {}

impl SecurityDescriptor {
    /// A descriptor whose access list grants full access to the current user
    /// and to nobody else.
    ///
    /// Written in SDDL, Windows' text form for descriptors: `D:` starts the
    /// access list, `P` protects it from inheriting entries, and
    /// `(A;;GA;;;<sid>)` allows generic-all to the account with that SID.
    fn current_user_only() -> io::Result<SecurityDescriptor> {
        let sid = current_user_sid()?;
        let sddl = wide(&format!("D:P(A;;GA;;;{sid})"));
        let mut descriptor: PSECURITY_DESCRIPTOR = ptr::null_mut();
        // SAFETY: `sddl` is a NUL-terminated UTF-16 string, and on success
        // Windows writes a LocalAlloc'd descriptor to `descriptor`.
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(SecurityDescriptor(descriptor))
    }
}

impl Drop for SecurityDescriptor {
    fn drop(&mut self) {
        // SAFETY: the pointer came from LocalAlloc inside the conversion above
        // and is freed exactly once, here.
        unsafe {
            LocalFree(self.0);
        }
    }
}

/// The current user's SID in its string form (`S-1-5-21-…`), read from this
/// process's access token.
fn current_user_sid() -> io::Result<String> {
    let mut token: HANDLE = ptr::null_mut();
    // SAFETY: GetCurrentProcess returns a pseudo-handle that needs no closing;
    // on success `token` is a real handle, closed below.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let result = sid_of_token(token);
    // SAFETY: `token` is the handle opened above.
    unsafe { CloseHandle(token) };
    result
}

/// The user SID of an access token, in string form.
fn sid_of_token(token: HANDLE) -> io::Result<String> {
    // First ask how big the TOKEN_USER structure is, then fetch it into a
    // buffer of that size. The first call fails by design.
    let mut size = 0u32;
    // SAFETY: a null buffer with length 0 only asks for the size.
    unsafe { GetTokenInformation(token, TokenUser, ptr::null_mut(), 0, &mut size) };
    if size == 0 {
        return Err(io::Error::last_os_error());
    }
    // A `u64` buffer rather than `u8`, so it is aligned enough for TOKEN_USER.
    let mut buffer = vec![0u64; (size as usize).div_ceil(8)];
    // SAFETY: `buffer` has room for `size` bytes.
    let ok = unsafe {
        GetTokenInformation(
            token,
            TokenUser,
            buffer.as_mut_ptr().cast(),
            size,
            &mut size,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: on success the buffer starts with a TOKEN_USER, whose SID
    // pointer points into the same buffer.
    let sid = unsafe { (*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid };

    let mut text: *mut u16 = ptr::null_mut();
    // SAFETY: `sid` is valid while `buffer` lives; on success Windows writes a
    // LocalAlloc'd NUL-terminated string to `text`, freed below.
    if unsafe { ConvertSidToStringSidW(sid, &mut text) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `text` is NUL-terminated, so scanning to the NUL stays in bounds.
    let string = unsafe {
        let len = (0..).take_while(|&i| *text.add(i) != 0).count();
        String::from_utf16_lossy(std::slice::from_raw_parts(text, len))
    };
    // SAFETY: `text` came from LocalAlloc and is freed once.
    unsafe { LocalFree(text.cast()) };
    Ok(string)
}

/// `s` as a NUL-terminated UTF-16 string, the form Win32 `W` functions take.
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

// -- Child processes ----------------------------------------------------------

/// A started process and everything it starts in turn, killed as one unit
/// (`ARCH-CORE`, Boundaries: stopped sessions leave no orphans).
///
/// On Windows that unit is a job object. Every process the child starts
/// joins the job too, unless it explicitly breaks away. Made with
/// `kill_on_drop`, the job kills everything in it when its last handle
/// closes. Then dropping a `ProcessTree` kills the tree, and so does Core
/// dying: Windows closes the handle then, which keeps a crashed Core from
/// leaving backends, and the dev servers they started, running with nobody
/// to stop them.
pub struct ProcessTree {
    job: HANDLE,
    kill_on_drop: bool,
}

// SAFETY: a job handle is a kernel handle, usable from any thread; Windows
// serialises the calls made on it.
unsafe impl Send for ProcessTree {}
unsafe impl Sync for ProcessTree {}

impl ProcessTree {
    /// Sets up `command` before it is spawned:
    ///
    /// - Suspended, so it cannot start anything before [`ProcessTree::adopt`]
    ///   has put it in the job and resumed it. A `.cmd` shim starts its real
    ///   program at once, which would otherwise escape the job.
    /// - No console window. Core runs without a console of its own when the
    ///   Shell starts it, and a console program started from such a process
    ///   would otherwise open a window.
    /// - `NoDefaultCurrentDirectoryInExePath`, so the command prompt running
    ///   a `.cmd` shim never looks for the program it calls (`node`, say) in
    ///   the working directory, which is a workspace whose files the user may
    ///   not have written.
    pub fn prepare(command: &mut tokio::process::Command) {
        use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED};
        command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
        command.env("NoDefaultCurrentDirectoryInExePath", "1");
    }

    /// Puts a just-spawned, suspended `child` in a new job, which with
    /// `kill_on_drop` dies with its handle, then lets it run. On an error the
    /// child is still suspended, and the caller kills it.
    pub fn adopt(child: &tokio::process::Child, kill_on_drop: bool) -> io::Result<ProcessTree> {
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        };

        // `None` once the child has been waited on; a child just spawned
        // never has been.
        let process = child
            .raw_handle()
            .ok_or_else(|| io::Error::other("the process exited before it could join a job"))?;
        // SAFETY: both arguments may be null: no inherited handle, no name.
        let job = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
        if job.is_null() {
            return Err(io::Error::last_os_error());
        }
        // Owned from here on, so every early return below closes the handle.
        let tree = ProcessTree { job, kill_on_drop };

        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        if kill_on_drop {
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        }
        // SAFETY: `limits` is the structure this information class expects,
        // and the size passed is its size.
        let ok = unsafe {
            SetInformationJobObject(
                tree.job,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast::<c_void>(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `process` is the child's handle, valid while `child` lives,
        // which outlasts this call.
        if unsafe { AssignProcessToJobObject(tree.job, process as HANDLE) } == 0 {
            return Err(io::Error::last_os_error());
        }
        resume_process(process as HANDLE)?;
        Ok(tree)
    }

    /// Called as soon as the leader has exited: kills the leftovers when the
    /// tree was made with `kill_on_drop`, so a stopped session is gone, tree
    /// and all, by the time its exit is reported. A job handle cannot be
    /// reused, so there is nothing to retire.
    pub fn leader_exited(&self) {
        if self.kill_on_drop {
            let _ = self.kill();
        }
    }

    /// Nothing to retire on Windows: a job handle is never reused.
    pub fn retire(&self) {}

    /// Kills every process in the tree. Killing a tree that has already
    /// ended is not an error.
    pub fn kill(&self) -> io::Result<()> {
        use windows_sys::Win32::System::JobObjects::TerminateJobObject;
        // SAFETY: `job` is a valid job handle until `drop`. Exit code 1 is
        // what Windows' own task kill reports.
        if unsafe { TerminateJobObject(self.job, 1) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

impl Drop for ProcessTree {
    fn drop(&mut self) {
        // SAFETY: the handle came from CreateJobObjectW and is closed exactly
        // once, here. With kill-on-close set, closing the last handle kills
        // what is left in the job.
        unsafe { CloseHandle(self.job) };
    }
}

/// Resumes every thread of `process`, which was created suspended and so
/// has exactly one.
///
/// The spawned child's thread handle is not kept, and Windows documents no
/// call that resumes a process by its handle; ntdll's `NtResumeProcess` does,
/// and has since Windows XP. The documented way, finding the thread in a
/// snapshot of every thread on the machine (`CreateToolhelp32Snapshot`),
/// cost each start of a process tens of milliseconds on an idle machine and
/// seconds when many started at once, as Core's git commands and backends do
/// (#664).
fn resume_process(process: HANDLE) -> io::Result<()> {
    use windows_sys::Win32::Foundation::{NTSTATUS, RtlNtStatusToDosError};

    // Linked by name from ntdll.dll, which every Windows process has loaded,
    // as windows-sys links the calls it does declare.
    #[link(name = "ntdll.dll", kind = "raw-dylib", modifiers = "+verbatim")]
    unsafe extern "system" {
        fn NtResumeProcess(process: HANDLE) -> NTSTATUS;
    }

    // SAFETY: `process` is the child's handle, opened with every right
    // when it was created, and valid while the caller holds the child.
    let status = unsafe { NtResumeProcess(process) };
    // A negative status is an error, and Windows maps it to the error code
    // its other calls report.
    if status < 0 {
        // SAFETY: a plain value in, a plain value out.
        let code = unsafe { RtlNtStatusToDosError(status) };
        return Err(io::Error::from_raw_os_error(code as i32));
    }
    Ok(())
}

// -- The stored search path ---------------------------------------------------

/// The file names a bare `program` may have, as the command prompt tries
/// them: as given when it has an extension, then with each extension in
/// `PATHEXT`, since many command-line tools, Claude Code's npm install
/// among them, are `.cmd` scripts rather than `.exe` files.
pub fn program_names(program: &str) -> Vec<String> {
    let extensions = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
    let mut names = Vec::new();
    if Path::new(program).extension().is_some() {
        names.push(program.to_string());
    }
    names.extend(
        extensions
            .split(';')
            .filter(|ext| !ext.is_empty())
            .map(|ext| format!("{program}{ext}")),
    );
    names
}

/// Whether `candidate` is a file Windows can start.
pub fn is_program(candidate: &Path) -> bool {
    candidate.is_file()
}

/// Where Windows stores the system's environment variables.
const SYSTEM_ENVIRONMENT: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";
/// Where Windows stores the user's, under `HKEY_CURRENT_USER`.
const USER_ENVIRONMENT: &str = "Environment";

/// The system's Path and then the user's, as the registry holds them now,
/// variables not filled in; one that is not set is left out
/// (PROTO-CORE-API-R148). A program started earlier keeps the path it was
/// given, so this is where a folder an installer added since shows up.
pub fn stored_paths() -> io::Result<Vec<String>> {
    let mut paths = Vec::new();
    for (key, subkey) in [
        (HKEY_LOCAL_MACHINE, SYSTEM_ENVIRONMENT),
        (HKEY_CURRENT_USER, USER_ENVIRONMENT),
    ] {
        if let Some(path) = registry_string(key, subkey, "Path")? {
            paths.push(path);
        }
    }
    Ok(paths)
}

/// A variable's stored value, the user's before the system's, as Windows
/// lets a user's variable stand over the system's; `None` when neither is
/// set or it cannot be read.
pub fn stored_variable(name: &str) -> Option<String> {
    [
        (HKEY_CURRENT_USER, USER_ENVIRONMENT),
        (HKEY_LOCAL_MACHINE, SYSTEM_ENVIRONMENT),
    ]
    .into_iter()
    .find_map(|(key, subkey)| registry_string(key, subkey, name).ok().flatten())
}

/// A string value of the registry as written (`RRF_NOEXPAND`: a
/// `REG_EXPAND_SZ` keeps its `%NAME%`s), or `None` when the key or the
/// value does not exist.
fn registry_string(key: HKEY, subkey: &str, value: &str) -> io::Result<Option<String>> {
    let subkey = wide(subkey);
    let value = wide(value);
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
    // Ask for the size, then read; the value can grow between the two, so
    // go round again when it did.
    let mut buffer: Vec<u16> = Vec::new();
    loop {
        let mut bytes = u32::try_from(buffer.len() * 2).unwrap_or(u32::MAX);
        let data = if buffer.is_empty() {
            ptr::null_mut()
        } else {
            buffer.as_mut_ptr().cast::<c_void>()
        };
        // SAFETY: both names are NUL-terminated; `data` is null or points at
        // `bytes` writable bytes, and `bytes` outlives the call.
        let status = unsafe {
            RegGetValueW(
                key,
                subkey.as_ptr(),
                value.as_ptr(),
                flags,
                ptr::null_mut(),
                data,
                &mut bytes,
            )
        };
        match status {
            ERROR_SUCCESS if !buffer.is_empty() => {
                // `bytes` counts the terminating NUL, which is dropped.
                let len = (bytes as usize / 2).min(buffer.len());
                let text = &buffer[..len];
                let text = text.strip_suffix(&[0]).unwrap_or(text);
                return Ok(Some(String::from_utf16_lossy(text)));
            }
            // The size, or a value that grew since: make room, read again.
            ERROR_SUCCESS | ERROR_MORE_DATA => {
                buffer = vec![0u16; (bytes as usize).div_ceil(2) + 1];
            }
            ERROR_FILE_NOT_FOUND => return Ok(None),
            error => return Err(io::Error::from_raw_os_error(error as i32)),
        }
    }
}

/// Opens a file to read. Windows never waits opening a file by path: the
/// names that reach a pipe or a device are refused before ([`names_device`]).
pub fn open_without_waiting(path: &Path) -> io::Result<std::fs::File> {
    std::fs::File::open(path)
}

/// For tests: holds the file at `path` open without delete sharing, so a
/// rename onto it is refused while it can still be read, as a program
/// holding it open that way would do. The rename is allowed again once the
/// returned value is dropped.
#[cfg(test)]
pub fn refuse_renames_onto(path: &Path) -> Option<Box<dyn std::any::Any>> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};
    let held = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .open(path)
        .ok()?;
    Some(Box::new(held))
}
