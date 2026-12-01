//! The change for existing installs (FLOW-RESUME-SESSION-R31): before
//! migration 16 drops the mark of a session an earlier Core stored from the
//! backend's records, this decides which of those sessions Core keeps.
//!
//! An earlier Core added to `session.list` every conversation a backend
//! recorded for a project's folders, and stored a row for each, marked
//! `started_elsewhere`. Ersa now lists only its own sessions (ADR 0045), so
//! the first start on such a store keeps the ones the person made their own
//! and forgets the rest. Forgetting is deleting the row and nothing else:
//! the backend's record stays, and the session is offered on the Resume list
//! (`session.list_outside`) while its workspace is `ready`.
//!
//! Runs inside migration 16's transaction, so it runs exactly once, and once
//! the mark is gone every session Core holds is treated alike.

use std::collections::HashSet;

use rusqlite::Transaction;

use super::Result;

/// What the app log says of a stored session, by its Ersa id: whether it
/// holds a fact for it. Core passes `|_| true` when the app log could not be
/// read whole, so that a session Ersa ran is never forgotten for a fact the
/// read missed.
pub type HasFacts<'a> = &'a dyn Fn(&str) -> bool;

/// One stored session, as the change weighs it.
struct Weighed {
    id: String,
    workspace_id: String,
    /// The workspace is isolated (not a project's root folder).
    isolated: bool,
    /// Stored from the backend's records by an earlier Core.
    listed: bool,
    /// Pinned, in a section or unseen: the person's own marks.
    marked: bool,
}

/// Forgets each session an earlier Core stored from the backend's records
/// that R31 does not keep, and returns how many it forgot.
///
/// Kept: every session Ersa started, forked or brought in (never read past
/// its workspace); a listed one that is pinned, in a section or unseen, or
/// that the app log holds a fact for; and a listed one in an isolated
/// workspace that none of those refers to, so the change leaves no workspace
/// a leftover for the sweep to take. When several listed sessions share such
/// a workspace, every one of them is kept: nothing tells which one to keep,
/// and keeping is the side a person can undo.
pub(super) fn forget_sessions_only_listed(tx: &Transaction, has_facts: HasFacts) -> Result<usize> {
    let mut stmt = tx.prepare(
        "SELECT s.id, s.workspace_id, w.kind = 'isolated', s.started_elsewhere,
                s.pinned = 1 OR s.section_id IS NOT NULL OR s.unseen = 1
         FROM sessions s JOIN workspaces w ON w.id = s.workspace_id",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(Weighed {
            id: row.get(0)?,
            workspace_id: row.get(1)?,
            isolated: row.get(2)?,
            listed: row.get(3)?,
            marked: row.get(4)?,
        })
    })?;
    let sessions = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);

    // First pass: the sessions kept whatever else is stored, and the
    // workspaces they refer to.
    let kept_by_itself = |s: &Weighed| !s.listed || s.marked || has_facts(&s.id);
    let referred: HashSet<&str> = sessions
        .iter()
        .filter(|s| kept_by_itself(s))
        .map(|s| s.workspace_id.as_str())
        .collect();
    // Second pass: of the rest, one in an isolated workspace none of those
    // refers to stays too; every other one is forgotten.
    let forgotten: Vec<&str> = sessions
        .iter()
        .filter(|s| !kept_by_itself(s))
        .filter(|s| !(s.isolated && !referred.contains(s.workspace_id.as_str())))
        .map(|s| s.id.as_str())
        .collect();
    for id in &forgotten {
        tx.execute("DELETE FROM sessions WHERE id = ?1", [id])?;
    }
    let listed = sessions.iter().filter(|s| s.listed).count();
    tracing::info!(
        listed,
        forgotten = forgotten.len(),
        "forgot the sessions an earlier Core only listed from the backend's records"
    );
    Ok(forgotten.len())
}
