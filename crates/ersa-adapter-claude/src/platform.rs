//! Platform code: whether a process is still running, for the CLI's
//! live-session registry, and when two spellings name one folder
//! (ARCH-CORE-R07 keeps Windows-only code in modules named `platform`).
//!
//! Each platform asks its own kernel: nothing here starts a process or reads
//! another program's output.

/// Whether process `pid` is running. A process that exists but belongs to
/// someone Ersa may not inspect still counts as running, as does one that
/// cannot be inspected for any reason other than not existing.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn is_running(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_INVALID_PARAMETER, GetLastError, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, WaitForSingleObject,
    };

    // Pid 0 is the System Idle Process, never a CLI.
    if pid == 0 {
        return false;
    }
    // SAFETY: a plain query; a null result is checked below.
    let process = unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        )
    };
    if process.is_null() {
        // No such process gives ERROR_INVALID_PARAMETER. Anything else (access
        // denied for an elevated or another user's process, say) means it may
        // exist, and a registry check would rather warn than miss it.
        // SAFETY: reads this thread's last error, set by the call above.
        return unsafe { GetLastError() } != ERROR_INVALID_PARAMETER;
    }
    // A process object outlives its process while handles to it are open,
    // so opening it is not enough: it is running until it is signalled.
    // SAFETY: `process` is the handle opened above, with SYNCHRONIZE access.
    let running = unsafe { WaitForSingleObject(process, 0) } == WAIT_TIMEOUT;
    // SAFETY: closed once.
    unsafe { CloseHandle(process) };
    running
}

/// Whether process `pid` is running. A process that exists but belongs to
/// someone Ersa may not signal still counts as running.
#[cfg(unix)]
#[allow(unsafe_code)]
pub fn is_running(pid: u32) -> bool {
    // Pid 0 would signal this process group, and a pid above i32::MAX would
    // wrap to a negative one, which signals a group; neither names a process.
    let Ok(pid) = libc::pid_t::try_from(pid) else {
        return false;
    };
    if pid <= 0 {
        return false;
    }
    // Signal 0 checks that the process exists without sending anything.
    // SAFETY: `kill` with signal 0 has no effect beyond the check.
    if unsafe { libc::kill(pid, 0) } == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

/// The key two spellings of one folder share, as the records' host compares
/// folders (PROTO-CLAUDE-CODE-STREAM-R93): Windows file systems ignore case,
/// so `D:\Repo` and `d:\repo` are one folder, and `/` is taken as `\`,
/// since git writes `D:/repo`; a trailing separator is dropped. Records are
/// read from this machine's files for now, so this machine's rule is the
/// host's. The same rule as Core's `platform::path_key`, which counts a
/// record as a folder's; keep the two alike.
#[cfg(windows)]
pub fn folder_key(path: &str) -> String {
    let unified = path.replace('/', "\\");
    unified.trim_end_matches('\\').to_lowercase()
}

/// The key two spellings of one folder share: Unix file systems are case
/// sensitive, so only a trailing separator is dropped. The same rule as
/// Core's `platform::path_key`.
#[cfg(unix)]
pub fn folder_key(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() { "/" } else { trimmed }.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_process_is_running() {
        assert!(is_running(std::process::id()));
    }

    #[test]
    fn pids_that_name_no_process_are_not() {
        assert!(!is_running(0));
        assert!(!is_running(u32::MAX));
        // Far above Linux's highest pid (2^22); Windows ignores a pid's low
        // two bits and reads it as 0x3FFF_FFFC, far beyond any it hands out.
        // (A pid from an exited child could be reused before the check.)
        assert!(!is_running(0x3FFF_FFFF));
    }
}
