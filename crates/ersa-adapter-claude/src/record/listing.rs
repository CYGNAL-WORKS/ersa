//! Listing a directory's sessions from their records
//! (PROTO-CLAUDE-CODE-STREAM-R16).
//!
//! A record grows with every turn and can run to many megabytes, and a list
//! may cover hundreds of them, so only the head and the tail of each file are
//! read: the first prompt is near the start, and titles and the latest prompt
//! are appended, so the newest are near the end.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use ersa_adapter::{ListedRecord, RecordedSettings};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use super::continuation::{Record, earlier_records, read_head};
use super::settings::settings;
use super::{is_session_id, project_dir};
use crate::wire::{ContentBlock, MessageContent, RecordEntry, RecordUser};

/// How much of each end of a record is read.
pub(super) const CHUNK: u64 = 64 * 1024;

/// The longest title, in characters, its ellipsis included; a prompt can be
/// pages long. It is also the longest a session can be renamed to, which the
/// adapter states as its title rules.
pub(crate) const MAX_TITLE_CHARS: usize = 200;

/// A directory's sessions, and what could not be read, so a caller can say
/// that some sessions are missing rather than show a shorter list as whole.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SessionList {
    /// Most recently changed first.
    pub sessions: Vec<SessionSummary>,
    /// Records that could not be read (locked, access denied, vanished while
    /// being read). The directory itself is listed when an entry of it could
    /// not be read.
    pub unreadable: Vec<PathBuf>,
}

/// One session in a directory's list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionSummary {
    /// The CLI's session id, which `--resume` takes.
    pub session_id: String,
    /// The latest `custom-title`, else the latest `ai-title`, else the last
    /// prompt, else the first prompt; `None` when the record has none of them.
    pub title: Option<String>,
    /// When the record last changed.
    pub modified: Option<SystemTime>,
    /// When the session began: the `timestamp` of the record's first entry
    /// that has one, as the record gives it.
    pub created_at: Option<String>,
    /// The model, effort and permission mode the tail holds; a value only
    /// the rest of the record holds is none (PROTO-CLAUDE-CODE-STREAM-R59).
    pub settings: RecordedSettings,
    /// The `timestamp` of the latest `user` or `assistant` entry in the
    /// tail, as the record gives it; `None` when the tail holds none
    /// (PROTO-CLAUDE-CODE-STREAM-R42).
    pub last_activity_at: Option<String>,
}

/// The sessions the CLI recorded for working directory `cwd`. A directory
/// with no records lists nothing; a directory that cannot be read is an error;
/// a record that cannot be read is named in [`SessionList::unreadable`].
pub fn list_sessions(claude_home: &Path, cwd: &str) -> io::Result<SessionList> {
    let dir = project_dir(claude_home, cwd);
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(SessionList::default()),
        Err(e) => return Err(e),
    };
    let mut list = SessionList::default();
    for entry in entries {
        let Ok(entry) = entry else {
            list.unreadable.push(dir.clone());
            continue;
        };
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|n| n.strip_suffix(".jsonl")) else {
            continue;
        };
        // The directory also holds other files and per-session folders; a
        // record is named by its session id.
        if !is_session_id(id) {
            continue;
        }
        let path = entry.path();
        let metadata = match entry.metadata() {
            // A folder or link named like a record is not one.
            Ok(metadata) if !metadata.is_file() => continue,
            Ok(metadata) => metadata,
            Err(_) => {
                list.unreadable.push(path);
                continue;
            }
        };
        match read_ends(&path) {
            Ok(ends) => list.sessions.push(SessionSummary {
                session_id: id.to_string(),
                title: ends.title(),
                modified: metadata.modified().ok(),
                settings: settings(&ends.tail),
                last_activity_at: last_activity(&ends.tail),
                created_at: ends.created_at,
            }),
            // The CLI's retention deleted it since the directory was read.
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(_) => list.unreadable.push(path),
        }
    }
    list.sessions.sort_by(|a, b| {
        b.modified
            .cmp(&a.modified)
            .then_with(|| a.session_id.cmp(&b.session_id))
    });
    list.unreadable.sort();
    list.unreadable.dedup();
    Ok(list)
}

/// The records the CLI filed under working directory `cwd`'s directory, each
/// with the working directory the record itself names: the directory's name
/// is lossy (`D:\a-b` and `D:\a\b` share one), so a caller tells the two
/// apart by it (PROTO-CLAUDE-CODE-STREAM-R92). The start of each record is
/// read up to its first conversation entry, for that working directory and
/// for the records it continues (R93), and its tail for its last activity; a
/// record that names no working directory there is left out. A record of a
/// run the CLI's own list hides (an SDK entrypoint) is left out (R79). So is
/// every earlier record of another record read, and each record listed names
/// its own (R94, R95). A directory with no records lists nothing; a directory that cannot
/// be read is an error; a record that cannot be read is left out.
pub fn list_records(claude_home: &Path, cwd: &str) -> io::Result<Vec<ListedRecord>> {
    let dir = project_dir(claude_home, cwd);
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    // Every record file of the directory by session id, `None` for one that
    // could not be read: it is still the folder's, so it is never taken for
    // a record the CLI's retention removed.
    let mut records: HashMap<String, Option<Record>> = HashMap::new();
    // The ones to list, each with its working directory.
    let mut listed: Vec<(String, String)> = Vec::new();
    // An entry or record that cannot be read is left out: a caller that
    // misses a session it listed before asks for it by id, which tells a
    // record gone (the CLI's retention) from one it could not read.
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|n| n.strip_suffix(".jsonl")) else {
            continue;
        };
        // Other files and per-session folders share the directory; a
        // record is a plain file named by its session id.
        if !is_session_id(id) || !entry.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        let path = entry.path();
        let head = match read_head(&path, id) {
            Ok(head) => head,
            // The CLI's retention deleted it since the directory was read.
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => {
                records.insert(id.to_string(), None);
                continue;
            }
        };
        // A run the SDK made with no one at the keyboard: the CLI's own
        // list hides it, and so does Ersa's (PROTO-CLAUDE-CODE-STREAM-R79).
        let hidden = head.entrypoint.as_deref().is_some_and(is_sdk);
        // A record that names no folder yet cannot be placed in one.
        if let (Some(cwd), false) = (&head.cwd, hidden) {
            listed.push((id.to_string(), cwd.clone()));
        }
        records.insert(
            id.to_string(),
            Some(Record {
                cwd: head.cwd,
                continues: head.continues,
                // A tail that can't be read gives no last activity, which
                // only keeps the record out of any conversation.
                last_activity: tail_entries(&path)
                    .ok()
                    .and_then(|tail| last_activity(&tail))
                    .and_then(|at| OffsetDateTime::parse(&at, &Rfc3339).ok()),
            }),
        );
    }
    // Every record that is an earlier record of another record read is left
    // out (R94), whether or not that other is listed itself, and each one
    // listed names its own earlier records (R95).
    let earlier: HashSet<String> = records
        .keys()
        .flat_map(|id| earlier_records(id, &records))
        .collect();
    let mut with_earlier: Vec<ListedRecord> = listed
        .into_iter()
        .filter(|(id, _)| !earlier.contains(id))
        .map(|(backend_session_id, cwd)| ListedRecord {
            earlier_records: earlier_records(&backend_session_id, &records)
                .into_iter()
                .collect(),
            backend_session_id,
            cwd,
        })
        .collect();
    with_earlier.sort_by(|a, b| a.backend_session_id.cmp(&b.backend_session_id));
    Ok(with_earlier)
}

/// The entrypoints of runs the CLI's own session list hides.
fn is_sdk(entrypoint: &str) -> bool {
    matches!(entrypoint, "sdk-cli" | "sdk-ts" | "sdk-py")
}

/// The summary of one session, read from the head and tail of its record
/// like a list's ([`super::find_record`] finds the record). `None` when the
/// session has no record.
pub fn summarize_session(
    claude_home: &Path,
    cwd: &str,
    session_id: &str,
) -> io::Result<Option<SessionSummary>> {
    let Some(path) = super::find_record(claude_home, cwd, session_id)? else {
        return Ok(None);
    };
    let modified = fs::metadata(&path)?.modified().ok();
    let ends = match read_ends(&path) {
        Ok(ends) => ends,
        // The CLI's retention deleted it since it was found.
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    Ok(Some(SessionSummary {
        session_id: session_id.to_string(),
        title: ends.title(),
        modified,
        settings: settings(&ends.tail),
        last_activity_at: last_activity(&ends.tail),
        created_at: ends.created_at,
    }))
}

/// The complete entries in the first and last `CHUNK` bytes of a record. A
/// line cut by either boundary is dropped; a line the CLI is still writing
/// fails to parse and is dropped too. When the file is shorter than two
/// chunks the two overlap, which only repeats entries.
struct Ends {
    head: Vec<RecordEntry>,
    tail: Vec<RecordEntry>,
    /// The first `timestamp` in the head.
    created_at: Option<String>,
}

fn read_ends(path: &Path) -> io::Result<Ends> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();

    let mut head = Vec::new();
    (&mut file).take(CHUNK).read_to_end(&mut head)?;
    if head.len() as u64 >= len {
        // The whole file fits in one chunk.
        let entries = entries(&head, false, false);
        return Ok(Ends {
            head: entries.clone(),
            tail: entries,
            created_at: first_timestamp(&head),
        });
    }

    Ok(Ends {
        head: entries(&head, false, true),
        tail: read_tail(&mut file, len)?,
        created_at: first_timestamp(&head),
    })
}

/// The entries of the complete lines in the last `CHUNK` bytes of the record
/// at `path`.
fn tail_entries(path: &Path) -> io::Result<Vec<RecordEntry>> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    read_tail(&mut file, len)
}

/// The entries of the complete lines in the last `CHUNK` bytes of `file`,
/// which is `len` bytes long.
fn read_tail(file: &mut File, len: u64) -> io::Result<Vec<RecordEntry>> {
    // Start one byte early, so the first line can be told apart from a cut
    // one: it is complete only when that byte ends the line before it.
    let start = len.saturating_sub(CHUNK + 1);
    file.seek(SeekFrom::Start(start))?;
    let mut tail = Vec::new();
    file.take(CHUNK + 1).read_to_end(&mut tail)?;
    Ok(entries(&tail, start > 0, false))
}

/// The `timestamp` of the first complete line in `head` that has one. Read
/// from the raw JSON: the first entries are snapshots and other kinds the
/// typed entries do not keep.
fn first_timestamp(head: &[u8]) -> Option<String> {
    head.split(|b| *b == b'\n')
        .filter_map(|line| serde_json::from_slice::<serde_json::Value>(line).ok())
        .find_map(|entry| entry.get("timestamp")?.as_str().map(String::from))
}

/// The `timestamp` of the latest `user` or `assistant` entry in `tail`
/// (PROTO-CLAUDE-CODE-STREAM-R42): the conversation, not the titles, prompts
/// and notes the CLI appends beside it. Entries are not written in time
/// order, so the latest is found by time; a time that does not parse is
/// skipped. The record's own spelling of it is kept.
fn last_activity(tail: &[RecordEntry]) -> Option<String> {
    tail.iter()
        .filter_map(|entry| match entry {
            RecordEntry::User(user) => user.timestamp.as_deref(),
            RecordEntry::Assistant(reply) => reply.timestamp.as_deref(),
            _ => None,
        })
        .filter_map(|at| Some((OffsetDateTime::parse(at, &Rfc3339).ok()?, at)))
        // `max_by_key` keeps the last of equals: of two entries stamped
        // alike, the one written later.
        .max_by_key(|(time, _)| *time)
        .map(|(_, at)| at.to_string())
}

/// The entries of the complete lines in `bytes`, skipping the first segment
/// (cut, or the byte before a line) and the last (possibly cut) as asked.
pub(super) fn entries(bytes: &[u8], skip_first: bool, skip_last: bool) -> Vec<RecordEntry> {
    let mut lines: Vec<&[u8]> = bytes.split(|b| *b == b'\n').collect();
    if skip_last {
        lines.pop();
    }
    let lines = if skip_first {
        &lines[1.min(lines.len())..]
    } else {
        &lines[..]
    };
    lines
        .iter()
        // A chunk boundary can split a character; only cut lines hold one.
        .filter_map(|line| std::str::from_utf8(line).ok())
        .filter(|line| !line.trim().is_empty())
        .filter_map(|line| RecordEntry::from_line(line).ok())
        .collect()
}

impl Ends {
    fn title(&self) -> Option<String> {
        // Latest first: the tail from its end, then the head from its end.
        let newest_first = || self.tail.iter().rev().chain(self.head.iter().rev());
        let custom = newest_first().find_map(|entry| match entry {
            RecordEntry::CustomTitle(t) => non_empty(&t.custom_title),
            _ => None,
        });
        let ai = || {
            newest_first().find_map(|entry| match entry {
                RecordEntry::AiTitle(t) => non_empty(&t.ai_title),
                _ => None,
            })
        };
        // The CLI appends a `last-prompt` entry after each prompt; the prompt
        // itself serves where that entry is missing.
        let last_prompt = || {
            self.tail.iter().rev().find_map(|entry| match entry {
                RecordEntry::LastPrompt(p) => p.last_prompt.as_deref().and_then(non_empty),
                RecordEntry::User(user) => prompt(user),
                _ => None,
            })
        };
        let first_prompt = || {
            self.head.iter().find_map(|entry| match entry {
                RecordEntry::User(user) => prompt(user),
                _ => None,
            })
        };
        custom
            .or_else(ai)
            .or_else(last_prompt)
            .or_else(first_prompt)
            .map(|title| one_line(&title))
    }
}

/// The text of a prompt someone typed: not a tool result, and not text the
/// CLI added itself.
fn prompt(user: &RecordUser) -> Option<String> {
    if user.is_from_cli() {
        return None;
    }
    match &user.message.content {
        MessageContent::Text(text) => non_empty(text),
        MessageContent::Blocks(blocks) => {
            if blocks
                .iter()
                .any(|block| matches!(block, ContentBlock::ToolResult { .. }))
            {
                return None;
            }
            // Its images and list of attachments are not its words: a prompt
            // of attachments alone titles nothing (PROTO-CLAUDE-CODE-STREAM-R27).
            crate::attachments::split_blocks(blocks)
                .0
                .as_deref()
                .and_then(non_empty)
        }
    }
}

/// A title fit for one line of a list: whitespace runs, line breaks included,
/// become one space, and a long one is cut with an ellipsis.
fn one_line(title: &str) -> String {
    let flat = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= MAX_TITLE_CHARS {
        return flat;
    }
    let mut cut: String = flat.chars().take(MAX_TITLE_CHARS - 1).collect();
    cut.push('…');
    cut
}

fn non_empty(text: &str) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}
