//! The way to the harness tools server for a backend that takes a tool
//! server only as a process to start (PROTO-HARNESS-TOOLS, Parties): a local
//! endpoint for each run of a session, open to this user alone, as Core's own
//! is, and a program that joins its input and output to it ([`join`]).
//!
//! A call is answered as the session whose run the endpoint is. The
//! endpoint's name is random so that runs don't collide. It is no secret: a
//! process that could use it could call Core's whole API.

use std::io;
use std::sync::{Arc, Mutex, PoisonError};

use ersa_adapter::{HarnessTools, ToolCalls};
use ersa_protocol::core_api::rpc::code::PARSE_ERROR;
use serde_json::Value;
use tokio::io::{AsyncWriteExt, WriteHalf};
use tokio::task::{AbortHandle, JoinSet};

use super::error;
use crate::api::lines::{CappedLines, LineError};
use crate::platform::{self, BoxStream, Listener};

/// One run's endpoint: opened when the adapter asks for it, and closed when
/// the run ends or this is dropped.
#[derive(Default)]
pub(super) struct Endpoint(Mutex<State>);

#[derive(Default)]
enum State {
    #[default]
    Unasked,
    /// Its label, and the task that serves it.
    Open(String, AbortHandle),
    Closed,
}

impl Endpoint {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Opens the endpoint, unless it is open, and gives its label. `None`
    /// once the run has ended.
    pub(super) async fn open(
        &self,
        tools: Arc<dyn HarnessTools>,
        longest_line: usize,
    ) -> io::Result<Option<String>> {
        if let State::Open(label, _) = &*self.state() {
            return Ok(Some(label.clone()));
        }
        // Short, since a socket's path has little room (macOS).
        let id = uuid::Uuid::new_v4().simple().to_string();
        let label = format!("tools-{}", &id[..16]);
        let listener = Listener::bind(&platform::labelled_endpoint(&label)?).await?;
        let mut state = self.state();
        // The run can have ended meanwhile; the listener is then dropped.
        if matches!(*state, State::Closed) {
            return Ok(None);
        }
        let serving = tokio::spawn(accept(listener, tools, longest_line));
        *state = State::Open(label.clone(), serving.abort_handle());
        Ok(Some(label))
    }

    /// Closes the endpoint and every connection to it, for good.
    pub(super) fn close(&self) {
        let was = std::mem::replace(&mut *self.state(), State::Closed);
        if let State::Open(_, serving) = was {
            serving.abort();
        }
    }
}

impl Drop for Endpoint {
    fn drop(&mut self) {
        self.close();
    }
}

/// Serves every connection to `listener`. Aborted, it drops them all, and
/// each drops its calls.
async fn accept(mut listener: Listener, tools: Arc<dyn HarnessTools>, longest_line: usize) {
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok(stream) => {
                    connections.spawn(serve(stream, Arc::clone(&tools), longest_line));
                }
                Err(e) => {
                    tracing::warn!(error = %e, "a session's harness tools endpoint stopped");
                    return;
                }
            },
            Some(_) = connections.join_next() => {}
        }
    }
}

/// Speaks MCP's stdio form over `stream`: a JSON-RPC message a line, until
/// the other end closes it. Its calls are dropped then: nobody is left to
/// answer.
async fn serve(stream: BoxStream, tools: Arc<dyn HarnessTools>, longest_line: usize) {
    let (read, write) = tokio::io::split(stream);
    let mut lines = CappedLines::new(read, longest_line);
    let write = Arc::new(tokio::sync::Mutex::new(write));
    let calls = ToolCalls::default();
    loop {
        let line = match lines.next_line().await {
            Ok(Some(line)) => line,
            Ok(None) => return,
            Err(LineError::NotUtf8) => String::new(),
            Err(e) => {
                tracing::warn!(error = ?e, "closing a connection to a session's harness tools");
                return;
            }
        };
        let write = Arc::clone(&write);
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            put(&write, error(Value::Null, PARSE_ERROR, "not JSON")).await;
            continue;
        };
        // A notification has no answer in MCP's stdio form.
        let answer = |answer: Option<Value>| async move {
            if let Some(answer) = answer {
                put(&write, answer).await;
            }
        };
        calls.take(Arc::clone(&tools), message, answer).await;
    }
}

async fn put(write: &tokio::sync::Mutex<WriteHalf<BoxStream>>, message: Value) {
    let line = format!("{message}\n");
    // A failed write means the other end is gone; reading says so too.
    let mut write = write.lock().await;
    if write.write_all(line.as_bytes()).await.is_ok() {
        let _ = write.flush().await;
    }
}

/// What the program a backend starts does (`ersa-core harness-tools`): joins
/// this process's input and output to the endpoint labelled `label`, changing
/// nothing they carry, until either end closes.
pub async fn join(label: &str) -> io::Result<()> {
    let stream = platform::connect(&platform::labelled_endpoint(label)?).await?;
    let (mut from_core, mut to_core) = tokio::io::split(stream);
    let (mut stdin, mut stdout) = (tokio::io::stdin(), tokio::io::stdout());
    // Either end closing ends it, however it closed.
    tokio::select! {
        _ = tokio::io::copy(&mut stdin, &mut to_core) => {}
        _ = tokio::io::copy(&mut from_core, &mut stdout) => {}
    }
    Ok(())
}
