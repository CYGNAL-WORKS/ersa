//! The Core request/response API (`PROTO-CORE-API`): everything between the
//! Interface and Core that is not an agent event.
//!
//! These types implement `protocol/schema/core-api.schema.json`, the source of
//! truth. `tests/core_api_conformance.rs` serializes examples of them and
//! validates each against the schema.
//!
//! - [`rpc`]: the JSON-RPC 2.0 framing every line is wrapped in.
//! - [`Method`]: every method name, and which are reserved for a later milestone.
//! - The rest of this module: each method's params and result, and each
//!   notification's params. Methods reserved for milestone M2 whose shapes the
//!   brief leaves open (`fs.*`, `terminal.*`) have no Rust types yet.
//!
//! The serde conventions are the ones in [`crate::events`]: optional fields are
//! omitted rather than written as `null`, and every closed object denies
//! unknown fields.

pub mod rpc;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::events::{Answer, Envelope, LifecycleState, PermissionBehavior};

/// The Core API version this build speaks. Negotiated in `core.hello`; bumped
/// only for removals or changes of meaning, never for additions. The schema
/// file records the same number as `x-api-version`; a test checks they agree.
pub const API_VERSION: u32 = 9;

/// Every Core API version this build can speak, for the handshake.
pub const SUPPORTED_API_VERSIONS: &[u32] = &[API_VERSION];

// ---------------------------------------------------------------------------
// Methods

/// Declares [`Method`] from one list of `Variant => "wire.name"` pairs, so the
/// enum, its wire names, and [`Method::ALL`] cannot drift apart.
///
/// `macro_rules!` matches the pattern inside `( ... )*` once per pair and
/// pastes the body that many times. `$variant:ident` captures a Rust name and
/// `$name:literal` a string literal.
macro_rules! methods {
    ($($variant:ident => $name:literal,)*) => {
        /// A Core API method. `match`ing on this (rather than on the name
        /// string) makes the compiler check that Core handles every method.
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub enum Method {
            $($variant,)*
        }

        impl Method {
            /// Every method, in the order the brief lists them.
            pub const ALL: &'static [Method] = &[$(Method::$variant,)*];

            /// The method's name on the wire, `noun.verb`.
            pub fn name(self) -> &'static str {
                match self {
                    $(Method::$variant => $name,)*
                }
            }
        }
    };
}

methods! {
    CoreHello => "core.hello",
    CoreStatus => "core.status",
    CoreShutdown => "core.shutdown",
    HostList => "host.list",
    HostAdd => "host.add",
    HostRemove => "host.remove",
    HostProbe => "host.probe",
    ProjectList => "project.list",
    ProjectAdd => "project.add",
    ProjectSetTrust => "project.set_trust",
    ProjectRemove => "project.remove",
    ProjectFind => "project.find",
    WorkspaceList => "workspace.list",
    WorkspaceCreate => "workspace.create",
    WorkspaceRemove => "workspace.remove",
    WorkspaceChanges => "workspace.changes",
    SessionList => "session.list",
    SessionListOutside => "session.list_outside",
    SessionBringIn => "session.bring_in",
    SessionCreate => "session.create",
    SessionStart => "session.start",
    SessionStop => "session.stop",
    SessionResume => "session.resume",
    SessionRemove => "session.remove",
    SessionSetArchived => "session.set_archived",
    SessionArrange => "session.arrange",
    SessionDelete => "session.delete",
    SessionFork => "session.fork",
    SessionSend => "session.send",
    SessionInterrupt => "session.interrupt",
    AttachmentInspect => "attachment.inspect",
    SessionDecidePermission => "session.decide_permission",
    SessionAnswerQuestion => "session.answer_question",
    SessionSetTitle => "session.set_title",
    SessionSetModel => "session.set_model",
    SessionSetEffort => "session.set_effort",
    SessionSetPermissionMode => "session.set_permission_mode",
    SessionSetMode => "session.set_mode",
    SessionSubscribe => "session.subscribe",
    SessionUnsubscribe => "session.unsubscribe",
    SessionRawLog => "session.raw_log",
    SectionList => "section.list",
    SectionCreate => "section.create",
    SectionRename => "section.rename",
    SectionRemove => "section.remove",
    CleanupList => "cleanup.list",
    CleanupInspect => "cleanup.inspect",
    CleanupRemove => "cleanup.remove",
    BackendList => "backend.list",
    BackendSignIn => "backend.sign_in",
    BackendCancelSignIn => "backend.cancel_sign_in",
    ModeList => "mode.list",
    SettingsGet => "settings.get",
    SettingsSet => "settings.set",
    FsList => "fs.list",
    FsRead => "fs.read",
    FsDiff => "fs.diff",
    TerminalOpen => "terminal.open",
    TerminalInput => "terminal.input",
    TerminalResize => "terminal.resize",
    TerminalClose => "terminal.close",
}

impl Method {
    /// The method with this wire name, if there is one.
    pub fn from_name(name: &str) -> Option<Method> {
        Method::ALL.iter().copied().find(|m| m.name() == name)
    }

    /// The milestone a reserved method belongs to, or `None` for a method of
    /// this milestone. A reserved method answers `invalid_state` naming its
    /// milestone (PROTO-CORE-API-R10).
    pub fn reserved_for(self) -> Option<&'static str> {
        match self {
            Method::HostAdd | Method::HostRemove | Method::HostProbe => Some("M4"),
            Method::ModeList => Some("M3"),
            Method::FsList
            | Method::FsRead
            | Method::FsDiff
            | Method::TerminalOpen
            | Method::TerminalInput
            | Method::TerminalResize
            | Method::TerminalClose => Some("M2"),
            _ => None,
        }
    }
}

/// The notification method names Core sends.
pub mod notification {
    pub const SESSION_EVENT: &str = "session.event";
    pub const SESSION_SEND_PROGRESS: &str = "session.send_progress";
    pub const SESSION_TILE: &str = "session.tile";
    pub const HOST_STATUS: &str = "host.status";
    pub const BACKEND_SIGN_IN_ENDED: &str = "backend.sign_in_ended";
    pub const CORE_NOTICE: &str = "core.notice";
    /// Reserved for milestone M2.
    pub const TERMINAL_OUTPUT: &str = "terminal.output";
}

// ---------------------------------------------------------------------------
// Errors

/// `data.kind` of an application error.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorKind {
    NotFound,
    InvalidState,
    BackendMissing,
    VcsError,
    TransportError,
    Permission,
    Internal,
    /// `session.send` refused the message for one of its attachments, which
    /// `data.index` names.
    AttachmentRefused,
    /// Core handed the message over but can't tell whether the backend took it.
    DeliveryUnknown,
}

/// `data.reason` of an `invalid_state` error: a refusal the user meets, so
/// the Interface can say it in the string catalog's words (PROTO-CORE-API,
/// Errors).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorReason {
    /// The session is starting, being sent a message, or running a turn.
    SessionBusy,
    SessionDeleting,
    SessionArchived,
    /// The session has no live backend.
    SessionNotRunning,
    /// Another connection is sending to the session.
    SendInProgress,
    /// `session.interrupt` stopped the message before it was sent.
    SendStopped,
    /// The session's folder no longer exists.
    FolderGone,
    /// The branch or commit a put-away workspace had checked out no longer
    /// exists, so its folder can't be put back.
    BranchGone,
    /// Another worktree has the branch a put-away workspace had checked out.
    BranchInUse,
    /// The backend has not reported the session's id yet.
    BackendUnnamed,
    /// The backend has no record of the session.
    RecordGone,
    /// Another process has the session open, named in `detail`.
    OpenElsewhere,
    /// Core can't tell whether another process has the session open.
    OpenUnknown,
    /// The record's conversation does not end with a finished reply.
    NoFinishedReply,
    /// The backend, or the version installed, can't fork.
    BackendCannotFork,
}

// ---------------------------------------------------------------------------
// Shared shapes

/// Params or a result with no fields: `{}`. `deny_unknown_fields` makes a
/// stray field an `invalid params` error rather than something ignored.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Empty {}

/// Params naming one object by its `id`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IdParams {
    pub id: String,
}

// ---------------------------------------------------------------------------
// Core

/// `core.hello` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HelloParams {
    /// What is attaching, such as `ersa-shell`.
    pub client: String,
    pub client_version: String,
    /// Every Core API version the client speaks.
    pub api_versions: Vec<u32>,
}

/// `core.hello` result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HelloResult {
    pub core_version: String,
    /// The highest version both sides speak.
    pub api_version: u32,
    /// The agent event schema version (`v`) this Core produces.
    pub event_projection_version: u32,
    pub host: HelloHost,
    pub capabilities: Vec<String>,
}

/// The host a Core runs on, as the handshake reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HelloHost {
    pub id: String,
    pub name: String,
    /// `windows`, `macos`, or `linux`.
    pub platform: String,
}

/// `core.status` result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StatusResult {
    pub sessions_running: u64,
    pub sessions_waiting: u64,
    pub uptime_s: u64,
    pub db_path: String,
}

// ---------------------------------------------------------------------------
// Hosts and backends

/// A machine where sessions can run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Host {
    pub id: String,
    pub name: String,
    pub kind: HostKind,
    pub status: HostStatus,
    pub backends: Vec<BackendStatus>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HostKind {
    Local,
    Ssh,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HostStatus {
    Connected,
    Disconnected,
    Unknown,
}

/// One backend on a host, as `host.list` reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BackendStatus {
    /// The backend's name, such as `claude-code`.
    pub name: String,
    /// Absent when the backend is missing or its version could not be read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub status: BackendState,
}

/// Whether a backend can be started on a host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BackendState {
    /// Installed, and it reported a version.
    Available,
    /// Not found on the host.
    Missing,
    /// Found, but asking its version or its models failed.
    Error,
    /// Installed and answering, and it reports that it is signed out. Its
    /// models are listed as an available one's are, and Core keeps no copy of
    /// this state: it asks the backend again at every reading
    /// (PROTO-CORE-API-R152, R153).
    SignedOut,
}

/// `backend.list` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BackendListParams {
    pub host_id: String,
}

/// One backend on a host, with the range of its versions Ersa was tested
/// against and the choices a new session of it can start with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BackendInfo {
    pub name: String,
    /// The backend's own display name, such as `Claude Code`.
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub status: BackendState,
    /// Present while a sign-in Ersa started is under way for the backend on
    /// the host, so a window that connects meanwhile shows it; absent
    /// otherwise (PROTO-CORE-API-R158).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signing_in: Option<SigningIn>,
    /// What the backend can't do, so the Interface doesn't offer it
    /// (PROTO-CORE-API-R197); absent when it holds nothing.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cannot: Vec<Cannot>,
    pub tested: TestedRange,
    pub models: Vec<ModelChoice>,
    pub efforts: Vec<Choice>,
    pub permission_modes: Vec<Choice>,
}

/// Something a backend can't do, as `backend.list` names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Cannot {
    /// Rename a session.
    Rename,
}

/// A sign-in under way, as `backend.list` carries it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SigningIn {
    /// The address of the vendor's sign-in page that `backend.sign_in`
    /// answered, when it answered one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// `backend.sign_in` and `backend.cancel_sign_in` params: the backend, by
/// name, on the host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BackendSignInParams {
    pub host_id: String,
    pub name: String,
}

/// `backend.sign_in` result: the sign-in has started (PROTO-CORE-API-R155).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SignInResult {
    /// The address of the vendor's sign-in page, for the Interface to open,
    /// when the backend's adapter handed one over. Core opens none itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// The oldest and newest backend versions an adapter was tested with.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TestedRange {
    pub min: String,
    pub max: String,
}

/// One value a session can start with: an effort or a permission mode (a
/// model is a [`ModelChoice`]). The choices are the adapter's knowledge of
/// its tested versions, not detected on the host. One struct serves both
/// lists, though only a permission mode takes a `description`: Core checks
/// no response against the schema at run time, so the conformance tests and
/// each adapter's tests keep an effort without one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Choice {
    /// What `session.create` takes and `session.list` reports, in the
    /// backend's own words (for Claude Code: `opus`, `high`, `acceptEdits`).
    pub id: String,
    /// What the Interface shows.
    pub label: String,
    /// Whether a new session starts with this one when none is named. One
    /// per list.
    pub default: bool,
    /// A sentence saying what the choice does, which the Interface shows
    /// beneath its label. Only a permission mode has one, and only when its
    /// adapter gives one; left out otherwise, never sent empty
    /// (PROTO-CORE-API-R142). The schema refuses it on an effort.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// One model a session can start with, as the backend reports it on the host
/// (PROTO-CORE-API-R72). A [`Choice`] with what only a model has.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelChoice {
    pub id: String,
    pub label: String,
    /// Whether the backend chooses this model on its own.
    pub default: bool,
    /// The model id a session of this choice reports (an alias such as
    /// `opus` resolves to a full id), so the session controls can name it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved: Option<String>,
    /// Ids of the efforts this model takes; `None` when it takes none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub efforts: Option<Vec<String>>,
}

/// One entry of `mode.list` (reserved for milestone M3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModeInfo {
    pub name: String,
    pub description: String,
}

// ---------------------------------------------------------------------------
// Projects and workspaces

/// A repository or root folder added to Ersa, on one host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Project {
    pub id: String,
    pub host_id: String,
    /// The project's root, as a path on its host.
    pub path: String,
    pub name: String,
    pub vcs: Vcs,
    /// Whether the user trusts the project, so that its own configuration
    /// loads in its sessions (ADR 0018). False unless `project.add` or
    /// `project.set_trust` said otherwise.
    pub trusted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Vcs {
    Git,
    Perforce,
    None,
}

/// `project.add` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProjectAddParams {
    pub host_id: String,
    pub path: String,
    /// The user's answer when adding the project: whether its own
    /// configuration may load in its sessions. Absent is untrusted, so a
    /// client that never asks trusts nothing (PROTO-CORE-API-R11), and the
    /// field is an addition that keeps the API version.
    #[serde(default)]
    pub trusted: bool,
}

/// `project.find` params: the folder to look for on a host. The answer is
/// the project at that folder, compared as `project.add` compares folders,
/// or null.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProjectFindParams {
    pub host_id: String,
    pub path: String,
}

/// `project.set_trust` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProjectSetTrustParams {
    pub id: String,
    pub trusted: bool,
}

/// A folder of a project that sessions run in: the project's own folder
/// (its root workspace), or an isolated checkout of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Workspace {
    pub id: String,
    pub project_id: String,
    pub kind: WorkspaceKind,
    /// The workspace's root, as a path on the project's host.
    pub path: String,
    /// The branch (git) an isolated workspace has checked out; empty for the
    /// root workspace, whose checkout is the user's to change.
    pub vcs_ref: String,
    pub state: WorkspaceState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceKind {
    /// The project's own folder. Every project has exactly one, from
    /// `project.add`, and it is never removed on its own.
    Root,
    /// A checkout made for sessions (a git worktree for a git project).
    Isolated,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceState {
    Ready,
    Creating,
    Removing,
    Error,
    /// An isolated workspace whose folder Core removed, keeping the
    /// workspace, its branch and what the folder had checked out
    /// (FLOW-CLEAN-UP-R02). Its `path` is where the folder comes back.
    PutAway,
}

/// `workspace.list` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceListParams {
    pub project_id: String,
}

/// `workspace.create` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceCreateParams {
    pub project_id: String,
    /// The branch name for a git worktree; Core picks one when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Any revision git resolves (a branch, tag, commit, `main~1`) that the
    /// workspace starts from; the repository's default branch (the one
    /// `origin/HEAD` points at, else `main`, else `master`, else the
    /// checked-out branch), else the checked-out commit, when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
}

/// `workspace.remove` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceRemoveParams {
    pub id: String,
    /// Remove even with uncommitted changes, and a folder git no longer
    /// lists as a worktree, whose changes git cannot count.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub force: Option<bool>,
}

/// `workspace.changes`: what deleting an isolated workspace would lose, for
/// the delete question. Params are [`IdParams`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceChanges {
    /// Files with changes not committed, untracked files included.
    pub uncommitted: u64,
    /// Ignored entries git reports, a wholly ignored folder as one.
    pub ignored: u64,
    /// Commits reachable from the workspace's checkout, its branch or its
    /// own reflog that no other local or remote-tracking branch holds.
    pub unshared: u64,
    /// Those unshared commits the workspace's branch does not hold: deleting
    /// the folder loses them, since only the branch is kept.
    pub stranded: u64,
    /// Sessions using the workspace, leaving out any marked deleting.
    pub sessions: u64,
    /// Whether git has lost its record of the workspace, and with it the
    /// checkout and reflog: commits made on a detached checkout can't be
    /// counted then.
    pub unrecorded: bool,
    /// Opaque; changes whenever anything counted above changes, or the
    /// content of an uncommitted file. `session.delete` carries it back.
    pub token: String,
}

// ---------------------------------------------------------------------------
// Sessions

/// A session as `session.list` reports it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Session {
    pub id: String,
    /// The session's id in its backend; absent until Core holds the
    /// backend's id for the session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backend_session_id: Option<String>,
    pub workspace_id: String,
    pub host_id: String,
    pub backend: String,
    /// The backend's newest report of the session's model, effort and
    /// permission mode (PROTO-CORE-API-R71): what its live stream reported
    /// (model and permission mode), else its record's value from a turn
    /// after Core's request, else that request. A model or effort absent is
    /// the backend's own default. The permission mode is always known, since
    /// Core always states one to the backend.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Core's latest request for the session's model, a `backend.list` id
    /// given at `session.create`, `session.fork` or `session.set_model`,
    /// beside `model`, which stays the backend's report: the session controls
    /// name the model by the choice the user made, where an alias and the
    /// backend's default can resolve to the same id (PROTO-CORE-API-R102).
    /// `None` when the model was left to the backend or Core made no request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_request: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    pub permission_mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub state: LifecycleState,
    /// RFC 3339.
    pub created_at: String,
    /// Absent when the session has no events yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_event_seq: Option<u64>,
    /// Absent unless a send is under way: its phase.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sending: Option<SendPhase>,
    /// Whether the user archived the session: put away, stopped, and refused
    /// messages until it is unarchived, or until Core accepts a resume of it.
    /// Core stores it (ADR 0026).
    pub archived: bool,
    /// Whether the user pinned the session (ADR 0026).
    pub pinned: bool,
    /// The section the user put the session in; absent when in none
    /// (ADR 0026).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_id: Option<String>,
    /// The id of the session's starting session: the session that started
    /// it through the harness tools server's `start_session`. Absent for
    /// every other session, a fork and one brought in included, and once
    /// the starting session is deleted or removed, so it always names a
    /// session Core holds (PROTO-CORE-API-R188, R190).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_by: Option<String>,
    /// Whether the session is unseen: the user's arrangement, which Core
    /// stores (ADR 0033, PROTO-CORE-API-R78).
    pub unseen: bool,
    /// RFC 3339: when the session's latest turn ended, which Core records as
    /// a turn ends and at no other time; absent until a turn has ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_activity_at: Option<String>,
    /// Absent unless the session is marked deleting: `running` while Core
    /// works on its delete, `failed` after a step failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleting: Option<Deleting>,
    /// Whether the backend carried the session's conversation on from
    /// earlier records, which stay with the backend when the session is
    /// deleted (FLOW-ARCHIVE-DELETE-SESSION-R16): as the adapter reported
    /// them with the session's record in Core's latest listing of its
    /// folder. Absent while Core does not know: before it has listed the
    /// folder, after a listing that failed or did not answer in time, and
    /// while the adapter lists the session's record in no folder Core read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_earlier_records: Option<bool>,
    pub tile: Tile,
}

/// `session.list_outside` result: the backend-only sessions, the conversations a
/// backend holds for the folders of the user's projects that Core has no
/// session for (FLOW-RESUME-SESSION-R40, ADR 0041). Params are [`Empty`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OutsideSessions {
    /// In no promised order: the Resume list sorts them.
    pub sessions: Vec<OutsideSession>,
    /// `Some(true)` when some folder could not be listed, so some sessions
    /// may be missing (PROTO-CORE-API-R199); absent otherwise, never
    /// `false`. It carries no reason: Core writes each to the diagnostic log.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub incomplete: Option<bool>,
}

/// A backend-only session. It has no Ersa id: it is named by its backend and the
/// backend's id for it, since Core stores nothing about it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OutsideSession {
    pub backend: String,
    pub backend_session_id: String,
    /// The workspace whose folder the session ran in.
    pub workspace_id: String,
    pub host_id: String,
    /// What `session.list` would report once the session is brought in:
    /// the record's title, absent while the record gives none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// RFC 3339, as `session.list` would report it.
    pub created_at: String,
    /// RFC 3339, as `session.list` would report it; absent while the record
    /// holds no conversation entry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_activity_at: Option<String>,
}

/// `session.bring_in` params: the backend-only session to make one of Core's,
/// named as `session.list_outside` names it, and the workspace whose folder
/// it ran in (FLOW-RESUME-SESSION-R26). The result is the [`Session`], as
/// `session.list` lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BringInParams {
    pub backend: String,
    pub backend_session_id: String,
    pub workspace_id: String,
}

/// Where a session's delete is (`deleting` in `session.list`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Deleting {
    /// Core is deleting the session.
    Running,
    /// A step failed; a new `session.delete` finishes it.
    Failed,
}

/// Where a send is (`session.send_progress`, and `sending` in `session.list`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SendPhase {
    /// Checking the attachments.
    Checking,
    /// Putting the session's workspace back, or waiting for its put-away to
    /// end first (FLOW-CLEAN-UP-R05, PROTO-CORE-API-R134).
    PuttingBack,
    /// Copying attachments from outside the workspace into its scratch folder.
    Copying,
    /// Waiting for a starting backend.
    Starting,
    /// Handing the message to the backend.
    HandingOver,
}

/// What the rail renders for a session. Usage fields are absent until known.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Tile {
    /// The session's lifecycle state, so the rail follows it from
    /// `session.tile` notifications without subscribing to events.
    pub state: LifecycleState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd_total: Option<f64>,
    pub pending: Vec<PendingRequest>,
    /// How many messages the backend holds behind the running turn; absent
    /// when none, or when the session is not live (PROTO-CORE-API-R81).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting: Option<u64>,
    /// The permission mode the running turn still follows while a change of
    /// it waits for the next turn; absent otherwise, or when the session is
    /// not live (PROTO-CORE-API-R205).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_permission_mode: Option<String>,
}

impl Tile {
    /// The tile of a session that has just been created: starting, with
    /// nothing known and nothing pending.
    pub fn starting() -> Self {
        Tile {
            state: LifecycleState::Starting,
            context_tokens: None,
            context_window: None,
            cost_usd_total: None,
            pending: Vec::new(),
            waiting: None,
            turn_permission_mode: None,
        }
    }
}

/// A permission request or question waiting on the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PendingRequest {
    pub kind: PendingKind,
    pub request_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PendingKind {
    Permission,
    Question,
}

/// `session.create` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionCreateParams {
    pub workspace_id: String,
    pub backend: String,
    /// Ids from `backend.list`; left to the backend when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
}

/// `session.send` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionSendParams {
    pub id: String,
    /// May be empty when there are attachments.
    pub text: String,
    /// In the order the user added them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
}

/// One attachment of `session.send`. The schema allows two shapes: `path`
/// (an image, file or folder on the session's host), or, for an image the
/// user pasted, `media_type` and base64 `data`. One struct with optional
/// fields keeps serde simple; Core refuses a mix with `invalid_params`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Attachment {
    pub kind: AttachmentKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttachmentKind {
    File,
    Image,
    Folder,
}

/// `session.send` result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionSendResult {
    /// The 1-based turn the message starts or joins; absent when Core has
    /// not projected the message yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn: Option<u32>,
}

/// `attachment.inspect` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InspectParams {
    pub path: String,
    /// The workspace the attachment is for, whose host reads the path: the
    /// result then says whether sending would copy it. Exactly one of this
    /// and `host_id`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    /// The host that reads the path, for a workspace not made yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_id: Option<String>,
}

/// `attachment.inspect` result: what the composer shows for a path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Inspected {
    pub path: String,
    pub name: String,
    pub kind: AttachmentKind,
    /// For a file or image.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    /// A text file's line count, for one of at most 10 MB.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lines: Option<u64>,
    /// For an image, told by its first bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_type: Option<String>,
    /// An image's bytes in base64, for the composer's preview: for one of at
    /// most 10 MiB, the most Core sends inline in one message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    /// Where a link points.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    /// Whether a send would copy it into the workspace's scratch folder: true
    /// for a file or folder whose target, resolved as a send resolves it, is
    /// outside `workspace_id`, or for any file or folder given a host; false
    /// for an image, which goes inline, and for a path inside the workspace.
    pub copied: bool,
}

/// `session.decide_permission` params.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DecidePermissionParams {
    pub id: String,
    pub request_id: String,
    pub behavior: PermissionBehavior,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// Replacement tool input: the tool's own arguments.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_input: Option<Map<String, Value>>,
    /// Indices into the request's suggestions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apply_suggestions: Option<Vec<u32>>,
}

/// `session.answer_question` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AnswerQuestionParams {
    pub id: String,
    pub request_id: String,
    pub answers: Vec<Answer>,
    /// True, with no answers, when the user chose not to answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub declined: Option<bool>,
}

/// `session.set_title` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetTitleParams {
    pub id: String,
    pub title: String,
}

/// `session.set_model` params: `model` is a model id from `backend.list`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetModelParams {
    pub id: String,
    pub model: String,
}

/// `session.set_effort` params: `effort` is an effort id `backend.list`
/// lists for the session's model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetEffortParams {
    pub id: String,
    pub effort: String,
}

/// `session.set_permission_mode` params: `permission_mode` is a permission
/// mode id from `backend.list`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetPermissionModeParams {
    pub id: String,
    pub permission_mode: String,
}

/// `session.set_archived` params. Archiving stops a live session first, as
/// `session.stop` does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetArchivedParams {
    pub id: String,
    pub archived: bool,
}

/// `session.arrange` params: each field given is changed, and each left out
/// is left as it was.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ArrangeParams {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    /// Three ways: left out (`None`) leaves the section as it was, `null`
    /// (`Some(None)`) puts the session in no section, and an id
    /// (`Some(Some(id))`) puts it in that section. Plain serde reads both a
    /// missing field and `null` as `None`, so [`present`] tells them apart.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub section_id: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unseen: Option<bool>,
    /// Detach to top level: `null` (`Some(None)`) leaves the session with no
    /// starting session. Read as `section_id` is, so a missing field and
    /// `null` differ; Core refuses an id here (`Some(Some(_))`) with
    /// `invalid_params`, since only a session that starts one gives it one
    /// (PROTO-CORE-API-R189).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub started_by: Option<Option<String>>,
}

/// Reads a field that is present, `null` included, as `Some`. Used with
/// `#[serde(default)]`, which gives `None` when the field is missing.
fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

/// `session.delete` params: the user's Delete.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionDeleteParams {
    pub id: String,
    /// The `token` of the `workspace.changes` the user was shown; needed for
    /// a session in an isolated workspace, ignored for one in a root
    /// workspace.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
}

/// `session.delete` result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionDeleteResult {
    pub id: String,
    /// Whether this delete took the session's workspace's folder, and its
    /// branch unless kept. The workspace's row goes once no other session
    /// refers to it.
    pub workspace_deleted: bool,
    /// Whether the workspace's branch was kept, because it holds commits
    /// no other branch or remote holds or another worktree has it checked
    /// out. False when the workspace stayed.
    pub branch_kept: bool,
}

/// `session.set_mode` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetModeParams {
    pub id: String,
    pub mode: String,
}

/// `session.subscribe` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SubscribeParams {
    pub id: String,
    pub from_seq: u64,
}

/// `session.subscribe` result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SubscribeResult {
    /// Absent when the session has no events yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_seq: Option<u64>,
    /// The identity of the view the subscription reads. A view is one
    /// projection of the session; when it changes, events a client holds
    /// from another view no longer line up, and it starts over.
    pub view: String,
    /// The first event the view still holds, when it no longer holds every
    /// event from 0: a subscription from before it starts here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_seq: Option<u64>,
}

/// `session.raw_log` params. Both bounds are inclusive raw-log indices.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RawLogParams {
    pub id: String,
    /// 0 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<u64>,
    /// The end of the log when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<u64>,
    /// Bytes, from [`RAW_LOG_CLIP_MIN`] to [`RAW_LOG_CLIP_MAX`]: a line
    /// longer than this comes back as `head` and `size` in place of `line`
    /// (PROTO-CORE-API-R138). Every line comes back whole when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip: Option<u64>,
}

/// The least and the most a `session.raw_log` `clip` may be, inclusive.
pub const RAW_LOG_CLIP_MIN: u64 = 1024;
pub const RAW_LOG_CLIP_MAX: u64 = 1024 * 1024;

/// One line of a session's raw log, for the developer pane.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RawLogEntry {
    pub index: u64,
    /// RFC 3339.
    pub ts: String,
    pub dir: RawDirection,
    /// The line verbatim, without its terminator; absent when the line was
    /// longer than the request's `clip`, which `head` and `size` then stand
    /// in for (PROTO-CORE-API-R138).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<String>,
    /// The longest start of the line that is at most `clip` bytes and ends
    /// on a whole character.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    /// The whole line's length in bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

/// Which way a raw-log line went: emitted by the backend, or written to it
/// by Ersa. Core's lifecycle facts are in its app log, not the raw log.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RawDirection {
    Backend,
    Host,
}

// ---------------------------------------------------------------------------
// Sections

/// A section the user made, to group sessions in the rail (ADR 0026).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Section {
    pub id: String,
    pub name: String,
    /// RFC 3339; `section.list` lists sections in this order.
    pub created_at: String,
}

/// `section.create` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SectionCreateParams {
    pub name: String,
}

/// `section.rename` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SectionRenameParams {
    pub id: String,
    pub name: String,
}

// ---------------------------------------------------------------------------
// Clean up

/// What a Clean up item is (FLOW-CLEAN-UP-R11).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CleanupKind {
    /// The folder of an isolated workspace whose sessions are all archived,
    /// or all inactive.
    Workspace,
    /// An isolated workspace no session refers to.
    Leftover,
    /// A local `ersa/…` branch no workspace names and no worktree has
    /// checked out.
    Branch,
    /// A folder in a project's worktrees folder that no workspace and no
    /// git worktree record names.
    Folder,
}

/// `cleanup.list` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CleanupListParams {
    /// 30, 60 or 90: how many days without activity make a session inactive.
    pub inactive_days: u32,
}

/// One thing `cleanup.list` says Core can remove.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CleanupItem {
    /// Opaque; the same for the same thing from one list to the next.
    pub id: String,
    pub kind: CleanupKind,
    pub project_id: String,
    /// For a workspace and a leftover.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    /// The folder; absent for a branch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Without `refs/heads/`; absent for a folder, and for a workspace on
    /// no branch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// For a workspace: the sessions that use it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_ids: Option<Vec<String>>,
    /// For a workspace: RFC 3339, the latest `last_activity_at` of its
    /// sessions; absent when none is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_activity_at: Option<String>,
}

/// A project `cleanup.list` could not read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CleanupUnread {
    pub project_id: String,
    pub message: String,
}

/// `cleanup.list` result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CleanupListResult {
    pub items: Vec<CleanupItem>,
    /// Projects whose git calls failed or ran out of time: they contribute
    /// no branch or folder item.
    pub unread: Vec<CleanupUnread>,
}

/// `cleanup.inspect` result: the item as `cleanup.list` gives it, its
/// fields repeated here, with what removing it would lose
/// (FLOW-CLEAN-UP-R30, R26). Each loss field is present only for the kinds
/// it names. Params are [`IdParams`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CleanupInspection {
    pub id: String,
    pub kind: CleanupKind,
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_activity_at: Option<String>,
    /// Workspace and leftover: as `workspace.changes` counts them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uncommitted: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ignored: Option<u64>,
    /// Workspace and leftover: as `workspace.changes` counts it. Branch: the
    /// commits it holds that no other local branch and no remote-tracking
    /// branch holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unshared: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stranded: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unrecorded: Option<bool>,
    /// Workspace and leftover: whether the folder holds a repository of its
    /// own (PROTO-CORE-API-R147).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub holds_repository: Option<bool>,
    /// What the folder's files take; absent when measuring took too long,
    /// and for a leftover with no folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    /// Branch: whether merging it into the project's base branch would
    /// change nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merged: Option<bool>,
    /// Opaque; changes whenever what removing the item would lose changes,
    /// but for a folder not measured to the end, whose token follows only
    /// its own entries (FLOW-CLEAN-UP-R31).
    pub token: String,
}

/// `cleanup.remove` params (FLOW-CLEAN-UP-R13).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CleanupRemoveParams {
    /// A `cleanup.list` item's id.
    pub id: String,
    /// The token `cleanup.inspect` gave: one that is not the item's now is
    /// refused, removing nothing.
    pub token: String,
    /// True when the user approved losing what the item holds. Without it,
    /// an item whose removal would lose unsaved work, and every folder item,
    /// is refused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub discard: Option<bool>,
}

/// `cleanup.remove` result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CleanupRemoveResult {
    pub id: String,
    /// A branch the item named that stays; absent when none does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch_kept: Option<String>,
}

impl CleanupInspection {
    /// `item` with nothing yet said of what removing it would lose.
    pub fn of(item: CleanupItem, token: String) -> CleanupInspection {
        CleanupInspection {
            id: item.id,
            kind: item.kind,
            project_id: item.project_id,
            workspace_id: item.workspace_id,
            path: item.path,
            branch: item.branch,
            session_ids: item.session_ids,
            last_activity_at: item.last_activity_at,
            uncommitted: None,
            ignored: None,
            unshared: None,
            stranded: None,
            unrecorded: None,
            holds_repository: None,
            size_bytes: None,
            merged: None,
            token,
        }
    }
}

// ---------------------------------------------------------------------------
// Settings

/// `settings.set` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettingsSetParams {
    /// A JSON merge patch (RFC 7386): objects merge, `null` deletes a key.
    pub patch: Map<String, Value>,
}

// ---------------------------------------------------------------------------
// Notifications

/// `session.event` params: one agent event for a subscribed session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionEventParams {
    pub session_id: String,
    pub event: Envelope,
}

/// `session.send_progress` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SendProgressParams {
    pub session_id: String,
    pub phase: SendPhase,
    /// While copying.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copied_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
}

/// `session.tile` params.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionTileParams {
    pub session_id: String,
    pub tile: Tile,
    /// The session's `last_activity_at` as `session.list` has it, so the
    /// rail learns when a turn ends without reading the list again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_activity_at: Option<String>,
    /// The session's current title; absent while it has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// The session's `created_at` as `session.list` has it, so the rail
    /// groups and sorts by a date the record corrected without reading the
    /// list again.
    pub created_at: String,
    /// The session's `backend_session_id` as `session.list` has it, so a
    /// window learns an id Core comes to carry, or stops carrying, without
    /// reading the list again; absent while Core carries none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backend_session_id: Option<String>,
    /// The session's `model` as `session.list` has it, so the session
    /// controls name what the backend reports; absent while the list has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The session's `permission_mode` as `session.list` has it. A session
    /// always has one, so a tile without it is an older Core's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
}

/// `host.status` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostStatusParams {
    pub host_id: String,
    pub status: HostStatus,
}

/// `backend.sign_in_ended` params: a sign-in Ersa started for the backend on
/// the host has ended (PROTO-CORE-API-R159).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SignInEndedParams {
    pub host_id: String,
    pub name: String,
    pub outcome: SignInOutcome,
    /// With `failed`, the backend's own reason.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// How a sign-in ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SignInOutcome {
    /// The backend said it is done; Core detected it again first.
    SignedIn,
    /// The backend said it failed.
    Failed,
    /// `backend.cancel_sign_in` stopped it, or Core shut down.
    Canceled,
    /// It had not ended 10 minutes after it started.
    TimedOut,
}

/// `core.notice` params.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CoreNoticeParams {
    pub level: NoticeLevel,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NoticeLevel {
    Info,
    Warning,
    Error,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn method_names_round_trip() {
        for &method in Method::ALL {
            assert_eq!(Method::from_name(method.name()), Some(method));
        }
        assert_eq!(Method::from_name("core.nope"), None);
    }

    #[test]
    fn empty_params_reject_stray_fields() {
        assert!(serde_json::from_str::<Empty>("{}").is_ok());
        assert!(serde_json::from_str::<Empty>(r#"{"x":1}"#).is_err());
    }
}
