//! What differs by operating system in this adapter (ARCH-CORE-R07 keeps
//! such code in modules named `platform`).

/// `path`, as the server spells it, in the host's own form
/// (PROTO-ANTIGRAVITY-ACP-R13). On Windows the server gives a call's input
/// as `C:\repo`, and its end, its title and the session list as `/C:/repo`,
/// the path part of a `file:` address.
#[cfg(windows)]
pub(crate) fn host_path(path: &str) -> String {
    let path = match path.as_bytes() {
        [b'/', drive, b':', ..] if drive.is_ascii_alphabetic() => &path[1..],
        _ => path,
    };
    path.replace('/', "\\")
}

/// On Unix the two spellings are one.
#[cfg(unix)]
pub(crate) fn host_path(path: &str) -> String {
    path.to_string()
}
