//! What the host writes to the CLI's stdin: one JSON message per line, flushed
//! after each (PROTO-CLAUDE-CODE-STREAM-R07, the driver's job).

use serde::Serialize;
use serde_json::{Map, Value};

use super::permissions::PermissionDecision;

/// One stdin line. Only serialised, never parsed: the host writes these.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HostMessage {
    User(UserInput),
    ControlRequest(HostControlRequest),
    ControlResponse(HostControlResponse),
    /// Withdraws one of the host's own in-flight control requests; the CLI
    /// stops working on it and the host ignores any late answer.
    ControlCancelRequest {
        request_id: String,
    },
}

impl HostMessage {
    /// A user turn holding one text block.
    pub fn user_text(text: impl Into<String>) -> Self {
        Self::user(vec![InputBlock::Text { text: text.into() }])
    }

    /// A user turn holding `content`, as a message with attachments is sent.
    pub fn user(content: Vec<InputBlock>) -> Self {
        HostMessage::User(UserInput {
            message: UserInputMessage {
                role: "user".to_string(),
                content,
            },
            parent_tool_use_id: None,
        })
    }

    /// A control request with a host-chosen id; the CLI's answer echoes it.
    pub fn control_request(request_id: impl Into<String>, request: HostRequest) -> Self {
        HostMessage::ControlRequest(HostControlRequest {
            request_id: request_id.into(),
            request,
        })
    }

    /// The answer to a `can_use_tool` request, echoing its `request_id`.
    pub fn permission_decision(
        request_id: impl Into<String>,
        decision: &PermissionDecision,
    ) -> serde_json::Result<Self> {
        Ok(HostMessage::ControlResponse(HostControlResponse {
            response: HostResponse::Success {
                request_id: request_id.into(),
                response: serde_json::to_value(decision)?,
            },
        }))
    }

    /// The answer to an `mcp_message` request, echoing its `request_id`:
    /// `answer` is the in-process server's JSON-RPC answer
    /// (PROTO-CLAUDE-CODE-STREAM-R98).
    pub fn mcp_response(request_id: impl Into<String>, answer: Value) -> Self {
        HostMessage::ControlResponse(HostControlResponse {
            response: HostResponse::Success {
                request_id: request_id.into(),
                response: serde_json::json!({ "mcp_response": answer }),
            },
        })
    }

    /// The JSON line to write, without the trailing newline.
    pub fn to_line(&self) -> serde_json::Result<String> {
        serde_json::to_string(self)
    }
}

/// A user message. The recorded sessions send no `parent_tool_use_id`, although
/// the SDK types mark it required; the CLI accepts its absence.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct UserInput {
    pub message: UserInputMessage,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_tool_use_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct UserInputMessage {
    pub role: String,
    pub content: Vec<InputBlock>,
}

/// A content block the host sends.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum InputBlock {
    Text {
        text: String,
    },
    /// An image the agent sees, sent as base64 (PROTO-CLAUDE-CODE-STREAM, User message).
    Image {
        source: ImageSource,
    },
}

/// Where an image block's bytes are: inline, as base64.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ImageSource {
    /// Always `base64`.
    #[serde(rename = "type")]
    pub kind: String,
    pub media_type: String,
    pub data: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HostControlRequest {
    pub request_id: String,
    pub request: HostRequest,
}

/// The control requests the adapter sends (ADR 0014). `initialize`,
/// `rename_session`, `set_model`, `set_permission_mode`,
/// `apply_flag_settings`, `get_context_usage`, `get_settings`,
/// `claude_authenticate` and `claude_oauth_wait_for_completion` are recorded; the others
/// follow the SDK types until fixtures exist.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "subtype", rename_all = "snake_case")]
pub enum HostRequest {
    // Boxed: far larger than every other request.
    Initialize(Box<InitializeRequest>),
    Interrupt {
        /// Also cancel queued user messages. Honoured only when `system/init`
        /// advertises `interrupt_cancel_queued_v1`.
        #[serde(skip_serializing_if = "Option::is_none")]
        cancel_queued: Option<bool>,
    },
    /// Renames the session (PROTO-CLAUDE-CODE-STREAM, Renaming). The CLI
    /// announces the new title with a `system/session_title_changed` line,
    /// writes a `custom-title` entry to the session record, and answers with
    /// a bare success (2.1.316 fixture `03-session-rename`).
    RenameSession {
        title: String,
        /// Who chose the title. `host` is a rename the user made in the
        /// hosting application, which the CLI counts as the user's own.
        #[serde(skip_serializing_if = "Option::is_none")]
        source: Option<RenameSource>,
        /// The session the title is for: a CLI that has since moved to
        /// another session refuses the request rather than name that one.
        #[serde(skip_serializing_if = "Option::is_none")]
        session_id: Option<String>,
    },
    /// Asks the CLI to name the session from its first message's words
    /// (PROTO-CLAUDE-CODE-STREAM, Naming a new session). With `persist` the
    /// CLI writes the `ai-title` entry itself, and it answers with
    /// `{ title }` (2.1.316 fixture `43-session-title`).
    GenerateSessionTitle {
        description: String,
        persist: bool,
    },
    /// Changes the permission mode at once; the CLI answers
    /// `{"mode": ...}` and follows with a `system/status` line carrying it
    /// (2.1.316 fixtures 25, 26).
    SetPermissionMode {
        /// The CLI's own name for the mode, as `backend.list` offers it.
        mode: String,
    },
    /// Changes the model at once; the CLI answers `{"model": <resolved id>}`
    /// (fixtures 25, 26).
    SetModel {
        /// A model's `value` from the `initialize` response. `None` resets
        /// to the session's default model.
        #[serde(skip_serializing_if = "Option::is_none")]
        model: Option<String>,
    },
    /// Changes settings the CLI otherwise takes as flags; the adapter sends
    /// only the effort. The CLI answers a bare success (fixtures 25, 26).
    ApplyFlagSettings {
        settings: FlagSettings,
    },
    GetContextUsage {
        #[serde(skip_serializing_if = "Option::is_none")]
        detail: Option<ContextUsageDetail>,
    },
    GetSessionCost,
    /// Asks for the settings the CLI applies. Its answer's `applied.effort`
    /// is the effort a session given none runs with, which the model probe
    /// marks as the default effort (PROTO-CLAUDE-CODE-STREAM-R82).
    GetSettings,
    /// Starts the CLI's own sign-in (PROTO-CLAUDE-CODE-STREAM, Signing in).
    /// `loginWithClaudeAi: true` asks for the sign-in with a Claude
    /// subscription, the CLI's default; the CLI answers two addresses of the
    /// vendor's page, `automaticUrl` and `manualUrl` (fixture
    /// 2.1.330/sign-in/06-sign-in-finished). There is deliberately no
    /// request for `claude_oauth_callback`: Ersa relays no code (ADR 0040).
    ClaudeAuthenticate {
        #[serde(rename = "loginWithClaudeAi")]
        login_with_claude_ai: bool,
    },
    /// Waits for the sign-in `claude_authenticate` started to end: the CLI
    /// answers `success` once the person has signed in, and nothing while
    /// nobody has (fixtures 03-sign-in-abandoned and 06-sign-in-finished).
    ClaudeOauthWaitForCompletion,
    /// A JSON-RPC message for an in-process MCP server declared in
    /// `initialize`'s `sdkMcpServers`.
    McpMessage {
        server_name: String,
        message: Value,
    },
}

/// The settings an `apply_flag_settings` request changes.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlagSettings {
    /// The effort level, one of the CLI's own names (`low`, `max`).
    pub effort_level: String,
}

/// Who chose a `rename_session` title: `remote` (the CLI's default) for a
/// rename relayed from claude.ai, `host` for one made in the hosting
/// application.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RenameSource {
    Remote,
    Host,
}

/// `full` counts each category with the token-count API; `summary` estimates
/// from the last response. The CLI defaults to `full`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ContextUsageDetail {
    Summary,
    Full,
}

/// The `initialize` request. `hooks` is always sent, as `{}` when empty, to
/// match what the recorded sessions sent.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitializeRequest {
    pub hooks: Map<String, Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sdk_mcp_servers: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sdk_mcp_server_configs: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_prompt: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub append_system_prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agents: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skills: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supported_dialog_kinds: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub per_task_stop_affordance: Option<bool>,
    /// That the user trusts `directory`, so the CLI records the workspace as
    /// trusted in its own configuration (ADR 0018). Sent only for a trusted
    /// project's session.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_trust: Option<WorkspaceTrust>,
}

/// The host's attestation that the user accepted a trust question for
/// `directory`. The CLI honours it only when `directory` is an absolute path
/// with the same trust key as the session's working directory (its git root,
/// shared by the repository and its linked worktrees), and answers with
/// `workspace_trust_recorded` in the `initialize` response.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WorkspaceTrust {
    /// Only ever true: the CLI asks that the host sends this only after
    /// showing the user a trust question for `directory`.
    pub accepted: bool,
    pub directory: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HostControlResponse {
    pub response: HostResponse,
}

/// The host's answer to a CLI control request.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "subtype", rename_all = "snake_case")]
pub enum HostResponse {
    Success { request_id: String, response: Value },
    Error { request_id: String, error: String },
}
