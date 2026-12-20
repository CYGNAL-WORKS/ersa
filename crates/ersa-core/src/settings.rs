//! User settings: one JSON object, stored in the database and changed by JSON
//! merge patches (`PROTO-CORE-API`, Settings).
//!
//! Settings Core reads itself have an accessor here that applies the default,
//! so the default lives in one place. `settings.get` returns only what the
//! user has set; defaults are not written into the object.

use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

/// Applies a JSON merge patch (RFC 7386) to `target`.
///
/// For each key of an object patch: `null` removes the key, an object merges
/// recursively, and anything else replaces the value. A patch that is not an
/// object replaces `target` entirely.
pub fn merge_patch(target: &mut Value, patch: &Value) {
    let Value::Object(patch) = patch else {
        *target = patch.clone();
        return;
    };
    if !target.is_object() {
        *target = Value::Object(Map::new());
    }
    let Value::Object(target) = target else {
        unreachable!("target was just made an object")
    };
    for (key, value) in patch {
        if value.is_null() {
            target.remove(key);
        } else {
            merge_patch(target.entry(key.clone()).or_insert(Value::Null), value);
        }
    }
}

/// Checks the settings Core understands have the right types, so a bad patch
/// is refused before it is stored rather than failing later.
pub fn validate(settings: &Map<String, Value>) -> Result<(), String> {
    if let Some(workspaces) = settings.get("workspaces") {
        let Some(workspaces) = workspaces.as_object() else {
            return Err("workspaces must be an object".into());
        };
        if let Some(root) = workspaces.get("root") {
            match root.as_str() {
                Some(root) if Path::new(root).is_absolute() => {}
                _ => return Err("workspaces.root must be an absolute path".into()),
            }
        }
    }
    if let Some(sessions) = settings.get("sessions") {
        let Some(sessions) = sessions.as_object() else {
            return Err("sessions must be an object".into());
        };
        // Null never reaches here: the merge removed the key, which is
        // Never (PROTO-CORE-API-R126).
        if let Some(days) = sessions.get("archive_inactive_days")
            && days_offered(days).is_none()
        {
            return Err(format!(
                "sessions.archive_inactive_days must be one of {ARCHIVE_INACTIVE_DAYS:?}"
            ));
        }
    }
    Ok(())
}

/// The numbers of days Archive inactive sessions offers besides Never
/// (FLOW-CLEAN-UP Step 4, as Claude Desktop offers them).
pub const ARCHIVE_INACTIVE_DAYS: [u64; 5] = [1, 2, 7, 14, 30];

/// `value` as one of [`ARCHIVE_INACTIVE_DAYS`]. A JSON integer only: `7.0`
/// and `"7"` are not one of them.
fn days_offered(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .filter(|days| ARCHIVE_INACTIVE_DAYS.contains(days))
}

/// `sessions.archive_inactive_days`: after how many days without activity
/// the sweep archives a session (FLOW-CLEAN-UP-R10). `None`, the default,
/// is Never: the sweep archives none.
pub fn archive_inactive_days(settings: &Map<String, Value>) -> Option<u64> {
    settings
        .get("sessions")
        .and_then(|s| s.get("archive_inactive_days"))
        .and_then(days_offered)
}

/// `workspaces.root`: the folder the user chose for workspaces, under which
/// each project's new worktrees go in `<root>/<project name>`. `None`, the
/// default, puts them in the project's own `.ersa/worktrees` instead
/// (PROTO-CORE-API-R195, ADR 0056).
pub fn workspaces_root(settings: &Map<String, Value>) -> Option<PathBuf> {
    settings
        .get("workspaces")
        .and_then(|w| w.get("root"))
        .and_then(Value::as_str)
        .map(PathBuf::from)
}

/// A project's worktrees folder (the glossary's term), where its new
/// isolated workspaces go, each at `<folder>/<workspace id>`.
///
/// Split in two so callers can resolve links in `base`, which exists
/// (Ersa's own choice of folder, or the project's), and never in `within`,
/// which Ersa makes and which a link must not lead out of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreesFolder {
    /// `workspaces.root` when set, else the project's own folder.
    pub base: PathBuf,
    /// The rest of the way: `<project name>` under a set root, else
    /// `.ersa/worktrees`.
    pub within: PathBuf,
    /// Whether the folder is under a set `workspaces.root`, where projects
    /// of one name share it.
    pub under_root: bool,
}

impl WorktreesFolder {
    /// The whole path, `base` and `within` joined.
    pub fn path(&self) -> PathBuf {
        self.base.join(&self.within)
    }
}

/// The worktrees folder of the project at `project_path` named
/// `project_name`, as the settings say now (PROTO-CORE-API-R195).
pub fn worktrees_folder(
    settings: &Map<String, Value>,
    project_path: &str,
    project_name: &str,
) -> WorktreesFolder {
    match workspaces_root(settings) {
        Some(root) => WorktreesFolder {
            base: root,
            within: PathBuf::from(project_name),
            under_root: true,
        },
        None => WorktreesFolder {
            base: PathBuf::from(project_path),
            within: Path::new(".ersa").join("worktrees"),
            under_root: false,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The examples from RFC 7386, appendix A.
    #[test]
    fn rfc_7386_examples() {
        let cases = [
            (json!({"a":"b"}), json!({"a":"c"}), json!({"a":"c"})),
            (json!({"a":"b"}), json!({"b":"c"}), json!({"a":"b","b":"c"})),
            (json!({"a":"b"}), json!({"a":null}), json!({})),
            (
                json!({"a":"b","b":"c"}),
                json!({"a":null}),
                json!({"b":"c"}),
            ),
            (json!({"a":["b"]}), json!({"a":"c"}), json!({"a":"c"})),
            (json!({"a":"c"}), json!({"a":["b"]}), json!({"a":["b"]})),
            (
                json!({"a":{"b":"c"}}),
                json!({"a":{"b":"d","c":null}}),
                json!({"a":{"b":"d"}}),
            ),
            (json!({"a":[{"b":"c"}]}), json!({"a":[1]}), json!({"a":[1]})),
            (json!(["a", "b"]), json!(["c", "d"]), json!(["c", "d"])),
            (json!({"a":"b"}), json!(["c"]), json!(["c"])),
            (json!({"a":"foo"}), json!(null), json!(null)),
            (json!({"a":"foo"}), json!("bar"), json!("bar")),
            (json!({"e":null}), json!({"a":1}), json!({"e":null,"a":1})),
            (json!([1, 2]), json!({"a":"b","c":null}), json!({"a":"b"})),
            (
                json!({}),
                json!({"a":{"bb":{"ccc":null}}}),
                json!({"a":{"bb":{}}}),
            ),
        ];
        for (mut target, patch, expected) in cases {
            merge_patch(&mut target, &patch);
            assert_eq!(target, expected, "patch {patch}");
        }
    }

    /// Unset, a project's worktrees go in its own `.ersa/worktrees`; set,
    /// in `<root>/<project name>`.
    // verifies: PROTO-CORE-API-R195
    #[test]
    fn worktrees_go_in_the_project_unless_a_root_is_set() {
        let unset = worktrees_folder(&Map::new(), "/repos/app", "app");
        assert_eq!(workspaces_root(&Map::new()), None);
        assert_eq!(unset.path(), Path::new("/repos/app/.ersa/worktrees"));
        assert_eq!(unset.base, PathBuf::from("/repos/app"));
        assert!(!unset.under_root);
        let set = json!({ "workspaces": { "root": "/elsewhere" } });
        let set = set.as_object().unwrap();
        assert_eq!(workspaces_root(set), Some(PathBuf::from("/elsewhere")));
        let under = worktrees_folder(set, "/repos/app", "app");
        assert_eq!(under.path(), Path::new("/elsewhere/app"));
        assert_eq!(under.base, PathBuf::from("/elsewhere"));
        assert!(under.under_root);
    }

    #[test]
    fn a_relative_root_is_invalid() {
        let bad = json!({ "workspaces": { "root": "relative/dir" } });
        assert!(validate(bad.as_object().unwrap()).is_err());
        let bad = json!({ "workspaces": 3 });
        assert!(validate(bad.as_object().unwrap()).is_err());
    }
}
