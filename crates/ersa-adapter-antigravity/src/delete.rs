//! Deleting a session's conversation, which the server has no way to do: the
//! CLI's own command does it (PROTO-ANTIGRAVITY-ACP, Session record,
//! Deleting).

use std::io;
use std::sync::Arc;
use std::time::Duration;

use ersa_adapter::{AdapterError, CallOff, RecordDeletion, Transport};
use tempfile::TempDir;
use tokio::time::Instant;

use crate::command::{self, Ended};
use crate::driver::AntigravityAdapter;
use crate::list;
use crate::probe::{NoSession, STOP_GRACE};

/// How long the whole deletion may take before its command is ended. Core
/// gives up after 30 seconds and tells the person the record is kept, so
/// nothing may still be deleting then (PROTO-ANTIGRAVITY-ACP-R45).
const DELETE_LIMIT: Duration = Duration::from_secs(25);

/// Deletes session `id`'s conversation. One the server does not list counts
/// as deleted.
///
/// The command takes a prefix of an id too, and then deletes whatever it
/// matches. So an id reaches it only when the server lists that very id
/// (PROTO-ANTIGRAVITY-ACP-R43).
pub(crate) async fn conversation(
    adapter: &AntigravityAdapter,
    transport: &dyn Transport,
    id: &str,
    call_off: &CallOff,
) -> Result<RecordDeletion, AdapterError> {
    let deadline = Instant::now() + DELETE_LIMIT;
    let (folder, listed) = lists(adapter, transport, id, deadline).await?;
    if !listed {
        return Ok(RecordDeletion::Deleted);
    }

    // Core has given up; nobody reads this answer.
    if call_off.is_called_off() {
        let called_off = "the deletion was called off";
        return Err(io::Error::new(io::ErrorKind::Interrupted, called_off).into());
    }
    // Not in the session's own folder: Core has deleted it by now when it was
    // the session's alone, and it can be one the person does not trust.
    let cwd = folder.path().to_string_lossy();
    let args = ["conversations", "clean", "--yes", id];
    let stop = tokio::time::sleep_until(deadline);
    let ended = command::run(adapter, transport, &args, &cwd, stop).await?;
    let ended = ended.ok_or_else(|| {
        AdapterError::Protocol("agy conversations clean did not end in time".into())
    })?;

    // The server's list says whether the conversation is gone, not what the
    // command prints: it can delete a session's subagents and not the session,
    // and no recording has its words then (PROTO-ANTIGRAVITY-ACP-R44).
    if ended.exit.success() && !lists(adapter, transport, id, deadline).await?.1 {
        return Ok(RecordDeletion::Deleted);
    }
    Err(AdapterError::Protocol(why_not_deleted(&ended)))
}

/// Whether the server lists session `id`, and the empty folder it ran in. It
/// has exited by then, so it holds no conversation open.
///
/// A list of its own: one already on its way (PROTO-ANTIGRAVITY-ACP-R27) may
/// have been read before the session's first message, or before its deletion.
async fn lists(
    adapter: &AntigravityAdapter,
    transport: &dyn Transport,
    id: &str,
    deadline: Instant,
) -> Result<(TempDir, bool), AdapterError> {
    let (folder, connection) = list::open(adapter, transport, Arc::new(NoSession)).await?;
    let entries = list::ask(&connection, deadline).await;
    connection.close(STOP_GRACE).await;
    let listed = entries?.iter().any(|entry| entry.id == id);
    Ok((folder, listed))
}

/// The command's own words, without its table's lines, which are indented:
/// they hold the conversation's title, and Core writes the reason to its log.
fn why_not_deleted(ended: &Ended) -> String {
    let lines = ended.stdout.iter().chain(&ended.stderr);
    let said: Vec<&str> = lines
        .filter(|line| !line.starts_with(' ') && !line.is_empty())
        .map(String::as_str)
        .collect();
    let exit = match ended.exit.code {
        Some(code) => format!("exited {code}"),
        None => "ended without an exit code".into(),
    };
    let said = if said.is_empty() {
        "nothing".into()
    } else {
        said.join(" ")
    };
    format!("agy conversations clean did not delete the conversation: it {exit} and said: {said}")
}
