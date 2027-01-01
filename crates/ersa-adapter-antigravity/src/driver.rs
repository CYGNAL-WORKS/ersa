//! The adapter as Core sees it, and how it starts the CLI.

use std::collections::BTreeMap;
use std::io;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use ersa_adapter::{
    Adapter, AdapterError, AdapterSession, AdapterSink, BackendChoices, CallOff, HarnessNeeds,
    ImageLimits, ListedRecord, ModelReport, OutgoingMessage, PermissionDecision, Process,
    ProcessSpec, Projector, QuestionReply, RecordDeletion, RecordEvent, RecordSummary,
    SessionConfig, SessionControl, TitleRules, ToolCommand, Transport, async_trait,
};
use ersa_protocol::events::PermissionBehavior;
use serde_json::{Map, Value, json};

use crate::connection::{Connection, RequestError};
use crate::controls::{LEVEL, MODEL, setting};
use crate::probe::STOP_GRACE;
use crate::projector::{AntigravityProjector, PERMISSION, call_id, request_id};
use crate::questions::{self, ELICITATION};
use crate::{attachments, controls, delete, history, hub, list, probe};

/// How long the server has to answer each request of a session's start
/// (PROTO-ANTIGRAVITY-ACP-R05).
const START_LIMIT: Duration = Duration::from_secs(60);

/// How long the server has to answer a change of a control, as Claude Code
/// is given (PROTO-ANTIGRAVITY-ACP-R24).
const CHANGE_LIMIT: Duration = Duration::from_secs(10);

/// Why no session of a project the person does not trust is opened: the
/// server runs the hooks of the folder a session is in, and has no switch
/// that leaves them out (ADR 0028; PROTO-ANTIGRAVITY-ACP-R08).
const NOT_TRUSTED: &str = "Antigravity runs a folder's own hooks, so it needs a project you trust.";

/// The Antigravity adapter (backend `antigravity`).
#[derive(Debug, Clone)]
pub struct AntigravityAdapter {
    program: String,
    /// The listing of the CLI's sessions on its way, shared by clones.
    pub(crate) listing: list::OnItsWay,
}

impl AntigravityAdapter {
    /// Runs `agy`, found as Core finds any backend's command
    /// (PROTO-CORE-API-R148), or the program the `ERSA_AGY` environment
    /// variable names, which is how a stand-in takes its place.
    pub fn new() -> Self {
        let named = std::env::var("ERSA_AGY").ok().filter(|p| !p.is_empty());
        Self::with_program(named.unwrap_or_else(|| "agy".into()))
    }

    /// Runs `program` as the CLI.
    pub fn with_program(program: impl Into<String>) -> Self {
        AntigravityAdapter {
            program: program.into(),
            listing: list::OnItsWay::default(),
        }
    }

    /// Starts the CLI with `args` in the folder `cwd`.
    pub(crate) async fn spawn(
        &self,
        transport: &dyn Transport,
        args: &[&str],
        cwd: &str,
    ) -> Result<Box<dyn Process>, AdapterError> {
        self.spawn_with(transport, args, cwd, BTreeMap::new()).await
    }

    /// [`AntigravityAdapter::spawn`], with the variables `env` added.
    pub(crate) async fn spawn_with(
        &self,
        transport: &dyn Transport,
        args: &[&str],
        cwd: &str,
        env: BTreeMap<String, String>,
    ) -> Result<Box<dyn Process>, AdapterError> {
        let spec = ProcessSpec {
            program: self.program.clone(),
            args: args.iter().map(|arg| arg.to_string()).collect(),
            cwd: Some(cwd.into()),
            env,
            ..ProcessSpec::default()
        };
        transport.spawn(spec).await.map_err(|e| {
            // The kind is kept: Core reads `NotFound` as a missing backend.
            let message = format!("could not start Antigravity as `{}`: {e}", self.program);
            AdapterError::Io(io::Error::new(e.kind(), message))
        })
    }
}

impl Default for AntigravityAdapter {
    fn default() -> Self {
        AntigravityAdapter::new()
    }
}

/// Sends `initialize`, the first request on every connection, and returns
/// its answer. Without the `elicitation.form` capability the agent's
/// questions have no form to arrive in (PROTO-ANTIGRAVITY-ACP, Opening).
pub(crate) async fn initialize(
    connection: &Connection,
    limit: Duration,
) -> Result<Value, RequestError> {
    let params = json!({
        "protocolVersion": 1,
        "clientCapabilities": { "elicitation": { "form": {} } },
        "clientInfo": { "name": "ersa", "version": env!("CARGO_PKG_VERSION") },
    });
    connection.request("initialize", params, limit).await
}

#[async_trait]
impl Adapter for AntigravityAdapter {
    fn backend(&self) -> &str {
        crate::BACKEND
    }

    fn label(&self) -> &str {
        "Antigravity"
    }

    fn tested_versions(&self) -> Option<(&'static str, &'static str)> {
        Some((crate::MIN_TESTED_VERSION, crate::MAX_TESTED_VERSION))
    }

    /// `agy --version`, which prints the version alone (fixture 00).
    fn version_command(&self) -> ProcessSpec {
        ProcessSpec {
            program: self.program.clone(),
            args: vec!["--version".into()],
            ..ProcessSpec::default()
        }
    }

    /// PROTO-ANTIGRAVITY-ACP-R53.
    fn title_rules(&self) -> Option<TitleRules> {
        Some(TitleRules {
            max_chars: hub::MAX_TITLE_CHARS,
            one_line: true,
        })
    }

    /// The CLI's agent has no tool that lists or messages the person's
    /// sessions (PROTO-ANTIGRAVITY-ACP, Tool servers), and loads a tool from
    /// the start only when the tool says so (R54).
    fn harness_needs(&self) -> HarnessNeeds {
        let mut tool_meta = Map::new();
        tool_meta.insert("antigravity/alwaysLoad".into(), json!(true));
        HarnessNeeds {
            list_sessions: true,
            message_sessions: true,
            tool_meta,
        }
    }

    fn image_limits(&self) -> ImageLimits {
        attachments::IMAGES
    }

    fn choices(&self) -> BackendChoices {
        controls::choices()
    }

    fn asks_less(&self, mode: &str, than: &str) -> bool {
        controls::asks_less(mode, than)
    }

    async fn models(&self, transport: Arc<dyn Transport>) -> Result<ModelReport, AdapterError> {
        probe::models(self, transport.as_ref()).await
    }

    async fn start(
        &self,
        transport: Arc<dyn Transport>,
        config: SessionConfig,
        sink: Arc<dyn AdapterSink>,
    ) -> Result<Box<dyn AdapterSession>, AdapterError> {
        let refuse = |why: &str| Err(AdapterError::NotStarted(why.into()));
        if !config.project_trusted {
            return refuse(NOT_TRUSTED);
        }
        if config.fork_of.is_some() {
            return refuse("Ersa can't fork an Antigravity session yet.");
        }
        let tool_servers = tool_servers(sink.as_ref()).await;
        let process = self
            .spawn(transport.as_ref(), &["acp"], &config.cwd)
            .await?;
        let serves = &[PERMISSION, ELICITATION];
        let connection = Connection::open(process, sink, serves, unreadable)?;
        match open_session(&connection, &config, tool_servers).await {
            Ok((id, controls)) => Ok(Box::new(AntigravitySession {
                adapter: self.clone(),
                transport,
                connection,
                id,
                cwd: config.cwd,
                controls: Mutex::new(controls),
            })),
            Err(error) => {
                // Gone before the failure is reported, so none is left behind.
                connection.close(STOP_GRACE).await;
                Err(AdapterError::NotStarted(why_not_started(error)))
            }
        }
    }

    fn projector(&self) -> Box<dyn Projector> {
        Box::new(AntigravityProjector::default())
    }

    async fn list_records(
        &self,
        transport: Arc<dyn Transport>,
        cwd: &str,
    ) -> Result<Vec<ListedRecord>, AdapterError> {
        list::in_folder(self, transport, cwd).await
    }

    async fn summarize_record(
        &self,
        transport: Arc<dyn Transport>,
        _cwd: &str,
        backend_session_id: &str,
    ) -> Result<Option<RecordSummary>, AdapterError> {
        list::summary(self, transport, backend_session_id).await
    }

    async fn record_version(
        &self,
        transport: Arc<dyn Transport>,
        _cwd: &str,
        backend_session_id: &str,
    ) -> Result<Option<String>, AdapterError> {
        list::version(self, transport, backend_session_id).await
    }

    async fn read_record(
        &self,
        transport: Arc<dyn Transport>,
        cwd: &str,
        backend_session_id: &str,
        project_trusted: bool,
    ) -> Result<Arc<Vec<RecordEvent>>, AdapterError> {
        if !project_trusted {
            return Err(AdapterError::NotStarted(NOT_TRUSTED.into()));
        }
        let history = history::read(self, transport, cwd, backend_session_id).await?;
        Ok(Arc::new(history))
    }

    /// Nothing here opens the session or works in its folder, so it needs no
    /// trust.
    async fn rename_record(
        &self,
        transport: Arc<dyn Transport>,
        _cwd: &str,
        backend_session_id: &str,
        title: &str,
    ) -> Result<(), AdapterError> {
        hub::rename_stopped(self, transport.as_ref(), backend_session_id, title).await
    }

    /// Core has stopped its own process for the session by now. Nothing here
    /// opens the session or works in its folder, so it needs no trust.
    async fn delete_record(
        &self,
        transport: Arc<dyn Transport>,
        _cwd: &str,
        backend_session_id: &str,
        call_off: &CallOff,
    ) -> Result<RecordDeletion, AdapterError> {
        delete::conversation(self, transport.as_ref(), backend_session_id, call_off).await
    }
}

/// A question Ersa can't read is canceled as it arrives, so the server does
/// not wait on an answer nobody can give (PROTO-ANTIGRAVITY-ACP-R20).
fn unreadable(method: &str, params: &Value) -> Option<Value> {
    let unread = method == ELICITATION && questions::asked(params).is_none();
    unread.then(|| json!({ "action": "cancel" }))
}

/// What a later change of a control needs to know of the session.
#[derive(Debug, Clone)]
struct Controls {
    /// What `session/set_config_option` names the model by.
    model_setting: Option<String>,
    /// What it names the level by; `None` while the model has no levels.
    level_setting: Option<String>,
    /// The level Core last named, set again after a change of model.
    level: Option<String>,
}

/// The tool servers a session is started with: Ersa's own, as the program
/// Core gives for it, when it gives one (PROTO-ANTIGRAVITY-ACP-R48).
async fn tool_servers(sink: &dyn AdapterSink) -> Value {
    let command = match sink.harness_tools() {
        Some(tools) => tools.command().await,
        None => None,
    };
    let declared = command.map(|ToolCommand { program, args }| {
        json!({ "name": "ersa", "command": program, "args": args, "env": [] })
    });
    Value::from_iter(declared)
}

/// Opens the session `config` names, or a new one, with the settings Core
/// named, and returns its id and what changing them takes.
///
/// A resumed session comes back with the server's own settings (fixture 13),
/// so they are set as for a new one. The model comes first, since the levels
/// depend on it (PROTO-ANTIGRAVITY-ACP-R02).
async fn open_session(
    connection: &Connection,
    config: &SessionConfig,
    tool_servers: Value,
) -> Result<(String, Controls), RequestError> {
    initialize(connection, START_LIMIT).await?;
    // One Core holds an id for but found no record of
    // (`config.backend_session_id`) was never sent a message: a new session
    // takes its place (PROTO-ANTIGRAVITY-ACP-R42).
    let (method, mut params) = match &config.resume {
        // Unlike a load, it repeats none of the conversation (R41).
        Some(id) => ("session/resume", json!({ "sessionId": id })),
        None => ("session/new", json!({})),
    };
    params["cwd"] = json!(config.cwd);
    params["mcpServers"] = tool_servers;
    let mut settings = connection.request(method, params, START_LIMIT).await?;
    let missing = |missing| RequestError::Unreadable { method, missing };
    let session = settings["sessionId"].as_str().or(config.resume.as_deref());
    let session = session.ok_or(missing("a session id"))?.to_string();

    if let Some(model) = &config.model {
        let id = setting(&settings, MODEL)
            .ok_or(missing("a list of models"))?
            .id;
        settings = set_option(connection, &session, id, model, START_LIMIT).await?;
    }
    // From the latest answer: a model without levels has no such setting.
    if let Some(level) = &config.effort
        && let Some(setting) = setting(&settings, LEVEL)
    {
        set_option(connection, &session, setting.id, level, START_LIMIT).await?;
    }
    // The level's answer names the same two settings.
    let id_of = |category| setting(&settings, category).map(|setting| setting.id.to_string());
    let controls = Controls {
        model_setting: id_of(MODEL),
        level_setting: id_of(LEVEL),
        level: config.effort.clone(),
    };
    if !config.permission_mode.is_empty() {
        let params = json!({ "sessionId": session, "modeId": config.permission_mode });
        connection
            .request("session/set_mode", params, START_LIMIT)
            .await?;
    }
    Ok((session, controls))
}

/// Sets one of the session's settings; the answer holds them all as they are
/// then.
async fn set_option(
    connection: &Connection,
    session: &str,
    setting: &str,
    value: &str,
    limit: Duration,
) -> Result<Value, RequestError> {
    let params = json!({ "sessionId": session, "configId": setting, "value": value });
    connection
        .request("session/set_config_option", params, limit)
        .await
}

/// Why a session did not start, as the person reads it
/// (PROTO-ANTIGRAVITY-ACP-R05).
fn why_not_started(error: RequestError) -> String {
    match error {
        // The server's own words.
        RequestError::Refused { message, .. } => message,
        RequestError::NoAnswer { .. } => format!(
            "Antigravity did not answer within {} seconds.",
            START_LIMIT.as_secs()
        ),
        RequestError::Ended { .. } => "Antigravity ended before it was ready.".into(),
        RequestError::Unreadable { missing, .. } => {
            format!("Antigravity opened a session without {missing}.")
        }
    }
}

/// A running session: one server process that holds this session alone
/// (PROTO-ANTIGRAVITY-ACP, Parties). Dropping it kills the process.
struct AntigravitySession {
    /// What starts the CLI beside this process, for a rename.
    adapter: AntigravityAdapter,
    transport: Arc<dyn Transport>,
    connection: Connection,
    /// The server's id for the session.
    id: String,
    /// The session's folder, which a message's files are named from.
    cwd: String,
    /// Never held across a wait. Core handles one session's requests in the
    /// order they were sent (PROTO-CORE-API-R117), so changes don't overlap.
    controls: Mutex<Controls>,
}

impl AntigravitySession {
    fn controls(&self) -> MutexGuard<'_, Controls> {
        self.controls.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn set(&self, setting: &str, value: &str) -> Result<Value, RequestError> {
        set_option(&self.connection, &self.id, setting, value, CHANGE_LIMIT).await
    }

    /// Changes the model, then sets the level Core last named once more,
    /// when the new model has it: the server keeps what the model before it
    /// allowed (fixtures 07, 12; PROTO-ANTIGRAVITY-ACP-R24).
    async fn change_model(&self, model: &str) -> Result<(), AdapterError> {
        let Controls {
            model_setting,
            level,
            ..
        } = self.controls().clone();
        let model_setting = model_setting.ok_or_else(|| {
            AdapterError::Protocol("Antigravity opened a session without a list of models".into())
        })?;
        let settings = self.set(&model_setting, model).await?;
        let levels = setting(&settings, LEVEL);
        self.controls().level_setting = levels.as_ref().map(|levels| levels.id.to_string());
        if let (Some(levels), Some(level)) = (levels, level)
            && levels.values.iter().any(|(value, _)| *value == level)
        {
            self.set(levels.id, &level).await?;
        }
        Ok(())
    }

    /// A model with no levels is sent none, as at the start.
    async fn change_level(&self, level: String) -> Result<(), AdapterError> {
        let level_setting = self.controls().level_setting.clone();
        if let Some(setting) = level_setting {
            self.set(&setting, &level).await?;
        }
        self.controls().level = Some(level);
        Ok(())
    }

    /// The server's id and the params of the pending request Ersa calls
    /// `asked_id`, when it is one of `method`. The call has to match too: the
    /// server's ids start over with each process.
    fn pending<'a>(
        &self,
        asked_id: &'a str,
        method: &str,
    ) -> Result<(&'a str, Value), AdapterError> {
        let unknown = || AdapterError::UnknownRequest(asked_id.to_string());
        let (_, id) = asked_id.rsplit_once('/').ok_or_else(unknown)?;
        let asked = self
            .connection
            .asked(id)
            .filter(|asked| asked.method == method)
            .filter(|asked| request_id(call_id(&asked.params), id) == asked_id)
            .ok_or_else(unknown)?;
        Ok((id, asked.params))
    }
}

#[async_trait]
impl AdapterSession for AntigravitySession {
    async fn send_user(&self, text: &str) -> Result<(), AdapterError> {
        let message = OutgoingMessage {
            text: text.into(),
            ..OutgoingMessage::default()
        };
        self.send_message(&message).await
    }

    /// One `session/prompt`, during a turn too: the server takes it into the
    /// turn. Its answer comes when the turn ends, and the projector reads it.
    async fn send_message(&self, message: &OutgoingMessage) -> Result<(), AdapterError> {
        let prompt = attachments::blocks(message, &self.cwd);
        let params = json!({ "sessionId": self.id, "prompt": prompt });
        self.connection.post("session/prompt", params).await
    }

    /// Selects the option the person's answer stands for, which is all an
    /// answer can say (PROTO-ANTIGRAVITY-ACP-R18). A refused decision leaves
    /// the request pending.
    async fn decide_permission(
        &self,
        asked_id: &str,
        decision: PermissionDecision,
    ) -> Result<(), AdapterError> {
        let (id, asked) = self.pending(asked_id, PERMISSION)?;
        let refuse = |why: &str| Err(AdapterError::Protocol(why.into()));
        let kind = match decision.behavior {
            // The server would run what it asked for, not what was approved.
            PermissionBehavior::Allow
                if decision.updated_input.is_some() || !decision.apply_suggestions.is_empty() =>
            {
                return refuse(
                    "Antigravity can't change what it asked to do, or remember an answer.",
                );
            }
            PermissionBehavior::Allow => "allow_once",
            PermissionBehavior::Deny => "reject_once",
        };
        let mut options = asked["options"].as_array().into_iter().flatten();
        let option = options.find(|option| option["kind"] == kind);
        let Some(option) = option.and_then(|option| option["optionId"].as_str()) else {
            return refuse("Antigravity did not offer this answer for this request only.");
        };
        let outcome = json!({ "outcome": "selected", "optionId": option });
        self.connection
            .answer(id, json!({ "outcome": outcome }))
            .await
    }

    /// `accept` with the chosen options and the person's own words, or
    /// `decline` (PROTO-ANTIGRAVITY-ACP-R19). A refused answer leaves the
    /// question pending.
    async fn answer_question(
        &self,
        asked_id: &str,
        reply: QuestionReply,
    ) -> Result<(), AdapterError> {
        let (id, params) = self.pending(asked_id, ELICITATION)?;
        let result = match reply {
            QuestionReply::Declined => json!({ "action": "decline" }),
            QuestionReply::Answers(answers) => {
                // Readable, or it would have been canceled and not pending.
                let asked = questions::asked(&params).unwrap_or_default();
                let content =
                    questions::content(&asked, &answers).map_err(AdapterError::Protocol)?;
                json!({ "action": "accept", "content": content })
            }
        };
        self.connection.answer(id, result).await
    }

    /// Cancels the turn, then takes back what the server asked and is still
    /// waiting on, which it expects of a client that cancels
    /// (PROTO-ANTIGRAVITY-ACP-R16). Sent with no turn running too: a request
    /// can wait with no prompt unanswered.
    async fn interrupt(&self) -> Result<(), AdapterError> {
        let params = json!({ "sessionId": self.id });
        self.connection.notify("session/cancel", params).await?;
        // Read after the cancel is written, so what arrived until then goes.
        for (id, method) in self.connection.waiting_requests() {
            let result = if method == PERMISSION {
                json!({ "outcome": { "outcome": "cancelled" } })
            } else {
                json!({ "action": "cancel" })
            };
            // Fails only when the person answered it meanwhile, or the
            // process is going, which leaves nothing to take back.
            let _ = self.connection.answer(&id, result).await;
        }
        Ok(())
    }

    /// The server has no rename, so a process of its own does it. This one
    /// announces the title at its next prompt (fixture 1.6.7/01).
    async fn rename(&self, backend_session_id: &str, title: &str) -> Result<(), AdapterError> {
        let transport = self.transport.as_ref();
        hub::rename_live(&self.adapter, transport, backend_session_id, title).await
    }

    /// Returns once the server has answered, and fails with its reason when
    /// it refuses, during a turn too (PROTO-ANTIGRAVITY-ACP-R24).
    async fn change(&self, control: SessionControl) -> Result<(), AdapterError> {
        match control {
            SessionControl::PermissionMode(mode) => {
                let params = json!({ "sessionId": self.id, "modeId": mode });
                let set = "session/set_mode";
                self.connection.request(set, params, CHANGE_LIMIT).await?;
            }
            SessionControl::Model(model) => self.change_model(&model).await?,
            SessionControl::Effort(level) => self.change_level(level).await?,
        }
        Ok(())
    }

    async fn stop(&self) -> Result<(), AdapterError> {
        self.connection.close(STOP_GRACE).await;
        Ok(())
    }
}
