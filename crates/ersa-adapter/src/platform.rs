//! What differs by operating system on both sides of the adapter boundary
//! (ARCH-CORE-R07 keeps such code in modules named `platform`).
//!
//! [`path_key`] is how a host compares two spellings of one folder. Core
//! counts a backend's record as a folder's by it (FLOW-RESUME-SESSION-R40),
//! and an adapter joins records of one working folder by it
//! (PROTO-CLAUDE-CODE-STREAM-R93), so it sits here, in the crate both
//! depend on, written once. Records and folders are local files for now, so
//! this machine's rule is the host's.

/// The key two spellings of one path share. Windows file systems ignore
/// case, so `D:\Repo` and `d:\repo` are one folder; separators are unified
/// too, since git writes `D:/repo`; and a trailing separator is dropped.
#[cfg(windows)]
pub fn path_key(path: &str) -> String {
    let unified = path.replace('/', "\\");
    unified.trim_end_matches('\\').to_lowercase()
}

/// The key two spellings of one path share. Unix file systems are case
/// sensitive, so only a trailing separator is dropped.
#[cfg(unix)]
pub fn path_key(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() { "/" } else { trimmed }.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn path_keys_ignore_case_and_separators() {
        assert_eq!(path_key(r"D:\Repo\"), path_key("d:/repo"));
        assert_ne!(path_key(r"D:\repo"), path_key(r"D:\repo2"));
    }

    #[cfg(unix)]
    #[test]
    fn path_keys_keep_case() {
        assert_eq!(path_key("/srv/repo/"), "/srv/repo");
        assert_ne!(path_key("/srv/Repo"), path_key("/srv/repo"));
        assert_eq!(path_key("/"), "/");
    }
}
