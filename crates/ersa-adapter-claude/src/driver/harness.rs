//! Carrying the harness tools server's traffic (PROTO-HARNESS-TOOLS) over
//! the control channel: the CLI sends each MCP message for the server as an
//! `mcp_message` control request, and the adapter hands it to the server
//! Core gave the session and writes the server's answer back
//! (PROTO-CLAUDE-CODE-STREAM, `mcp_message`).
//!
//! A call can take as long as its tool does (the CLI sets no limit), so each
//! message is handed over in a task of its own and the read loop goes on.
//! A call the CLI cancels is dropped where it is, and its answer never
//! written (R99).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use ersa_adapter::HarnessTools;
use ersa_protocol::core_api::rpc::code;
use serde_json::{Value, json};
use tokio::task::AbortHandle;

use super::Shared;
use crate::lock;
use crate::wire::HostMessage;

/// The name the server is declared under in `initialize`'s
/// `sdkMcpServers`, and so the `server_name` of its `mcp_message`s.
pub(super) const SERVER: &str = "ersa";

/// What the CLI is answered for a notification, which has no JSON-RPC answer
/// of its own (PROTO-CLAUDE-CODE-STREAM-R98).
fn notification_answer() -> Value {
    json!({ "jsonrpc": "2.0", "id": 0, "result": {} })
}

/// The server's requests not yet answered, by JSON-RPC id (as its JSON
/// text, so `4` and `"4"` stay apart). A request's entry holds its task once
/// that has started; it is gone once the request is answered or cancelled.
#[derive(Default)]
pub(super) struct Calls(Mutex<HashMap<String, Option<AbortHandle>>>);

impl Calls {
    /// Drops every call still running: the CLI has exited, and no answer
    /// can reach it.
    pub(super) fn drop_all(&self) {
        for (_, task) in lock(&self.0).drain() {
            if let Some(task) = task {
                task.abort();
            }
        }
    }

    /// Drops the call `id`, if it is still running.
    fn cancel(&self, id: &str) {
        if let Some(Some(task)) = lock(&self.0).remove(id) {
            task.abort();
        }
    }

    /// Whether the call `id` is still wanted, taking it off the list: true
    /// once for a call that was neither cancelled nor dropped.
    fn finish(&self, id: &str) -> bool {
        lock(&self.0).remove(id).is_some()
    }
}

impl Shared {
    /// Hands one MCP `message`, carried by the `mcp_message` request
    /// `request_id`, to `server`, and answers the CLI.
    pub(super) async fn relay(
        self: &Arc<Self>,
        server: Arc<dyn HarnessTools>,
        request_id: String,
        message: Value,
    ) {
        let id = message.get("id").filter(|id| !id.is_null()).cloned();
        let Some(id) = id else {
            if message["method"] == "notifications/cancelled" {
                // The cancel stays here: the call it names is dropped, and
                // the server never sees the cancel, which could otherwise
                // reach it before the call (R99).
                if let Some(cancelled) = message.pointer("/params/requestId") {
                    self.calls.cancel(&cancelled.to_string());
                }
                // A failed write means the CLI is going away; its exit says so.
                let answer = HostMessage::mcp_response(request_id, notification_answer());
                let _ = self.write(&answer).await;
                return;
            }
            let shared = Arc::clone(self);
            tokio::spawn(async move {
                server.message(message).await;
                let answer = HostMessage::mcp_response(request_id, notification_answer());
                let _ = shared.write(&answer).await;
            });
            return;
        };

        let key = id.to_string();
        // Listed before the task starts, so its end always finds it.
        lock(&self.calls.0).insert(key.clone(), None);
        let shared = Arc::clone(self);
        let task_key = key.clone();
        let task = tokio::spawn(async move {
            let answer = server.message(message).await.unwrap_or_else(|| {
                // A request always has an answer; a server that gave none
                // is told so rather than leaving the CLI waiting.
                json!({ "jsonrpc": "2.0", "id": id,
                        "error": { "code": code::INTERNAL_ERROR,
                                   "message": "the server gave no answer" } })
            });
            if shared.calls.finish(&task_key) {
                let _ = shared
                    .write(&HostMessage::mcp_response(request_id, answer))
                    .await;
            }
        });
        // Kept, so a cancel can drop it. Gone from the list already, it was
        // cancelled meanwhile (dropped here) or has answered (nothing to drop).
        let mut calls = lock(&self.calls.0);
        match calls.get_mut(&key) {
            Some(slot) => *slot = Some(task.abort_handle()),
            None => task.abort(),
        }
    }
}
