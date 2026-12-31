//! The projection of a session's raw lines (PROTO-ANTIGRAVITY-ACP, A turn).

use std::collections::{HashMap, HashSet, VecDeque};

use ersa_adapter::{Direction, Projected, Projector, RawLine};
use ersa_protocol::events::{
    AnsweredBy, AssistantText, AssistantThinking, BackendPassthrough, DecidedBy, ErrorAction,
    ErrorCode, ErrorEvent, Event, FileEdit, LifecycleState, MessageOrigin, PermissionBehavior,
    PermissionDecided, PermissionFlags, PermissionRequested, Question, QuestionAnswered,
    QuestionAsked, SessionStarted, SessionState, TargetKind, ToolRequested, ToolResult,
    ToolResultContent, TurnCompleted, TurnOutcome, TurnStarted, TurnTrigger, UsageUpdated,
    UserMessage,
};
use serde_json::Value;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::attachments;
use crate::connection::AUTHENTICATION_REQUIRED;
use crate::controls::{MODE, MODEL, setting};
use crate::platform::host_path;
use crate::questions::{self, ELICITATION};

/// The server's request for the person's permission.
pub(crate) const PERMISSION: &str = "session/request_permission";

/// The requests that open a session.
const OPENS: [&str; 4] = [
    "session/new",
    "session/resume",
    "session/load",
    "session/fork",
];

/// Turns one session's lines, in both directions, into events.
///
/// The server's answers carry only the id of the request they answer, so the
/// projector remembers each request the adapter wrote until its answer comes.
/// A turn runs for exactly as long as a prompt is unanswered.
#[derive(Default)]
pub(crate) struct AntigravityProjector {
    /// Requests of the adapter's with no answer yet, prompts apart.
    asked: HashMap<u64, Asked>,
    /// Prompts with no answer yet, in the order they were written.
    prompts: VecDeque<u64>,
    /// The CLI's version, once `initialize` is answered.
    version: String,
    /// The session's folder, which a prompt's files are named from.
    cwd: String,
    /// The number of the current or last turn; 0 before the first.
    turn: u32,
    /// The time of the line that started it.
    turn_began: String,
    text: Option<Block>,
    thinking: Option<Block>,
    /// The ids of the tool calls requested and not yet ended.
    calls: HashSet<String>,
    /// The permission requests with no answer yet, by the server's id.
    requests: HashMap<String, Asking>,
    /// The questions with no answer yet, by the server's id: Ersa's id for
    /// the request and what it asked.
    questions: HashMap<String, (String, Vec<Question>)>,
    /// The latest title, and how many the server has sent.
    title: Option<(u64, String)>,
    /// The session's model and mode as the server last gave them.
    model: Option<String>,
    mode: Option<String>,
    /// The prompt that began the current or last turn, by its request's id,
    /// and the mode in force then, which the server keeps the turn in
    /// (PROTO-ANTIGRAVITY-ACP, Controls).
    turn_prompt: u64,
    turn_mode: Option<String>,
    /// A change to another mode waits for the turn's end.
    mode_waits: bool,
}

/// A request whose answer the projector reads.
enum Asked {
    Initialize,
    /// One of [`OPENS`].
    Open {
        cwd: String,
        /// The session to continue; `None` for one that gets an id of its
        /// own.
        session: Option<String>,
    },
    /// `session/set_mode` and the mode asked for, which its answer does not
    /// repeat.
    Mode(String),
    /// Any other: a refusal says something, and so do the settings an answer
    /// holds.
    Other,
}

/// What the projector needs of a permission request to read its answer.
struct Asking {
    request_id: String,
    options: Value,
}

/// Which of the agent's two kinds of words a chunk carries.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Text,
    Thinking,
}

/// A block of the agent's words that may still grow.
struct Block {
    /// The server's `messageId`; chunks without one belong together.
    message_id: Option<String>,
    block_id: String,
    text: String,
}

impl Projector for AntigravityProjector {
    fn version(&self) -> u32 {
        1
    }

    fn project(&mut self, line: &RawLine) -> Vec<Projected> {
        // A line that is not JSON is carried as it is.
        let Ok(message) = serde_json::from_str::<Value>(&line.line) else {
            return vec![passthrough(line, Value::String(line.line.clone()))];
        };
        let events = match line.dir {
            Direction::Host => self.host(line, &message),
            Direction::Backend => self.server(line, &message),
        };
        if events.is_empty() {
            return vec![passthrough(line, message)];
        }
        events
    }

    fn announced_title(&self) -> Option<(u64, &str)> {
        self.title
            .as_ref()
            .map(|(count, title)| (*count, title.as_str()))
    }

    fn reported_model(&self) -> Option<&str> {
        self.model.as_deref()
    }

    fn reported_permission_mode(&self) -> Option<&str> {
        self.mode.as_deref()
    }

    fn turn_permission_mode(&self) -> Option<&str> {
        self.turn_mode.as_deref().filter(|_| self.mode_waits)
    }
}

/// Each method returns no events for a line that projects to nothing but
/// `backend.passthrough`.
impl AntigravityProjector {
    /// A line the adapter wrote.
    fn host(&mut self, line: &RawLine, message: &Value) -> Vec<Projected> {
        // The adapter's own requests have number ids; its answers to the
        // server repeat the server's string ones.
        if let Some(id) = message["id"].as_str() {
            if message["result"].get("action").is_some() {
                return self.question_answered(line, id, &message["result"]);
            }
            return self.permission_decided(line, id, message);
        }
        let (Some(id), Some(method)) = (message["id"].as_u64(), message["method"].as_str()) else {
            return Vec::new();
        };
        let params = &message["params"];
        if OPENS.contains(&method) {
            self.cwd = params["cwd"].as_str().unwrap_or_default().to_string();
        }
        let asked = match method {
            "session/prompt" => return self.prompt(line, id, params),
            "initialize" => Asked::Initialize,
            _ if OPENS.contains(&method) => Asked::Open {
                cwd: self.cwd.clone(),
                // A fork's is the original's, never its own.
                session: params["sessionId"]
                    .as_str()
                    .filter(|_| method != "session/fork")
                    .map(String::from),
            },
            "session/set_mode" => match params["modeId"].as_str() {
                Some(mode) => Asked::Mode(mode.to_string()),
                None => Asked::Other,
            },
            _ => Asked::Other,
        };
        self.asked.insert(id, asked);
        Vec::new()
    }

    /// A message from the person: it starts a turn, or joins the running one
    /// (PROTO-ANTIGRAVITY-ACP-R09).
    fn prompt(&mut self, line: &RawLine, id: u64, params: &Value) -> Vec<Projected> {
        let mut out = Vec::new();
        if self.prompts.is_empty() {
            out.push(self.start_turn(line, id));
        }
        let starts = !out.is_empty();
        self.prompts.push_back(id);
        if starts {
            out.push(self.state(line));
        }
        let blocks = params["prompt"].as_array().map_or(&[][..], Vec::as_slice);
        let words: Vec<&str> = blocks
            .iter()
            .filter_map(|block| block["text"].as_str())
            .collect();
        out.push(at(
            line,
            Event::UserMessage(UserMessage {
                text: words.join("\n"),
                origin: MessageOrigin::Human,
                peer: None,
                attachments: attachments::read(blocks, &self.cwd),
            }),
        ));
        out
    }

    /// A line the server wrote.
    fn server(&mut self, line: &RawLine, message: &Value) -> Vec<Projected> {
        if message["method"] == "session/update" {
            return self.update(line, message);
        }
        if message["method"] == PERMISSION {
            return self.permission_requested(line, message);
        }
        if message["method"] == ELICITATION {
            return self.question_asked(line, message);
        }
        match message["id"].as_u64() {
            Some(id) if message.get("method").is_none() => self.answer(line, id, message),
            _ => Vec::new(),
        }
    }

    /// The server asks before it acts (PROTO-ANTIGRAVITY-ACP-R17). It waits
    /// for the answer, so a request is shown even when it lacks its call's
    /// id or name, and the lack is said.
    fn permission_requested(&mut self, line: &RawLine, message: &Value) -> Vec<Projected> {
        // The connection refuses a request without a string id.
        let Some(id) = message["id"].as_str() else {
            return Vec::new();
        };
        let params = &message["params"];
        let call = &params["toolCall"];
        let tool_use_id = call_id(params);
        let name = call["name"].as_str();
        let request_id = request_id(tool_use_id, id);
        let lacks = tool_use_id.is_empty() || name.is_none();
        self.requests.insert(
            id.to_string(),
            Asking {
                request_id: request_id.clone(),
                options: params["options"].clone(),
            },
        );
        let requested = Event::PermissionRequested(PermissionRequested {
            request_id,
            tool_use_id: tool_use_id.to_string(),
            tool_name: name.unwrap_or("unknown").to_string(),
            display_name: None,
            description: call["rawInput"]["toolSummary"].as_str().map(String::from),
            input: call["rawInput"].as_object().cloned().unwrap_or_default(),
            blocked_path: None,
            suggestions: Vec::new(),
            flags: PermissionFlags::default(),
            reason: None,
        });
        let lack = lacks.then_some("a permission request without a call id or a tool name");
        self.asks(line, message, requested, lack)
    }

    /// A request or a question as `asked`, and the state it leaves. What it
    /// lacks is said, with the line it came on.
    fn asks(
        &self,
        line: &RawLine,
        message: &Value,
        asked: Event,
        lack: Option<&str>,
    ) -> Vec<Projected> {
        let mut out = Vec::new();
        if let Some(lack) = lack {
            out.push(at(
                line,
                Event::Error(ErrorEvent {
                    code: ErrorCode::Protocol,
                    message: format!("raw line {}: {lack}", line.index),
                    recoverable: true,
                    action: None,
                }),
            ));
        }
        out.push(at(line, asked));
        out.push(self.state(line));
        if lack.is_some() {
            out.push(passthrough(line, message.clone()));
        }
        out
    }

    /// The adapter's answer to a permission request. A canceled one was
    /// decided by the backend (PROTO-ANTIGRAVITY-ACP-R16).
    fn permission_decided(&mut self, line: &RawLine, id: &str, message: &Value) -> Vec<Projected> {
        let outcome = &message["result"]["outcome"];
        let selected = match outcome["outcome"].as_str() {
            Some("selected") => Some(&outcome["optionId"]),
            Some("cancelled") => None,
            // The connection's refusal of a method it does not serve.
            _ => return Vec::new(),
        };
        let Some(asking) = self.requests.remove(id) else {
            return Vec::new();
        };
        let allowed = selected.is_some_and(|selected| {
            let mut options = asking.options.as_array().into_iter().flatten();
            options.any(|o| o["optionId"] == *selected && o["kind"] == "allow_once")
        });
        let decided = Event::PermissionDecided(PermissionDecided {
            request_id: asking.request_id,
            behavior: if allowed {
                PermissionBehavior::Allow
            } else {
                PermissionBehavior::Deny
            },
            decided_by: if selected.is_some() {
                DecidedBy::User
            } else {
                DecidedBy::Backend
            },
            message: None,
            applied_suggestions: None,
        });
        let mut out = vec![at(line, decided)];
        if !self.waits() {
            out.push(self.state(line));
        }
        out
    }

    /// The agent asks the person (PROTO-ANTIGRAVITY-ACP-R19). A form Ersa
    /// can't read is only passed through: the adapter cancels it (R20).
    fn question_asked(&mut self, line: &RawLine, message: &Value) -> Vec<Projected> {
        let params = &message["params"];
        let (Some(id), Some(asked)) = (message["id"].as_str(), questions::asked(params)) else {
            return Vec::new();
        };
        let call = call_id(params);
        let request_id = request_id(call, id);
        self.questions
            .insert(id.to_string(), (request_id.clone(), asked.clone()));
        let event = Event::QuestionAsked(QuestionAsked {
            request_id,
            questions: asked,
        });
        let lack = call.is_empty().then_some("a question without a call id");
        self.asks(line, message, event, lack)
    }

    /// The adapter's answer to a question. A canceled one was withdrawn by
    /// the backend (PROTO-ANTIGRAVITY-ACP-R16).
    fn question_answered(&mut self, line: &RawLine, id: &str, result: &Value) -> Vec<Projected> {
        // No question for the cancel of a form that was never shown.
        let Some((request_id, asked)) = self.questions.remove(id) else {
            return Vec::new();
        };
        let answered = Event::QuestionAnswered(QuestionAnswered {
            request_id,
            answers: questions::answers(&asked, &result["content"]),
            declined: result["action"] == "decline",
            answered_by: if result["action"] == "cancel" {
                AnsweredBy::Backend
            } else {
                AnsweredBy::User
            },
        });
        let mut out = vec![at(line, answered)];
        if !self.waits() {
            out.push(self.state(line));
        }
        out
    }

    /// Whether a permission request or a question is unanswered.
    fn waits(&self) -> bool {
        !self.requests.is_empty() || !self.questions.is_empty()
    }

    /// What the session is doing: waiting on the person while a request or a
    /// question is unanswered, whatever its turn does
    /// (PROTO-ANTIGRAVITY-ACP-R34, R38).
    fn state(&self, line: &RawLine) -> Projected {
        let state = if self.waits() {
            LifecycleState::WaitingUser
        } else if self.prompts.is_empty() {
            LifecycleState::Idle
        } else {
            LifecycleState::Running
        };
        state_event(line, state)
    }

    fn update(&mut self, line: &RawLine, message: &Value) -> Vec<Projected> {
        let update = &message["params"]["update"];
        match update["sessionUpdate"].as_str() {
            Some("agent_message_chunk") => self.chunk(line, Kind::Text, update),
            Some("agent_thought_chunk") => self.chunk(line, Kind::Thinking, update),
            Some("tool_call") => {
                // It ends the words before it (PROTO-ANTIGRAVITY-ACP-R11).
                let mut out = self.end_blocks(line);
                let call = self.tool_call(update);
                if call.is_empty() {
                    out.push(passthrough(line, message.clone()));
                }
                out.extend(call);
                out
            }
            Some("tool_call_update") => self.tool_ended(update).into_iter().collect(),
            Some("usage_update") => vec![at(
                line,
                Event::UsageUpdated(UsageUpdated {
                    context_tokens: update["used"].as_u64(),
                    context_window: update["size"].as_u64(),
                    turn_output_tokens: update
                        .pointer("/_meta/antigravity/turnUsage/outputTokens")
                        .and_then(Value::as_u64),
                    ..UsageUpdated::default()
                }),
            )],
            // What the session reports, and no event of its own.
            Some("config_option_update") => {
                self.reports(update);
                Vec::new()
            }
            Some("current_mode_update") => {
                if let Some(mode) = update["currentModeId"].as_str() {
                    self.mode = Some(mode.to_string());
                }
                Vec::new()
            }
            Some("session_info_update") => {
                // An update can carry other facts and no title.
                if let Some(title) = update["title"].as_str().filter(|title| !title.is_empty()) {
                    let count = self.title.as_ref().map_or(0, |(count, _)| *count);
                    self.title = Some((count + 1, title.to_string()));
                }
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    /// One chunk of the agent's words (PROTO-ANTIGRAVITY-ACP-R11).
    fn chunk(&mut self, line: &RawLine, kind: Kind, update: &Value) -> Vec<Projected> {
        // With no turn running there is nothing for the words to belong to
        // (R35).
        if self.prompts.is_empty() {
            return Vec::new();
        }
        let Some(words) = update["content"]["text"].as_str() else {
            return Vec::new();
        };
        let message_id = update["messageId"].as_str();
        let mut out = Vec::new();
        // Another message ends the last one's blocks, of both kinds.
        for ended in [Kind::Thinking, Kind::Text] {
            let open = self.open(ended);
            if open
                .as_ref()
                .is_some_and(|b| b.message_id.as_deref() != message_id)
            {
                out.extend(open.take().map(|block| block.event(line, ended, true)));
            }
        }
        let block = self.open(kind).get_or_insert_with(|| Block {
            message_id: message_id.map(String::from),
            // The raw line's index, which one view never sees twice, whatever
            // runs of the backend it holds; `messageId` is shared by the
            // thinking and the text of one message.
            block_id: format!("block-{}", line.index),
            text: String::new(),
        });
        block.text.push_str(words);
        out.push(block.event(line, kind, false));
        out
    }

    /// A tool call, with its result when it arrives already ended, as a
    /// session's record gives it (PROTO-ANTIGRAVITY-ACP-R12). A turn need
    /// not be running: a command can run on past it.
    pub(crate) fn tool_call(&mut self, update: &Value) -> Vec<Projected> {
        let Some(id) = update["toolCallId"].as_str() else {
            return Vec::new();
        };
        let name = update["name"].as_str().unwrap_or_default();
        let (target, target_kind) = target(update).unzip();
        // The text a call replaces, none for a whole file written, and the
        // text it puts there. An edit needs both: without the first it would
        // read as a whole file.
        let text = |field: &str| update["rawInput"][field].as_str().map(String::from);
        let change = match name {
            "write_file" => text("Content").map(|new| (None, new)),
            "edit_file" => text("Target")
                .zip(text("Replacement"))
                .map(|(old, new)| (Some(old), new)),
            _ => None,
        };
        // A command names no file of its own.
        let edits = target
            .as_ref()
            .filter(|_| target_kind == Some(TargetKind::Path))
            .zip(change)
            .map(|(path, (old_text, new_text))| {
                vec![FileEdit {
                    path: path.clone(),
                    old_text,
                    new_text,
                    every_occurrence: false,
                }]
            });
        let requested = Event::ToolRequested(ToolRequested {
            tool_use_id: id.to_string(),
            name: name.to_string(),
            display_name: None,
            input: update["rawInput"].as_object().cloned().unwrap_or_default(),
            parent_tool_use_id: None,
            target,
            target_kind,
            edits,
        });
        // The session record gives the call the same id.
        let mut out = vec![Projected::of_message(Some(id.to_string()), requested)];
        self.calls.insert(id.to_string());
        out.extend(self.tool_ended(update));
        out
    }

    /// The result of a call still open, once its status says it has ended.
    fn tool_ended(&mut self, update: &Value) -> Option<Projected> {
        let is_error = match update["status"].as_str() {
            Some("completed") => false,
            Some("failed") => true,
            _ => return None,
        };
        let id = update["toolCallId"].as_str()?;
        if !self.calls.remove(id) {
            return None;
        }
        // Text blocks only: the request already says what a write or an edit
        // changes, so the diff in its end is left out.
        let blocks = update["content"].as_array().into_iter().flatten();
        let words: Vec<&str> = blocks
            .filter_map(|block| block["content"]["text"].as_str())
            .collect();
        let result = Event::ToolResult(ToolResult {
            tool_use_id: id.to_string(),
            content: ToolResultContent::Text(words.join("\n")),
            is_error,
            duration_ms: None,
            images: Vec::new(),
        });
        Some(Projected::of_message(Some(id.to_string()), result))
    }

    fn open(&mut self, kind: Kind) -> &mut Option<Block> {
        match kind {
            Kind::Text => &mut self.text,
            Kind::Thinking => &mut self.thinking,
        }
    }

    /// The final events of the blocks still open.
    fn end_blocks(&mut self, line: &RawLine) -> Vec<Projected> {
        let mut out = Vec::new();
        for kind in [Kind::Thinking, Kind::Text] {
            let block = self.open(kind).take();
            out.extend(block.map(|block| block.event(line, kind, true)));
        }
        out
    }

    /// The server's answer to the adapter's request `id`.
    fn answer(&mut self, line: &RawLine, id: u64, message: &Value) -> Vec<Projected> {
        let error = message.get("error");
        let prompt = self.prompts.iter().position(|prompt| *prompt == id);
        let asked = self.asked.remove(&id);
        if prompt.is_none() && asked.is_none() {
            return Vec::new();
        }
        let mut out = Vec::new();
        if let Some(error) = error {
            let signed_out = error["code"].as_i64() == Some(AUTHENTICATION_REQUIRED);
            // Any other refusal of a request that is no prompt fails the call
            // that made it, which says why.
            if signed_out || prompt.is_some() {
                out.push(at(line, Event::Error(refusal(error, signed_out))));
            }
        }
        if let Some(place) = prompt {
            out.extend(self.prompt_answered(line, place, message));
            return out;
        }
        let result = &message["result"];
        // A refusal has no result, so it changes neither.
        self.reports(result);
        match asked {
            Some(Asked::Mode(mode)) if error.is_none() => self.mode_set(id, mode),
            Some(Asked::Initialize) => {
                if let Some(version) = result["agentInfo"]["version"].as_str() {
                    self.version = version.to_string();
                }
            }
            Some(Asked::Open { cwd, session }) if error.is_none() => {
                // An answer may leave out the id it was asked for.
                let named = result["sessionId"].as_str().map(String::from);
                let model = setting(result, MODEL).and_then(|model| model.current);
                out.push(at(
                    line,
                    Event::SessionStarted(SessionStarted {
                        backend: crate::BACKEND.into(),
                        backend_version: self.version.clone(),
                        model: model.unwrap_or_default().to_string(),
                        cwd,
                        capabilities: Vec::new(),
                        backend_session_id: named.or(session),
                    }),
                ));
            }
            _ => {}
        }
        out
    }

    /// Takes the model and mode from the settings an answer or an update
    /// holds, where it holds them.
    fn reports(&mut self, settings: &Value) {
        if let Some(model) = setting(settings, MODEL).and_then(|model| model.current) {
            self.model = Some(model.to_string());
        }
        if let Some(mode) = setting(settings, MODE).and_then(|mode| mode.current) {
            self.mode = Some(mode.to_string());
        }
    }

    /// The server took the change to `mode` that request `id` asked for. A
    /// running turn keeps the mode it began in, so a change written during it
    /// waits for its end (PROTO-ANTIGRAVITY-ACP-R47). The server reads its
    /// lines in order, so one written before the turn's prompt was in force
    /// as the turn began, however late its answer.
    fn mode_set(&mut self, id: u64, mode: String) {
        if !self.prompts.is_empty() {
            if id < self.turn_prompt {
                self.turn_mode = Some(mode.clone());
            } else {
                self.mode_waits = self.turn_mode.as_ref().is_some_and(|began| *began != mode);
            }
        }
        self.mode = Some(mode);
    }

    /// The answer to the prompt at `place` among the unanswered ones
    /// (PROTO-ANTIGRAVITY-ACP-R10).
    fn prompt_answered(&mut self, line: &RawLine, place: usize, message: &Value) -> Vec<Projected> {
        self.prompts.remove(place);
        let later = place < self.prompts.len();
        let result = &message["result"];
        let reason = result["stopReason"].as_str();
        if later && reason == Some("end_turn") && result.get("usage").is_none() {
            // Steered: the turn goes on, under the later message's prompt.
            return Vec::new();
        }
        let outcome = match reason {
            Some("end_turn") => TurnOutcome::Success,
            Some("cancelled") => TurnOutcome::Interrupted,
            Some("max_turn_requests") => TurnOutcome::MaxTurns,
            _ => TurnOutcome::Error,
        };
        let mut out = self.end_blocks(line);
        out.push(at(
            line,
            Event::TurnCompleted(TurnCompleted {
                turn: Some(self.turn),
                outcome,
                duration_ms: Some(millis_between(&self.turn_began, &line.ts)),
                is_error: outcome == TurnOutcome::Error,
                final_text: None,
            }),
        ));
        self.mode_waits = false;
        out.push(match self.prompts.front() {
            None => self.state(line),
            Some(&prompt) => self.start_turn(line, prompt),
        });
        out
    }

    /// A turn begins with the prompt `prompt`.
    fn start_turn(&mut self, line: &RawLine, prompt: u64) -> Projected {
        self.turn += 1;
        self.turn_prompt = prompt;
        self.turn_mode.clone_from(&self.mode);
        self.turn_began.clone_from(&line.ts);
        at(
            line,
            Event::TurnStarted(TurnStarted {
                turn: self.turn,
                trigger: TurnTrigger::User,
            }),
        )
    }
}

impl Block {
    fn event(&self, line: &RawLine, kind: Kind, is_final: bool) -> Projected {
        let block_id = self.block_id.clone();
        match kind {
            // The session record gives a reply the same id.
            Kind::Text => Projected::of_message(
                self.message_id.clone(),
                Event::AssistantText(AssistantText {
                    block_id,
                    text: self.text.clone(),
                    is_final,
                }),
            ),
            // The record has no thinking.
            Kind::Thinking => at(
                line,
                Event::AssistantThinking(AssistantThinking {
                    block_id,
                    summary: (!self.text.is_empty()).then(|| self.text.clone()),
                    is_final,
                }),
            ),
        }
    }
}

/// What a call acts on: its command when it runs one, else the first file it
/// names, in the host's own form (PROTO-ANTIGRAVITY-ACP-R13).
fn target(call: &Value) -> Option<(String, TargetKind)> {
    if call["kind"] == "execute" {
        let command = call["rawInput"]["CommandLine"].as_str()?;
        return Some((command.to_string(), TargetKind::Command));
    }
    let path = call["locations"][0]["path"].as_str()?;
    Some((host_path(path), TargetKind::Path))
}

/// The call a request of the server's is for, from the request's params;
/// empty when they name none.
pub(crate) fn call_id(params: &Value) -> &str {
    // A permission request holds the call; an elicitation names it.
    let held = &params["toolCall"]["toolCallId"];
    let named = &params["toolCallId"];
    held.as_str().or(named.as_str()).unwrap_or_default()
}

/// Ersa's id for a request of the server's. The server's own ids start over
/// with each process, and a view can hold more than one process's run.
pub(crate) fn request_id(call: &str, id: &str) -> String {
    format!("{call}/{id}")
}

/// The `error` event for a refusal, in the server's words
/// (PROTO-ANTIGRAVITY-ACP-R06, R36). The session lives on: signing in, or
/// another message, can work.
fn refusal(error: &Value, signed_out: bool) -> ErrorEvent {
    let message = error["message"].as_str().unwrap_or("no reason given");
    ErrorEvent {
        code: if signed_out {
            ErrorCode::AuthenticationFailed
        } else {
            ErrorCode::BackendError
        },
        message: message.to_string(),
        recoverable: true,
        action: signed_out.then_some(ErrorAction::LogIn),
    }
}

/// The time between two lines; 0 when it can't be told.
fn millis_between(from: &str, to: &str) -> u64 {
    let read = |ts: &str| OffsetDateTime::parse(ts, &Rfc3339).ok();
    let between = read(from).zip(read(to)).map(|(from, to)| to - from);
    between.map_or(0, |time| {
        u64::try_from(time.whole_milliseconds()).unwrap_or(0)
    })
}

fn at(line: &RawLine, event: Event) -> Projected {
    Projected::from_line(line, event)
}

fn state_event(line: &RawLine, state: LifecycleState) -> Projected {
    let reason = None;
    at(line, Event::SessionState(SessionState { state, reason }))
}

fn passthrough(line: &RawLine, payload: Value) -> Projected {
    at(
        line,
        Event::BackendPassthrough(BackendPassthrough {
            backend: crate::BACKEND.into(),
            kind: kind_of(&payload),
            payload,
        }),
    )
}

/// The message's method, joined with the kind of update it carries, such as
/// `session/update/usage_update`; `response` for an answer.
fn kind_of(message: &Value) -> String {
    let update = message.pointer("/params/update/sessionUpdate");
    match (message["method"].as_str(), update.and_then(Value::as_str)) {
        (Some(method), Some(update)) => format!("{method}/{update}"),
        (Some(method), None) => method.to_string(),
        (None, _) if message.get("id").is_some() => "response".into(),
        (None, _) => "unknown".into(),
    }
}
