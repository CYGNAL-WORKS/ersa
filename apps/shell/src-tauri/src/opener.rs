//! Handing something to the operating system to open in the app it uses for
//! it: a web address in the default browser and a `mailto:` address in the
//! mail app (FLOW-SIGN-IN-R04, FLOW-READ-TRANSCRIPT-R03), and the diagnostic
//! log's file in the app for its kind of file (FLOW-READ-RAW-LOG-R13).
//!
//! A link is checked here ([`openable_link`]) before it is opened; the log's
//! path is one only the Shell knows. This module opens exactly what it is
//! given, as one piece, and never builds a shell command line from it.
//!
//! In the Shell's own tests nothing is opened: only the one system function
//! at the very end (`ShellExecuteExW` on Windows, starting a program
//! elsewhere) is swapped for [`fake_system`], which records exactly what it
//! was given. Everything the Shell does before that runs as it does for the
//! person.

// Windows' opener is a system call, which is `unsafe` in Rust; each call
// says why it is sound where it is made.
#![allow(unsafe_code)]

use std::ffi::OsStr;
use std::io;
use std::thread::JoinHandle;

use tauri::webview::Url;

/// `url` parsed, when it is a link Ersa may open: a web address or an email
/// address. Any other scheme (a file, a script, another app's) is refused.
///
/// The system gives the address to the browser or the mail app on that
/// app's command line, often inside quotes, where a `"` or a space would
/// end the address and start an argument of the link's own. A parsed web
/// address never holds either (parsing escapes them); an email address can,
/// so they are escaped here as its own rules ask (RFC 6068), which keeps
/// what it means.
pub fn openable_link(url: &str) -> Option<Url> {
    let url = Url::parse(url).ok()?;
    if !matches!(url.scheme(), "http" | "https" | "mailto") {
        return None;
    }
    let text = url.as_str();
    if !text.contains(['"', ' ']) {
        return Some(url);
    }
    Url::parse(&text.replace('"', "%22").replace(' ', "%20")).ok()
}

/// Opening a target: under way on a thread of its own, so whoever asked
/// need not wait. Dropping it lets the opening go on unwatched.
pub struct Opening(JoinHandle<io::Result<()>>);

impl Opening {
    /// Waits until the system has handed the target over (not for the app)
    /// and says whether it could, and if not, why. No system says whether
    /// the app opened it.
    pub fn wait(self) -> io::Result<()> {
        self.0
            .join()
            .unwrap_or_else(|_| Err(io::Error::other("the system's opener stopped")))
    }
}

/// Starts opening `target` in the app the system uses for it.
pub fn system_open(target: &OsStr) -> Opening {
    let target = target.to_owned();
    Opening(std::thread::spawn(move || hand_over(&target)))
}

/// Windows: asks the system's own opener, `ShellExecuteExW`, to `open` the
/// object `target`, with no parameters, and waits for its answer. Windows
/// looks up the app registered for the address's scheme or the file's kind
/// and gives it the address whole. Nothing reads `target` as a command line,
/// so an address's `&`, `=`, `,` or `%` reach the browser as they are.
///
/// Not `explorer.exe`: it is a file manager, and it reads its command line
/// as fields cut at every comma and equals sign, so a web address with a
/// query string (`?code=…&state=…`) never reaches the browser whole and
/// Explorer opens a folder instead (issue #694).
///
/// Microsoft's documentation for `ShellExecuteExW` says to initialize COM
/// first, single-threaded and with OLE1 DDE off, since the app it hands to
/// may be reached through COM; and to ask it not to return before the
/// hand-off is done (`SEE_MASK_NOASYNC`) when the thread ends straight
/// after, as this one ([`system_open`]'s) does. A thread of its own means
/// its COM state is set here and nowhere else. Windows' own dialogs stay on
/// (no `SEE_MASK_FLAG_NO_UI`): with no app for a link or a file, it offers
/// to find one, as when the person opens it any other way.
#[cfg(windows)]
fn hand_over(target: &OsStr) -> io::Result<()> {
    use windows_sys::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    };
    use windows_sys::Win32::UI::Shell::{SEE_MASK_NOASYNC, SHELLEXECUTEINFOW};
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let verb = wide(OsStr::new("open"));
    let file = wide(target);
    // SAFETY: called once on this thread with no reserved pointer. A result
    // of zero or above (S_OK, S_FALSE) means this thread must uninitialize
    // COM when done; a negative one means it must not.
    let com = unsafe {
        CoInitializeEx(
            std::ptr::null(),
            (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
        )
    };
    // No window, parameters or folder: the fields left zero mean "none".
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOASYNC,
        lpVerb: verb.as_ptr(),
        lpFile: file.as_ptr(),
        nShow: SW_SHOWNORMAL,
        ..Default::default()
    };
    // SAFETY: `info` is sized as the function expects, and the strings it
    // points to are NUL-ended UTF-16 that outlive the call.
    let opened = if unsafe { shell_execute_ex(&mut info) } != 0 {
        Ok(())
    } else {
        // Its reason is the thread's last error, read before anything else
        // can change it.
        Err(io::Error::last_os_error())
    };
    if com >= 0 {
        // SAFETY: balances the successful `CoInitializeEx` above, on the
        // same thread.
        unsafe { CoUninitialize() };
    }
    opened
}

/// macOS and Linux: `open` or `xdg-open` started with `target` as its one
/// argument, never through a shell.
#[cfg(not(windows))]
fn hand_over(target: &OsStr) -> io::Result<()> {
    let program = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    spawn(program, target)
}

#[cfg(all(windows, not(test)))]
use windows_sys::Win32::UI::Shell::ShellExecuteExW as shell_execute_ex;

#[cfg(all(windows, test))]
use fake_system::shell_execute_ex;

/// Starts `program` with `arg` as its one argument; only starting it can
/// fail here.
#[cfg(all(not(windows), not(test)))]
fn spawn(program: &str, arg: &OsStr) -> io::Result<()> {
    start_reaped(OsStr::new(program), arg).map(drop)
}

/// Starts `program` with `arg` as its one argument and returns its process
/// id. `open` and `xdg-open` hand the target over and exit, but on Unix an
/// exited child stays a defunct process until its parent waits for it, so
/// it is waited for on a thread of its own ([`crate::launch::reap`]): the
/// caller never waits on the opener program.
#[cfg(not(windows))]
#[cfg_attr(all(test, not(target_os = "linux")), allow(dead_code))]
fn start_reaped(program: &OsStr, arg: &OsStr) -> io::Result<u32> {
    let child = std::process::Command::new(program).arg(arg).spawn()?;
    let pid = child.id();
    std::mem::forget(child); // PROOF: not reaped
    Ok(pid)
}

#[cfg(all(not(windows), test))]
use fake_system::spawn;

/// `text` as Windows' wide strings are: UTF-16, ended by a NUL.
#[cfg(windows)]
fn wide(text: &OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    text.encode_wide().chain(std::iter::once(0)).collect()
}

/// The system, as the Shell's tests see it: it records what it is given and
/// opens nothing, and it refuses any target holding [`fake_system::UNOPENABLE`].
#[cfg(test)]
pub(crate) mod fake_system {
    use std::ffi::{OsStr, OsString};
    use std::io;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    /// A target holding this is refused, as when the system has no app for
    /// it.
    pub(crate) const UNOPENABLE: &str = "unopenable";

    /// One call the system was given.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub(crate) enum Call {
        /// `ShellExecuteExW`'s fields that say what is opened and how.
        ShellExecute {
            verb: Option<OsString>,
            file: Option<OsString>,
            parameters: Option<OsString>,
            directory: Option<OsString>,
            mask: u32,
        },
        /// A program started with these arguments.
        Program {
            program: String,
            args: Vec<OsString>,
        },
    }

    static CALLS: Mutex<Vec<Call>> = Mutex::new(Vec::new());

    /// Why the system refuses an unopenable target.
    pub(crate) fn refusal() -> io::Error {
        if cfg!(windows) {
            // ERROR_NO_ASSOCIATION, as Windows says it.
            io::Error::from_raw_os_error(1155)
        } else {
            io::Error::new(io::ErrorKind::NotFound, "no app opens it")
        }
    }

    /// What the system must be given to open `target` whole: on Windows,
    /// `ShellExecuteExW` asked to `open` it with no parameters and no
    /// folder, not returning before the hand-off is done; elsewhere,
    /// `open` (macOS) or `xdg-open` with it as the one argument.
    pub(crate) fn opens(target: &OsStr) -> Call {
        if cfg!(windows) {
            Call::ShellExecute {
                verb: Some("open".into()),
                file: Some(target.to_owned()),
                parameters: None,
                directory: None,
                // SEE_MASK_NOASYNC.
                mask: 0x100,
            }
        } else {
            Call::Program {
                program: if cfg!(target_os = "macos") {
                    "open"
                } else {
                    "xdg-open"
                }
                .to_string(),
                args: vec![target.to_owned()],
            }
        }
    }

    /// Whether the system has been given exactly the call that opens
    /// `target` ([`opens`]), waiting a generous while for the thread that
    /// gives it.
    pub(crate) fn was_opened(target: &OsStr) -> bool {
        let expected = opens(target);
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            if CALLS.lock().expect("the record").contains(&expected) {
                return true;
            }
            if Instant::now() > deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn refuses(target: &OsStr) -> bool {
        target.to_string_lossy().contains(UNOPENABLE)
    }

    /// Stands in for `ShellExecuteExW`: reads what `info` points to, as
    /// Windows would, records it, and answers as Windows does.
    ///
    /// # Safety
    ///
    /// `info` points to a `SHELLEXECUTEINFOW` whose string fields are null
    /// or NUL-ended UTF-16, as for `ShellExecuteExW`.
    #[cfg(windows)]
    pub(crate) unsafe fn shell_execute_ex(
        info: *mut windows_sys::Win32::UI::Shell::SHELLEXECUTEINFOW,
    ) -> windows_sys::core::BOOL {
        // SAFETY: the caller's promise.
        let info = unsafe { &*info };
        // SAFETY: each is null or NUL-ended UTF-16, by the caller's promise.
        let (verb, file, parameters, directory) = unsafe {
            (
                read_wide(info.lpVerb),
                read_wide(info.lpFile),
                read_wide(info.lpParameters),
                read_wide(info.lpDirectory),
            )
        };
        let refused = file.as_deref().is_some_and(refuses);
        CALLS.lock().expect("the record").push(Call::ShellExecute {
            verb,
            file,
            parameters,
            directory,
            mask: info.fMask,
        });
        if refused {
            // SAFETY: sets this thread's last error, as Windows does.
            unsafe { windows_sys::Win32::Foundation::SetLastError(1155) };
            0
        } else {
            1
        }
    }

    /// The string at `text`, read up to its NUL; none for a null pointer.
    ///
    /// # Safety
    ///
    /// `text` is null or points to NUL-ended UTF-16.
    #[cfg(windows)]
    unsafe fn read_wide(text: *const u16) -> Option<OsString> {
        use std::os::windows::ffi::OsStringExt;
        if text.is_null() {
            return None;
        }
        let mut len = 0;
        // SAFETY: the caller's promise: every unit up to the NUL is readable.
        while unsafe { *text.add(len) } != 0 {
            len += 1;
        }
        // SAFETY: the `len` units before the NUL, just read.
        let units = unsafe { std::slice::from_raw_parts(text, len) };
        Some(OsString::from_wide(units))
    }

    /// Stands in for starting `program`: records it and its argument.
    #[cfg(not(windows))]
    pub(crate) fn spawn(program: &str, arg: &OsStr) -> io::Result<()> {
        CALLS.lock().expect("the record").push(Call::Program {
            program: program.to_string(),
            args: vec![arg.to_owned()],
        });
        if refuses(arg) { Err(refusal()) } else { Ok(()) }
    }
}

#[cfg(test)]
mod tests {
    use super::fake_system::{UNOPENABLE, refusal, was_opened};
    use super::*;

    /// Shaped like a sign-in address: long, with a query string holding `&`,
    /// `=`, `%`-escapes, `+` and commas. Every value is made up.
    const SIGN_IN: &str = "https://example.com/oauth/authorize?code=true\
        &client_id=00000000-0000-4000-8000-000000000000&response_type=code\
        &redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback\
        &scope=org%3Acreate_api_key+user%3Aprofile+user%3Ainference\
        &code_challenge=AbC-_dEf&code_challenge_method=S256&state=a,b,c";

    // verifies: FLOW-SIGN-IN-R04
    // verifies: FLOW-READ-TRANSCRIPT-R03
    #[test]
    fn an_address_with_a_query_string_reaches_the_system_whole() {
        for address in [
            SIGN_IN,
            "https://example.com/?a=1&b=2,3",
            "mailto:team@example.com",
        ] {
            let target = OsStr::new(address);
            assert!(system_open(target).wait().is_ok(), "{address}");
            assert!(was_opened(target), "{address}");
        }
    }

    /// On Linux, the program that opens a link exits once it has handed the
    /// address over, and leaves no defunct process behind: the Shell waits
    /// for it. `true` stands in for `xdg-open`: it takes the argument and
    /// exits at once. An exited child nobody waits for keeps its entry under
    /// `/proc`, in state `Z`, until its parent exits.
    #[cfg(target_os = "linux")]
    #[test]
    fn the_opener_program_is_waited_for_once_it_exits() {
        use std::time::{Duration, Instant};
        let pid = start_reaped(OsStr::new("true"), OsStr::new("https://example.com/"))
            .expect("the stand-in opener starts");
        let stat = format!("/proc/{pid}/stat");
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let Ok(now) = std::fs::read_to_string(&stat) else {
                return;
            };
            if Instant::now() > deadline {
                panic!("the opener program was never waited for: {now}");
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    // verifies: FLOW-READ-RAW-LOG-R13
    #[test]
    fn a_file_reaches_the_system_whole_and_a_refusal_says_why() {
        let log = OsStr::new(r"C:\Users\some one\AppData\Local\Ersa\daily\core.log");
        assert!(system_open(log).wait().is_ok());
        assert!(was_opened(log));

        let refused = format!("C:\\Ersa\\{UNOPENABLE}.log");
        let answer = system_open(OsStr::new(&refused)).wait();
        assert_eq!(
            answer.map_err(|e| e.to_string()),
            Err(refusal().to_string())
        );
    }
}
