//! The projection from a Claude Code session's raw log to Ersa events
//! (PROTO-AGENT-EVENTS, Projection rules).
//!
//! The projector reads both directions of the log: what the CLI wrote
//! (`backend` lines) and what the adapter wrote to it (`host` lines). The host
//! lines matter as much as the CLI's: a user message only exists in the log as
//! the host line that sent it, and the user's permission answer only as the
//! host's `control_response`.
//!
//! It is a pure function of the lines it is fed, in order. The state it keeps
//! between lines (the turn number, text streamed so far, which requests are
//! pending) is all derived from earlier lines.

use std::collections::{HashMap, HashSet, VecDeque};

use ersa_adapter::{Direction, Projected, Projector, RawLine};
use ersa_protocol::events::{
    AnsweredBy, AssistantText, AssistantThinking, BackendPassthrough, DecidedBy, ErrorAction,
    ErrorCode, ErrorEvent, Event, LifecycleState, MessageOrigin, NoticeCode, NoticeLevel,
    PermissionBehavior, PermissionDecided, PermissionDeniedUnanswered, PermissionFlags,
    PermissionReason, PermissionRequested, PermissionSuggestion, Question, QuestionAnswered,
    QuestionAsked, RateLimit, SessionNotice, SessionStarted, SessionState, ToolImage,
    ToolRequested, ToolResult, ToolResultContent, TurnCompleted, TurnOutcome, TurnStarted,
    TurnTrigger, UsageUpdated, UsageWindow, UserMessage,
};
use serde_json::Value;

use crate::markup;
use crate::questions::{self, QUESTION_TOOL};
use crate::suggestions;
use crate::tools;
use crate::wire::{
    ApiMessage, AssistantMessage, CliMessage, CliResponse, ContentBlock, Delta, InitializeResponse,
    MessageContent, RateLimitEvent, RateLimitInfo, StreamEvent, StreamEventMessage, SystemMessage,
    Usage,
};
use crate::{BACKEND, MAX_TESTED_VERSION};

/// The version of this projection. Bump it whenever the events produced for
/// some raw log would change, so Core re-projects cached sessions.
pub const PROJECTOR_VERSION: u32 = 16;

/// How long the CLI has to answer `generate_session_title`: a model writes
/// the name, so longer than other control requests (PROTO-CLAUDE-CODE-STREAM-R49).
pub const TITLE_DEADLINE: time::Duration = time::Duration::minutes(5);

/// Whether an answer stamped `answered_at` came within [`TITLE_DEADLINE`] of
/// the request stamped `asked_at`. Read from the lines' own times, so the
/// projection stays a function of the log. Times that are not RFC 3339 say
/// nothing either way, and the answer counts.
fn within_title_deadline(asked_at: &str, answered_at: &str) -> bool {
    use time::OffsetDateTime;
    use time::format_description::well_known::Rfc3339;
    match (
        OffsetDateTime::parse(asked_at, &Rfc3339),
        OffsetDateTime::parse(answered_at, &Rfc3339),
    ) {
        (Ok(asked), Ok(answered)) => answered - asked <= TITLE_DEADLINE,
        _ => true,
    }
}

/// The `model` the CLI gives the messages it writes itself rather than
/// receiving from the API.
pub(crate) const SYNTHETIC_MODEL: &str = "<synthetic>";

/// Projects one Claude Code session's raw log. Make a fresh one per pass.
#[derive(Debug, Default)]
pub struct ClaudeProjector {
    /// Whether `session.started` has been emitted (from the first `system/init`).
    session_started: bool,
    /// The number of the current or last turn; 0 before the first.
    turn: u32,
    turn_open: bool,
    /// `request_id`s of the host's `initialize` requests not yet answered.
    initialize_ids: HashSet<String>,
    /// Pending `can_use_tool` requests, permission requests and questions
    /// alike, by `request_id`.
    permissions: HashMap<String, PendingPrompt>,
    /// How many content blocks the `assistant` lines of each message id have
    /// carried so far, which gives the next block's index in its message.
    blocks_seen: HashMap<String, u64>,
    /// Text and thinking blocks streamed but not yet completed, by block id.
    streaming: HashMap<String, StreamedText>,
    /// The message id from the last `message_start` of each thread (keyed by
    /// `parent_tool_use_id`, `None` for the main thread), for stream events
    /// that do not name their message. Subagents stream interleaved with the
    /// main thread, so one shared slot would mix them up.
    stream_message: HashMap<Option<String>, String>,
    /// The model of the latest main-thread reply; picks the context window
    /// out of `result.modelUsage`, which lists subagent models too.
    main_model: Option<String>,
    /// The highest output-token count reported so far for each API message
    /// of the current turn, by message id, for `turn_output_tokens`
    /// (PROTO-AGENT-EVENTS-R17).
    output_tokens: HashMap<String, u64>,
    /// The session's title as the live stream gives it, after how many
    /// changes: the latest `system/session_title_changed`, the name the user
    /// gave the session, which the CLI announces after each change to it,
    /// never for a title it generated (PROTO-CLAUDE-CODE-STREAM-R36); else
    /// the name the CLI generated when asked, if no rename came first (R50).
    announced_title: Option<(u64, String)>,
    /// Whether a rename was sent (`rename_session`) or announced
    /// (`system/session_title_changed`) so far: from then on, a generated
    /// name never becomes the session's title (PROTO-CLAUDE-CODE-STREAM-R50).
    renamed: bool,
    /// The host's `generate_session_title` requests not yet answered, by
    /// `request_id`, with the `ts` of the line that sent each, to apply the
    /// request's deadline to its answer (R49, R50).
    title_requests: HashMap<String, String>,
    /// Whether the latest `system/init` shows the CLI started in its minimal
    /// mode (`--bare`): it has none of `scratchpad_path`, `memory_paths` and
    /// `messaging_socket_path` (PROTO-CLAUDE-CODE-STREAM-R53).
    minimal_mode: bool,
    /// `request_id`s of the host's `set_model` and `set_permission_mode`
    /// requests not yet answered, with the field of the answer that names
    /// the new value: `set_model`'s the model the CLI resolved, and
    /// `set_permission_mode`'s the mode, which the CLI's `system/status`
    /// repeats after it (PROTO-CLAUDE-CODE-STREAM-R40).
    control_ids: HashMap<String, Reported>,
    /// The model the stream last reported: each `system/init`, and each
    /// answer to `set_model` (PROTO-CLAUDE-CODE-STREAM-R40).
    model: Option<String>,
    /// `request_id`s of the host's `get_context_usage` requests not yet
    /// answered (PROTO-CLAUDE-CODE-STREAM-R72).
    context_requests: HashSet<String>,
    /// The model the latest `get_context_usage` answer that gave a window
    /// gave it for; `None` until one has. While it is the session's current
    /// model, the window is the CLI's answer and `result.modelUsage` gives
    /// none (PROTO-CLAUDE-CODE-STREAM-R74).
    window_answered_for: Option<Option<String>>,
    /// The permission mode the stream last reported: the `initialize`
    /// answer before the first turn, then each `system/init`, each answer to
    /// `set_permission_mode` and each `system/status` that carries one
    /// (PROTO-CLAUDE-CODE-STREAM-R40).
    permission_mode: Option<String>,
    /// Where other sessions' messages reach this one, as a message it sends
    /// names it: `uds:` and the latest `system/init`'s
    /// `messaging_socket_path` (PROTO-CLAUDE-CODE-STREAM-R108).
    messaging_address: Option<String>,
    /// Messages the host wrote while a turn ran (or while others already
    /// waited) that the CLI has not taken in yet, in the order written. The
    /// CLI echoes what it takes in (`--replay-user-messages`): every waiting
    /// message at once, at the next turn's start or, in a turn that uses
    /// tools, at the turn's next model call, and the echo is their
    /// `user.message` (PROTO-CLAUDE-CODE-STREAM-R63, R64, R68). Each is kept as
    /// its content blocks, to know its echo by.
    waiting: Vec<Vec<Value>>,
    /// Messages written to an idle CLI whose echo has not come yet, as their
    /// content blocks. Each was projected from its host line, which opened
    /// its turn, so its echo repeats it; an echo with more blocks also took
    /// in the messages written just after it.
    unechoed: VecDeque<Vec<Value>>,
    /// The tasks the CLI said run in the background, by `task_id`: only their
    /// notifications are a task's end, since a foreground call's repeats the
    /// result the call itself gets (PROTO-CLAUDE-CODE-STREAM-R106).
    background_tasks: HashSet<String>,
}

/// A `can_use_tool` request the CLI is waiting on.
#[derive(Debug)]
struct PendingPrompt {
    /// The raw line it arrived on, to settle leftovers in arrival order.
    raw: u64,
    asks: Asks,
}

/// What a pending `can_use_tool` request asks the user.
#[derive(Debug)]
enum Asks {
    /// Whether a tool may run. Holds the suggestions its
    /// `permission.requested` offered, to map an answer's
    /// `updatedPermissions` back to indices.
    Permission(Vec<(usize, PermissionSuggestion)>),
    /// A question (PROTO-CLAUDE-CODE-STREAM, Questions). Holds the questions
    /// its `question.asked` carried, to read the answer's texts and labels
    /// back as ids.
    Question(Vec<Question>),
}

#[derive(Debug)]
struct StreamedText {
    /// The raw line the block's streaming started on, to finish unfinished
    /// blocks in the order they started.
    first_raw: u64,
    /// The text so far, or for a thinking block its summary so far.
    text: String,
    /// Whether the block is the agent's thinking rather than its words.
    thinking: bool,
    /// Whether a partial event went out for it, which obliges a final one
    /// (PROTO-AGENT-EVENTS-R07).
    shown: bool,
}

/// Which of a session's values the answer to one of the host's control
/// requests reports.
#[derive(Debug, Clone, Copy)]
enum Reported {
    Model,
    PermissionMode,
}

impl ClaudeProjector {
    pub fn new() -> Self {
        ClaudeProjector::default()
    }
}

impl Projector for ClaudeProjector {
    fn version(&self) -> u32 {
        PROJECTOR_VERSION
    }

    fn project(&mut self, line: &RawLine) -> Vec<Projected> {
        let value: Value = match serde_json::from_str(&line.line) {
            Ok(value) => value,
            Err(e) => return unparsable(line, format!("raw line {} is not JSON: {e}", line.index)),
        };
        match line.dir {
            Direction::Backend => self.backend(line, value),
            Direction::Host => self.host(line, value),
            // Core projects its own lifecycle records; should the raw log's
            // direction gain such a variant, those lines are not ours.
            #[allow(unreachable_patterns)]
            _ => Vec::new(),
        }
    }

    fn announced_title(&self) -> Option<(u64, &str)> {
        self.announced_title
            .as_ref()
            .map(|(count, title)| (*count, title.as_str()))
    }

    fn reported_model(&self) -> Option<&str> {
        self.model.as_deref()
    }

    fn reported_permission_mode(&self) -> Option<&str> {
        self.permission_mode.as_deref()
    }

    fn messaging_address(&self) -> Option<&str> {
        self.messaging_address.as_deref()
    }

    fn waiting(&self) -> u32 {
        // Saturating: a count past u32 is not a count anyone shows.
        u32::try_from(self.waiting.len()).unwrap_or(u32::MAX)
    }
}

// ---------------------------------------------------------------------------
// Backend lines

impl ClaudeProjector {
    fn backend(&mut self, line: &RawLine, value: Value) -> Vec<Projected> {
        // `CliMessage` keeps any line it cannot type as `Unknown`, so this
        // never fails; the fallback only satisfies the type checker.
        let message = serde_json::from_value(value.clone())
            .unwrap_or_else(|_| CliMessage::Unknown(value.clone()));
        let drifted = misparsed(&message);

        // The lines that carry the session's structure are read from the raw
        // JSON, so a CLI whose shape has drifted still starts the session,
        // still ends its turns, and still gets its prompts answered.
        let field = |pointer: &str| value.pointer(pointer).and_then(Value::as_str);
        match (field("/type"), field("/subtype"), field("/request/subtype")) {
            (Some("control_request"), _, Some("can_use_tool")) => {
                return self.permission_requested(line, value);
            }
            (Some("result"), _, _) => return self.result(line, value, drifted),
            (Some("system"), Some("init"), _) => return self.init(line, value, drifted),
            // The session's name, kept for Core to show until the record
            // holds it; the line itself stays a passthrough, as it is below.
            (Some("system"), Some("session_title_changed"), _) => {
                self.renamed = true;
                if let Some(title) = field("/title") {
                    let count = self.announced_title.as_ref().map_or(0, |(n, _)| *n);
                    self.announced_title = Some((count + 1, title.to_string()));
                }
            }
            // The mode right after `set_permission_mode`; most status lines
            // carry none and leave it. The line stays a passthrough.
            (Some("system"), Some("status"), _) => {
                if let Some(mode) = field("/permissionMode") {
                    self.permission_mode = Some(mode.to_string());
                }
            }
            // Noted for its end; the line stays a passthrough.
            (Some("system"), Some("task_started"), _) => {
                if value["is_backgrounded"] == true
                    && let Some(task) = field("/task_id")
                {
                    self.background_tasks.insert(task.to_string());
                }
            }
            // A task may end more than once, when the person or the agent
            // resumes it, so it stays noted.
            (Some("system"), Some("task_notification"), _)
                if field("/task_id").is_some_and(|task| self.background_tasks.contains(task)) =>
            {
                let ended =
                    markup::task_ended(field("/tool_use_id").map(String::from), field("/status"));
                return vec![at(line, Event::TaskEnded(ended))];
            }
            _ => {}
        }

        if let Some(kind) = drifted {
            // A kind the wire models but whose fields did not fit: the CLI has
            // changed shape. Say so, and keep the line (PROTO-AGENT-EVENTS-R10).
            return vec![drift_error(line, &kind), passthrough(line, value)];
        }

        match message {
            CliMessage::System(SystemMessage::PermissionDenied(denied)) => {
                let mut out = self.ensure_turn(line);
                out.push(at(
                    line,
                    Event::PermissionDeniedUnanswered(PermissionDeniedUnanswered {
                        tool_use_id: denied.tool_use_id,
                        tool_name: denied.tool_name,
                        message: denied.message,
                    }),
                ));
                out
            }
            CliMessage::Assistant(reply) => self.assistant(line, reply, value),
            CliMessage::User(user) => {
                self.tool_results(line, user.message.content, user.is_replay, user.uuid, value)
            }
            CliMessage::StreamEvent(stream) => self.stream_event(line, stream, value),
            CliMessage::RateLimitEvent(event) => {
                // Read again from the line's text: `value` has sorted the
                // keys of `unifiedWindows`, whose order the windows keep
                // (PROTO-CLAUDE-CODE-STREAM-R76). The typed read above
                // succeeded, so this one does too; the fallback is belt and braces.
                let event = serde_json::from_str::<RateLimitEvent>(&line.line).unwrap_or(event);
                vec![at(
                    line,
                    Event::UsageUpdated(UsageUpdated {
                        rate_limit: Some(rate_limit(&event.rate_limit_info)),
                        ..UsageUpdated::default()
                    }),
                )]
            }
            CliMessage::ControlResponse(answer) => {
                self.control_response(line, answer.response, value)
            }
            CliMessage::ControlCancelRequest(cancel) => {
                let Some(prompt) = self.permissions.remove(&cancel.request_id) else {
                    return vec![passthrough(line, value)];
                };
                // The CLI withdrew a prompt it was waiting on (after an
                // interrupt, say): the tool will not run, and nobody asked
                // the user, so the backend decided.
                let mut out = vec![at(line, withdrawn(cancel.request_id, &prompt.asks))];
                out.extend(self.running_unless_waiting(line));
                out
            }
            // Status, summaries, thinking-token estimates, keep-alives, and
            // anything this version does not know.
            _ => vec![passthrough(line, value)],
        }
    }

    /// `system/init`, read from the raw JSON so a drifted one still starts the
    /// session with whatever it carries.
    fn init(&mut self, line: &RawLine, value: Value, drifted: Option<String>) -> Vec<Projected> {
        let mut out = Vec::new();
        if let Some(kind) = &drifted {
            out.push(drift_error(line, kind));
        }
        self.minimal_mode = started_in_minimal_mode(&value);
        // Every turn's `init` says the model and mode it runs with.
        if let Some(model) = value["model"].as_str() {
            self.model = Some(model.to_string());
        }
        if let Some(mode) = value["permissionMode"].as_str() {
            self.permission_mode = Some(mode.to_string());
        }
        if let Some(path) = value["messaging_socket_path"].as_str() {
            self.messaging_address = Some(format!("uds:{path}"));
        }
        // The CLI repeats `init` at the start of every turn; only the first
        // announces the session (PROTO-CLAUDE-CODE-STREAM-R06).
        if !self.session_started {
            self.session_started = true;
            let text = |key: &str| value[key].as_str().unwrap_or_default().to_string();
            let capabilities = value["capabilities"]
                .as_array()
                .map(|all| {
                    all.iter()
                        .filter_map(Value::as_str)
                        .map(String::from)
                        .collect()
                })
                .unwrap_or_default();
            out.push(at(
                line,
                Event::SessionStarted(SessionStarted {
                    backend: BACKEND.into(),
                    backend_version: text("claude_code_version"),
                    model: text("model"),
                    cwd: text("cwd"),
                    capabilities,
                    backend_session_id: value["session_id"].as_str().map(String::from),
                }),
            ));
        }
        // `init` marks the start of a turn. One is normally open already, from
        // the host's user message; when none is, the turn began some other
        // way: a message queued while the last turn ran, or a one-shot prompt
        // given on the command line. Either way a user's message started it.
        if !self.turn_open {
            out.extend(self.open_turn(line, TurnTrigger::User));
        }
        if out.is_empty() || drifted.is_some() {
            out.push(passthrough(line, value));
        }
        out
    }

    fn assistant(
        &mut self,
        line: &RawLine,
        reply: AssistantMessage,
        value: Value,
    ) -> Vec<Projected> {
        let mut out = self.ensure_turn(line);
        if reply.parent_tool_use_id.is_none() && reply.error.is_none() {
            self.main_model = Some(reply.message.model.clone());
        }
        // Read before `reply_events` takes the message apart; projected after
        // the message's own events. A synthetic message (a failed login, a
        // local command's output) made no API call, so it generated nothing.
        let output = (reply.message.model != SYNTHETIC_MODEL)
            .then(|| reply.message.usage.as_ref()?.output_tokens)
            .flatten();
        let mut usage =
            output.map(|tokens| self.turn_output(line, reply.message.id.clone(), tokens));
        // The context in use while the turn runs (PROTO-CLAUDE-CODE-STREAM-R71):
        // what the model holds after the call this line came from. Only the
        // main thread's: a subagent's line counts the subagent's own context.
        let context = (reply.parent_tool_use_id.is_none()
            && reply.message.model != SYNTHETIC_MODEL)
            .then(|| reply.message.usage.as_ref().and_then(call_context))
            .flatten();
        if let Some(tokens) = context {
            match &mut usage {
                // One `usage.updated` per line: the turn's output so far and
                // the context together.
                Some(Projected {
                    event: Event::UsageUpdated(update),
                    ..
                }) => update.context_tokens = Some(tokens),
                _ => {
                    usage = Some(at(
                        line,
                        Event::UsageUpdated(UsageUpdated {
                            context_tokens: Some(tokens),
                            ..UsageUpdated::default()
                        }),
                    ));
                }
            }
        }
        // The session record keeps this message under the same `uuid`, which
        // is how Core yields it once when it is in both (PROTO-AGENT-EVENTS-R12).
        let message_id = Some(reply.uuid.clone());
        let events = reply_events(
            &mut self.blocks_seen,
            reply.message,
            reply.error.as_deref(),
            reply.parent_tool_use_id,
        );
        if events.is_empty() {
            out.push(Projected::of_message(
                message_id.clone(),
                passthrough(line, value).event,
            ));
        }
        for mut event in events {
            if self.minimal_mode {
                event = minimal_mode_failure(event);
            }
            // The complete block ends its stream.
            match &event {
                Event::AssistantText(AssistantText { block_id, .. })
                | Event::AssistantThinking(AssistantThinking { block_id, .. }) => {
                    self.streaming.remove(block_id);
                }
                _ => {}
            }
            out.push(Projected::of_message(message_id.clone(), event));
        }
        out.extend(usage);
        out
    }

    /// A `user` line: tool results the CLI produced, or the echo of host
    /// messages the CLI has just taken into a turn.
    fn tool_results(
        &mut self,
        line: &RawLine,
        content: MessageContent,
        is_replay: Option<bool>,
        uuid: String,
        value: Value,
    ) -> Vec<Projected> {
        // A subagent's report, which is no message: it opens no turn, and goes
        // under the line's id, since the record holds it too
        // (PROTO-CLAUDE-CODE-STREAM-R102).
        if crate::peers::is_hand_back(value.get("origin")) {
            return vec![Projected::of_message(
                Some(uuid),
                passthrough(line, value).event,
            )];
        }
        // A message another session sent: the CLI marks it an echo too, but
        // no host message is behind it. It belongs to the turn it starts, or
        // to the one that took it in after a tool (FLOW-CO-WORK-R02).
        let text = || {
            user_message(&value)
                .map(|message| message.text)
                .unwrap_or_default()
        };
        if let Some(message) = crate::peers::peer_message(value.get("origin"), text) {
            let mut out = self.ensure_turn(line);
            out.push(Projected::of_message(
                Some(uuid),
                Event::UserMessage(message),
            ));
            return out;
        }
        if is_replay == Some(true) {
            return self.echo(line, uuid, value);
        }
        let results = tool_result_events(content);
        if results.is_empty() {
            return vec![passthrough(line, value)];
        }
        let mut out = self.ensure_turn(line);
        out.extend(
            results
                .into_iter()
                .map(|event| Projected::of_message(Some(uuid.clone()), event)),
        );
        out
    }

    fn stream_event(
        &mut self,
        line: &RawLine,
        stream: StreamEventMessage,
        value: Value,
    ) -> Vec<Projected> {
        let message_id = stream
            .extra
            .get("api_message_id")
            .and_then(Value::as_str)
            .map(String::from)
            .or_else(|| self.stream_message.get(&stream.parent_tool_use_id).cloned());
        // A subagent's words and thinking as they stream show nowhere, as its
        // complete blocks do not (PROTO-CLAUDE-CODE-STREAM-R109). Its message's
        // start and token counts are still read below.
        if stream.parent_tool_use_id.is_some()
            && matches!(
                stream.event,
                StreamEvent::ContentBlockStart { .. } | StreamEvent::ContentBlockDelta { .. }
            )
        {
            return vec![passthrough(line, value)];
        }
        match stream.event {
            StreamEvent::MessageStart { message } => {
                self.stream_message
                    .insert(stream.parent_tool_use_id.clone(), message.id);
            }
            StreamEvent::ContentBlockStart {
                index,
                content_block: ContentBlock::Text { text, .. },
            } => {
                if let Some(message_id) = message_id {
                    self.streaming.insert(
                        block_id(&message_id, index),
                        StreamedText {
                            first_raw: line.index,
                            text,
                            thinking: false,
                            shown: false,
                        },
                    );
                }
            }
            StreamEvent::ContentBlockStart {
                index,
                content_block: ContentBlock::Thinking { thinking, .. },
            } => {
                // Thinking shows from its start, not only once complete
                // (FLOW-READ-TRANSCRIPT-R11): the model can think for long
                // before anything else arrives.
                if let Some(message_id) = message_id {
                    let block_id = block_id(&message_id, index);
                    let streamed = StreamedText {
                        first_raw: line.index,
                        text: thinking,
                        thinking: true,
                        shown: true,
                    };
                    let event = at(
                        line,
                        Event::AssistantThinking(thinking_so_far(block_id.clone(), &streamed)),
                    );
                    self.streaming.insert(block_id, streamed);
                    let mut out = self.ensure_turn(line);
                    out.push(event);
                    return out;
                }
            }
            StreamEvent::ContentBlockDelta {
                index,
                delta: Delta::ThinkingDelta { thinking, .. },
            } if !thinking.is_empty() => {
                // A summary the CLI shares grows like text; the usual delta
                // withholds it and carries only a token estimate.
                if let Some(message_id) = message_id {
                    let block_id = block_id(&message_id, index);
                    if let Some(streamed) = self.streaming.get_mut(&block_id)
                        && streamed.thinking
                    {
                        streamed.text.push_str(&thinking);
                        let event = at(
                            line,
                            Event::AssistantThinking(thinking_so_far(block_id, streamed)),
                        );
                        let mut out = self.ensure_turn(line);
                        out.push(event);
                        return out;
                    }
                }
            }
            StreamEvent::ContentBlockDelta {
                index,
                delta: Delta::TextDelta { text, .. },
            } => {
                if let Some(message_id) = message_id {
                    // Text so far, growing with each delta; the complete
                    // `assistant` line ends the block with `final: true`
                    // (PROTO-AGENT-EVENTS-R07).
                    let block_id = block_id(&message_id, index);
                    let streamed = self
                        .streaming
                        .entry(block_id.clone())
                        .or_insert(StreamedText {
                            first_raw: line.index,
                            text: String::new(),
                            thinking: false,
                            shown: false,
                        });
                    streamed.text.push_str(&text);
                    streamed.shown = true;
                    let event = at(
                        line,
                        Event::AssistantText(AssistantText {
                            block_id,
                            text: streamed.text.clone(),
                            is_final: false,
                        }),
                    );
                    let mut out = self.ensure_turn(line);
                    out.push(event);
                    return out;
                }
            }
            StreamEvent::MessageDelta {
                usage:
                    Some(Usage {
                        output_tokens: Some(tokens),
                        ..
                    }),
                ..
            } => {
                // Usage counts toward the open turn only: a stray one after
                // `result` opens no turn of its own.
                if let Some(message_id) = message_id
                    && self.turn_open
                {
                    return vec![self.turn_output(line, message_id, tokens)];
                }
            }
            _ => {}
        }
        vec![passthrough(line, value)]
    }

    /// A `usage.updated` with the turn's output tokens so far, after a line
    /// reported `tokens` for the API message `message_id`
    /// (PROTO-AGENT-EVENTS-R17). The CLI reports a message's count more than
    /// once as it grows, and an `assistant` line can carry an earlier count
    /// than a `message_delta` already gave, so each message counts once, at
    /// the highest count seen for it; the sum then never decreases.
    fn turn_output(&mut self, line: &RawLine, message_id: String, tokens: u64) -> Projected {
        let seen = self.output_tokens.entry(message_id).or_insert(0);
        *seen = (*seen).max(tokens);
        at(
            line,
            Event::UsageUpdated(UsageUpdated {
                // Saturating: absurd counts from the CLI must not wrap the
                // sum (or panic a debug build).
                turn_output_tokens: Some(
                    self.output_tokens
                        .values()
                        .fold(0u64, |sum, n| sum.saturating_add(*n)),
                ),
                ..UsageUpdated::default()
            }),
        )
    }

    /// `result`: the turn ends. Read from the raw JSON, so a drifted line
    /// still closes the turn (as an error) rather than leaving it open forever.
    fn result(&mut self, line: &RawLine, value: Value, drifted: Option<String>) -> Vec<Projected> {
        let mut out = Vec::new();
        if let Some(kind) = &drifted {
            out.push(drift_error(line, kind));
        }
        out.extend(self.ensure_turn(line));
        out.extend(self.finish_streams());
        out.extend(self.settle_prompts(line));
        // The CLI echoes a message written to an idle CLI within the turn it
        // opens. One it did not echo by the turn's end never will be (a
        // command such as `/compact` is echoed only as its output), so it is
        // forgotten, and later echoes are matched with the messages after it.
        self.unechoed.clear();

        let is_error = value["is_error"].as_bool();
        let outcome = match drifted {
            // Whatever the line says, Ersa could not read it as a success.
            Some(_) => TurnOutcome::Error,
            None => outcome(&value),
        };
        out.push(at(
            line,
            Event::TurnCompleted(TurnCompleted {
                turn: Some(self.turn),
                outcome,
                duration_ms: Some(value["duration_ms"].as_u64().unwrap_or(0)),
                is_error: is_error.unwrap_or(drifted.is_some()),
                // On an error `result` repeats the error text, which the error
                // event already carries.
                final_text: value["result"]
                    .as_str()
                    .filter(|_| outcome == TurnOutcome::Success && is_error == Some(false))
                    .map(String::from),
            }),
        ));
        // PROTO-CLAUDE-CODE-STREAM-R08: cost from `total_cost_usd` (a running
        // total for the session), context from `usage`, window from
        // `modelUsage`.
        let model_usage = value["modelUsage"].as_object();
        let window_of = |usage: &Value| usage["contextWindow"].as_u64();
        // The CLI's answer about the current model's window stands over
        // `modelUsage`'s (PROTO-CLAUDE-CODE-STREAM-R74).
        let answered = self.window_answered_for.as_ref() == Some(&self.model);
        let window = self
            .main_model
            .as_ref()
            .and_then(|model| model_usage?.get(model))
            .and_then(window_of)
            .or_else(|| model_usage?.values().filter_map(window_of).max())
            .filter(|_| !answered);
        out.push(at(
            line,
            Event::UsageUpdated(UsageUpdated {
                context_tokens: context_tokens(&value["usage"]),
                context_window: window,
                cost_usd_total: value["total_cost_usd"].as_f64(),
                turns: Some(self.turn),
                ..UsageUpdated::default()
            }),
        ));
        // A message written during the turn waits in the CLI, which runs it
        // next: the session is still working until then
        // (PROTO-CLAUDE-CODE-STREAM-R67).
        out.push(state(
            line,
            if self.waiting.is_empty() {
                LifecycleState::Idle
            } else {
                LifecycleState::Running
            },
        ));

        // Message ids and streams never span turns.
        self.turn_open = false;
        self.blocks_seen.clear();
        self.stream_message.clear();
        self.output_tokens.clear();
        if drifted.is_some() {
            out.push(passthrough(line, value));
        }
        out
    }

    /// Final events for blocks whose stream was shown but whose complete
    /// `assistant` line never came (an interrupt, an API error), in the order
    /// they started, so every shown block ends (PROTO-AGENT-EVENTS-R07).
    fn finish_streams(&mut self) -> Vec<Projected> {
        let mut unfinished: Vec<(String, StreamedText)> = self
            .streaming
            .drain()
            .filter(|(_, streamed)| streamed.shown)
            .collect();
        unfinished.sort_by_key(|(_, streamed)| streamed.first_raw);
        unfinished
            .into_iter()
            .map(|(block_id, streamed)| Projected {
                message_id: None,
                event: if streamed.thinking {
                    Event::AssistantThinking(AssistantThinking {
                        is_final: true,
                        ..thinking_so_far(block_id, &streamed)
                    })
                } else {
                    Event::AssistantText(AssistantText {
                        block_id,
                        text: streamed.text,
                        is_final: true,
                    })
                },
            })
            .collect()
    }

    /// Prompts still pending when a turn ends without the CLI withdrawing
    /// them: the turn is over, so they are moot. Each is settled by the
    /// backend, in the order they arrived, so the shelf drops it and a late
    /// answer is not mistaken for a pending one.
    fn settle_prompts(&mut self, line: &RawLine) -> Vec<Projected> {
        let mut leftover: Vec<(String, PendingPrompt)> = self.permissions.drain().collect();
        leftover.sort_by_key(|(_, prompt)| prompt.raw);
        leftover
            .into_iter()
            .map(|(request_id, prompt)| at(line, withdrawn(request_id, &prompt.asks)))
            .collect()
    }

    /// `session.state running` after a prompt is settled, unless another
    /// prompt is still waiting on the user, or the turn has already ended.
    fn running_unless_waiting(&self, line: &RawLine) -> Option<Projected> {
        (self.turn_open && self.permissions.is_empty())
            .then(|| state(line, LifecycleState::Running))
    }

    /// `can_use_tool`, read from the raw JSON: a prompt the CLI waits on must
    /// reach the shelf even if its shape has drifted, or the turn stalls.
    fn permission_requested(&mut self, line: &RawLine, value: Value) -> Vec<Projected> {
        let ask = &value["request"];
        let text = |key: &str| ask[key].as_str().map(String::from);
        // Without an id nothing can answer it; the driver cannot either.
        let Some(request_id) = value["request_id"].as_str().map(String::from) else {
            return error_and_passthrough(
                line,
                format!(
                    "raw line {}: a can_use_tool request without a request id",
                    line.index
                ),
                value,
            );
        };
        // The CLI is waiting on this prompt, so it reaches the shelf even
        // without a tool name or an object input: the user can still answer
        // it, and the error and passthrough say what was missing.
        let tool_name = text("tool_name");
        let input = ask["input"].as_object().cloned();
        let defect = (tool_name.is_none() || input.is_none()).then(|| {
            protocol_error(
                line,
                format!(
                    "raw line {}: can_use_tool {request_id} has no tool name or no object input",
                    line.index
                ),
            )
        });
        let tool_name = tool_name.unwrap_or_else(|| "unknown".into());
        let input = input.unwrap_or_default();
        // The CLI asks the user a question through a tool of its own; that
        // request is a question, never a permission request (R18).
        if tool_name == QUESTION_TOOL {
            return self.question_asked(line, request_id, &input, defect, value);
        }
        let cli_suggestions = ask["permission_suggestions"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let offered = suggestions::offered(&cli_suggestions);
        let flag = |key: &str| ask[key].as_bool().unwrap_or(false);
        let reason = match &ask["decision_reason"] {
            Value::Null => None,
            Value::String(text) => Some(strip_ansi(text)),
            other => Some(other.to_string()),
        };
        let event = PermissionRequested {
            request_id: request_id.clone(),
            tool_use_id: text("tool_use_id").unwrap_or_default(),
            tool_name,
            display_name: text("display_name"),
            description: text("description"),
            input,
            blocked_path: text("blocked_path"),
            suggestions: offered.iter().map(|(_, s)| s.clone()).collect(),
            flags: PermissionFlags {
                default_to_no: flag("default_to_no"),
                suppress_always_allow: flag("suppress_always_allow_rule"),
                requires_user_interaction: flag("requires_user_interaction"),
                classifier_approvable: flag("classifier_approvable"),
            },
            reason: reason.map(|text| PermissionReason {
                kind: ask["decision_reason_type"]
                    .as_str()
                    .unwrap_or("unspecified")
                    .to_string(),
                text,
            }),
        };
        self.permissions.insert(
            request_id,
            PendingPrompt {
                raw: line.index,
                asks: Asks::Permission(offered),
            },
        );

        let mut out: Vec<Projected> = defect.iter().cloned().collect();
        out.extend(self.ensure_turn(line));
        out.push(at(line, Event::PermissionRequested(event)));
        out.push(state(line, LifecycleState::WaitingUser));
        if defect.is_some() {
            out.push(passthrough(line, value));
        }
        out
    }

    /// A `can_use_tool` request for the CLI's question tool: one
    /// `question.asked`, and the session waits on the user (R18).
    fn question_asked(
        &mut self,
        line: &RawLine,
        request_id: String,
        input: &serde_json::Map<String, Value>,
        mut defect: Option<Projected>,
        value: Value,
    ) -> Vec<Projected> {
        let (asked, malformed) = questions::asked(input);
        // A question the CLI waits on reaches the user even when its shape
        // has drifted, since they can still decline it; the error says what
        // was missing and the passthrough keeps the line.
        if defect.is_none() && (asked.is_empty() || malformed > 0) {
            defect = Some(protocol_error(
                line,
                format!(
                    "raw line {}: {QUESTION_TOOL} request {request_id} has {} question(s), \
                     {malformed} of them without text",
                    line.index,
                    asked.len()
                ),
            ));
        }
        self.permissions.insert(
            request_id.clone(),
            PendingPrompt {
                raw: line.index,
                asks: Asks::Question(asked.clone()),
            },
        );
        let mut out: Vec<Projected> = defect.iter().cloned().collect();
        out.extend(self.ensure_turn(line));
        out.push(at(
            line,
            Event::QuestionAsked(QuestionAsked {
                request_id,
                questions: asked,
            }),
        ));
        out.push(state(line, LifecycleState::WaitingUser));
        if defect.is_some() {
            out.push(passthrough(line, value));
        }
        out
    }

    fn control_response(
        &mut self,
        line: &RawLine,
        answer: CliResponse,
        value: Value,
    ) -> Vec<Projected> {
        match answer {
            CliResponse::Success(success) if self.initialize_ids.remove(&success.request_id) => {
                let reply: InitializeResponse = match success.payload() {
                    Ok(reply) => reply,
                    Err(e) => {
                        return error_and_passthrough(
                            line,
                            format!(
                                "raw line {}: unexpected initialize response: {e}",
                                line.index
                            ),
                            value,
                        );
                    }
                };
                // Before the first turn's `init`, the mode the CLI starts in.
                if let Some(mode) = reply.current_permission_mode {
                    self.permission_mode = Some(mode);
                }
                // Only the version is projected; the rest (commands, models,
                // account) is for the developer pane until something needs it.
                match reply.claude_code_version.filter(|v| newer_than_tested(v)) {
                    Some(version) => vec![at(
                        line,
                        Event::SessionNotice(SessionNotice {
                            level: NoticeLevel::Warning,
                            code: NoticeCode::BackendVersionUntested,
                            message: format!(
                                "Claude Code {version} is newer than the newest version \
                                 Ersa was tested with ({MAX_TESTED_VERSION})."
                            ),
                            pid: None,
                        }),
                    )],
                    None => vec![passthrough(line, value)],
                }
            }
            CliResponse::Error(refusal) if self.initialize_ids.remove(&refusal.request_id) => {
                vec![at(
                    line,
                    Event::Error(ErrorEvent {
                        code: ErrorCode::BackendError,
                        message: format!(
                            "Claude Code refused to start the session: {}",
                            refusal.error
                        ),
                        recoverable: false,
                        action: Some(ErrorAction::Restart),
                    }),
                )]
            }
            // The model `set_model` resolved its choice to (fixture 25:
            // `haiku` answers `claude-haiku-5-5`), and the mode
            // `set_permission_mode` set (`{"mode":"acceptEdits"}`), so the
            // change is reported as the CLI takes it. The line stays a
            // passthrough.
            CliResponse::Success(success) if self.control_ids.contains_key(&success.request_id) => {
                let reported = self.control_ids.remove(&success.request_id);
                let field = |name: &str| {
                    success
                        .response
                        .as_ref()
                        .and_then(|answer| answer.get(name))
                        .and_then(Value::as_str)
                        .map(String::from)
                };
                match reported {
                    Some(Reported::Model) => {
                        if let Some(model) = field("model") {
                            self.model = Some(model);
                        }
                    }
                    Some(Reported::PermissionMode) => {
                        if let Some(mode) = field("mode") {
                            self.permission_mode = Some(mode);
                        }
                    }
                    None => {}
                }
                vec![passthrough(line, value)]
            }
            CliResponse::Error(refusal)
                if self.control_ids.remove(&refusal.request_id).is_some() =>
            {
                vec![passthrough(line, value)]
            }
            // The CLI's own count of the session's context and its window
            // (PROTO-CLAUDE-CODE-STREAM-R72). A refusal, or an answer with
            // neither figure, changes nothing (R73).
            CliResponse::Success(success) if self.context_requests.remove(&success.request_id) => {
                match self.context_answer(line, success.response.as_ref()) {
                    Some(update) => vec![update],
                    None => vec![passthrough(line, value)],
                }
            }
            CliResponse::Error(refusal) if self.context_requests.remove(&refusal.request_id) => {
                vec![passthrough(line, value)]
            }
            // The name the CLI generated for a new session. A refusal, an
            // answer with no title, or one past the deadline names nothing,
            // and says nothing to the user either (R50).
            CliResponse::Success(success)
                if self.title_requests.contains_key(&success.request_id) =>
            {
                let asked_at = self.title_requests.remove(&success.request_id);
                let title = success
                    .response
                    .as_ref()
                    .and_then(|answer| answer.get("title"))
                    .and_then(Value::as_str)
                    .filter(|title| !title.trim().is_empty());
                let in_time =
                    asked_at.is_none_or(|asked_at| within_title_deadline(&asked_at, &line.ts));
                if let Some(title) = title
                    && in_time
                    && !self.renamed
                {
                    let count = self.announced_title.as_ref().map_or(0, |(n, _)| *n);
                    self.announced_title = Some((count + 1, title.to_string()));
                }
                vec![passthrough(line, value)]
            }
            // Answers to interrupts and other host requests.
            _ => vec![passthrough(line, value)],
        }
    }

    /// A `usage.updated` from an answer to `get_context_usage`: `totalTokens`
    /// is the context in use, and `rawMaxTokens`, else `maxTokens`, the
    /// window of the model the session runs with (PROTO-CLAUDE-CODE-STREAM-R72).
    /// `None` when the answer holds neither (R73). A zero says nothing, as a
    /// zero count does on an `assistant` line.
    fn context_answer(&mut self, line: &RawLine, answer: Option<&Value>) -> Option<Projected> {
        let figure = |name: &str| {
            answer
                .and_then(|answer| answer.get(name))
                .and_then(Value::as_u64)
                .filter(|n| *n > 0)
        };
        let tokens = figure("totalTokens");
        let window = figure("rawMaxTokens").or_else(|| figure("maxTokens"));
        if tokens.is_none() && window.is_none() {
            return None;
        }
        if window.is_some() {
            // The answer names the model its window is for (2.1.316 fixture
            // `44-context-usage`); else it is the model the stream last
            // reported.
            let model = answer
                .and_then(|answer| answer.get("model"))
                .and_then(Value::as_str)
                .map(String::from)
                .or_else(|| self.model.clone());
            self.window_answered_for = Some(model);
        }
        Some(at(
            line,
            Event::UsageUpdated(UsageUpdated {
                context_tokens: tokens,
                context_window: window,
                ..UsageUpdated::default()
            }),
        ))
    }

    /// Opens a turn when a line belonging to one arrives with none open. A
    /// host user message normally opens it; this covers one-shot runs, whose
    /// prompt was a command-line argument and never a host line.
    fn ensure_turn(&mut self, line: &RawLine) -> Vec<Projected> {
        if self.turn_open {
            Vec::new()
        } else {
            self.open_turn(line, TurnTrigger::System)
        }
    }

    fn open_turn(&mut self, line: &RawLine, trigger: TurnTrigger) -> Vec<Projected> {
        self.turn += 1;
        self.turn_open = true;
        vec![
            at(
                line,
                Event::TurnStarted(TurnStarted {
                    turn: self.turn,
                    trigger,
                }),
            ),
            state(line, LifecycleState::Running),
        ]
    }
}

// ---------------------------------------------------------------------------
// Host lines

impl ClaudeProjector {
    fn host(&mut self, line: &RawLine, value: Value) -> Vec<Projected> {
        match value.get("type").and_then(Value::as_str) {
            Some("user") => self.host_user(line, value),
            Some("control_request") => {
                let id = value.get("request_id").and_then(Value::as_str);
                match (
                    value.pointer("/request/subtype").and_then(Value::as_str),
                    id,
                ) {
                    (Some("initialize"), Some(id)) => {
                        self.initialize_ids.insert(id.to_string());
                    }
                    (Some("set_model"), Some(id)) => {
                        self.control_ids.insert(id.to_string(), Reported::Model);
                    }
                    (Some("set_permission_mode"), Some(id)) => {
                        self.control_ids
                            .insert(id.to_string(), Reported::PermissionMode);
                    }
                    (Some("get_context_usage"), Some(id)) => {
                        self.context_requests.insert(id.to_string());
                    }
                    (Some("generate_session_title"), Some(id)) => {
                        self.title_requests.insert(id.to_string(), line.ts.clone());
                    }
                    // A rename sent wins over any name generated after it.
                    (Some("rename_session"), _) => self.renamed = true,
                    _ => {}
                }
                vec![passthrough(line, value)]
            }
            Some("control_response") => self.host_answer(line, value),
            _ => vec![passthrough(line, value)],
        }
    }

    /// A user message the host sent. Written to an idle CLI, it starts a
    /// turn: the CLI's `system/init` for the turn only arrives after it.
    /// Written while a turn runs, or while messages already wait, it waits
    /// in the CLI, and its `user.message` comes from the CLI's echo when the
    /// CLI takes it in (PROTO-CLAUDE-CODE-STREAM-R63, R65); the line itself stays
    /// a passthrough.
    fn host_user(&mut self, line: &RawLine, value: Value) -> Vec<Projected> {
        let Some(message) = user_message(&value) else {
            return vec![passthrough(line, value)];
        };
        if self.turn_open || !self.waiting.is_empty() {
            self.waiting.push(blocks(&value));
            return vec![passthrough(line, value)];
        }
        self.unechoed.push_back(blocks(&value));
        let mut out = self.open_turn(line, TurnTrigger::User);
        out.push(at(line, Event::UserMessage(message)));
        out
    }

    /// The CLI's echo of the host messages it just took into a turn. The
    /// waiting messages it holds, from the first in the order written, come
    /// back joined as this one message, as the record keeps them, so the
    /// echo is their `user.message`, under the record entry's id
    /// (PROTO-CLAUDE-CODE-STREAM-R63, R64, R68). The echo of
    /// a message written to an idle CLI repeats one already projected from
    /// its host line, and projects to nothing more, unless the CLI took in
    /// messages written a moment after it with it: their blocks follow its
    /// own. Echoes come in the order the messages were written. The CLI
    /// also marks a local command's output as an echo (a model change's, a
    /// compaction's: 2.1.316/25 to 27); an echo whose first block is not
    /// the first of the message it should repeat is no host message's, and
    /// stays a passthrough (R65, R66).
    fn echo(&mut self, line: &RawLine, uuid: String, value: Value) -> Vec<Projected> {
        let blocks = blocks(&value);
        let starts_as = |message: &[Value]| match (blocks.first(), message.first()) {
            (Some(echoed), Some(sent)) => same_block(echoed, sent),
            _ => false,
        };
        let shown = match self.unechoed.front() {
            Some(sent) if starts_as(sent) => self.unechoed.pop_front().map_or(0, |sent| sent.len()),
            _ if self.waiting.first().is_some_and(|sent| starts_as(sent)) => 0,
            _ => return vec![passthrough(line, value)],
        };
        // The waiting messages it holds come next, in the order written. One
        // written in the instant after the CLI took the others is not among
        // them: it still waits, for an echo of its own.
        let mut end = shown;
        let mut held = 0;
        for sent in &self.waiting {
            let holds = blocks
                .get(end..end + sent.len())
                .is_some_and(|echoed| echoed.iter().zip(sent).all(|(e, s)| same_block(e, s)));
            if !holds {
                break;
            }
            end += sent.len();
            held += 1;
        }
        let Some(message) = (held > 0)
            .then(|| user_message_of(&blocks[shown..end]))
            .flatten()
        else {
            return vec![passthrough(line, value)];
        };
        self.waiting.drain(..held);
        let mut out = self.ensure_turn(line);
        out.push(Projected::of_message(
            Some(uuid),
            Event::UserMessage(message),
        ));
        out
    }

    /// The host's `control_response`: the user's answer to a permission
    /// request or a question.
    fn host_answer(&mut self, line: &RawLine, value: Value) -> Vec<Projected> {
        let request_id = value
            .pointer("/response/request_id")
            .and_then(Value::as_str);
        let Some((request_id, PendingPrompt { asks, .. })) =
            request_id.and_then(|id| Some((id.to_string(), self.permissions.remove(id)?)))
        else {
            // An answer to something other than a pending prompt.
            return vec![passthrough(line, value)];
        };
        let decision = value.pointer("/response/response");
        let field = |name: &str| decision.and_then(|d| d.get(name));
        let allowed = field("behavior").and_then(Value::as_str) == Some("allow");
        let offered = match asks {
            Asks::Permission(offered) => offered,
            Asks::Question(asked) => {
                // An allow carries the answers keyed by question text; a deny
                // is the user declining (R19).
                let answers = match field("updatedInput").and_then(|input| input.get("answers")) {
                    Some(Value::Object(answers)) if allowed => questions::from_cli(&asked, answers),
                    _ => Vec::new(),
                };
                let mut out = vec![at(
                    line,
                    Event::QuestionAnswered(QuestionAnswered {
                        request_id,
                        answers,
                        declined: !allowed,
                        answered_by: AnsweredBy::User,
                    }),
                )];
                out.extend(self.running_unless_waiting(line));
                return out;
            }
        };
        let behavior = if allowed {
            PermissionBehavior::Allow
        } else {
            PermissionBehavior::Deny
        };
        // Which offered suggestions the answer applied, as indices into the
        // event's `suggestions`.
        let applied: Vec<u32> = field("updatedPermissions")
            .and_then(Value::as_array)
            .map(|updates| {
                updates
                    .iter()
                    .filter_map(|update| offered.iter().position(|(_, s)| &s.payload == update))
                    .map(|index| index as u32)
                    .collect()
            })
            .unwrap_or_default();
        let mut out = vec![at(
            line,
            Event::PermissionDecided(PermissionDecided {
                request_id,
                behavior,
                decided_by: DecidedBy::User,
                message: field("message").and_then(Value::as_str).map(String::from),
                applied_suggestions: (!applied.is_empty()).then_some(applied),
            }),
        )];
        out.extend(self.running_unless_waiting(line));
        out
    }
}

/// Whether a `system/init` shows the CLI started in its minimal mode
/// (`--bare`): a signed-out session lacks `scratchpad_path` and one with
/// auto-memory off lacks `memory_paths`, so a signed-out user with
/// auto-memory off lacks both (2.1.316/38-signed-out-no-auto-memory); only
/// minimal mode also lacks `messaging_socket_path`
/// (PROTO-CLAUDE-CODE-STREAM-R53). The conformance tests use it too, so the
/// projection and the check of each new version read the same signal (R54).
pub fn started_in_minimal_mode(init: &Value) -> bool {
    ["scratchpad_path", "memory_paths", "messaging_socket_path"]
        .iter()
        .all(|field| init.get(field).is_none())
}

/// A sign-in failure in a session the CLI started in its minimal mode: there
/// the CLI never reads the user's sign-in, so signing in can't help, and the
/// session can't go on (PROTO-CLAUDE-CODE-STREAM-R53). Only the live stream
/// shows the mode; a session record has no `system/init`, so read back, the
/// failure stays a sign-in failure (PROTO-AGENT-EVENTS-R22). Any other event
/// passes through unchanged.
fn minimal_mode_failure(event: Event) -> Event {
    match event {
        Event::Error(ErrorEvent {
            code: ErrorCode::AuthenticationFailed,
            ..
        }) => Event::Error(ErrorEvent {
            code: ErrorCode::BackendError,
            message: "Claude Code started in its minimal mode, which Ersa can't use.".into(),
            recoverable: false,
            action: None,
        }),
        other => other,
    }
}

// ---------------------------------------------------------------------------
// Messages, from either input

/// The events of one `assistant` message, live or from the session record:
/// both carry the same `message`, so both project through here
/// (PROTO-CLAUDE-CODE-STREAM-R15). Empty when no block maps to an event, in
/// which case the caller keeps the line as a passthrough.
///
/// `blocks_seen` counts, per message id, the blocks earlier lines carried. The
/// CLI writes one line per block, in order, so the count is the block's index,
/// which is also the index its stream events carry.
pub(crate) fn reply_events(
    blocks_seen: &mut HashMap<String, u64>,
    message: ApiMessage,
    error: Option<&str>,
    parent_tool_use_id: Option<String>,
) -> Vec<Event> {
    // A synthetic message carrying an error is the CLI telling Ersa something
    // went wrong, not the model speaking: it becomes a session error and never
    // transcript text (PROTO-CLAUDE-CODE-STREAM-R05).
    if let Some(error) = error {
        let text = plain_text(&message.content);
        let event = if error == "authentication_failed" {
            ErrorEvent {
                code: ErrorCode::AuthenticationFailed,
                message: text.unwrap_or_else(|| "Claude Code is not logged in.".into()),
                // The CLI keeps running; logging in and sending again works.
                recoverable: true,
                action: Some(ErrorAction::LogIn),
            }
        } else {
            ErrorEvent {
                code: ErrorCode::BackendError,
                message: text.unwrap_or_else(|| error.to_string()),
                recoverable: true,
                action: None,
            }
        };
        return vec![Event::Error(event)];
    }

    let mut events = Vec::new();
    for block in message.content {
        let seen = blocks_seen.entry(message.id.clone()).or_insert(0);
        let block_id = block_id(&message.id, *seen);
        *seen += 1;
        match block {
            // A subagent's own words and thinking: the transcript shows the
            // session's agent speaking, and these are not its words
            // (PROTO-CLAUDE-CODE-STREAM-R109).
            ContentBlock::Text { .. } | ContentBlock::Thinking { .. }
                if parent_tool_use_id.is_some() => {}
            ContentBlock::Text { text, .. } => events.push(Event::AssistantText(AssistantText {
                block_id,
                text,
                is_final: true,
            })),
            ContentBlock::Thinking { thinking, .. } => {
                events.push(Event::AssistantThinking(AssistantThinking {
                    block_id,
                    // Usually empty: the CLI withholds the text.
                    summary: (!thinking.is_empty()).then_some(thinking),
                    is_final: true,
                }))
            }
            ContentBlock::ToolUse {
                id, name, input, ..
            } => match input {
                Value::Object(input) => {
                    let call = tools::call_target(&name, &input);
                    events.push(Event::ToolRequested(ToolRequested {
                        tool_use_id: id,
                        name,
                        display_name: None,
                        input,
                        parent_tool_use_id: parent_tool_use_id.clone(),
                        target: call.target,
                        target_kind: call.target_kind,
                        edits: call.edits,
                    }))
                }
                _ => events.push(Event::Error(ErrorEvent {
                    code: ErrorCode::Protocol,
                    message: format!("tool_use {id} has an input that is not an object"),
                    recoverable: true,
                    action: None,
                })),
            },
            // A tool result never comes from the assistant; any other block
            // kind is new, and the caller's passthrough keeps it.
            ContentBlock::ToolResult { .. }
            | ContentBlock::Image { .. }
            | ContentBlock::Other(_) => {}
        }
    }
    events
}

/// The `tool.result` events of a `user` message, live or from the session
/// record (PROTO-CLAUDE-CODE-STREAM-R15). Empty when it carries no tool result.
pub(crate) fn tool_result_events(content: MessageContent) -> Vec<Event> {
    let MessageContent::Blocks(blocks) = content else {
        return Vec::new();
    };
    blocks
        .into_iter()
        .filter_map(|block| match block {
            ContentBlock::ToolResult {
                tool_use_id,
                content,
                is_error,
                ..
            } => {
                let (images, content) = take_images(content);
                Some(Event::ToolResult(ToolResult {
                    tool_use_id,
                    content: tool_output(content),
                    is_error: is_error.unwrap_or(false),
                    duration_ms: None,
                    images,
                }))
            }
            _ => None,
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Helpers

/// How a prompt the user never answered ends when the backend drops it (a
/// `control_cancel_request`, or the turn ending): a permission request is
/// denied by the backend, and a question answered by it with no answers.
fn withdrawn(request_id: String, asks: &Asks) -> Event {
    match asks {
        Asks::Permission(_) => Event::PermissionDecided(PermissionDecided {
            request_id,
            behavior: PermissionBehavior::Deny,
            decided_by: DecidedBy::Backend,
            message: None,
            applied_suggestions: None,
        }),
        Asks::Question(_) => Event::QuestionAnswered(QuestionAnswered {
            request_id,
            answers: Vec::new(),
            declined: false,
            answered_by: AnsweredBy::Backend,
        }),
    }
}

/// An event that came from `line` alone.
fn at(line: &RawLine, event: Event) -> Projected {
    Projected::from_line(line, event)
}

fn state(line: &RawLine, state: LifecycleState) -> Projected {
    at(
        line,
        Event::SessionState(SessionState {
            state,
            reason: None,
        }),
    )
}

/// An unfinished `assistant.thinking` for a streaming thinking block.
fn thinking_so_far(block_id: String, streamed: &StreamedText) -> AssistantThinking {
    AssistantThinking {
        block_id,
        summary: (!streamed.text.is_empty()).then(|| streamed.text.clone()),
        is_final: false,
    }
}

fn block_id(message_id: &str, index: u64) -> String {
    format!("{message_id}/{index}")
}

/// The fallback for a line that maps to nothing else (PROTO-AGENT-EVENTS-R02).
fn passthrough(line: &RawLine, payload: Value) -> Projected {
    at(
        line,
        Event::BackendPassthrough(BackendPassthrough {
            backend: BACKEND.into(),
            kind: kind_of(&payload),
            payload,
        }),
    )
}

/// `type` and the subtype that matters for it, joined with `/`, such as
/// `system/status` or `control_request/initialize`.
pub(crate) fn kind_of(payload: &Value) -> String {
    let Some(kind) = payload.get("type").and_then(Value::as_str) else {
        return "unknown".into();
    };
    let subtype = match kind {
        "control_request" => payload.pointer("/request/subtype"),
        "control_response" => payload.pointer("/response/subtype"),
        "stream_event" => payload.pointer("/event/type"),
        _ => payload.get("subtype"),
    };
    match subtype.and_then(Value::as_str) {
        Some(subtype) => format!("{kind}/{subtype}"),
        None => kind.to_string(),
    }
}

fn protocol_error(line: &RawLine, message: String) -> Projected {
    at(
        line,
        Event::Error(ErrorEvent {
            code: ErrorCode::Protocol,
            message,
            recoverable: true,
            action: None,
        }),
    )
}

/// A line that could not be projected: a recoverable error, then the line
/// itself, and projection carries on (PROTO-AGENT-EVENTS-R10).
fn error_and_passthrough(line: &RawLine, message: String, payload: Value) -> Vec<Projected> {
    vec![protocol_error(line, message), passthrough(line, payload)]
}

fn unparsable(line: &RawLine, message: String) -> Vec<Projected> {
    vec![
        protocol_error(line, message),
        at(
            line,
            Event::BackendPassthrough(BackendPassthrough {
                backend: BACKEND.into(),
                kind: "unparsed".into(),
                payload: Value::String(line.line.clone()),
            }),
        ),
    ]
}

/// The kinds the wire models; a line of one of these that still lands in an
/// `Unknown`/`Other` variant did not fit its model.
const MODELLED_TYPES: &[&str] = &[
    "system",
    "assistant",
    "user",
    "stream_event",
    "result",
    "rate_limit_event",
    "control_request",
    "control_response",
    "control_cancel_request",
    "keep_alive",
];
const MODELLED_SYSTEM: &[&str] = &[
    "init",
    "status",
    "task_summary",
    "post_turn_summary",
    "thinking_tokens",
    "permission_denied",
];

/// The kind of a line the wire models but could not type, if this is one.
fn misparsed(message: &CliMessage) -> Option<String> {
    match message {
        CliMessage::Unknown(value) => {
            let kind = value.get("type")?.as_str()?;
            MODELLED_TYPES.contains(&kind).then(|| kind.to_string())
        }
        CliMessage::System(SystemMessage::Other(value)) => {
            let subtype = value.get("subtype")?.as_str()?;
            MODELLED_SYSTEM
                .contains(&subtype)
                .then(|| format!("system/{subtype}"))
        }
        _ => None,
    }
}

/// The error for a line of a modelled kind whose fields did not fit its model:
/// the CLI's shape has drifted (PROTO-AGENT-EVENTS-R10).
fn drift_error(line: &RawLine, kind: &str) -> Projected {
    protocol_error(
        line,
        format!(
            "raw line {}: a {kind} line did not have the expected shape",
            line.index
        ),
    )
}

/// The content blocks of a host user line or its echo; a message whose
/// content is a plain string is one text block.
fn blocks(value: &Value) -> Vec<Value> {
    match value.pointer("/message/content") {
        Some(Value::Array(blocks)) => blocks.clone(),
        Some(Value::String(text)) => vec![serde_json::json!({ "type": "text", "text": text })],
        _ => Vec::new(),
    }
}

/// Whether an echoed content block is the one sent: the CLI ends a text
/// block with a newline when it joins messages taken in together
/// (2.1.316/53-replay-two-messages-during-turn).
fn same_block(echoed: &Value, sent: &Value) -> bool {
    match (echoed["text"].as_str(), sent["text"].as_str()) {
        (Some(echoed), Some(sent)) => echoed.trim_end_matches('\n') == sent.trim_end_matches('\n'),
        _ => echoed == sent,
    }
}

/// The `user.message` of a host user line or its echo, or `None` for one
/// with neither words nor attachments.
fn user_message(value: &Value) -> Option<UserMessage> {
    user_message_of(&blocks(value))
}

/// The `user.message` of these content blocks, or `None` when they hold
/// neither words nor attachments. A message with attachments carries its
/// images and its list of files and folders as blocks of their own, never as
/// its text (R26).
pub(crate) fn user_message_of(blocks: &[Value]) -> Option<UserMessage> {
    let (text, attachments) = crate::attachments::split(blocks);
    if text.is_none() && attachments.is_empty() {
        return None;
    }
    Some(UserMessage {
        text: text.unwrap_or_default(),
        origin: MessageOrigin::Human,
        peer: None,
        attachments,
    })
}

/// The text of a message's text blocks, if it has any.
fn plain_text(blocks: &[ContentBlock]) -> Option<String> {
    let texts: Vec<&str> = blocks
        .iter()
        .filter_map(|block| match block {
            ContentBlock::Text { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    (!texts.is_empty()).then(|| texts.join("\n"))
}

/// Takes each base64 image out of a tool result's blocks, in their order
/// (PROTO-AGENT-EVENTS-R28), leaving the result's other blocks. An image
/// without base64 data (one given by address, say) stays among the blocks,
/// since `images` carries only an image's data.
fn take_images(content: Option<MessageContent>) -> (Vec<ToolImage>, Option<MessageContent>) {
    let Some(MessageContent::Blocks(blocks)) = content else {
        return (Vec::new(), content);
    };
    let mut images = Vec::new();
    let mut rest = Vec::new();
    for block in blocks {
        if let ContentBlock::Image { source, .. } = &block
            && source["type"] == "base64"
            && let (Some(media_type), Some(data)) =
                (source["media_type"].as_str(), source["data"].as_str())
        {
            images.push(ToolImage {
                media_type: media_type.into(),
                data: data.into(),
            });
        } else {
            rest.push(block);
        }
    }
    // A result that held only images has no other content: `tool_output`
    // makes that the empty string, as for a result with no content at all.
    // The CLI's note of where it kept a copy of an image is not the tool's
    // content either, as it is not a message (fixture 2.1.330/10). A result
    // with no images keeps its blocks as they were, even none.
    let empty = rest.is_empty();
    let rest = MessageContent::Blocks(rest);
    let only_images = !images.is_empty() && (empty || names_cached_images(&rest));
    (images, (!only_images).then_some(rest))
}

/// Whether `content` is only the CLI's note of where it cached attached
/// images: text alone, every line of it `[Image: source: <path>]`. A note
/// with anything else in it is still shown.
pub(crate) fn names_cached_images(content: &MessageContent) -> bool {
    let cached = |text: &str| {
        !text.is_empty()
            && text
                .lines()
                .all(|line| line.starts_with("[Image: source: ") && line.ends_with(']'))
    };
    match content {
        MessageContent::Text(text) => cached(text),
        MessageContent::Blocks(blocks) => {
            !blocks.is_empty()
                && blocks.iter().all(|block| match block {
                    ContentBlock::Text { text, .. } => cached(text),
                    _ => false,
                })
        }
    }
}

/// A tool's output: plain text when it is only text, else the blocks as they
/// came.
fn tool_output(content: Option<MessageContent>) -> ToolResultContent {
    match content {
        None => ToolResultContent::Text(String::new()),
        Some(MessageContent::Text(text)) => ToolResultContent::Text(text),
        Some(MessageContent::Blocks(blocks)) => match plain_text(&blocks) {
            Some(text)
                if blocks
                    .iter()
                    .all(|b| matches!(b, ContentBlock::Text { .. })) =>
            {
                ToolResultContent::Text(text)
            }
            _ => ToolResultContent::Structured(
                serde_json::to_value(&blocks).unwrap_or(Value::Array(Vec::new())),
            ),
        },
    }
}

/// How a turn ended, from a `result` line. `success` and an interrupt are
/// recorded (an interrupt ends with `terminal_reason` `aborted_streaming`);
/// the others follow the SDK's result subtypes until a limit is recorded.
fn outcome(result: &Value) -> TurnOutcome {
    let subtype = result["subtype"].as_str().unwrap_or("");
    let reason = result["terminal_reason"].as_str().unwrap_or("");
    if subtype == "error_max_turns" {
        TurnOutcome::MaxTurns
    } else if reason.contains("interrupt") || reason.contains("abort") {
        TurnOutcome::Interrupted
    } else if result["is_error"].as_bool() != Some(false) || subtype.starts_with("error") {
        TurnOutcome::Error
    } else {
        TurnOutcome::Success
    }
}

/// The size of the context after the turn, for the context ring, from a
/// `result` line's `usage`.
///
/// `usage`'s top-level counts are summed over every API call in the turn, so
/// they count the shared prefix once per call. The context the next request
/// starts from is what the last call sent and received; `usage.iterations`
/// lists the calls, so its last entry is used when present. Zero means the
/// turn made no call (a failed login, say) and says nothing about the context.
fn context_tokens(usage: &Value) -> Option<u64> {
    let counted = usage["iterations"]
        .as_array()
        .and_then(|calls| calls.last())
        .unwrap_or(usage);
    // The same sum as a reply's (R71), so the ring reads one way throughout.
    serde_json::from_value::<Usage>(counted.clone())
        .ok()
        .and_then(|counts| call_context(&counts))
}

/// What the model holds after the API call an `assistant` line came from: the
/// sum of its `message.usage` counts (PROTO-CLAUDE-CODE-STREAM-R71). `None`
/// when they sum to nothing.
fn call_context(usage: &Usage) -> Option<u64> {
    let total = [
        usage.input_tokens,
        usage.cache_creation_input_tokens,
        usage.cache_read_input_tokens,
        usage.output_tokens,
    ]
    .into_iter()
    .flatten()
    .fold(0u64, u64::saturating_add);
    (total > 0).then_some(total)
}

fn rate_limit(info: &RateLimitInfo) -> RateLimit {
    RateLimit {
        status: info.status.clone(),
        resets_at: info.resets_at.map(rfc3339_from_unix),
        // Which limit this is, such as `seven_day`.
        detail: info.rate_limit_type.clone(),
        // Every window, in the line's order (PROTO-CLAUDE-CODE-STREAM-R76).
        windows: info.unified_windows.as_ref().map(|windows| {
            windows
                .0
                .iter()
                .map(|(key, window)| UsageWindow {
                    id: key.clone(),
                    label: window_label(key).to_string(),
                    used: window.utilization,
                    resets_at: window.resets_at.map(rfc3339_from_unix),
                })
                .collect()
        }),
    }
}

/// The name to show for a usage window. The CLI gives none, so the windows the
/// adapter knows take the names Claude Desktop gives them in its plan usage
/// limits; any other keeps its key, so a limit not met before still counts.
fn window_label(key: &str) -> &str {
    match key {
        "seven_day" => "Weekly · all models",
        "five_hour" => "5-hour limit",
        "seven_day_overage_included" => "Weekly · Fable",
        other => other,
    }
}

/// Whether `version` is newer than [`MAX_TESTED_VERSION`]. A version that does
/// not read as dotted numbers is not compared, and gets no warning.
fn newer_than_tested(version: &str) -> bool {
    match (version_parts(version), version_parts(MAX_TESTED_VERSION)) {
        (Some(version), Some(tested)) => version > tested,
        _ => false,
    }
}

/// `2.1.302` as `[2, 1, 302]`; a suffix such as `-beta` on a part is ignored.
fn version_parts(version: &str) -> Option<Vec<u64>> {
    version
        .split('.')
        .map(|part| {
            let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
            digits.parse().ok()
        })
        .collect()
}

/// Removes ANSI escape sequences (`ESC [ … letter`), which the CLI puts in
/// some reasons meant for its terminal UI.
fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            // Parameters and intermediates, up to the final letter-like byte.
            for c in chars.by_ref() {
                if ('@'..='~').contains(&c) {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Unix seconds as an RFC 3339 UTC time, such as `2026-11-04T20:00:00Z`.
fn rfc3339_from_unix(seconds: i64) -> String {
    let days = seconds.div_euclid(86_400);
    let of_day = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        of_day / 3600,
        of_day % 3600 / 60,
        of_day % 60
    )
}

/// The calendar date `days` after 1970-01-01, in the proleptic Gregorian
/// calendar. Howard Hinnant's `civil_from_days`: shift to a calendar whose
/// year starts in March (so the leap day is last), then count 400-year eras.
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153; // 0 is March
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_unix_seconds_to_rfc3339() {
        assert_eq!(rfc3339_from_unix(0), "1970-01-01T00:00:00Z");
        assert_eq!(rfc3339_from_unix(1_700_000_000), "2023-11-14T22:13:20Z");
        assert_eq!(rfc3339_from_unix(951_782_400), "2000-02-29T00:00:00Z");
    }

    #[test]
    fn compares_versions_numerically() {
        assert!(!newer_than_tested("2.1.302"));
        assert!(!newer_than_tested("2.1.316"));
        assert!(!newer_than_tested("2.1.330"));
        assert!(!newer_than_tested("2.1.99"));
        assert!(newer_than_tested("2.1.331"));
        assert!(newer_than_tested("2.10.0"));
        assert!(newer_than_tested("3.0.0-beta"));
        assert!(!newer_than_tested("nightly"));
    }

    #[test]
    fn strips_ansi_escapes() {
        assert_eq!(
            strip_ansi("\u{1b}[1mBash\u{1b}[22m needs approval"),
            "Bash needs approval"
        );
        assert_eq!(strip_ansi("plain"), "plain");
    }

    #[test]
    fn kinds_join_type_and_subtype() {
        let kind = |v: Value| kind_of(&v);
        assert_eq!(
            kind(serde_json::json!({"type":"system","subtype":"status"})),
            "system/status"
        );
        assert_eq!(
            kind(serde_json::json!({"type":"control_request","request":{"subtype":"initialize"}})),
            "control_request/initialize"
        );
        assert_eq!(kind(serde_json::json!({"type":"keep_alive"})), "keep_alive");
        assert_eq!(kind(serde_json::json!([1])), "unknown");
    }
}
