//! Handing something to the operating system to open in the app it uses for
//! it: a web address in the default browser and a `mailto:` address in the
//! mail app (FLOW-SIGN-IN-R04, FLOW-READ-TRANSCRIPT-R03), and the diagnostic
//! log's file in the app for its kind of file (FLOW-READ-RAW-LOG-R13).
//!
//! What is opened is checked before it gets here: a link's scheme, and the
//! log's path, which only the Shell knows. This module opens exactly what it
//! is given, as one piece, and never builds a shell command line from it.
//!
//! In the Shell's own tests nothing is opened: the last step records what
//! the system would have been given instead ([`perform`]), so a test can
//! drive a real caller and see exactly what reached the system.

// Windows' opener is a system call, which is `unsafe` in Rust; the call says
// why it is sound where it is made.
#![allow(unsafe_code)]

use std::ffi::{OsStr, OsString};
use std::io;
use std::thread::JoinHandle;

/// What the operating system is given to open a target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Handoff {
    /// Windows: the system's own opener, `ShellExecuteExW`, asked to `verb`
    /// (`open`) the object `file`, with no parameters. Windows looks up the
    /// app registered for the address's scheme or the file's kind and gives
    /// it the address whole. Nothing reads `file` as a command line, so an
    /// address's `&`, `=`, `,` or `%` reach the browser as they are.
    #[cfg(windows)]
    ShellExecute { verb: &'static str, file: OsString },
    /// macOS and Linux: `program` (`open`, `xdg-open`) run with `arg` as its
    /// one argument, never through a shell.
    #[cfg(not(windows))]
    Program {
        program: &'static str,
        arg: OsString,
    },
}

/// What Windows is given to open `target`.
///
/// Not `explorer.exe`: it is a file manager, and it reads its command line
/// as fields cut at every comma and equals sign, so a web address with a
/// query string (`?code=…&state=…`) never reaches the browser whole and
/// Explorer opens a folder instead (issue #694).
#[cfg(windows)]
pub(crate) fn handoff(target: &OsStr) -> Handoff {
    Handoff::ShellExecute {
        verb: "open",
        file: target.to_owned(),
    }
}

/// What macOS or Linux is given to open `target`.
#[cfg(not(windows))]
pub(crate) fn handoff(target: &OsStr) -> Handoff {
    Handoff::Program {
        program: if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        },
        arg: target.to_owned(),
    }
}

/// Opening a target: under way on a thread of its own, so whoever asked
/// need not wait. Dropping it lets the opening go on unwatched.
pub struct Opening(JoinHandle<io::Result<()>>);

impl Opening {
    /// Waits until the system has handed the target over (not for the app)
    /// and says whether it could. No system says whether the app opened it.
    pub fn wait(self) -> io::Result<()> {
        self.0
            .join()
            .unwrap_or_else(|_| Err(io::Error::other("the system's opener stopped")))
    }
}

/// Starts opening `target` in the app the system uses for it.
pub fn system_open(target: &OsStr) -> Opening {
    let handoff = handoff(target);
    Opening(std::thread::spawn(move || perform(handoff)))
}

/// Hands `handoff` to the system, on the thread [`system_open`] started.
#[cfg(all(windows, not(test)))]
fn perform(handoff: Handoff) -> io::Result<()> {
    let Handoff::ShellExecute { verb, file } = handoff;
    shell_execute(verb, &file)
}

/// Hands `handoff` to the system, on the thread [`system_open`] started.
#[cfg(all(not(windows), not(test)))]
fn perform(handoff: Handoff) -> io::Result<()> {
    let Handoff::Program { program, arg } = handoff;
    std::process::Command::new(program)
        .arg(arg)
        .spawn()
        .map(drop)
}

/// What tests' openings would have handed the system, in order.
#[cfg(test)]
static HANDED: std::sync::Mutex<Vec<Handoff>> = std::sync::Mutex::new(Vec::new());

/// In tests, opens nothing and records what the system would be given.
#[cfg(test)]
fn perform(handoff: Handoff) -> io::Result<()> {
    HANDED.lock().expect("the record").push(handoff);
    Ok(())
}

/// In tests, whether an opening has handed the system exactly what opens
/// `target`, waiting a generous while for the thread that does it.
#[cfg(test)]
pub(crate) fn was_handed(target: &OsStr) -> bool {
    let expected = handoff(target);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
        if HANDED.lock().expect("the record").contains(&expected) {
            return true;
        }
        if std::time::Instant::now() > deadline {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

/// `text` as Windows' wide strings are: UTF-16, ended by a NUL.
#[cfg(windows)]
fn wide(text: &OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    text.encode_wide().chain(std::iter::once(0)).collect()
}

/// Asks Windows' opener (`ShellExecuteExW`) to `verb` the object `file`, and
/// waits for its answer. Called only on a thread [`system_open`] started.
///
/// Microsoft's documentation for it says to initialize COM first,
/// single-threaded and with OLE1 DDE off, since the app it hands to may be
/// reached through COM; and to ask it not to return before the hand-off is
/// done (`SEE_MASK_NOASYNC`) when the thread ends straight after, as this
/// one does. A thread of its own means its COM state is set here and
/// nowhere else, whichever thread asks. Windows' own dialogs stay on (no
/// `SEE_MASK_FLAG_NO_UI`): with no app for a link or a file, it offers to
/// find one, as when the person opens it any other way.
#[cfg(windows)]
#[cfg_attr(test, allow(dead_code))]
fn shell_execute(verb: &str, file: &OsStr) -> io::Result<()> {
    use windows_sys::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    };
    use windows_sys::Win32::UI::Shell::{SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW};
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let verb = wide(OsStr::new(verb));
    let file = wide(file);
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
    let opened = if unsafe { ShellExecuteExW(&mut info) } != 0 {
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

#[cfg(test)]
mod tests {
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
    #[cfg(windows)]
    #[test]
    fn windows_opens_an_address_with_a_query_string_whole_with_its_own_opener() {
        for address in [
            SIGN_IN,
            "https://example.com/?a=1&b=2,3",
            "mailto:team@example.com",
        ] {
            let target = OsStr::new(address);
            assert_eq!(
                handoff(target),
                Handoff::ShellExecute {
                    verb: "open",
                    file: target.to_owned()
                },
                "{address}"
            );
            // What `ShellExecuteExW` is given is the address and nothing
            // else: one NUL, at the end.
            let given = wide(target);
            assert_eq!(given.iter().position(|&c| c == 0), Some(given.len() - 1));
            assert_eq!(String::from_utf16_lossy(&given[..given.len() - 1]), address);
        }
    }

    // verifies: FLOW-READ-RAW-LOG-R13
    #[cfg(windows)]
    #[test]
    fn windows_opens_the_log_file_with_its_own_opener() {
        let log = OsStr::new(r"C:\Users\someone\AppData\Local\Ersa\daily\core.log");
        assert_eq!(
            handoff(log),
            Handoff::ShellExecute {
                verb: "open",
                file: log.to_owned()
            }
        );
    }

    // verifies: FLOW-SIGN-IN-R04
    // verifies: FLOW-READ-TRANSCRIPT-R03
    #[cfg(not(windows))]
    #[test]
    fn macos_and_linux_give_the_address_as_one_argument() {
        let target = OsStr::new(SIGN_IN);
        let program = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        assert_eq!(
            handoff(target),
            Handoff::Program {
                program,
                arg: target.to_owned()
            }
        );
    }

    // verifies: FLOW-SIGN-IN-R04
    #[test]
    fn opening_hands_the_system_what_opens_the_address() {
        let target = OsStr::new("https://example.com/opener-test?a=1&b=2,3");
        system_open(target).wait().expect("handed over");
        assert!(was_handed(target));
    }
}
