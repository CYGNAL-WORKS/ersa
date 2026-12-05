//! The harness tools server: the MCP tools Core serves every session's
//! backend (PROTO-HARNESS-TOOLS). Each session gets a [`Server`] of its own,
//! which the adapter reaches through the session's sink, so a call is
//! answered as the session whose backend made it: no socket, port or token
//! says who is calling (Parties).
//!
//! It serves one tool, `start_session`. No harness tool can ever operate a
//! permission control: those come over the backend's own control channel.

use ersa_adapter::{HarnessTools, async_trait};
use serde_json::{Value, json};

/// The server's name: the one the backend lists its tools under
/// (`mcp__ersa__start_session`, for Claude Code).
pub const SERVER_NAME: &str = "ersa";

/// The MCP version answered to a client that names none.
const PROTOCOL_VERSION: &str = "2025-11-25";

/// JSON-RPC's codes for a request that is not one, a method the server does
/// not have, and parameters it cannot take (an unknown tool, in MCP).
const INVALID_REQUEST: i64 = -32600;
const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;

/// What `start_session`'s description tells the agent (PROTO-HARNESS-TOOLS,
/// Messages, and R01): the title is the name the backend's own messaging
/// tool reaches the new session by, a message sent that way carries the
/// sender's address, and a session in another permission mode may have
/// those messages held for the person's approval.
const START_SESSION_DESCRIPTION: &str = "Starts a new session in its own isolated workspace \
of this project, on this machine, and sends it `message` as its first message. The new \
session runs with your model and effort, and in your permission mode unless you name another \
with `permission_mode`; a mode that asks less than yours is refused. `title` becomes the new \
session's name: message it with your own tool for messaging sessions, addressed by that name. \
A message you send that way carries your address, and the new session replies to it. If the \
new session runs in a permission mode other than yours, messages between the two of you may \
be held for the person's approval instead of delivered. Answers once the new session has \
taken its first message.";

/// The harness tools server for one session.
pub struct Server {
    /// Ersa's id for the session whose backend this server answers.
    caller: String,
}

impl Server {
    /// The server for session `caller`.
    pub fn new(caller: impl Into<String>) -> Self {
        Server {
            caller: caller.into(),
        }
    }

    /// The answer to one JSON-RPC request, `id` already read from it.
    fn answer(&self, id: Value, method: &str, params: &Value) -> Value {
        let result = match method {
            // The client names the version it speaks; the few methods
            // served here are alike in every version, so it is answered in
            // its own.
            "initialize" => Ok(json!({
                "protocolVersion": params["protocolVersion"].as_str().unwrap_or(PROTOCOL_VERSION),
                "capabilities": { "tools": {} },
                "serverInfo": { "name": SERVER_NAME, "version": env!("CARGO_PKG_VERSION") },
            })),
            "ping" => Ok(json!({})),
            "tools/list" => Ok(json!({ "tools": [start_session_tool()] })),
            "tools/call" => self.call(params),
            _ => Err((METHOD_NOT_FOUND, format!("no method {method}"))),
        };
        match result {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err((code, message)) => error(id, code, &message),
        }
    }

    /// Runs the tool a `tools/call` names.
    fn call(&self, params: &Value) -> Result<Value, (i64, String)> {
        let tool = params["name"].as_str().unwrap_or_default();
        // Which session called which tool, never with what: the arguments
        // hold the person's and the agent's words.
        tracing::info!(session = %self.caller, tool, "a session called a harness tool");
        match tool {
            "start_session" => Ok(refusal(
                "Starting a session is not available in this version of Ersa yet.",
            )),
            _ => Err((INVALID_PARAMS, format!("no tool {tool}"))),
        }
    }
}

#[async_trait]
impl HarnessTools for Server {
    async fn message(&self, message: Value) -> Option<Value> {
        let method = message["method"].as_str();
        match message.get("id").filter(|id| !id.is_null()).cloned() {
            Some(id) => Some(match method {
                Some(method) => self.answer(id, method, &message["params"]),
                None => error(id, INVALID_REQUEST, "a request names a method"),
            }),
            // A notification gets no answer, and none needs anything
            // done: `notifications/initialized` says the client is ready,
            // and a cancelled call never gets here, since the adapter drops
            // the call itself ([`HarnessTools::message`]).
            None => None,
        }
    }
}

/// `start_session` as `tools/list` lists it: its input as
/// PROTO-HARNESS-TOOLS gives it. The rules on a title's length and an
/// empty message are the tool's to refuse in words (R05), not the schema's.
fn start_session_tool() -> Value {
    json!({
        "name": "start_session",
        "description": START_SESSION_DESCRIPTION,
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {
                    "type": "string",
                    "description": "The new session's name, under 60 characters.",
                },
                "message": {
                    "type": "string",
                    "description": "The new session's first message: the work it is to do.",
                },
                "permission_mode": {
                    "type": "string",
                    "description": "The permission mode the new session runs in; yours when left out.",
                },
            },
            "required": ["title", "message"],
        },
    })
}

/// A tool's refusal: a result with `isError` true and why, in words, for the
/// agent to read and pass on.
fn refusal(why: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": why }], "isError": true })
}

/// A JSON-RPC error answer.
fn error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn ask(message: Value) -> Option<Value> {
        Server::new("s-1").message(message).await
    }

    fn request(id: i64, method: &str, params: Value) -> Value {
        json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
    }

    /// The MCP start, as Claude Code 2.1.330 sends it (fixture
    /// `09-mcp-server-start`): `initialize`, the `initialized`
    /// notification, then `tools/list`, which lists `start_session` with
    /// its input and a description saying what R01 asks.
    // verifies: PROTO-HARNESS-TOOLS-R01
    #[tokio::test]
    async fn the_server_starts_and_lists_start_session() {
        let initialized = ask(request(
            0,
            "initialize",
            json!({ "protocolVersion": "2025-11-25", "capabilities": {},
                    "clientInfo": { "name": "claude-code", "version": "2.1.330" } }),
        ))
        .await
        .unwrap();
        assert_eq!(initialized["id"], 0);
        assert_eq!(initialized["result"]["protocolVersion"], "2025-11-25");
        assert_eq!(initialized["result"]["serverInfo"]["name"], "ersa");
        assert_eq!(
            initialized["result"]["capabilities"],
            json!({ "tools": {} })
        );

        let notification = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        assert_eq!(ask(notification).await, None);

        let listed = ask(request(1, "tools/list", json!({}))).await.unwrap();
        assert_eq!(listed["id"], 1);
        let tools = listed["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 1, "{tools:#?}");
        let tool = &tools[0];
        assert_eq!(tool["name"], "start_session");
        let schema = &tool["inputSchema"];
        assert_eq!(schema["type"], "object");
        assert_eq!(schema["required"], json!(["title", "message"]));
        let properties = schema["properties"].as_object().unwrap();
        let mut names: Vec<&String> = properties.keys().collect();
        names.sort();
        assert_eq!(names, ["message", "permission_mode", "title"]);
        for property in properties.values() {
            assert_eq!(property["type"], "string");
        }

        let description = tool["description"].as_str().unwrap();
        for said in [
            "`title` becomes the new session's name",
            "your own tool for messaging sessions",
            "carries your address, and the new session replies to it",
            "permission mode other than yours",
            "held for the person's approval",
        ] {
            assert!(description.contains(said), "{said:?} in {description:?}");
        }
    }

    /// Until the tool is built (#851), a call of it is a refusal the agent
    /// reads: `isError` with why; an unknown tool or method is a JSON-RPC
    /// error, as MCP has it.
    // verifies: PROTO-HARNESS-TOOLS-R01
    #[tokio::test]
    async fn a_call_is_dispatched_by_the_tools_name() {
        let call = |name: &str| {
            request(
                2,
                "tools/call",
                json!({ "name": name, "arguments": { "title": "t", "message": "m" } }),
            )
        };
        let answer = ask(call("start_session")).await.unwrap();
        assert_eq!(answer["id"], 2);
        assert_eq!(answer["result"]["isError"], true);
        assert_eq!(answer["result"]["content"][0]["type"], "text");
        assert!(
            answer["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("not available")
        );

        let unknown = ask(call("echo")).await.unwrap();
        assert_eq!(unknown["error"]["code"], INVALID_PARAMS);

        let no_method = ask(request(3, "resources/list", json!({}))).await.unwrap();
        assert_eq!(no_method["error"]["code"], METHOD_NOT_FOUND);
        assert_eq!(no_method["id"], 3);

        let pong = ask(request(4, "ping", json!({}))).await.unwrap();
        assert_eq!(pong["result"], json!({}));
    }
}
