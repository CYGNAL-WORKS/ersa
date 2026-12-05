//! Core API: the request/response surface the Interface uses, for projects,
//! hosts, workspaces, sessions, settings, files, and diffs (`PROTO-CORE-API`).
//! The wire types live in `ersa-protocol`.
//!
//! - [`server`]: listens on the socket and runs one task per connection.
//! - This module: turns one request into one response, enforcing the
//!   handshake and the reserved methods.
//! - `handlers`: one function per implemented method.
//! - [`put_away_workspace`]: putting a workspace away, for tests;
//!   `cleanup.remove` puts one away once the user approved it. The sweep
//!   puts one away through `put_away::put_away_for_sweep`,
//!   which has admission refuse it unless every session there is archived
//!   (FLOW-CLEAN-UP-R22).
//! - `sweep`: Core's own pass, which no method asks for either.

mod cleanup;
mod cleanup_remove;
mod delete;
mod handlers;
mod inactive;
mod leftover;
mod lines;
mod put_away;
mod sections;
pub mod server;
mod sessions;
mod sign_in;
mod sweep;

use ersa_protocol::core_api::rpc::{ErrorObject, Request, Response, code};
use ersa_protocol::core_api::{ErrorKind, ErrorReason, Method};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio::sync::{mpsc, watch};

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use ersa_adapter::AdapterError;

use crate::persistence;
use crate::sessions::{Kick, SessionError, Subscription};
use crate::state::Core;
use crate::workspace::VcsError;

pub use put_away::put_away_workspace;

/// A failed request: the JSON-RPC error to answer with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError(pub ErrorObject);

impl ApiError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        ApiError(ErrorObject::application(kind, message))
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::NotFound, message)
    }

    pub fn invalid_state(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::InvalidState, message)
    }

    /// `params` did not fit the method. A protocol-level error: the request
    /// itself was wrong, not the state of anything in Core.
    pub fn invalid_params(message: impl Into<String>) -> Self {
        ApiError(ErrorObject::protocol(code::INVALID_PARAMS, message))
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Internal, message)
    }

    pub fn with_detail(self, detail: impl Into<String>) -> Self {
        ApiError(self.0.with_detail(detail))
    }

    /// The same error naming the refusal the user meets (PROTO-CORE-API,
    /// Errors).
    pub fn with_reason(self, reason: ErrorReason) -> Self {
        ApiError(self.0.with_reason(reason))
    }
}

impl From<persistence::Error> for ApiError {
    fn from(e: persistence::Error) -> Self {
        match e {
            persistence::Error::InvalidSettings(message) => ApiError::invalid_params(message),
            // Another request got there first; retrying sees the new state.
            persistence::Error::Conflict(message) => ApiError::invalid_state(message),
            other => {
                // Internal errors are logged in full here and reported
                // briefly, so nothing is swallowed (ARCH-CORE, Errors).
                tracing::error!(error = %other, "database failure");
                ApiError::internal(other.to_string())
            }
        }
    }
}

impl From<VcsError> for ApiError {
    fn from(e: VcsError) -> Self {
        match e {
            VcsError::Spawn(_) | VcsError::Incomplete(_) => {
                ApiError::new(ErrorKind::TransportError, e.to_string())
            }
            VcsError::Failed { message, stderr } => {
                ApiError::new(ErrorKind::VcsError, message).with_detail(stderr)
            }
            VcsError::Busy
            | VcsError::WorktreesBusy
            | VcsError::Locked { .. }
            | VcsError::Dirty
            | VcsError::NotListed { .. }
            | VcsError::HoldsRepository => ApiError::new(ErrorKind::VcsError, e.to_string()),
        }
    }
}

impl From<SessionError> for ApiError {
    fn from(e: SessionError) -> Self {
        match e {
            SessionError::NotFound(id) => ApiError::not_found(format!("no session {id}")),
            SessionError::InvalidState(message) => ApiError::invalid_state(message),
            SessionError::BackendMissing(message) => {
                ApiError::new(ErrorKind::BackendMissing, message)
            }
            SessionError::Store(e) => e.into(),
            SessionError::Adapter(e) => match e {
                AdapterError::NotRunning => crate::sessions::not_running().into(),
                AdapterError::UnknownRequest(id) => {
                    ApiError::not_found(format!("no pending request {id}"))
                }
                AdapterError::Protocol(message) => ApiError::invalid_state(message),
                AdapterError::Io(e) => ApiError::new(ErrorKind::TransportError, e.to_string()),
            },
            SessionError::Internal(message) => {
                tracing::error!(%message, "session failure");
                ApiError::internal(message)
            }
            SessionError::AttachmentRefused { index, reason } => ApiError(
                ErrorObject::application(ErrorKind::AttachmentRefused, reason)
                    .with_index(u32::try_from(index).unwrap_or(u32::MAX)),
            ),
            SessionError::DeliveryUnknown(message) => {
                ApiError::new(ErrorKind::DeliveryUnknown, message)
            }
            SessionError::Busy(message) => ApiError::invalid_state(message).with_detail("busy"),
            // Said once, by `NoSection`'s own message.
            e @ SessionError::NoSection(_) => ApiError::not_found(e.to_string()),
            SessionError::Missing(message) => ApiError::not_found(message),
            SessionError::RecordHeld { session } => {
                ApiError::invalid_state(format!("session {session} already has that conversation"))
                    .with_detail(session)
            }
            SessionError::Unlisted(message) => ApiError::new(ErrorKind::Permission, message),
            SessionError::Vcs(e) => e.into(),
            SessionError::Refused {
                reason,
                message,
                detail,
            } => {
                let error =
                    ErrorObject::application(ErrorKind::InvalidState, message).with_reason(reason);
                ApiError(match detail {
                    Some(detail) => error.with_detail(detail),
                    None => error,
                })
            }
        }
    }
}

/// What one connection knows about itself.
pub struct ConnectionState {
    /// The API version agreed in `core.hello`; `None` until then.
    pub api_version: Option<u32>,
    /// Lines to write to this connection's client. Responses and
    /// notifications both go through it, which is why it is a channel:
    /// notifications are written while requests are being handled.
    pub outbound: mpsc::Sender<String>,
    /// Raised to close the connection: Core does so when the client cannot
    /// keep up with its notifications.
    pub kick: Kick,
    /// This connection's subscriptions, by session id. Dropping one (or the
    /// connection) ends it; the session itself carries on. Shared with the
    /// detached requests that subscribe and unsubscribe.
    pub subscriptions: Subscriptions,
    /// Forwards `session.tile` notifications once the handshake is done.
    tile_task: Option<server::AbortOnDrop>,
}

impl ConnectionState {
    pub fn new(outbound: mpsc::Sender<String>, kick: Kick) -> Self {
        ConnectionState {
            api_version: None,
            outbound,
            kick,
            subscriptions: Arc::default(),
            tile_task: None,
        }
    }

    /// What a detached request may use of this connection.
    pub fn peer(&self) -> Peer {
        Peer {
            outbound: self.outbound.downgrade(),
            kick: Arc::clone(&self.kick),
            subscriptions: Arc::clone(&self.subscriptions),
            lane: None,
        }
    }
}

/// A connection's subscriptions, by session id.
pub type Subscriptions = Arc<Mutex<HashMap<String, Subscription>>>;

/// The parts of a connection a detached request may use. The queue is held
/// weakly, so a request still running does not keep a closed connection's
/// writer alive.
#[derive(Clone)]
pub struct Peer {
    pub outbound: mpsc::WeakSender<String>,
    pub kick: Kick,
    pub subscriptions: Subscriptions,
    /// Raised when the request's answer is on the connection, and the next
    /// request about the same session may run. Set for a detached request.
    pub lane: Option<Arc<watch::Sender<bool>>>,
}

impl Peer {
    /// Lets the next request about the same session run before this one
    /// answers.
    pub fn open_lane(&self) {
        if let Some(lane) = &self.lane {
            lane.send_replace(true);
        }
    }

    /// Lets a subscription made by request `method` about `session` send,
    /// now that its answer is on the connection.
    pub fn after_answer(&self, method: &str, session: Option<&str>) {
        if method != Method::SessionSubscribe.name() {
            return;
        }
        if let Some(session) = session
            && let Some(subscription) = lock(&self.subscriptions).get_mut(session)
        {
            subscription.start();
        }
    }
}

/// Locks a std mutex, carrying on if a panicking thread poisoned it.
fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// What the connection does after answering.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum After {
    Continue,
    /// Close this connection (the handshake failed).
    Close,
    /// Close this connection and stop Core (`core.shutdown`).
    Shutdown,
}

/// Answers one request.
pub async fn handle(
    core: &Arc<Core>,
    conn: &mut ConnectionState,
    request: Request,
) -> (Response, After) {
    let id = request.id.clone();
    match dispatch(core, conn, request).await {
        Ok((result, after)) => (Response::success(id, result), after),
        Err((ApiError(error), after)) => (Response::failure(Some(id), error), after),
    }
}

type Answer = Result<(Value, After), (ApiError, After)>;

async fn dispatch(core: &Arc<Core>, conn: &mut ConnectionState, request: Request) -> Answer {
    // Before the handshake, every method other than core.hello is refused,
    // known or not (PROTO-CORE-API-R01).
    if conn.api_version.is_none() && request.method != Method::CoreHello.name() {
        return Err((
            ApiError::invalid_state(format!(
                "the first request on a connection must be core.hello, not {}",
                request.method
            )),
            After::Continue,
        ));
    }
    let Some(method) = Method::from_name(&request.method) else {
        return Err((
            ApiError(ErrorObject::protocol(
                code::METHOD_NOT_FOUND,
                format!("no method {}", request.method),
            )),
            After::Continue,
        ));
    };
    // The two methods that act on the connection itself; `answer` has the
    // rest.
    match method {
        Method::CoreHello => {
            handlers::core_hello(core, conn, parse(request.params).map_err(keep_open)?)
        }
        Method::CoreShutdown => {
            let _: ersa_protocol::core_api::Empty = parse(request.params).map_err(keep_open)?;
            // The connection writes this answer, then requests the shutdown.
            Ok((serde_json::json!({}), After::Shutdown))
        }
        _ => answer(core, &conn.peer(), method, request.params)
            .await
            .map(|value| (value, After::Continue))
            .map_err(|e| (e, After::Continue)),
    }
}

/// Answers `method` on behalf of connection `peer`, wherever it runs: in
/// line or apart (see [`runs_apart`]). There is one handler per method, so
/// a method chosen to run apart cannot lack one.
async fn answer(
    core: &Arc<Core>,
    peer: &Peer,
    method: Method,
    params: Option<Value>,
) -> Result<Value, ApiError> {
    if let Some(milestone) = method.reserved_for() {
        // A reserved method is part of the API and gets an application
        // error, never "method not found" (PROTO-CORE-API-R10).
        return Err(ApiError::invalid_state(format!(
            "{} is reserved for milestone {milestone} and not implemented yet",
            method.name()
        )));
    }
    if let Some(refused) = crate::replay::refusal(core, method) {
        return Err(refused);
    }
    // Each arm parses its params, runs its handler, and serializes the
    // result. `?` returns early with an invalid params error.
    match method {
        // They act on the connection itself, so `dispatch` answers them in
        // line, and they never run apart.
        Method::CoreHello | Method::CoreShutdown => Err(ApiError::invalid_state(format!(
            "{} is answered only in line on its connection",
            method.name()
        ))),
        Method::CoreStatus => to_json(handlers::core_status(core, parse(params)?).await),
        Method::HostList => to_json(handlers::host_list(core, parse(params)?).await),
        Method::BackendList => to_json(handlers::backend_list(core, parse(params)?).await),
        Method::BackendSignIn => to_json(sign_in::sign_in(core, parse(params)?).await),
        Method::BackendCancelSignIn => to_json(sign_in::cancel_sign_in(core, parse(params)?).await),
        Method::ProjectList => to_json(handlers::project_list(core, parse(params)?).await),
        Method::ProjectAdd => to_json(handlers::project_add(core, parse(params)?).await),
        Method::ProjectSetTrust => to_json(handlers::project_set_trust(core, parse(params)?).await),
        Method::ProjectRemove => to_json(handlers::project_remove(core, parse(params)?).await),
        Method::ProjectFind => to_json(handlers::project_find(core, parse(params)?).await),
        Method::WorkspaceList => to_json(handlers::workspace_list(core, parse(params)?).await),
        Method::WorkspaceCreate => to_json(handlers::workspace_create(core, parse(params)?).await),
        Method::WorkspaceRemove => to_json(handlers::workspace_remove(core, parse(params)?).await),
        Method::WorkspaceChanges => {
            to_json(handlers::workspace_changes(core, parse(params)?).await)
        }
        Method::SettingsGet => to_json(handlers::settings_get(core, parse(params)?).await),
        Method::SettingsSet => to_json(handlers::settings_set(core, parse(params)?).await),

        Method::SessionList => to_json(sessions::list(core, parse(params)?).await),
        Method::SessionListOutside => to_json(sessions::list_outside(core, parse(params)?).await),
        Method::SessionBringIn => to_json(sessions::bring_in(core, parse(params)?).await),
        Method::SessionCreate => to_json(sessions::create(core, parse(params)?).await),
        Method::SessionStart => to_json(sessions::start(core, parse(params)?).await),
        Method::SessionStop => to_json(sessions::stop(core, parse(params)?).await),
        Method::SessionResume => to_json(sessions::resume(core, parse(params)?).await),
        Method::SessionRemove => to_json(sessions::remove(core, parse(params)?).await),
        Method::SessionSetArchived => to_json(sessions::set_archived(core, parse(params)?).await),
        Method::SessionArrange => to_json(sessions::arrange(core, parse(params)?).await),
        Method::SessionDelete => to_json(delete::delete(core, parse(params)?).await),
        Method::SessionFork => to_json(sessions::fork(core, parse(params)?).await),
        Method::SessionSend => to_json(sessions::send(core, peer, parse(params)?).await),
        Method::SessionInterrupt => to_json(sessions::interrupt(core, parse(params)?).await),
        Method::SessionDecidePermission => {
            to_json(sessions::decide_permission(core, parse(params)?).await)
        }
        Method::SessionAnswerQuestion => {
            to_json(sessions::answer_question(core, parse(params)?).await)
        }
        Method::SessionSetTitle => to_json(sessions::set_title(core, parse(params)?).await),
        Method::SessionSetModel => to_json(sessions::set_model(core, parse(params)?).await),
        Method::SessionSetEffort => to_json(sessions::set_effort(core, parse(params)?).await),
        Method::SessionSetPermissionMode => {
            to_json(sessions::set_permission_mode(core, parse(params)?).await)
        }
        Method::SessionSetMode => to_json(sessions::set_mode(core, parse(params)?).await),
        Method::SessionSubscribe => to_json(sessions::subscribe(core, peer, parse(params)?).await),
        Method::SessionUnsubscribe => to_json(sessions::unsubscribe(peer, parse(params)?)),
        Method::SessionRawLog => to_json(sessions::raw_log(core, parse(params)?).await),
        Method::AttachmentInspect => to_json(sessions::inspect(core, parse(params)?).await),
        Method::SectionList => to_json(sections::list(core, parse(params)?).await),
        Method::SectionCreate => to_json(sections::create(core, parse(params)?).await),
        Method::SectionRename => to_json(sections::rename(core, parse(params)?).await),
        Method::SectionRemove => to_json(sections::remove(core, parse(params)?).await),
        Method::CleanupList => to_json(cleanup::list(core, parse(params)?).await),
        Method::CleanupInspect => to_json(cleanup::inspect(core, parse(params)?).await),
        Method::CleanupRemove => to_json(cleanup_remove::remove(core, parse(params)?).await),

        // Refused above by `reserved_for`; listed so that adding a method
        // without deciding how to answer it is a compile error.
        Method::HostAdd
        | Method::HostRemove
        | Method::HostProbe
        | Method::ModeList
        | Method::FsList
        | Method::FsRead
        | Method::FsDiff
        | Method::TerminalOpen
        | Method::TerminalInput
        | Method::TerminalResize
        | Method::TerminalClose => Err(ApiError::invalid_state(format!(
            "{} is reserved and not implemented yet",
            method.name()
        ))),
    }
}

/// Whether `request` runs apart from the connection's other requests,
/// which then never wait for it, rather than in line with them. Only after
/// the handshake.
pub fn runs_detached(conn: &ConnectionState, request: &Request) -> bool {
    conn.api_version.is_some() && Method::from_name(&request.method).is_some_and(runs_apart)
}

/// Whether `method` runs apart. A request that runs git or a backend's
/// command, inspects a folder or file the user named, or waits on a backend
/// never holds up the connection (PROTO-CORE-API-R117). Neither does any
/// request that names a session, so that requests about one session keep
/// their order whatever they are (`session.list` and `session.create` name
/// none). Every method is listed, so a new one does not build until it is
/// placed.
fn runs_apart(method: Method) -> bool {
    match method {
        Method::SessionCreate
        | Method::SessionStart
        | Method::SessionStop
        | Method::SessionResume
        | Method::SessionRemove
        // Stops the session first, which waits on its backend.
        | Method::SessionSetArchived
        | Method::SessionArrange
        // Stops the session, runs git and deletes files.
        | Method::SessionDelete
        // Reads the session's record, then starts a backend.
        | Method::SessionFork
        | Method::SessionSend
        | Method::SessionInterrupt
        | Method::SessionDecidePermission
        | Method::SessionAnswerQuestion
        | Method::SessionSetTitle
        // Each waits for the backend to take the change.
        | Method::SessionSetModel
        | Method::SessionSetEffort
        | Method::SessionSetPermissionMode
        | Method::SessionSetMode
        | Method::SessionSubscribe
        | Method::SessionUnsubscribe
        | Method::SessionRawLog
        // Waits on each backend's listing of the projects' folders.
        | Method::SessionListOutside
        // Waits on a backend's listing of one folder, and a record's summary.
        | Method::SessionBringIn
        // Reads a path that may be slow to answer.
        | Method::AttachmentInspect
        // Inspect the folder the user named.
        | Method::ProjectAdd
        | Method::ProjectFind
        // Run git.
        | Method::WorkspaceCreate
        | Method::WorkspaceRemove
        | Method::WorkspaceChanges
        // Run git and read the worktrees folder.
        | Method::CleanupList
        | Method::CleanupInspect
        // Runs git and deletes files.
        | Method::CleanupRemove
        // Run each backend's version command when detecting.
        | Method::BackendList
        | Method::HostList
        // Wait on a backend's sign-in starting or stopping (R164).
        | Method::BackendSignIn
        | Method::BackendCancelSignIn => true,

        // Act on the connection itself.
        Method::CoreHello
        | Method::CoreShutdown
        // Read or write only Core's own state and database.
        | Method::CoreStatus
        | Method::ProjectList
        | Method::ProjectSetTrust
        | Method::ProjectRemove
        | Method::WorkspaceList
        | Method::SettingsGet
        | Method::SettingsSet
        | Method::SessionList
        | Method::SectionList
        | Method::SectionCreate
        | Method::SectionRename
        | Method::SectionRemove
        // Reserved: refused at once.
        | Method::HostAdd
        | Method::HostRemove
        | Method::HostProbe
        | Method::ModeList
        | Method::FsList
        | Method::FsRead
        | Method::FsDiff
        | Method::TerminalOpen
        | Method::TerminalInput
        | Method::TerminalResize
        | Method::TerminalClose => false,
    }
}

/// When `request` is a `session.stop`, the session it stops. A stop is what
/// ends a start that hangs or a backend that stopped reading, so it must
/// not wait indefinitely behind requests stuck on either; the server starts
/// it early when its lane does not drain.
pub fn stop_target(request: &Request) -> Option<String> {
    if request.method != Method::SessionStop.name() {
        return None;
    }
    request
        .params
        .as_ref()?
        .get("id")?
        .as_str()
        .map(String::from)
}

/// The session a request is about, when it names one: requests about the
/// same session from one connection are handled in the order they were
/// sent, detached or not, so pipelined messages reach the backend in order
/// and a stop is not overtaken by the remove behind it.
pub fn session_lane(conn: &ConnectionState, request: &Request) -> Option<String> {
    if conn.api_version.is_none() || !request.method.starts_with("session.") {
        return None;
    }
    request
        .params
        .as_ref()?
        .get("id")?
        .as_str()
        .map(String::from)
}

/// Answers a request [`runs_detached`] chose, on behalf of connection
/// `peer`.
pub async fn handle_detached(core: &Arc<Core>, request: Request, peer: &Peer) -> Response {
    let id = request.id.clone();
    let result = match Method::from_name(&request.method) {
        Some(method) => answer(core, peer, method, request.params).await,
        // `runs_detached` chooses only methods it knows.
        None => Err(ApiError(ErrorObject::protocol(
            code::METHOD_NOT_FOUND,
            format!("no method {}", request.method),
        ))),
    };
    match result {
        Ok(value) => Response::success(id, value),
        Err(ApiError(error)) => Response::failure(Some(id), error),
    }
}

/// Parses a method's params. Absent params count as `{}`, so methods without
/// parameters can be called without them.
fn parse<T: DeserializeOwned>(params: Option<Value>) -> Result<T, ApiError> {
    let params = params.unwrap_or_else(|| Value::Object(Default::default()));
    serde_json::from_value(params)
        .map_err(|e| ApiError::invalid_params(format!("invalid params: {e}")))
}

/// An error answered with the connection kept open.
fn keep_open(error: ApiError) -> (ApiError, After) {
    (error, After::Continue)
}

fn to_json<T: Serialize>(result: Result<T, ApiError>) -> Result<Value, ApiError> {
    let value = result?;
    serde_json::to_value(value).map_err(|e| ApiError::internal(format!("serializing: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The methods PROTO-CORE-API-R117 names run apart, and no method
    /// that runs apart is one only the connection itself can answer.
    // verifies: PROTO-CORE-API-R117
    #[test]
    fn slow_methods_run_apart_and_every_one_apart_has_a_handler() {
        for method in [
            Method::ProjectAdd,
            Method::ProjectFind,
            Method::WorkspaceCreate,
            Method::WorkspaceRemove,
            Method::BackendList,
            Method::HostList,
        ] {
            assert!(runs_apart(method), "{}", method.name());
        }
        for &method in Method::ALL {
            if runs_apart(method) {
                assert!(
                    !matches!(method, Method::CoreHello | Method::CoreShutdown),
                    "{} needs the connection, so it cannot run apart",
                    method.name()
                );
                assert!(method.reserved_for().is_none(), "{}", method.name());
            }
        }
    }
}
