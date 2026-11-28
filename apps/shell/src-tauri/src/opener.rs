//! Handing something to the operating system to open in the app it uses for
//! it: a web address in the default browser and a `mailto:` address in the
//! mail app (FLOW-SIGN-IN-R04, FLOW-READ-TRANSCRIPT-R03), and the diagnostic
//! log's file in the app for its kind of file (FLOW-READ-RAW-LOG-R13).
//!
//! What is opened is checked before it gets here: a link's scheme, and the
//! log's path, which only the Shell knows. This module opens exactly what it
//! is given, as one piece, and never builds a shell command line from it.

// Windows' opener is a system call, which is `unsafe` in Rust; the call says
// why it is sound where it is made.
#![allow(unsafe_code)]

use std::ffi::OsStr;
use std::io;

/// What the operating system is given to open `target`. It is worked out
/// apart from opening it, so a test can say exactly what each system gets.
#[derive(Debug, PartialEq, Eq)]
pub enum Handoff<'a> {
    /// Windows: the system's own opener, `ShellExecuteExW`, asked to `verb`
    /// (`open`) the object `file`, with no parameters. Windows looks up the
    /// app registered for the address's scheme or the file's kind and gives
    /// it the address whole. Nothing reads `file` as a command line, so an
    /// address's `&`, `=`, `,` or `%` reach the browser as they are.
    ShellExecute { verb: &'static str, file: &'a OsStr },
    /// macOS and Linux: `program` (`open`, `xdg-open`) run with `arg` as its
    /// one argument, never through a shell.
    Program {
        program: &'static str,
        arg: &'a OsStr,
    },
}

/// What this system is given to open `target`.
///
/// Not `explorer.exe` on Windows: it is a file manager, and it reads its
/// command line as fields cut at every comma and equals sign, so a web
/// address with a query string (`?code=…&state=…`) never reaches the browser
/// whole and Explorer opens a folder instead (issue #694).
pub fn handoff(target: &OsStr) -> Handoff<'_> {
    if cfg!(windows) {
        Handoff::ShellExecute {
            verb: "open",
            file: target,
        }
    } else if cfg!(target_os = "macos") {
        Handoff::Program {
            program: "open",
            arg: target,
        }
    } else {
        Handoff::Program {
            program: "xdg-open",
            arg: target,
        }
    }
}

/// Opens `target` in the app the system uses for it, and waits until the
/// system has handed it over (not for the app). So call it off the window's
/// thread: handing over can take a moment, and the window must not wait.
/// Only handing over can fail here: no system says whether the app opened it.
pub fn system_open(target: &OsStr) -> io::Result<()> {
    match handoff(target) {
        Handoff::ShellExecute { verb, file } => shell_execute(verb, file),
        Handoff::Program { program, arg } => std::process::Command::new(program)
            .arg(arg)
            .spawn()
            .map(drop),
    }
}

/// `text` as Windows' wide strings are: UTF-16, ended by a NUL.
#[cfg(windows)]
fn wide(text: &OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    text.encode_wide().chain(std::iter::once(0)).collect()
}

/// Asks Windows' opener (`ShellExecuteExW`) to `verb` the object `file`, on a
/// thread of its own, and waits for its answer.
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
fn shell_execute(verb: &str, file: &OsStr) -> io::Result<()> {
    use windows_sys::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    };
    use windows_sys::Win32::UI::Shell::{SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW};
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let verb = wide(OsStr::new(verb));
    let file = wide(file);
    std::thread::spawn(move || {
        // SAFETY: called once on this new thread with no reserved pointer.
        // A result of zero or above (S_OK, S_FALSE) means this thread must
        // uninitialize COM when done; a negative one means it must not.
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
        // SAFETY: `info` is sized as the function expects, and the strings
        // it points to are NUL-ended UTF-16 that outlive the call.
        let opened = if unsafe { ShellExecuteExW(&mut info) } != 0 {
            Ok(())
        } else {
            // Its reason is the thread's last error, read before anything
            // else can change it.
            Err(io::Error::last_os_error())
        };
        if com >= 0 {
            // SAFETY: balances the successful `CoInitializeEx` above, on the
            // same thread.
            unsafe { CoUninitialize() };
        }
        opened
    })
    .join()
    .unwrap_or_else(|_| Err(io::Error::other("the system's opener stopped")))
}

/// Only Windows is given its target this way ([`handoff`]).
#[cfg(not(windows))]
fn shell_execute(_verb: &str, _file: &OsStr) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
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
                    file: target
                },
                "{address}"
            );
            // What `ShellExecuteExW` is given is the address and nothing else:
            // one NUL, at the end.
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
                file: log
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
                arg: target
            }
        );
    }
}
