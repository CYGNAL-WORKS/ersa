//! What the CLI writes into a conversation in its own markup, read back from
//! a session record: a slash command, a local command's output, the mark of an
//! interrupted request and a background task's report
//! (PROTO-CLAUDE-CODE-STREAM, Session record). Pure functions over an entry's
//! text; the record's projection decides which entries to ask them about.

use ersa_protocol::events::{TaskEnded, TaskStatus};

/// The CLI's words for an interrupted request, whole: during the agent's
/// words, and during a tool call.
const INTERRUPTED: [&str; 2] = [
    "[Request interrupted by user]",
    "[Request interrupted by user for tool use]",
];

/// The first element of `text`: its name, what it holds, exactly as written,
/// and what follows it. `None` when `text` starts with anything else or the
/// element is not closed.
fn element(text: &str) -> Option<(&str, &str, &str)> {
    let (name, after) = text.strip_prefix('<')?.split_once('>')?;
    let is_name = |c: char| c.is_ascii_lowercase() || c == '-';
    if name.is_empty() || !name.chars().all(is_name) {
        return None;
    }
    let close = format!("</{name}>");
    let end = after.find(&close)?;
    Some((name, &after[..end], &after[end + close.len()..]))
}

/// The elements `text` is made of, in order, when it is made of nothing else
/// but white space between them.
fn elements(text: &str) -> Option<Vec<(&str, &str)>> {
    let mut found = Vec::new();
    let mut rest = text.trim();
    while !rest.is_empty() {
        let (name, inner, after) = element(rest)?;
        found.push((name, inner));
        rest = after.trim_start();
    }
    Some(found)
}

/// A slash command in the form the person typed it, "/rename Probe session",
/// when `text` is the CLI's note of one: a `<command-name>` element, with or
/// without `<command-message>` and `<command-args>` (R103).
pub(crate) fn command_typed(text: &str) -> Option<String> {
    let parts = elements(text)?;
    if parts
        .iter()
        .any(|(name, _)| !matches!(*name, "command-name" | "command-message" | "command-args"))
    {
        return None;
    }
    let part = |wanted: &str| {
        parts
            .iter()
            .find(|(name, _)| *name == wanted)
            .map(|(_, inner)| inner.trim())
    };
    let command = part("command-name")?;
    Some(match part("command-args") {
        Some(args) if !args.is_empty() => format!("{command} {args}"),
        _ => command.to_string(),
    })
}

/// The text inside each output tag, in order and exactly as written, when
/// `text` is a local command's output and nothing else (R23, R104).
pub(crate) fn command_output(text: &str) -> Option<Vec<&str>> {
    let parts = elements(text)?;
    let is_output = |name: &str| matches!(name, "local-command-stdout" | "local-command-stderr");
    if parts.is_empty() || !parts.iter().all(|(name, _)| is_output(name)) {
        return None;
    }
    Some(parts.into_iter().map(|(_, inner)| inner).collect())
}

/// Whether `text` is the CLI's mark that the person interrupted the request
/// (R105): those words and no others, so a message that quotes them is not.
pub(crate) fn marks_an_interrupt(text: &str) -> bool {
    INTERRUPTED.contains(&text.trim())
}

/// The end of a background task, when `text` is the CLI's report of one, a
/// `<task-notification>` element (R106).
pub(crate) fn task_report(text: &str) -> Option<TaskEnded> {
    let mut rest = text
        .trim()
        .strip_prefix("<task-notification>")?
        .strip_suffix("</task-notification>")?
        .trim_start();
    let (mut tool_use_id, mut status) = (None, None);
    // Element by element, up to the task's own words, which may hold anything,
    // these tags included.
    while let Some((name, inner, after)) = element(rest) {
        match name {
            "tool-use-id" => tool_use_id = Some(inner.trim().to_string()),
            "status" => status = Some(inner.trim()),
            "summary" | "result" => break,
            _ => {}
        }
        rest = after.trim_start();
    }
    Some(task_ended(tool_use_id, status))
}

/// A background task's end, from the CLI's own word for how it ended, on the
/// stream or in the record: anything but its `completed` and `failed`, such as
/// `killed`, is a task that was stopped (R106).
pub(crate) fn task_ended(tool_use_id: Option<String>, status: Option<&str>) -> TaskEnded {
    TaskEnded {
        tool_use_id,
        status: match status {
            Some("completed") => TaskStatus::Completed,
            Some("failed") => TaskStatus::Failed,
            _ => TaskStatus::Stopped,
        },
    }
}
