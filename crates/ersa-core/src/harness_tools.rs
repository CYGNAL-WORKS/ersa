//! The harness tools server: the MCP tools Core serves every session's
//! backend (PROTO-HARNESS-TOOLS). Each session gets a [`Server`] of its own,
//! which the adapter reaches through the session's sink, so a call is
//! answered as the session whose backend made it: no socket, port or token
//! says who is calling (Parties).
//!
//! It serves one tool, `start_session`. No harness tool can ever operate a
//! permission control: those come over the backend's own control channel.

use std::sync::{Arc, OnceLock, Weak};

use ersa_adapter::{HarnessTools, async_trait};
use serde_json::{Value, json};
use tokio::sync::watch;

use crate::api::start_session::{self, Input};
use crate::state::Core;

/// The server's name: the one the backend lists its tools under
/// (`mcp__ersa__start_session`, for Claude Code).
pub const SERVER_NAME: &str = "ersa";

/// The MCP version answered to a client that names none.
const PROTOCOL_VERSION: &str = "2025-11-25";

// JSON-RPC's codes for a request that is not one, a method the server does
// not have, and parameters it cannot take (an unknown tool, in MCP).
use ersa_protocol::core_api::rpc::code::{INVALID_PARAMS, INVALID_REQUEST, METHOD_NOT_FOUND};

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

/// How every session's server reaches Core, set once Core is shared. Held
/// weakly: Core holds its sessions, and each session its server.
#[derive(Clone, Default)]
pub struct Reach(Arc<OnceLock<Weak<Core>>>);

impl Reach {
    /// Lets the servers reach `core`. Set once; a second call changes nothing.
    pub fn set(&self, core: &Arc<Core>) {
        let _ = self.0.set(Arc::downgrade(core));
    }

    fn core(&self) -> Option<Arc<Core>> {
        self.0.get()?.upgrade()
    }
}

/// The harness tools server for one session.
pub struct Server {
    /// Ersa's id for the session whose backend this server answers.
    caller: String,
    reach: Reach,
}

impl Server {
    /// The server for session `caller`, reaching Core through `reach`.
    pub fn new(caller: impl Into<String>, reach: Reach) -> Self {
        Server {
            caller: caller.into(),
            reach,
        }
    }

    /// The answer to one JSON-RPC request, `id` already read from it.
    async fn answer(&self, id: Value, method: &str, params: &Value) -> Option<Value> {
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
            "tools/call" => match self.call(params).await {
                Some(result) => result,
                // Cancelled: no answer (R09).
                None => return None,
            },
            _ => Err((METHOD_NOT_FOUND, format!("no method {method}"))),
        };
        Some(match result {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err((code, message)) => error(id, code, &message),
        })
    }

    /// Runs the tool a `tools/call` names. `None` when the call was
    /// cancelled.
    async fn call(&self, params: &Value) -> Option<Result<Value, (i64, String)>> {
        let tool = params["name"].as_str().unwrap_or_default();
        // Which session called which tool, never with what: the arguments
        // hold the person's and the agent's words.
        tracing::info!(session = %self.caller, tool, "a session called a harness tool");
        match tool {
            "start_session" => self.start_session(&params["arguments"]).await.map(Ok),
            _ => Some(Err((INVALID_PARAMS, format!("no tool {tool}")))),
        }
    }

    /// `start_session` (PROTO-HARNESS-TOOLS-R02 to R09). The start runs as
    /// a task of its own, which this call waits on: when the backend
    /// cancels the call, the adapter drops this future, and with it the
    /// sender the task watches, so the task stops where it is and cleans
    /// up what it made rather than being dropped part way through a step.
    async fn start_session(&self, arguments: &Value) -> Option<Value> {
        let input = match input(arguments) {
            Ok(input) => input,
            Err(why) => return Some(refusal(&why)),
        };
        let Some(core) = self.reach.core() else {
            return Some(refusal(
                "Ersa is shutting down, so it can't start a session.",
            ));
        };
        let (_cancel, cancelled) = watch::channel(());
        let caller = self.caller.clone();
        let task = tokio::spawn(async move {
            start_session::start_session(&core, &caller, input, cancelled).await
        });
        Some(match task.await {
            Ok(Ok(started)) => json!({
                "content": [{ "type": "text", "text": format!(
                    "Started the session {:?} with your message. Message it by that name \
                     with your tool for messaging sessions.",
                    started.title
                ) }],
                "structuredContent": { "session_id": started.session_id, "title": started.title },
            }),
            Ok(Err(Some(why))) => refusal(&why),
            // Cancelled: this future is being dropped, and answers nothing.
            Ok(Err(None)) => return None,
            Err(_) => refusal("Ersa could not start the session: starting it failed inside Ersa."),
        })
    }
}

/// `start_session`'s arguments: `title` and `message` strings, and
/// `permission_mode` a string when given. Their values are checked against
/// the caller's backend when the start is planned.
fn input(arguments: &Value) -> Result<Input, String> {
    let text = |name: &str| match &arguments[name] {
        Value::String(text) => Ok(Some(text.clone())),
        Value::Null => Ok(None),
        _ => Err(format!("`{name}` must be a string.")),
    };
    Ok(Input {
        title: text("title")?.ok_or("`title` is required.")?,
        message: text("message")?.ok_or("`message` is required.")?,
        permission_mode: text("permission_mode")?,
    })
}

#[async_trait]
impl HarnessTools for Server {
    async fn message(&self, message: Value) -> Option<Value> {
        // A notification (no `id`) gets no answer, and none needs anything
        // done: `notifications/initialized` says the client is ready, and
        // a cancelled call never gets here, since the adapter drops the
        // call itself ([`HarnessTools::message`]).
        let id = message.get("id").filter(|id| !id.is_null()).cloned()?;
        match message["method"].as_str() {
            Some(method) => self.answer(id, method, &message["params"]).await,
            None => Some(error(id, INVALID_REQUEST, "a request names a method")),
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
        Server::new("s-1", Reach::default()).message(message).await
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

    /// A call of `start_session` is the tool's own: with arguments that are
    /// not its input, or no Core to start a session in, a refusal the agent
    /// reads (`isError` with why); an unknown tool or method is a JSON-RPC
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
                .contains("shutting down"),
            "{answer:#}"
        );
        let untyped = ask(request(
            5,
            "tools/call",
            json!({ "name": "start_session", "arguments": { "title": 7, "message": "m" } }),
        ))
        .await
        .unwrap();
        assert_eq!(untyped["result"]["isError"], true);
        assert_eq!(
            untyped["result"]["content"][0]["text"],
            "`title` must be a string."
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
