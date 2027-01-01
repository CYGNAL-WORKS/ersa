//! Handing a backend's MCP messages to the harness tools server
//! (PROTO-HARNESS-TOOLS), whatever carries them: Claude Code's control
//! channel, or the endpoint Core gives a backend that starts tool servers
//! itself.
//!
//! A call can take as long as its tool does, so each message is handed over
//! in a task of its own and the caller's read loop goes on. A call the
//! backend cancels is dropped where it is, and never answered.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use ersa_protocol::core_api::rpc::code;
use serde_json::{Value, json};
use tokio::task::AbortHandle;

use crate::HarnessTools;

/// The requests not yet answered, by JSON-RPC id (as its JSON text, so `4`
/// and `"4"` stay apart). A request's entry holds its task once that has
/// started; it is gone once the request is answered or cancelled.
type Running = Mutex<HashMap<String, Option<AbortHandle>>>;

/// One backend's calls of its harness tools server. Dropping it drops every
/// call still running.
#[derive(Default)]
pub struct ToolCalls {
    running: Arc<Running>,
}

fn lock(running: &Running) -> MutexGuard<'_, HashMap<String, Option<AbortHandle>>> {
    running.lock().unwrap_or_else(PoisonError::into_inner)
}

impl ToolCalls {
    /// Hands one MCP `message` to `server`, and what it answers to `answer`:
    /// the JSON-RPC answer to a request, or `None` for a notification, which
    /// has none. A request cancelled before its answer never gets there.
    ///
    /// Returns once the message is handed over, not once it is answered.
    pub async fn take<F>(
        &self,
        server: Arc<dyn HarnessTools>,
        message: Value,
        answer: impl FnOnce(Option<Value>) -> F + Send + 'static,
    ) where
        F: Future<Output = ()> + Send,
    {
        let id = message.get("id").filter(|id| !id.is_null()).cloned();
        let Some(id) = id else {
            if message["method"] == "notifications/cancelled" {
                // The cancel stays here: the call it names is dropped, and
                // the server never sees the cancel, which could otherwise
                // reach it before the call.
                if let Some(cancelled) = message.pointer("/params/requestId") {
                    self.cancel(&cancelled.to_string());
                }
                answer(None).await;
                return;
            }
            tokio::spawn(async move {
                server.message(message).await;
                answer(None).await;
            });
            return;
        };

        let key = id.to_string();
        // Listed before the task starts, so its end always finds it.
        lock(&self.running).insert(key.clone(), None);
        let running = Arc::clone(&self.running);
        let task_key = key.clone();
        let task = tokio::spawn(async move {
            let answered = server.message(message).await.unwrap_or_else(|| {
                // A request always has an answer; a server that gave none
                // is told so rather than leaving the backend waiting.
                json!({ "jsonrpc": "2.0", "id": id,
                        "error": { "code": code::INTERNAL_ERROR,
                                   "message": "the server gave no answer" } })
            });
            // Off the list once: not when it was cancelled or dropped.
            let wanted = lock(&running).remove(&task_key).is_some();
            if wanted {
                answer(Some(answered)).await;
            }
        });
        // Kept, so a cancel can drop it. Gone from the list already, it was
        // cancelled meanwhile (dropped here) or has answered (nothing to drop).
        match lock(&self.running).get_mut(&key) {
            Some(slot) => *slot = Some(task.abort_handle()),
            None => task.abort(),
        }
    }

    /// Drops the call `id`, if it is still running.
    fn cancel(&self, id: &str) {
        if let Some(Some(task)) = lock(&self.running).remove(id) {
            task.abort();
        }
    }

    /// Drops every call still running: the backend has gone, and no answer
    /// can reach it.
    pub fn drop_all(&self) {
        for (_, task) in lock(&self.running).drain() {
            if let Some(task) = task {
                task.abort();
            }
        }
    }
}

impl Drop for ToolCalls {
    fn drop(&mut self) {
        self.drop_all();
    }
}
