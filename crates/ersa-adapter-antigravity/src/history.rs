//! A stopped session's history, read by having a server load it
//! (PROTO-ANTIGRAVITY-ACP, Session record, History). The server repeats the
//! conversation before it answers the load, so the history is the lines
//! between the two.

use std::io;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use ersa_adapter::{AdapterError, AdapterSink, Direction, ProcessExit, RecordEvent, Transport};
use ersa_protocol::events::{AssistantText, Event, MessageOrigin, UserMessage};
use serde_json::{Value, json};
use tokio::time::Instant;

use crate::connection::{Connection, RequestError};
use crate::driver::AntigravityAdapter;
use crate::list;
use crate::probe::STOP_GRACE;
use crate::projector::AntigravityProjector;

/// How long the whole read may take before its process is ended and it fails
/// (PROTO-ANTIGRAVITY-ACP-R32).
const HISTORY_LIMIT: Duration = Duration::from_secs(30);

const LOAD: &str = "session/load";

/// The history of session `id`, whose folder is `cwd`; empty when the server
/// does not list it (PROTO-ANTIGRAVITY-ACP-R29, R30).
pub(crate) async fn read(
    adapter: &AntigravityAdapter,
    transport: Arc<dyn Transport>,
    cwd: &str,
    id: &str,
) -> Result<Vec<RecordEvent>, AdapterError> {
    let deadline = Instant::now() + HISTORY_LIMIT;
    let lines = Arc::new(Lines::default());
    // Not in the session's own folder, which may be put away.
    let (folder, connection) =
        list::open(adapter, transport.as_ref(), Arc::clone(&lines) as _).await?;
    let loaded = load(&connection, cwd, id, deadline).await;
    // Closed on a task of its own, so the history never waits on the exit.
    tokio::spawn(async move {
        connection.close(STOP_GRACE).await;
        // Only now: Windows keeps a folder that a process runs in.
        drop(folder);
    });
    loaded?;
    let lines = lines.0.lock().unwrap_or_else(PoisonError::into_inner);
    Ok(events(&lines))
}

/// Has the server load the session, when it lists it. One closed before its
/// first message is not listed, and loading it takes the server a minute
/// (fixture 12).
async fn load(
    connection: &Connection,
    cwd: &str,
    id: &str,
    deadline: Instant,
) -> Result<(), RequestError> {
    let entries = list::ask(connection, deadline).await?;
    let mut recorded = entries.iter().filter(|entry| entry.has_record());
    if !recorded.any(|entry| entry.id == id) {
        return Ok(());
    }
    let left = deadline.saturating_duration_since(Instant::now());
    let params = json!({ "sessionId": id, "cwd": cwd, "mcpServers": [] });
    connection.request(LOAD, params, left).await?;
    Ok(())
}

/// The events of the conversation in `lines`: what the server wrote between
/// the load and its answer.
fn events(lines: &[(Direction, String)]) -> Vec<RecordEvent> {
    let mut messages = lines
        .iter()
        .filter_map(|(dir, line)| Some((*dir, serde_json::from_str::<Value>(line).ok()?)));
    let load = messages.find(|(dir, message)| *dir == Direction::Host && message["method"] == LOAD);
    let Some((_, load)) = load else {
        return Vec::new();
    };
    let answers = |message: &Value| message.get("method").is_none() && message["id"] == load["id"];
    let mut calls = AntigravityProjector::default();
    let mut out: Vec<RecordEvent> = Vec::new();
    for (_, message) in messages.take_while(|(_, message)| !answers(message)) {
        let update = &message["params"]["update"];
        let text = update["content"]["text"].as_str().map(String::from);
        let projected = match (update["sessionUpdate"].as_str(), text) {
            // It has neither an id nor a time.
            (Some("user_message_chunk"), Some(text)) => vec![(
                None,
                Event::UserMessage(UserMessage {
                    text,
                    origin: MessageOrigin::Human,
                    peer: None,
                    attachments: Vec::new(),
                }),
            )],
            (Some("agent_message_chunk"), Some(text)) => vec![(
                update["messageId"].as_str().map(String::from),
                Event::AssistantText(AssistantText {
                    // Never a live block's, which can follow it in one view.
                    block_id: format!("record-{}", out.len()),
                    text,
                    is_final: true,
                }),
            )],
            // With its result, since it has ended.
            (Some("tool_call"), _) => {
                let call = calls.tool_call(update).into_iter();
                call.map(|one| (one.message_id, one.event)).collect()
            }
            _ => Vec::new(),
        };
        out.extend(
            projected
                .into_iter()
                .map(|(message_id, event)| RecordEvent {
                    message_id,
                    ts: None,
                    backend_version: None,
                    event,
                }),
        );
    }
    out
}

/// Keeps every line of the server's process, in both directions.
#[derive(Default)]
struct Lines(Mutex<Vec<(Direction, String)>>);

impl AdapterSink for Lines {
    fn record(&self, dir: Direction, line: String) {
        let mut lines = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        lines.push((dir, line));
    }

    fn stderr_line(&self, line: String) {
        tracing::debug!(%line, "agy stderr, reading a session's history");
    }

    fn process_exited(&self, _exit: io::Result<ProcessExit>) {}
}
