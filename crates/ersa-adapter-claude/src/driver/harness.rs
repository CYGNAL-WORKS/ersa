//! Carrying the harness tools server's traffic (PROTO-HARNESS-TOOLS) over
//! the control channel: the CLI sends each MCP message for the server as an
//! `mcp_message` control request, and the adapter hands it to the server
//! Core gave the session and writes the server's answer back
//! (PROTO-CLAUDE-CODE-STREAM, `mcp_message`). A call the CLI cancels is
//! dropped where it is, and its answer never written (R99; [`ToolCalls`]).
//!
//! [`ToolCalls`]: ersa_adapter::ToolCalls

use std::sync::Arc;

use ersa_adapter::HarnessTools;
use serde_json::{Value, json};

use super::Shared;
use crate::wire::HostMessage;

/// The name the server is declared under in `initialize`'s
/// `sdkMcpServers`, and so the `server_name` of its `mcp_message`s.
pub(super) const SERVER: &str = "ersa";

/// What the CLI is answered for a notification, which has no JSON-RPC answer
/// of its own (PROTO-CLAUDE-CODE-STREAM-R98).
fn notification_answer() -> Value {
    json!({ "jsonrpc": "2.0", "id": 0, "result": {} })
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
        let shared = Arc::clone(self);
        let answer = |answer: Option<Value>| async move {
            let answer = answer.unwrap_or_else(notification_answer);
            // A failed write means the CLI is going away; its exit says so.
            let _ = shared
                .write(&HostMessage::mcp_response(request_id, answer))
                .await;
        };
        self.calls.take(server, message, answer).await;
    }
}
