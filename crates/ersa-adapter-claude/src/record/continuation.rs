//! Which records carry a conversation on from another
//! (PROTO-CLAUDE-CODE-STREAM, Session record; R93 to R95; ADR 0042).
//!
//! The CLI sometimes carries one conversation on under a new record and
//! leaves the earlier one where it was. Claude Desktop shows such records as
//! one session, and so does Ersa. Nothing names the link outright, but a
//! record the CLI started to carry a compacted conversation on begins with a
//! shape no other recorded record has: ahead of its first conversation entry
//! it holds a `derived-from` entry and a `system/compact_boundary` entry,
//! both stamped with the record's own session id, and that `derived-from`
//! entry names the records it carries on in `sessions[].id`. A fork copies
//! its original's entries under the original's id, or starts with a
//! boundary and no `derived-from`, so it never has the shape.
//!
//! Everything here is Claude Code's alone: the shared listing learns only
//! each record's earlier records.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read};
use std::path::Path;

use serde_json::Value;
use time::OffsetDateTime;

use super::is_session_id;
use crate::platform::folder_key;

/// How far into a record the shape is looked for (R93): 1 MB. A record that
/// continues nothing has its first conversation entry on its first or second
/// line, so the scan stops long before this; the bound keeps a listing from
/// ever reading a whole long file.
pub(super) const SHAPE_LIMIT: u64 = 1024 * 1024;

/// What the start of a record says of where it ran and what it carries on.
#[derive(Debug, Default)]
pub(super) struct Head {
    /// The `cwd` of the first entry that names one: the working folder the
    /// record's own entries name (R92).
    pub cwd: Option<String>,
    /// The `entrypoint` of that same entry, which tells an SDK run (R79).
    pub entrypoint: Option<String>,
    /// The session ids the record continues (R93): empty unless it has the
    /// shape.
    pub continues: BTreeSet<String>,
}

/// Reads the start of record `own_id`'s file at `path`, line by line, up to
/// its first conversation entry (a `user` or `assistant` entry that is not a
/// subagent's) and, while no entry has named a working folder yet, on as far
/// as [`SHAPE_LIMIT`]. A line the limit cuts is not read.
pub(super) fn read_head(path: &Path, own_id: &str) -> io::Result<Head> {
    let mut reader = BufReader::new(File::open(path)?.take(SHAPE_LIMIT));
    let mut head = Head::default();
    // What the shape needs, gathered ahead of the first conversation entry:
    // the ids its own `derived-from` entries name, and whether it holds a
    // compaction boundary of its own.
    let mut named = BTreeSet::new();
    let mut boundary = false;
    let mut in_conversation = false;
    let mut read = 0u64;
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = reader.read_until(b'\n', &mut line)?;
        if n == 0 {
            break;
        }
        read += n as u64;
        // A last line without its newline is cut when the limit stopped the
        // read, and otherwise is the file's last line (complete, or still
        // being written, when it fails to parse below).
        if !line.ends_with(b"\n") && read >= SHAPE_LIMIT {
            break;
        }
        let Ok(entry) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        if head.cwd.is_none()
            && let Some(cwd) = entry.get("cwd").and_then(Value::as_str)
        {
            head.cwd = Some(cwd.to_string());
            head.entrypoint = entry
                .get("entrypoint")
                .and_then(Value::as_str)
                .map(String::from);
        }
        if !in_conversation {
            if is_conversation(&entry) {
                in_conversation = true;
            } else if stamped(&entry, own_id) {
                match kind(&entry) {
                    ("derived-from", _) => named.extend(sessions_named(&entry, own_id)),
                    ("system", Some("compact_boundary")) => boundary = true,
                    _ => {}
                }
            }
        }
        if in_conversation && head.cwd.is_some() {
            break;
        }
    }
    // Both marks, stamped with the record's own id and ahead of the
    // conversation, or the record continues nothing. With no `derived-from`
    // entry there is nothing named.
    if boundary {
        head.continues = named;
    }
    Ok(head)
}

/// An entry's `type`, and its `subtype` when it has one.
fn kind(entry: &Value) -> (&str, Option<&str>) {
    (
        entry.get("type").and_then(Value::as_str).unwrap_or(""),
        entry.get("subtype").and_then(Value::as_str),
    )
}

/// Whether `entry` is part of the conversation: a `user` or `assistant`
/// entry that is not a subagent's (`isSidechain`).
fn is_conversation(entry: &Value) -> bool {
    matches!(kind(entry).0, "user" | "assistant")
        && entry.get("isSidechain").and_then(Value::as_bool) != Some(true)
}

/// Whether `entry` carries the record's own id as `sessionId`. A fork
/// Claude Desktop made copies its original's entries under the original's id.
fn stamped(entry: &Value, own_id: &str) -> bool {
    entry.get("sessionId").and_then(Value::as_str) == Some(own_id)
}

/// The session ids a `derived-from` entry names as `sessions[].id`. An item
/// naming the record itself names nothing, and a value that is no session id
/// is not one.
fn sessions_named<'a>(entry: &'a Value, own_id: &'a str) -> impl Iterator<Item = String> + 'a {
    entry
        .get("sessions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| item.get("id")?.as_str())
        .filter(move |id| *id != own_id && is_session_id(id))
        .map(String::from)
}

/// One record file of a directory, as far as the listing read it.
#[derive(Debug)]
pub(super) struct Record {
    /// The working folder its own entries name; `None` when the start of
    /// the file names none.
    pub cwd: Option<String>,
    /// The records it continues (R93).
    pub continues: BTreeSet<String>,
    /// When it was last active (R42); `None` when that can't be read.
    pub last_activity: Option<OffsetDateTime>,
}

/// The earlier records of record `of` (R94): every session id it continues,
/// directly or through records of its working folder that it continues in
/// turn, apart from a record of the folder that was not last active before
/// it, whose last activity can't be read, or that ran in another folder or
/// names none (R93): folders compare as the host compares them.
/// None at all when `of`'s own last activity can't be read.
///
/// `records` holds every record file of the directory by session id, `None`
/// for one that could not be read. An id it does not hold names a record the
/// folder no longer holds (the CLI's retention removed it), which is an
/// earlier record too.
///
/// The walk goes on only through records that are earlier records
/// themselves: what a newer record, an unreadable one or another folder's
/// continues is not `of`'s to claim, so the rule never joins more than the
/// marks show.
pub(super) fn earlier_records(
    of: &str,
    records: &HashMap<String, Option<Record>>,
) -> BTreeSet<String> {
    let mut earlier = BTreeSet::new();
    let Some(Some(record)) = records.get(of) else {
        return earlier;
    };
    let Some(active) = record.last_activity else {
        return earlier;
    };
    let mut seen: HashSet<&str> = HashSet::from([of]);
    let mut to_visit: Vec<&str> = record.continues.iter().map(String::as_str).collect();
    while let Some(id) = to_visit.pop() {
        if !seen.insert(id) {
            continue;
        }
        match records.get(id) {
            // The folder no longer holds it.
            None => {
                earlier.insert(id.to_string());
            }
            // Held but unreadable: neither earlier nor walked through.
            Some(None) => {}
            Some(Some(other)) => {
                // A record that names no working folder is of no folder.
                let same_folder = match (&other.cwd, &record.cwd) {
                    (Some(a), Some(b)) => folder_key(a) == folder_key(b),
                    _ => false,
                };
                let before = other.last_activity.is_some_and(|at| at < active);
                if same_folder && before {
                    earlier.insert(id.to_string());
                    to_visit.extend(other.continues.iter().map(String::as_str));
                }
            }
        }
    }
    earlier
}
