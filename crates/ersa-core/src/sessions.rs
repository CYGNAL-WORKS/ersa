//! Session manager: the lifecycle of every session (created, starting,
//! running, waiting on user, idle, ended). Routes user input and permission
//! decisions to adapters, and what crosses a backend's stdio to the session's
//! projection.
//!
//! A session's history is the backend's own session record (ADR 0017).
//! Nothing projected is stored: each session Core shows has an open
//! [`View`] in memory, made from the record when the session is opened and
//! extended by the live stream while Core runs its backend.
//!
//! One running session is three tasks and a sink:
//!
//! - The **sink** ([`CoreSink`](run::CoreSink)) is what the adapter records lines into. It
//!   stamps each line with the next index and the time and queues it, never
//!   blocking, as `AdapterSink` requires, together with Core's own lifecycle
//!   facts. Stamping under one lock keeps them in the order they happened.
//! - The **pipeline** task takes what was queued in batches: lines go to the
//!   in-memory raw log for the developer pane, facts to the app log, and both
//!   through the view, whose new events it hands to subscribers.
//! - The **session** task starts the backend through its adapter, waits for
//!   the process to end, then closes the sink, lets the pipeline drain, and
//!   marks the session no longer live.
//! - Each **subscription** has a task of its own that replays the events a
//!   client asked for and then forwards live ones. The pipeline never waits
//!   for a client: it offers each event to a subscription's queue and drops a
//!   subscription whose queue is full, and that subscription's connection is
//!   closed, so the client knows to reconnect and resubscribe.
//!
//! When views are opened: a session whose backend Core starts gets a view as
//! it starts. A session not running in this Core gets one when a client first
//! subscribes, and a fresh one when a client subscribes from the start
//! (`from_seq` 0) while nobody else is subscribed, so turns taken elsewhere
//! (in the terminal, say) show when the session is opened again. A client
//! resubscribing from where it left off keeps the view it was reading.
//!
//! Disconnecting a client affects only its subscriptions; a session runs
//! until it is stopped, its backend exits, or Core shuts down
//! (PROTO-CORE-API-R03, ARCH-CORE-R08).

use std::collections::{HashMap, VecDeque};
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::Duration;

use ersa_adapter::{
    Adapter, AdapterError, AdapterSession, AdapterSink, BackendChoices, CallOff, CallOffOnDrop,
    Direction, HarnessTools, OpenElsewhere, PermissionDecision, ProcessExit, QuestionReply,
    RawLine, RecordDeletion, RecordEvent, RecordSummary, SessionConfig, TitleRules, Transport,
};
use ersa_protocol::core_api::rpc::Notification;
use ersa_protocol::core_api::{
    Deleting, ErrorReason, Section, Session, SessionEventParams, SessionTileParams, Tile,
};
use ersa_protocol::events::{
    Envelope, ErrorCode, ErrorEvent, Event, LifecycleState, NoticeCode, NoticeLevel, SessionNotice,
};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::sync::{Notify, mpsc, oneshot, watch};
use tokio::task::AbortHandle;

use crate::admission::{Admission, Attached, Command, Refusal, Report, RowChange, UnderWay};
use crate::app_log::{AppLog, Facts, LifecycleFact};
use crate::harness_tools;
use crate::lock;
use crate::persistence::{self, SessionRow, Store, now_rfc3339};
use crate::projection::View;
use crate::raw_log::RawLog;
use crate::state::{Holds, Point};

mod addresses;
mod backend_only;
mod bring_in;
mod delete;
mod follow;
mod fork;
mod handle;
mod hub;
mod inactive;
pub(crate) use inactive::last_active;
mod open_elsewhere;
mod put_back;
mod records;
mod resume;
mod run;
mod send;
mod settings;
mod tiles;
use addresses::Addresses;
use handle::{Handle, Presented, in_turn};
use hub::{Hub, announced, announcements, publish};
use open_elsewhere::{ask_open_elsewhere, notice_if_open_elsewhere, pid_list};
use records::{
    ReadSlot, RecordReadResult, SUMMARY_READ, is_rfc3339, look_at_own_record, read_once,
    read_once_joined, read_summary, wait_for_summaries,
};
use run::{Launched, Live, Started, begin_stop, counting_host_lines, wait_finished};
use tiles::{Latest, TileHub, notification_line, send_current_tile, send_tile};
// Reached only by the tests below.
#[cfg(test)]
use hub::{Published, Subscriber, register};
#[cfg(test)]
use records::{read_unless_removed, still_holds};
#[cfg(test)]
use run::{CoreSink, Fed, Pipeline, Progress, StartFailure, run_pipeline};

pub use fork::{Beginning, Forkable};
pub(crate) use handle::UNKNOWN_TIME;
pub use hub::{Subscribed, Subscription};
pub(crate) use open_elsewhere::pids_named;
pub use put_back::PutBack;
pub use resume::{Asking, Resumption};
pub use send::{PROGRESS_EVERY, Pacer, Waiting};
pub use tiles::TileFeed;

/// The default for [`crate::CoreConfig::stop_limit`]: how long
/// `session.stop` waits for the backend to end and its last lines to be
/// projected. The Claude Code adapter kills after three seconds; this is the
/// backstop for an adapter that never returns.
pub const STOP_LIMIT: Duration = Duration::from_secs(30);

/// The default for [`crate::CoreConfig::cancelled_start_grace`]: after a
/// stop interrupts a start, how long the session task waits for the
/// adapter to report the half-started process's exit.
pub const CANCELLED_START_GRACE: Duration = Duration::from_secs(10);

/// How long a request waits for a session that is still starting to become
/// ready. Starting is bounded by the adapter's own handshake timeout; this
/// is the backstop.
const START_WAIT: Duration = Duration::from_secs(120);

/// How long one call into a ready adapter (send, decide, interrupt) may take.
/// Each writes one line to the backend; one still waiting after this has a
/// backend that stopped reading.
const ADAPTER_CALL: Duration = Duration::from_secs(30);

/// How long `session.send` waits for its message to be projected, to report
/// the turn it started.
const SEND_SETTLE: Duration = Duration::from_secs(10);

/// How long `session.remove` waits to remove the session's scratch folder.
const SCRATCH_REMOVAL: Duration = Duration::from_secs(30);

/// The default for [`crate::CoreConfig::record_read_limit`]: how long
/// reading a session's record may take before the session opens with an
/// error saying so. Records are local files, normally read in well under a
/// second; a file system that hangs (a network drive, a synced folder) must
/// not hold the session's other operations for ever.
pub const RECORD_READ_LIMIT: Duration = Duration::from_secs(30);

/// How long a run that would have a workspace's sessions follow their
/// conversation waits while another run has the workspace's turn
/// ([`crate::admission::Command::Follow`]): the other's listing (5 s), its
/// reads of when records were last active, its moves and its reads of when
/// its sessions' conversations began (5 s each). A run that gives up
/// leaves the workspace's sessions where they are this time, and the
/// sweep then judges none of them.
pub const FOLLOW_TURN_LIMIT: Duration = Duration::from_secs(20);

/// How long Core waits on a session's backend and its record, and how
/// often it reports a send's progress, as [`crate::CoreConfig`] sets them. Copied into each session's handle, so
/// that code holding only the handle waits as long.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// [`crate::CoreConfig::stop_limit`].
    pub stop: Duration,
    /// [`crate::CoreConfig::cancelled_start_grace`].
    pub cancelled_start_grace: Duration,
    /// [`crate::CoreConfig::record_read_limit`].
    pub record_read: Duration,
    /// [`crate::CoreConfig::send_progress_every`].
    pub progress_every: Duration,
    /// [`crate::CoreConfig::follow_turn_limit`].
    pub follow_turn: Duration,
}

impl Default for Limits {
    /// Core's own limits, which only tests change.
    fn default() -> Self {
        Limits {
            stop: STOP_LIMIT,
            cancelled_start_grace: CANCELLED_START_GRACE,
            record_read: RECORD_READ_LIMIT,
            progress_every: PROGRESS_EVERY,
            follow_turn: FOLLOW_TURN_LIMIT,
        }
    }
}

/// Signals a connection to close; see `ConnectionState::kick` in `api`.
pub type Kick = Arc<watch::Sender<bool>>;

/// Why a session operation failed.
#[derive(Debug, thiserror::Error)]
pub enum SessionError {
    #[error("no session {0}")]
    NotFound(String),
    #[error("{0}")]
    InvalidState(String),
    #[error("{0}")]
    BackendMissing(String),
    #[error(transparent)]
    Store(#[from] persistence::Error),
    #[error("{0}")]
    Adapter(AdapterError),
    #[error("{0}")]
    Internal(String),
    /// The attachment at `index` of a `session.send` can't be sent.
    #[error("attachment {index}: {reason}")]
    AttachmentRefused { index: usize, reason: String },
    /// Core handed a message over but can't tell whether the backend took it.
    #[error("{0}")]
    DeliveryUnknown(String),
    /// A delete under way holds the session's workspace
    /// ([`SessionManager::claim_workspace`]).
    #[error("{0}")]
    Busy(String),
    /// A `session.arrange` named a section that does not exist.
    #[error("no section {0}")]
    NoSection(String),
    /// git could not put the session's workspace back (FLOW-CLEAN-UP-R03).
    #[error(transparent)]
    Vcs(#[from] crate::workspace::VcsError),
    /// A workspace, or a backend's record, that is not there: answered
    /// `not_found` with this message whole.
    #[error("{0}")]
    Missing(String),
    /// A session Core holds already has the conversation of the record a
    /// `session.bring_in` named, on that record or on one of its earlier
    /// records: answered `invalid_state` with `detail` its id, so the
    /// Interface can open it (PROTO-CORE-API-R171, R186).
    #[error("session {session} already has that conversation")]
    RecordHeld { session: String },
    /// A folder's listing did not answer in time, failed, or is still under
    /// way for an earlier call: answered `permission` (PROTO-CORE-API-R171).
    #[error("{0}")]
    Unlisted(String),
    /// A refusal the user meets: answered `invalid_state` with `reason`, so
    /// the Interface can say it in its own words; `message` is for the log
    /// (PROTO-CORE-API, Errors).
    #[error("{message}")]
    Refused {
        reason: ErrorReason,
        message: String,
        /// What the reason names, when it names something: the processes
        /// for `open_elsewhere`.
        detail: Option<String>,
    },
}

impl SessionError {
    /// A refusal the user meets, for `reason`, with `message` for the log.
    pub fn refused(reason: ErrorReason, message: impl Into<String>) -> Self {
        SessionError::Refused {
            reason,
            message: message.into(),
            detail: None,
        }
    }

    /// The refusal for a session other processes have open: `detail` lists
    /// their pids, so the Interface can name them in its own words.
    pub fn open_elsewhere(pids: &[u32], message: impl Into<String>) -> Self {
        SessionError::Refused {
            reason: ErrorReason::OpenElsewhere,
            message: message.into(),
            detail: Some(pid_list(pids)),
        }
    }
}

/// Every session Core knows, and the adapters it can start them with.
pub struct SessionManager {
    store: Store,
    /// The registered adapters, in the order they were registered, which
    /// is the order backends are listed in (PROTO-CORE-API-R65). Few enough
    /// to look up by walking the list.
    adapters: Vec<Arc<dyn Adapter>>,
    /// Where Core writes each backend process's lifecycle facts.
    app_log: Arc<AppLog>,
    /// Decides whether a workspace takes a session, and is told which
    /// sessions exist (ARCH-CORE, Admission).
    admission: Arc<Admission>,
    /// Where `session.tile` notifications go, for every attached client.
    tiles: Arc<TileHub>,
    /// Where a test holds a run as it winds down, and a copy under way
    /// ([`crate::CoreConfig::holds`]).
    holds: Holds,
    /// How long Core waits on a backend and a record; shorter only in tests.
    limits: Limits,
    /// The folders whose listing for `session.list_outside` or
    /// `session.bring_in` is still under way (`backend_only`).
    backend_only_in_flight: backend_only::InFlight,
    /// The records whose summary for `session.list_outside` is still being
    /// read (`backend_only`).
    backend_only_summaries: backend_only::InFlight,
    /// The folders, and the records' summaries, still being read for a
    /// session following its conversation (`follow`): apart from
    /// `session.list_outside`'s, so the rail's listing never leaves the
    /// Resume list incomplete or turns a bring-in away.
    following_in_flight: backend_only::InFlight,
    following_summaries: backend_only::InFlight,
    /// How each session's harness tools server reaches Core, to start a
    /// session for it (PROTO-HARNESS-TOOLS, start_session).
    harness_reach: harness_tools::Reach,
    /// Which session each backend address belongs to, so a message between
    /// sessions says which one sent it.
    addresses: Arc<Addresses>,
}

/// The answer for a command about session `session_id`, in workspace
/// `workspace_id`, that admission refused, worded as before admission
/// decided it.
fn refused_session(refusal: Refusal, workspace_id: &str, session_id: &str) -> SessionError {
    match refusal {
        Refusal::WorkspaceHeld => busy(workspace_id),
        Refusal::NoWorkspace | Refusal::WorkspaceNotReady => {
            SessionError::InvalidState(format!("workspace {workspace_id} is not ready"))
        }
        Refusal::NoSession => SessionError::NotFound(session_id.to_string()),
        Refusal::Closing => {
            SessionError::InvalidState("Core is shutting down; no session can start".into())
        }
        Refusal::Running => {
            SessionError::InvalidState(format!("session {session_id} is running; stop it first"))
        }
        Refusal::BeingArchived => send::being_archived(),
        Refusal::SessionDeleting => being_deleted(session_id),
        Refusal::Archived => send::archived(),
        Refusal::SendInProgress => send::in_progress(),
        // A delete's: the one other request a fork's mark refuses. A send
        // words it where the send is refused.
        Refusal::BeingForked => SessionError::InvalidState(format!(
            "session {session_id} is being forked; delete it once the fork has started"
        )),
        // The run was announced ended, and Core's own wind-down stalled.
        Refusal::GaveUp => SessionError::Internal(format!(
            "session {session_id} has ended, but Core has not finished with it in time"
        )),
        // Answers to other commands, or an id used twice: Core's fault.
        Refusal::AlreadyProject { .. }
        | Refusal::NoProject
        | Refusal::ProjectBusy { .. }
        | Refusal::ProjectHasSessions
        | Refusal::ProjectHasWorkspaces
        | Refusal::WorkspaceExists
        | Refusal::RootWorkspace
        | Refusal::WorkspaceBusy
        | Refusal::WorkspaceHasSessions
        | Refusal::SessionInUse
        | Refusal::NotAllArchived
        | Refusal::NoSection
        | Refusal::NoSendToCancel
        | Refusal::SigningIn
        | Refusal::NoSignIn
        // A fork's own refusal, worded where the fork asks.
        | Refusal::Forking
        // A send's "not running" is worded where the send is refused, with
        // the backend's own reason when its last start failed.
        | Refusal::NotRunning
        // A bring-in's, worded where the bring-in is refused.
        | Refusal::RecordHeld { .. }
        | Refusal::NotBringingIn
        | Refusal::RecordChanged
        | Refusal::SessionExists => SessionError::Internal(format!(
            "admission refused session {session_id} in workspace {workspace_id}: {refusal:?}"
        )),
    }
}

/// Stops `handle`'s backend and waits until it has ended and every line is
/// projected, for a caller that holds the session's exclusive operation.
/// One that is not running is left as it is.
async fn stop_held(handle: &Handle) -> Result<(), SessionError> {
    let Some(live) = handle.live() else {
        return Ok(());
    };
    begin_stop(&live);
    wait_finished(&live, handle.limits.stop).await
}

/// The refusal for a request about a session that is marked deleting.
fn being_deleted(session_id: &str) -> SessionError {
    SessionError::refused(
        ErrorReason::SessionDeleting,
        format!("session {session_id} is being deleted; delete it again to finish"),
    )
}

/// The refusal for a request a delete under way holds back.
pub(crate) fn busy(workspace_id: &str) -> SessionError {
    SessionError::Busy(format!(
        "workspace {workspace_id} is busy: a session in it is being deleted, or the workspace removed; try again once it is done"
    ))
}

impl Drop for SessionManager {
    /// Each session's handle holds admission, and admission holds the
    /// handle: let go of here, so a Core that goes takes its sessions with
    /// it.
    fn drop(&mut self) {
        self.admission.detach_all();
    }
}

/// The refusal for a request that needs a backend the session does not have.
pub(crate) fn not_running() -> SessionError {
    SessionError::refused(ErrorReason::SessionNotRunning, "the session is not running")
}

impl SessionManager {
    /// A manager over `store`, starting sessions with `adapters`, asking
    /// `admission` whether a workspace takes a session and telling it which
    /// sessions exist.
    pub fn new(
        store: Store,
        adapters: Vec<Arc<dyn Adapter>>,
        app_log: Arc<AppLog>,
        admission: Arc<Admission>,
    ) -> Self {
        // One adapter per backend: a second registration of a name is a
        // mistake in the build, and the first one stands.
        let mut registered: Vec<Arc<dyn Adapter>> = Vec::new();
        for adapter in adapters {
            if registered.iter().any(|a| a.backend() == adapter.backend()) {
                tracing::error!(
                    backend = adapter.backend(),
                    "an adapter for this backend is registered twice; the first stands"
                );
            } else {
                registered.push(adapter);
            }
        }
        SessionManager {
            store,
            adapters: registered,
            app_log,
            admission,
            tiles: Arc::default(),
            holds: Holds::default(),
            limits: Limits::default(),
            backend_only_in_flight: Arc::default(),
            backend_only_summaries: Arc::default(),
            following_in_flight: Arc::default(),
            following_summaries: Arc::default(),
            harness_reach: harness_tools::Reach::default(),
            addresses: Arc::default(),
        }
    }

    /// Lets every session's harness tools server reach `core`, once Core is
    /// shared; until then a call of a tool that needs it is refused.
    pub fn serve_harness_tools(&self, core: &Arc<crate::state::Core>) {
        self.harness_reach.set(core);
    }

    /// The same manager, its work held where `holds` says
    /// ([`crate::CoreConfig::holds`]).
    pub fn with_holds(mut self, holds: Holds) -> Self {
        self.holds = holds;
        self
    }

    /// The same manager, waiting on backends and records as long as
    /// `limits` says ([`crate::CoreConfig::stop_limit`],
    /// [`crate::CoreConfig::record_read_limit`]).
    pub fn with_limits(mut self, limits: Limits) -> Self {
        self.limits = limits;
        self
    }

    /// Loads every session at startup, with how each last ended, from
    /// `last_facts` (each session's last fact in the app log), and ends those
    /// a previous Core left running.
    ///
    /// A session whose last fact is `process_started` was running when that
    /// Core crashed or was killed. On Windows its process tree died with that
    /// Core's job handle; elsewhere the CLI sees its stdin close and exits,
    /// though anything it started may linger. It gets a `core_restarted` fact
    /// in the app log, which ends its views.
    ///
    /// Each session's title and creation time are read from its record, on
    /// the host `transport_for` reaches.
    pub async fn recover(
        &self,
        facts: &HashMap<String, Facts>,
        transport_for: impl Fn(&str) -> Option<Arc<dyn Transport>>,
    ) -> persistence::Result<()> {
        let mut summaries = tokio::task::JoinSet::new();
        let rows = self.store.sessions().await?;
        // Facts of sessions removed in an earlier run are not carried on.
        // Every stored session counts here, dormant ones included, so their
        // facts are kept for when their adapter is back.
        self.app_log
            .retain_only(rows.iter().map(|row| row.id.clone()).collect());
        for row in rows {
            let known = facts.get(&row.id);
            // How the session last ended. One a previous Core left running
            // ended with that Core: said now, whether or not its adapter is
            // registered, so a dormant session's end is not dated to
            // whenever its adapter is back.
            let ending = match known.map(|f| &f.last) {
                Some(Some(last)) if !last.fact.ends() => {
                    let ts = now_rfc3339();
                    let fact = LifecycleFact::CoreRestarted;
                    self.app_log.write(&row.id, &ts, &fact);
                    Some((fact, ts))
                }
                Some(Some(last)) => Some((last.fact.clone(), last.ts.clone())),
                // Its last fact could not be read: how it ended is unknown,
                // and nothing is made up for it.
                Some(None) | None => None,
            };
            // A session whose backend has no registered adapter is dormant
            // (PROTO-CORE-API-R66, R67): not loaded, so absent from every
            // list and `not_found` by id, while its row and its facts stay
            // stored for a Core that has the adapter again. Every session
            // loaded therefore has an adapter.
            let Some(adapter) = self.adapter(&row.backend) else {
                continue;
            };
            // Sessions from before Core recorded the permission mode were
            // all started stating their backend's default.
            let default = BackendChoices::default_of(&adapter.choices().permission_modes);
            let default = (!default.is_empty()).then_some(default);
            let started = known.map_or(UNKNOWN_TIME.to_string(), |f| f.first.ts.clone());
            let admission = Arc::clone(&self.admission);
            let handle = Arc::new(Handle::new(
                &row,
                started,
                admission,
                default,
                adapter.as_ref(),
                self.limits,
            ));
            *lock(&handle.ending) = ending;
            // As admission keeps it, with that default.
            let Some(row) = handle.stored_row() else {
                continue;
            };
            if let (true, Some(transport)) = (
                row.backend_session_id.is_some(),
                transport_for(&row.host_id),
            ) {
                let handle = Arc::clone(&handle);
                let store = self.store.clone();
                let tiles = self.tiles.clone();
                summaries.spawn(async move {
                    read_summary(&store, &handle, &tiles, adapter, transport, row).await;
                });
            }
            self.attach(&handle);
        }
        // Read side by side, and not waited on past a bound: a file system
        // that hangs leaves those titles to the next time a session opens,
        // rather than keeping Core from serving at all.
        wait_for_summaries(summaries, "the sessions' records").await;
        Ok(())
    }

    /// Returns once every lifecycle fact written so far is on disk, for a
    /// Core about to exit.
    pub async fn flush_app_log(&self) {
        self.app_log.flushed().await;
    }

    /// The adapter registered for `backend`.
    pub fn adapter(&self, backend: &str) -> Option<Arc<dyn Adapter>> {
        self.adapters
            .iter()
            .find(|adapter| adapter.backend() == backend)
            .cloned()
    }

    /// Every registered adapter, in the order they were registered.
    pub fn adapters(&self) -> &[Arc<dyn Adapter>] {
        &self.adapters
    }

    /// The adapter of a session Core has loaded, or is creating. Every
    /// loaded session has one, since a session without one stays dormant
    /// (see [`SessionManager::recover`]); a session created for a backend
    /// with none is refused here.
    pub fn adapter_of(&self, backend: &str) -> Result<Arc<dyn Adapter>, SessionError> {
        self.adapter(backend).ok_or_else(|| {
            SessionError::BackendMissing(format!("no adapter for backend {backend}"))
        })
    }

    /// The titles session `id`'s backend takes, as its adapter states them
    /// (PROTO-CORE-API-R70).
    pub fn title_rules(&self, id: &str) -> Result<TitleRules, SessionError> {
        let handle = self.handle(id)?;
        let adapter = self.adapter_of(&handle.backend)?;
        adapter.title_rules().ok_or_else(|| {
            SessionError::InvalidState(format!(
                "the {} backend can't rename a session",
                adapter.backend()
            ))
        })
    }

    /// Receives `session.tile` notifications from now on, the latest per
    /// session, and every notification sent to all
    /// ([`SessionManager::notify_all`]) in order, for the connection `kick`
    /// closes.
    pub fn tile_feed(&self, kick: Kick) -> TileFeed {
        self.tiles.feed(kick)
    }

    /// Sends notification `method` once to every connection past
    /// `core.hello`, never coalesced with another, as
    /// `backend.sign_in_ended` is sent (PROTO-CORE-API-R159). A connection
    /// that finishes its handshake later does not get it.
    pub fn notify_all(&self, method: &str, params: &impl serde::Serialize) {
        self.tiles.send_to_all(notification_line(method, params));
    }

    /// Every image type some backend on this host takes, for telling an
    /// image by its first bytes.
    pub fn image_types(&self) -> Vec<&'static str> {
        let mut types: Vec<&'static str> = self
            .adapters
            .iter()
            .flat_map(|adapter| adapter.image_limits().media_types.iter().copied())
            .collect();
        types.sort_unstable();
        types.dedup();
        types
    }

    /// What Core keeps for session `id`, found where it was attached: in
    /// admission, the one index of sessions. `not_found` for a session
    /// admission does not have, from the step that reported it gone.
    fn handle(&self, id: &str) -> Result<Arc<Handle>, SessionError> {
        let attached = self.admission.attached(id);
        attached
            .and_then(|handle| handle.downcast::<Handle>().ok())
            .ok_or_else(|| SessionError::NotFound(id.to_string()))
    }

    /// Every session Core has loaded.
    fn handles(&self) -> Vec<Arc<Handle>> {
        let attached = self.admission.all_attached();
        attached
            .into_iter()
            .filter_map(|handle| handle.downcast::<Handle>().ok())
            .collect()
    }

    /// Attaches `handle` to its session in admission, which is how it is
    /// found from then on, and with which it goes. False for a session
    /// admission does not have.
    fn attach(&self, handle: &Arc<Handle>) -> bool {
        let kept: Arc<Handle> = Arc::clone(handle);
        let attached: Attached = kept;
        self.admission.attach(&handle.id, attached)
    }

    fn live(&self, id: &str) -> Result<Arc<Live>, SessionError> {
        self.handle(id)?.live().ok_or_else(not_running)
    }

    /// Every session, oldest first.
    pub fn list(&self) -> Vec<Session> {
        let handles = self.handles();
        // One that went since is not listed.
        let mut sessions: Vec<Session> = handles.iter().filter_map(|h| h.describe()).collect();
        sessions.sort_by(|a, b| (&a.created_at, &a.id).cmp(&(&b.created_at, &b.id)));
        sessions
    }

    /// Whether a connection is subscribed to session `id` now; false for
    /// one Core does not hold.
    pub fn is_subscribed(&self, id: &str) -> bool {
        self.handle(id)
            .is_ok_and(|handle| !lock(&handle.hub).subscribers.is_empty())
    }

    /// One session.
    pub fn get(&self, id: &str) -> Result<Session, SessionError> {
        self.handle(id)?.session()
    }

    /// How many sessions are running, and how many are waiting on the user.
    pub fn counts(&self) -> (u64, u64) {
        let handles = self.handles();
        let (mut running, mut waiting) = (0, 0);
        for handle in handles.iter().filter(|h| h.live().is_some()) {
            let Some(session) = handle.describe() else {
                continue;
            };
            match session.state {
                LifecycleState::WaitingUser => waiting += 1,
                LifecycleState::Starting | LifecycleState::Running | LifecycleState::Idle => {
                    running += 1
                }
                _ => {}
            }
        }
        (running, waiting)
    }

    /// Records `row` and starts its backend in the background. Returns the
    /// session (state `starting`) once the row exists; the start itself
    /// shows up as events.
    pub async fn create(
        &self,
        row: SessionRow,
        transport: Arc<dyn Transport>,
        config: SessionConfig,
        backend_version: String,
    ) -> Result<Session, SessionError> {
        let adapter = self.adapter_of(&row.backend)?;
        self.create_with(
            row,
            Beginning::default(),
            adapter,
            transport,
            config,
            backend_version,
        )
        .await
    }

    /// [`SessionManager::create`] with a given adapter rather than the
    /// registered one for the session's backend, and what the session
    /// `begin`s with: the replay server's, which feeds a recording in place
    /// of a backend, and a fork's.
    pub async fn create_with(
        &self,
        row: SessionRow,
        begin: Beginning,
        adapter: Arc<dyn Adapter>,
        transport: Arc<dyn Transport>,
        config: SessionConfig,
        backend_version: String,
    ) -> Result<Session, SessionError> {
        let (workspace_id, id) = (row.workspace_id.clone(), row.id.clone());
        // Admission decides whether the workspace takes a session, in the
        // step that also counts it there: a removal admitted before this
        // refuses it, and one asked for after sees it (ARCH-CORE-R14). None
        // is created once Core is shutting down.
        let admitted = self
            .admission
            .command(Command::CreateSession {
                workspace: row.workspace_id.clone(),
                session: row.id.clone(),
            })
            .await
            .map_err(|refusal| refused_session(refusal, &row.workspace_id, &row.id))?;
        // Only what was given the backend is stored, with when (PROTO-CORE-API-R71).
        // As stored: a started session's section is its starting
        // session's as the insert found it (PROTO-HARNESS-TOOLS-R10).
        let row = self.store.insert_session(row).await?;
        admitted.end(Report::SessionStored {
            row: Box::new(row.clone()),
        });
        let admission = Arc::clone(&self.admission);
        let handle = Arc::new(Handle::new(
            &row,
            now_rfc3339(),
            admission,
            None,
            adapter.as_ref(),
            self.limits,
        ));
        lock(&handle.presented).title = begin.title;
        let forking = begin.forking;
        // A new session has no record yet: the backend has not been told
        // anything, so its events are the live stream's from the start. A
        // fork starts from the conversation it copies.
        let (view, mut events) = View::open(
            &handle.id,
            &handle.backend,
            Some(adapter.projector()),
            &begin.record,
        );
        self.addresses.name_senders(&mut events);
        lock(&handle.hub).install(&handle.id, view, &events);
        // A session either starts before shutdown and is stopped by it, or
        // does not start at all: admission refuses the launch once Core is
        // closing, and the session is then forgotten. The step that admits
        // the launch attaches the handle: the session is found from then,
        // launched, and not before, so nobody else starts it first.
        let launched = self.launch(
            Arc::clone(&handle),
            adapter,
            transport,
            config,
            backend_version,
            Launched::New { forking },
        );
        match launched {
            Ok(()) => handle.session(),
            Err(refusal) => {
                self.forget_row(&id).await?;
                Err(refused_session(refusal, &workspace_id, &id))
            }
        }
    }

    /// Sends session `id`'s tile as it is now, so that every client learns
    /// of a session no client's request created and reads `session.list`
    /// again for it (PROTO-CORE-API-R187).
    pub fn announce(&self, id: &str) {
        if let Ok(handle) = self.handle(id) {
            send_current_tile(&self.tiles, &handle);
        }
    }

    /// Waits, however long its start takes, until session `id`'s backend is
    /// running; else says why not, with the backend's own reason when its
    /// start failed (FLOW-NEW-SESSION-R08). A session started on its own
    /// (PROTO-HARNESS-TOOLS, start_session) has no person waiting on a
    /// screen, so no time limit cuts the start short.
    pub async fn wait_running(&self, id: &str) -> Result<(), SessionError> {
        let handle = self.handle(id)?;
        let live = handle.live().ok_or_else(|| handle.not_running())?;
        let mut started = live.started.clone();
        let running = started
            .wait_for(|s| !matches!(s, Started::Pending))
            .await
            .is_ok_and(|s| matches!(&*s, Started::Ready(_)));
        if running {
            // Every line of its start projected too, so the id the backend
            // named the session by is Core's before the next step asks.
            self.caught_up(&live).await;
            return Ok(());
        }
        // The run ends just after a failed start: answered once it has, so
        // the failure's reason is known, as `session.send` answers one.
        let _ = wait_finished(&live, self.limits.stop).await;
        Err(handle.not_running())
    }

    /// Waits until the pipeline has projected every line `live`'s backend
    /// has written so far. What the session's listing shows of them is then
    /// stored too, above all the id a backend that names its sessions
    /// itself announced as it started, which the pipeline writes after the
    /// view shows the line and before it counts the line projected
    /// (PROTO-CORE-API-R196). A pipeline that has ended counts as done.
    async fn caught_up(&self, live: &Live) {
        // In tests, a request that has its session, and the lines so far
        // not yet projected.
        self.holds.stop(Point::StartProjecting).await;
        let target = live.sink.next_index();
        let mut progress = live.progress.clone();
        let _ = progress.wait_for(|p| p.lines >= target).await;
    }

    /// Whether session `id`'s backend is running: started and ready.
    pub fn runs(&self, id: &str) -> bool {
        self.handle(id)
            .ok()
            .and_then(|handle| handle.live())
            .is_some_and(|live| live.ready().is_some())
    }

    /// Deletes session `id`'s row, then tells admission it is gone.
    async fn forget_row(&self, id: &str) -> Result<(), SessionError> {
        self.store.delete_session(id.to_string()).await?;
        self.admission.report(Report::SessionGone {
            session: id.to_string(),
        });
        Ok(())
    }

    /// Starts stopping a session without waiting, if it is live: what
    /// `session.stop` does the moment it is read, ahead of the requests
    /// queued before it.
    pub fn request_stop(&self, id: &str) {
        if let Ok(handle) = self.handle(id)
            && let Some(live) = handle.live()
        {
            begin_stop(&live);
        }
    }

    /// Takes session `id`'s exclusive operation from admission: the
    /// operations that change whether the session is live, which view it
    /// has, or what its row says run one at a time, and one asked for
    /// meanwhile waits here, held in admission, in the order it came. A
    /// session admission no longer has answers `not_found`. Dropping what
    /// this returns ends the operation, however the task ends.
    pub(crate) async fn exclusive(&self, id: &str) -> Result<UnderWay, SessionError> {
        let command = Command::BeginExclusive {
            session: id.to_string(),
        };
        // The one refusal there is: no such session.
        self.admission
            .command(command)
            .await
            .map_err(|_| SessionError::NotFound(id.to_string()))
    }

    /// Stops a session and waits until its backend has ended and every line
    /// is projected. Stopping a session that is not running does nothing.
    pub async fn stop(&self, id: &str) -> Result<(), SessionError> {
        let handle = self.handle(id)?;
        let _exclusive = self.exclusive(id).await?;
        stop_held(&handle).await
    }

    /// The answer for a `session.send` admission refused, worded as before
    /// admission decided it.
    fn refused_send(&self, handle: &Handle, refusal: Refusal) -> SessionError {
        match refusal {
            // With the backend's own reason, when its last start failed.
            Refusal::NotRunning => handle.not_running(),
            // A turn begun before the fork's backend has read the record
            // would be copied part way.
            Refusal::BeingForked => SessionError::InvalidState(
                "this session is being forked; send the message again in a moment".into(),
            ),
            other => refused_session(other, &handle.workspace_id, &handle.id),
        }
    }

    /// Stops every running session, for `core.shutdown`: all at once, then
    /// waits for them together.
    pub async fn stop_all(&self) {
        // From here admission refuses every launch, and every run it
        // admitted before is attached there.
        self.admission.report(Report::Closing);
        let running: Vec<Arc<Live>> = self
            .admission
            .all_live()
            .into_iter()
            .filter_map(|live| live.downcast::<Live>().ok())
            .collect();
        for live in &running {
            begin_stop(live);
        }
        let deadline = tokio::time::Instant::now() + self.limits.stop;
        for live in &running {
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            if let Err(e) = wait_finished(live, left).await {
                tracing::warn!(session = %live.sink.session_id, error = %e, "session did not stop at shutdown");
            }
        }
    }

    /// Forgets a stopped session. Its record is the backend's, and stays.
    pub async fn remove(&self, id: &str) -> Result<Session, SessionError> {
        let handle = self.handle(id)?;
        // One a delete marked is finished by deleting it again.
        self.refuse_if_deleting(&handle)?;
        let workspace_id = handle.workspace_id.clone();
        let asked_of = handle.row()?;
        // Admission refuses it while a delete or a removal holds its
        // workspace, and has a delete of this session wait for it. Every
        // way out below that does not remove the session lets go, which
        // ends the removal there.
        let command = Command::RemoveSession {
            session: id.to_string(),
        };
        let removing = match self.admission.command(command).await {
            Ok(removing) => removing,
            // Another removal of it was under way when this one was asked
            // for, and took it: the session is gone, as asked.
            Err(Refusal::NoSession) => return Ok(handle.describe_from(asked_of)),
            Err(refusal) => return Err(refused_session(refusal, &workspace_id, id)),
        };
        // The removal's exclusive operation. A session whose end was
        // announced is only winding down: a client may have seen
        // `session.ended` before Core let go of the run, and can remove it,
        // so the removal waits for that, held in admission and holding
        // nothing itself, up to the stop limit. One that runs is refused:
        // stop it first.
        let _exclusive = self
            .admission
            .begin_removal(id, self.limits.stop)
            .await
            .map_err(|refusal| refused_session(refusal, &workspace_id, id))?;
        // Read before the session is gone: admission keeps no row after.
        let row = handle.row()?;
        let session = handle.describe_from(row.clone());
        self.store.delete_session(id.to_string()).await?;
        removing.end(Report::SessionGone {
            session: id.to_string(),
        });
        self.let_go(&handle, &row).await;
        Ok(session)
    }

    /// Lets go of a session whose row is gone, and was `row`: its scratch
    /// folder, what the app log, the adapter and the tiles keep of it, and
    /// its subscribers.
    async fn let_go(&self, handle: &Arc<Handle>, row: &SessionRow) {
        let id = handle.id.as_str();
        // Its scratch folder goes with it (PROTO-CORE-API-R121), once no
        // copying holds it. Never past a bound: a file system that hangs
        // leaves the folder behind, logged, rather than hold up the
        // removal.
        let cwd = row.cwd.clone();
        let scratch = Arc::clone(&handle.scratch);
        let session_id = id.to_string();
        // The scratch folder is waited for here, never on a thread.
        let removal = tokio::time::timeout(SCRATCH_REMOVAL, async move {
            let held = scratch.lock_owned().await;
            tokio::task::spawn_blocking(move || {
                let _held = held;
                crate::attachments::remove_scratch(Path::new(&cwd), &session_id)
            })
            .await
        });
        match removal.await {
            Ok(Ok(Ok(()))) => {}
            Ok(Ok(Err(e))) => {
                tracing::warn!(session = %id, error = %e, "removing the scratch folder failed");
            }
            Ok(Err(e)) => {
                tracing::warn!(session = %id, error = %e, "removing the scratch folder failed")
            }
            Err(_) => tracing::warn!(session = %id, "removing the scratch folder took too long"),
        }
        self.app_log.forget(id);
        // What the adapter kept of its record goes too. A read still
        // running finds the session gone once it ends, and forgets what it
        // kept ([`read_unless_removed`]).
        if let (Some(backend_id), Some(adapter)) =
            (&row.backend_session_id, self.adapter(&row.backend))
        {
            adapter.forget_record(&row.cwd, backend_id);
        }
        // A tile still waiting to go out would show the session again.
        self.tiles.forget(id);
        // Dropping the senders ends every subscription's forwarding task.
        // The connections stay open: the client that removed the session
        // may be one of them, and the session is gone from `session.list`.
        lock(&handle.hub).subscribers.clear();
    }

    /// Renames the session in its backend (PROTO-CORE-API-R200): through the
    /// running backend when Core has it live, else in the backend's session
    /// record on the session's host, reached by `transport_for`. The title
    /// is then the backend's, so Core shows it without reading the record
    /// again and stores none of its own.
    pub async fn set_title(
        &self,
        id: &str,
        title: &str,
        transport_for: impl FnOnce(&str) -> Option<Arc<dyn Transport>>,
    ) -> Result<Session, SessionError> {
        let handle = self.handle(id)?;
        let unnamed = || {
            SessionError::refused(
                ErrorReason::BackendUnnamed,
                "the session's backend has not named it yet, so there is nothing to rename",
            )
        };
        // A stopped session's record is rewritten under the session's
        // exclusive operation: a start under way is waited for, and none
        // begins meanwhile, so the backend never starts on a record being
        // rewritten. A live session is renamed through its backend, which
        // needs no turn of Core's. A session stops being live once its
        // `session.ended` is sent, and a client may see that before Core
        // lets go of the run: a run that is only winding down is waited for
        // first, held in admission up to the stop limit, and the rename is
        // then a stopped session's.
        let (live, exclusive) = loop {
            if self.runs_once_settled(&handle, Asking::Other).await?
                && let Some(live) = handle.live()
            {
                break (Some(live), None);
            }
            let exclusive = self.exclusive(id).await?;
            // Still stopped, or started while this waited its turn.
            if handle.live().is_none() {
                break (None, Some(exclusive));
            }
        };
        if let Some(live) = live {
            // A session still starting takes the rename once its backend is
            // ready, which for Claude Code is once the CLI has answered
            // `initialize` (PROTO-CLAUDE-CODE-STREAM-R36,
            // PROTO-CORE-API-R201): its id was chosen and stored before it
            // started, so there is a session to name already.
            let session = live.wait_ready().await?;
            // Read once ready and its start's lines are projected: a
            // backend without host-chosen ids names the session as it
            // starts (PROTO-CORE-API-R196).
            self.caught_up(&live).await;
            let backend_id = handle.row()?.backend_session_id.ok_or_else(unnamed)?;
            // The projector's count of the titles the stream announced, the
            // one tally of them, tells whether the backend's own word on the
            // new title came meanwhile.
            let announced_before = announcements(&handle);
            let requested = title.to_string();
            // A backend that is stopping refuses (not running) while it may
            // still be writing its record, so a refusal never falls back to
            // writing the record beside it: the user renames again once the
            // session has ended.
            bounded(async move { session.rename(&backend_id, &requested).await }).await?;
            // The backend announces the name it took as it takes it, and
            // that name, which it may have made unique, is the one shown
            // once the announcement is projected. Until then, the title the
            // user gave; never in place of an announcement already shown.
            // Checked and set under the hub's lock, which the pipeline holds
            // while it projects: an announcement projected before this check
            // is seen here, and one projected after it is applied after it.
            let hub = lock(&handle.hub);
            if announced(&hub) == announced_before {
                lock(&handle.presented).took_title(title);
            }
            drop(hub);
            return self.retitled(&handle);
        } else {
            let row = handle.row()?;
            let backend_id = row.backend_session_id.clone().ok_or_else(unnamed)?;
            let adapter = self.adapter_of(&row.backend)?;
            let transport = transport_for(&row.host_id).ok_or_else(|| {
                SessionError::Adapter(AdapterError::Io(io::Error::new(
                    io::ErrorKind::NotConnected,
                    format!("host {} cannot be reached", row.host_id),
                )))
            })?;
            // Appended whatever the answer: the other process shows the new
            // title once it reads its record again (PROTO-CLAUDE-CODE-STREAM,
            // Renaming), so the user is told rather than refused.
            notice_if_open_elsewhere(
                &handle,
                Arc::clone(&adapter),
                Arc::clone(&transport),
                &backend_id,
                "may show the old title, and write it again, until it next reads the session",
            )
            .await;
            let (cwd, title) = (row.cwd.clone(), title.to_string());
            let renamed = bounded(async move {
                // Held until the rewrite itself ends, however long that is
                // after this request gave up on it: the call is never
                // cancelled, and no start begins on a record still being
                // written.
                let _exclusive = exclusive;
                adapter
                    .rename_record(transport, &cwd, &backend_id, &title)
                    .await
            })
            .await;
            match renamed {
                Err(SessionError::Adapter(AdapterError::Io(e)))
                    if e.kind() == io::ErrorKind::NotFound =>
                {
                    // Never written, or deleted by the backend's retention.
                    return Err(SessionError::refused(
                        ErrorReason::RecordGone,
                        "the backend has no record of this session to rename",
                    ));
                }
                Err(SessionError::Adapter(AdapterError::Io(e)))
                    if e.kind() == io::ErrorKind::ResourceBusy =>
                {
                    // Something is writing the record right now.
                    return Err(SessionError::InvalidState(e.to_string()));
                }
                renamed => renamed?,
            }
        }
        lock(&handle.presented).took_title(title);
        self.retitled(&handle)
    }

    /// Tells every client of the session's title after `session.set_title`
    /// (PROTO-CORE-API-R83), whichever client renamed it, and returns the
    /// session as it now is. One removed while its record was renamed is
    /// `not_found`, and no tile is sent for it.
    fn retitled(&self, handle: &Handle) -> Result<Session, SessionError> {
        let session = handle.session()?;
        send_tile(&self.tiles, handle, &session.tile);
        Ok(session)
    }

    /// Archives the session, or unarchives it (ADR 0026,
    /// FLOW-ARCHIVE-DELETE-SESSION). Archiving stops a live session first,
    /// as `session.stop` does, and marks it only once it has stopped: a stop
    /// that fails leaves the session as it was. Unarchiving leaves the
    /// session stopped; nothing restarts it.
    pub async fn set_archived(&self, id: &str, archived: bool) -> Result<Session, SessionError> {
        self.set_archived_unless(id, archived, |_| None).await
    }

    /// [`SessionManager::set_archived`], except that an archive is refused
    /// with `invalid_state` when `keep` gives a reason to keep the session,
    /// asked once the archive holds the session's turn and before the stop:
    /// so the sweep's archive judges the session as it is then, not as it
    /// was when the sweep listed it (FLOW-CLEAN-UP-R10).
    async fn set_archived_unless(
        &self,
        id: &str,
        archived: bool,
        keep: impl FnOnce(&Handle) -> Option<String>,
    ) -> Result<Session, SessionError> {
        let handle = self.handle(id)?;
        self.refuse_if_deleting(&handle)?;
        // The session's exclusive operation, held from here to the mark:
        // two marks of one session land in the store and in admission in
        // the same order, and a `session.remove` (which is one too) is
        // either finished, so that there is no session to mark, or waits
        // for the mark.
        let _exclusive = if archived {
            // An archive is known to admission from when it is asked for,
            // waiting its turn or under way, before the busy check below
            // asks admission whether a message is being sent, and
            // `session.send` takes its slot in the step that looks for an
            // archive: either the check sees the send, or the send sees
            // this archive and refuses (PROTO-CORE-API-R85).
            let command = Command::Archive {
                session: id.to_string(),
            };
            let archiving = self
                .admission
                .command(command)
                .await
                .map_err(|refusal| refused_session(refusal, &handle.workspace_id, id))?;
            if let Some(why) = keep(&handle) {
                return Err(SessionError::InvalidState(why));
            }
            // Refused before the stop, so a busy session is left exactly as
            // it was (PROTO-CORE-API-R77).
            if in_turn(&handle) {
                return Err(SessionError::refused(
                    ErrorReason::SessionBusy,
                    format!("session {id} is starting or working; stop it before archiving it"),
                ));
            }
            stop_held(&handle).await?;
            archiving
        } else {
            self.exclusive(id).await?
        };
        // Stored first, then kept in memory: a store that fails leaves both
        // as they were, so `session.list` never reports what a restart would
        // lose.
        self.store
            .set_session_archived(id.to_string(), archived)
            .await?;
        self.wrote(&handle, RowChange::Archived(archived))?;
        handle.session()
    }

    /// Pins or unpins the session, moves it between sections, and marks it
    /// unseen or not, changing only what is given (ADR 0026, ADR 0033,
    /// FLOW-ORGANIZE-SESSIONS, PROTO-CORE-API-R78). A section that does not
    /// exist is `not_found`, and changes nothing.
    pub async fn arrange(
        &self,
        id: &str,
        pinned: Option<bool>,
        section_id: Option<Option<String>>,
        unseen: Option<bool>,
        detach: bool,
    ) -> Result<Session, SessionError> {
        let handle = self.handle(id)?;
        // The session's exclusive operation, as `set_archived`: a
        // `session.remove` is either finished, so that there is no session
        // to arrange, or waits for the change. Admission also orders it
        // against a `section.remove` of the section it moves the session
        // into: one waits for the other, so the two land in the same order
        // in the store and in admission's rows (PROTO-CORE-API-R39).
        let command = Command::Arrange {
            session: id.to_string(),
            section: section_id.clone().flatten(),
        };
        let arranging = match self.admission.command(command).await {
            Err(Refusal::NoSession) => return Err(SessionError::NotFound(id.to_string())),
            answered => answered,
        };
        // A delete marks the session as its exclusive operation too, so
        // this sees a mark made while the arrangement waited; and it is
        // said before a section that does not exist is.
        self.refuse_if_deleting(&handle)?;
        let _exclusive = match arranging {
            Ok(arranging) => arranging,
            Err(Refusal::NoSection) => {
                let missing = section_id.flatten().unwrap_or_default();
                return Err(SessionError::NoSection(missing));
            }
            Err(refusal) => return Err(refused_session(refusal, &handle.workspace_id, id)),
        };
        // Stored first, then kept in memory, so `session.list` never reports
        // what a restart would lose.
        let stored = self
            .store
            .arrange_session(id.to_string(), pinned, section_id.clone(), unseen, detach)
            .await?;
        if !stored {
            let missing = section_id.flatten().unwrap_or_default();
            return Err(SessionError::NoSection(missing));
        }
        let section = section_id;
        let change = RowChange::Arranged {
            pinned,
            section,
            unseen,
            detach,
        };
        self.wrote(&handle, change)?;
        handle.session()
    }

    /// Removes section `id`, putting its sessions in no section
    /// (PROTO-CORE-API-R39). Returns the section as it was; `None` when
    /// there is no such section.
    pub async fn remove_section(&self, id: &str) -> Result<Option<Section>, SessionError> {
        // Admission knows which sections there are, and holds this while
        // an arrangement into the section is under way. A store that fails
        // drops the removal, which leaves the section as it was.
        let section = id.to_string();
        let command = Command::RemoveSection {
            section: section.clone(),
        };
        let Ok(removing) = self.admission.command(command).await else {
            return Ok(None);
        };
        let removed = self.store.delete_section(section.clone()).await?;
        // One step: no row is left naming the section.
        removing.end(Report::SectionRemoved { section });
        Ok(removed)
    }

    /// The session's row as last stored.
    pub fn row(&self, id: &str) -> Result<SessionRow, SessionError> {
        self.handle(id)?.row()
    }

    /// Tells admission a change to the session's row is stored. A session
    /// that is gone keeps nothing, and its request answers `not_found`.
    fn wrote(&self, handle: &Handle, change: RowChange) -> Result<(), SessionError> {
        if self.admission.wrote(&handle.id, change) {
            Ok(())
        } else {
            Err(SessionError::NotFound(handle.id.clone()))
        }
    }

    /// Takes effect on the session's next start.
    pub async fn set_mode(&self, id: &str, mode: String) -> Result<Session, SessionError> {
        let handle = self.handle(id)?;
        // The session's exclusive operation, as any stored change takes:
        // one that is gone is `not_found`, and nothing is written for it.
        let _exclusive = self.exclusive(id).await?;
        self.store
            .set_session_mode(id.to_string(), mode.clone())
            .await?;
        self.wrote(&handle, RowChange::Mode(mode))?;
        handle.session()
    }

    /// Interrupts the running turn, or cancels a message not yet handed to
    /// the backend instead (PROTO-CORE-API-R25).
    pub async fn interrupt(&self, id: &str) -> Result<(), SessionError> {
        if send::cancel(&*self.handle(id)?) {
            return Ok(());
        }
        let live = self.live(id)?;
        let session = live.wait_ready().await?;
        bounded(async move { session.interrupt().await }).await
    }

    /// Answers a pending permission request (PROTO-CORE-API-R04). The answer
    /// is a host line, so `permission.decided` is projected from it.
    pub async fn decide_permission(
        &self,
        id: &str,
        request_id: &str,
        decision: PermissionDecision,
    ) -> Result<(), SessionError> {
        let live = self.live(id)?;
        let session = live.wait_ready().await?;
        let request_id = request_id.to_string();
        bounded(async move { session.decide_permission(&request_id, decision).await }).await
    }

    /// Answers the question `request_id` the session's backend is waiting on,
    /// with the user's answers or their declining it (PROTO-CORE-API-R33).
    /// The `question.answered` event follows from the line the adapter
    /// writes, as `permission.decided` does from a decision.
    pub async fn answer_question(
        &self,
        id: &str,
        request_id: &str,
        reply: QuestionReply,
    ) -> Result<(), SessionError> {
        let live = self.live(id)?;
        let session = live.wait_ready().await?;
        let request_id = request_id.to_string();
        bounded(async move { session.answer_question(&request_id, reply).await }).await
    }

    /// Entries for raw lines `from..=to` of the session's in-memory raw log,
    /// at most `limit` of them and `max_bytes` by the cost `entry` gives
    /// each ([`RawLog::read`]).
    pub fn raw_log<T>(
        &self,
        id: &str,
        from: u64,
        to: u64,
        limit: usize,
        max_bytes: usize,
        entry: impl FnMut(&RawLine) -> (T, usize),
    ) -> Result<Vec<T>, SessionError> {
        let handle = self.handle(id)?;
        // Read under the hub's lock, as the pipeline publishes a batch's
        // events and makes its lines readable under one hold of it: a read
        // sees both or neither (issue #808).
        let _hub = lock(&handle.hub);
        let raw = lock(&handle.raw);
        Ok(raw.read(from, to, limit, max_bytes, entry))
    }
}

/// Runs one adapter call, answering after at most [`ADAPTER_CALL`]: a
/// backend that stopped reading its stdin would otherwise hold the write,
/// and with it every later request on the client's connection, until
/// someone stopped the session from elsewhere.
///
/// The call is never cancelled: dropping a write halfway would leave half a
/// line in the backend's stdin, which the next line would be glued onto. A
/// call still stuck when the request gives up finishes, or fails, when the
/// session is stopped.
async fn bounded(
    call: impl std::future::Future<Output = Result<(), AdapterError>> + Send + 'static,
) -> Result<(), SessionError> {
    within(ADAPTER_CALL, "the backend did not take the line", call).await
}

/// Runs one adapter call in a task of its own, answering after at most
/// `limit`; `timed_out` says what had not happened by then. The task goes on
/// after the answer: a call that must stop then is told so by its caller
/// (as [`SessionManager::delete_record`] calls its deletion off).
async fn within<T: Send + 'static>(
    limit: Duration,
    timed_out: &str,
    call: impl std::future::Future<Output = Result<T, AdapterError>> + Send + 'static,
) -> Result<T, SessionError> {
    match tokio::time::timeout(limit, tokio::spawn(call)).await {
        Ok(Ok(result)) => result.map_err(SessionError::Adapter),
        Ok(Err(e)) => Err(SessionError::Internal(format!("the adapter failed: {e}"))),
        Err(_) => Err(SessionError::Adapter(AdapterError::Io(io::Error::new(
            io::ErrorKind::TimedOut,
            format!("{timed_out} within {limit:?}"),
        )))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A withdrawn line that no connection has taken is gone from every
    /// connection; a newer line of the session that took its place stays,
    /// and a line already taken is not withdrawn from the taker.
    // verifies: PROTO-CORE-API-R146
    #[test]
    fn a_withdrawn_line_goes_only_where_it_was_not_taken_or_replaced() {
        let hub = TileHub::default();
        let (mut first, mut second) = (hub.feed(Kick::default()), hub.feed(Kick::default()));
        let report = hub.publish("s1", Latest::SendProgress, "report".into());
        hub.withdraw("s1", Latest::SendProgress, &report);
        assert_eq!(taken(&mut first), None);
        assert_eq!(taken(&mut second), None);

        let report = hub.publish("s1", Latest::SendProgress, "report".into());
        let before = taken(&mut first);
        hub.publish("s1", Latest::SendProgress, "newer".into());
        hub.withdraw("s1", Latest::SendProgress, &report);
        assert_eq!(before.as_deref(), Some("report"));
        assert_eq!(taken(&mut first).as_deref(), Some("newer"));
        assert_eq!(taken(&mut second).as_deref(), Some("newer"));
    }

    /// The line `feed` hands over next, if one waits.
    pub(super) fn taken(feed: &mut TileFeed) -> Option<String> {
        let mut line = None;
        feed.take(|l| line = Some(l.as_ref().clone()));
        line
    }

    /// A read begun before a title was taken otherwise leaves that title,
    /// and takes everything else it found: the date created, the last
    /// activity and the settings, asking for a tile for them.
    // verifies: PROTO-CORE-API-R168
    #[test]
    fn a_read_from_before_a_title_leaves_it_and_takes_the_rest() {
        let mut presented = Presented {
            title: None,
            created_at: "2026-11-15T09:00:00.000Z".into(),
            recorded: Default::default(),
            reported: Default::default(),
            last_activity_at: None,
            record_found: false,
            earlier_records: None,
            earlier_began: None,
            titles_taken: 0,
        };
        let begun = presented.titles_taken;
        presented.took_title("Renamed");
        let settings = ersa_adapter::RecordedSettings {
            model: Some(ersa_adapter::Recorded {
                value: "fake-model".into(),
                turn_began: None,
            }),
            ..Default::default()
        };
        let summary = RecordSummary {
            title: Some("hello".into()),
            created_at: Some("2026-11-01T00:00:00.000Z".into()),
            settings: settings.clone(),
            last_activity_at: Some("2026-11-02T00:00:00.000Z".into()),
        };
        assert!(presented.take_summary(summary, false, "s", begun));
        assert_eq!(presented.title.as_deref(), Some("Renamed"));
        assert_eq!(presented.created_at, "2026-11-01T00:00:00.000Z");
        assert_eq!(
            presented.last_activity_at.as_deref(),
            Some("2026-11-02T00:00:00.000Z")
        );
        assert_eq!(presented.recorded, settings);
    }

    /// A record read that corrects the date created asks for a tile; the
    /// same read again, with nothing changed, asks for none.
    // verifies: PROTO-CORE-API-R106
    #[test]
    fn a_corrected_date_created_asks_for_one_tile_and_a_reread_for_none() {
        let mut presented = Presented {
            title: Some("Same".into()),
            created_at: "2026-11-15T09:00:00.000Z".into(),
            recorded: Default::default(),
            reported: Default::default(),
            last_activity_at: None,
            record_found: false,
            earlier_records: None,
            earlier_began: None,
            titles_taken: 0,
        };
        let summary = || RecordSummary {
            title: Some("Same".into()),
            created_at: Some("2026-11-01T00:00:00.000Z".into()),
            settings: Default::default(),
            last_activity_at: None,
        };
        assert!(presented.take_summary(summary(), false, "s-1", 0));
        assert_eq!(presented.created_at, "2026-11-01T00:00:00.000Z");
        assert!(!presented.take_summary(summary(), false, "s-1", 0));
    }

    /// A session that is not live takes its record's last activity, a new
    /// one asking for a tile and one gone from the record leaving none; a
    /// live one keeps what it has, its turns' ends; a time not in Core's
    /// form is not used.
    // verifies: PROTO-CORE-API-R75
    #[test]
    fn the_record_gives_the_last_activity_only_of_a_session_that_is_not_live() {
        let mut presented = Presented {
            title: None,
            created_at: "2026-11-01T00:00:00.000Z".into(),
            recorded: Default::default(),
            reported: Default::default(),
            last_activity_at: None,
            record_found: false,
            earlier_records: None,
            earlier_began: None,
            titles_taken: 0,
        };
        let summary = |at: Option<&str>| RecordSummary {
            created_at: Some("2026-11-01T00:00:00.000Z".into()),
            last_activity_at: at.map(String::from),
            ..Default::default()
        };
        let at = |p: &Presented| p.last_activity_at.clone();
        assert!(presented.take_summary(summary(Some("2026-11-02T00:00:00.000Z")), false, "s", 0));
        assert_eq!(at(&presented).as_deref(), Some("2026-11-02T00:00:00.000Z"));
        assert!(!presented.take_summary(summary(Some("2026-11-02T00:00:00.000Z")), false, "s", 0));

        // Live, it keeps its own: the `ts` of its latest turn's end.
        presented.last_activity_at = Some("2026-11-18T12:00:00.000Z".into());
        assert!(!presented.take_summary(summary(Some("2026-11-03T00:00:00.000Z")), true, "s", 0));
        assert_eq!(at(&presented).as_deref(), Some("2026-11-18T12:00:00.000Z"));

        // Not live again, the record's, though it is older than the turn's end.
        assert!(presented.take_summary(summary(Some("2026-11-03T00:00:00.000Z")), false, "s", 0));
        assert_eq!(at(&presented).as_deref(), Some("2026-11-03T00:00:00.000Z"));
        assert!(presented.take_summary(summary(Some("yesterday")), false, "s", 0));
        assert_eq!(at(&presented), None);
        presented.last_activity_at = Some("2026-11-03T00:00:00.000Z".into());
        assert!(presented.take_summary(summary(None), false, "s", 0));
        assert_eq!(at(&presented), None);
    }

    fn subscriber() -> Subscriber {
        Subscriber {
            events: mpsc::channel(1).0,
            overflowed: Arc::default(),
            kick: Arc::new(watch::Sender::new(false)),
        }
    }

    #[tokio::test]
    async fn a_read_still_running_is_waited_on_never_started_beside_it() {
        use std::sync::atomic::AtomicUsize;
        let slot: ReadSlot<u32> = ReadSlot::default();
        let starts = AtomicUsize::new(0);
        let gate = Arc::new(Notify::new());
        let slow = || {
            starts.fetch_add(1, Ordering::SeqCst);
            let gate = Arc::clone(&gate);
            tokio::spawn(async move {
                gate.notified().await;
                7
            })
        };
        let short = Duration::from_millis(20);
        assert_eq!(read_once(&slot, short, slow, async |_| false).await, None);
        // The disk still hangs: the next open waits on the same read.
        assert_eq!(read_once(&slot, short, slow, async |_| false).await, None);
        assert_eq!(starts.load(Ordering::SeqCst), 1);
        gate.notify_one();
        // Joining it, this open reads again once it finishes: the record may
        // have grown meanwhile.
        let current = || {
            starts.fetch_add(1, Ordering::SeqCst);
            tokio::spawn(async { 9 })
        };
        assert_eq!(
            read_once(&slot, Duration::from_secs(5), current, async |_| false).await,
            Some(9)
        );
        assert_eq!(starts.load(Ordering::SeqCst), 2);

        // A read that finished after its caller gave up is not handed on:
        // the record may have changed since. A fresh one is started.
        let gate = Arc::new(Notify::new());
        let late = || {
            starts.fetch_add(1, Ordering::SeqCst);
            let gate = Arc::clone(&gate);
            tokio::spawn(async move {
                gate.notified().await;
                1
            })
        };
        assert_eq!(read_once(&slot, short, late, async |_| false).await, None);
        gate.notify_one();
        tokio::time::sleep(short).await;
        let fresh = || {
            starts.fetch_add(1, Ordering::SeqCst);
            tokio::spawn(async { 2 })
        };
        assert_eq!(
            read_once(&slot, Duration::from_secs(5), fresh, async |_| false).await,
            Some(2)
        );
        assert_eq!(starts.load(Ordering::SeqCst), 4);
    }

    #[tokio::test]
    async fn a_joined_read_is_taken_while_the_record_is_unchanged() {
        use std::sync::atomic::AtomicUsize;
        let slot: ReadSlot<u32> = ReadSlot::default();
        let starts = AtomicUsize::new(0);
        let gate = Arc::new(Notify::new());
        let slow = || {
            starts.fetch_add(1, Ordering::SeqCst);
            let gate = Arc::clone(&gate);
            tokio::spawn(async move {
                gate.notified().await;
                7
            })
        };
        let short = Duration::from_millis(20);
        assert_eq!(read_once(&slot, short, slow, async |_| true).await, None);
        gate.notify_one();
        // Unchanged: the read already made is taken, none started beside it,
        // so a record slower to read than the timeout still opens.
        assert_eq!(
            read_once(&slot, Duration::from_secs(5), slow, async |read| *read == 7).await,
            Some(7)
        );
        assert_eq!(starts.load(Ordering::SeqCst), 1);
    }

    // Paused time on one thread: a sleep lets every other task run until it
    // waits, and no timeout runs out early on a busy machine.
    #[tokio::test(start_paused = true)]
    async fn a_joined_read_whose_record_cannot_be_checked_fails_the_open_and_holds_nothing() {
        let slot: Arc<ReadSlot<u32>> = Arc::default();
        let gate = Arc::new(Notify::new());
        let slow = || {
            let gate = Arc::clone(&gate);
            tokio::spawn(async move {
                gate.notified().await;
                7
            })
        };
        let short = Duration::from_millis(20);
        assert_eq!(read_once(&slot, short, slow, async |_| true).await, None);
        // An open joins the read still running...
        let stuck = tokio::spawn({
            let slot = Arc::clone(&slot);
            async move {
                read_once(
                    &slot,
                    Duration::from_millis(500),
                    || tokio::spawn(async { 0 }),
                    async |_| std::future::pending::<bool>().await,
                )
                .await
            }
        });
        tokio::time::sleep(short).await;
        // ...which finishes, then the disk stops answering: checking whether
        // the record changed never ends.
        gate.notify_one();
        tokio::time::sleep(short).await;
        // Meanwhile another open is not held behind that check.
        let other = read_once(&slot, short, || tokio::spawn(async { 9 }), async |_| true);
        assert_eq!(
            tokio::time::timeout(Duration::from_millis(100), other).await,
            Ok(Some(9))
        );
        // And the stuck one gives up as a read that takes too long does.
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(5), stuck)
                .await
                .unwrap()
                .unwrap(),
            None
        );
    }

    /// An adapter whose record and summary reads wait on gates, as reads on
    /// a disk that stopped answering do, and which counts its forgets. While
    /// `stats_hang` is set, taking the record's version never returns, as a
    /// stat on such a disk does; `hung_stats` counts those calls, each of
    /// which would hold a blocking thread for ever.
    #[derive(Default)]
    struct GatedReads {
        record: Notify,
        summary: Notify,
        /// A rename of a record waits here until the test lets it go.
        rename: Notify,
        /// Renames of a record begun.
        renames: std::sync::atomic::AtomicUsize,
        forgets: std::sync::atomic::AtomicUsize,
        stats_hang: AtomicBool,
        hung_stats: std::sync::atomic::AtomicUsize,
        /// While set, asking the registry whether another process has the
        /// session open never returns, as a scan on a wedged disk does;
        /// `hung_open_checks` counts those calls, each a blocking thread
        /// held for ever.
        open_checks_hang: AtomicBool,
        hung_open_checks: std::sync::atomic::AtomicUsize,
        /// Lets the hung open-elsewhere check waiting here answer.
        open_check_release: Notify,
        /// Open-elsewhere checks begun, hung or not.
        open_checks: std::sync::atomic::AtomicUsize,
    }

    #[ersa_adapter::async_trait]
    impl Adapter for GatedReads {
        fn backend(&self) -> &str {
            "gated"
        }
        fn title_rules(&self) -> Option<ersa_adapter::TitleRules> {
            Some(ersa_adapter::TitleRules {
                max_chars: 10,
                one_line: true,
            })
        }
        async fn start(
            &self,
            _transport: Arc<dyn Transport>,
            _config: SessionConfig,
            _sink: Arc<dyn AdapterSink>,
        ) -> Result<Box<dyn AdapterSession>, AdapterError> {
            Err(AdapterError::Protocol("never started".into()))
        }
        fn projector(&self) -> Box<dyn ersa_adapter::Projector> {
            unreachable!("never started")
        }
        async fn read_record(
            &self,
            _transport: Arc<dyn Transport>,
            _cwd: &str,
            _backend_session_id: &str,
            _project_trusted: bool,
        ) -> Result<Arc<Vec<RecordEvent>>, AdapterError> {
            self.record.notified().await;
            Ok(Arc::default())
        }
        async fn summarize_record(
            &self,
            _transport: Arc<dyn Transport>,
            _cwd: &str,
            _backend_session_id: &str,
        ) -> Result<Option<RecordSummary>, AdapterError> {
            self.summary.notified().await;
            Ok(None)
        }
        async fn record_version(
            &self,
            _transport: Arc<dyn Transport>,
            _cwd: &str,
            _backend_session_id: &str,
        ) -> Result<Option<String>, AdapterError> {
            if self.stats_hang.load(Ordering::SeqCst) {
                self.hung_stats.fetch_add(1, Ordering::SeqCst);
                std::future::pending::<()>().await;
            }
            Ok(None)
        }
        async fn rename_record(
            &self,
            _transport: Arc<dyn Transport>,
            _cwd: &str,
            _backend_session_id: &str,
            _title: &str,
        ) -> Result<(), AdapterError> {
            self.renames.fetch_add(1, Ordering::SeqCst);
            self.rename.notified().await;
            Ok(())
        }
        async fn open_elsewhere(
            &self,
            _transport: Arc<dyn Transport>,
            _backend_session_id: &str,
        ) -> OpenElsewhere {
            self.open_checks.fetch_add(1, Ordering::SeqCst);
            if self.open_checks_hang.load(Ordering::SeqCst) {
                self.hung_open_checks.fetch_add(1, Ordering::SeqCst);
                self.open_check_release.notified().await;
            }
            OpenElsewhere::No
        }

        fn forget_record(&self, _cwd: &str, _backend_session_id: &str) {
            self.forgets.fetch_add(1, Ordering::SeqCst);
        }
    }

    /// A manager with one session, `s-gated`, of the [`GatedReads`]
    /// adapter, which it never started.
    fn gated_manager(dir: &std::path::Path, adapter: &Arc<GatedReads>) -> SessionManager {
        gated_manager_as(dir, adapter, "s-gated")
    }

    /// [`gated_manager`], its one session named `id`: a test that reads the
    /// binary's log finds its own lines by an id no other test uses.
    fn gated_manager_as(
        dir: &std::path::Path,
        adapter: &Arc<GatedReads>,
        id: &str,
    ) -> SessionManager {
        let store = Store::open(&dir.join("ersa.db")).unwrap();
        let (app_log, _) = AppLog::open(dir).unwrap();
        let row = SessionRow {
            id: id.into(),
            workspace_id: "w".into(),
            host_id: "local".into(),
            backend: "gated".into(),
            backend_session_id: Some("b-gated".into()),
            mode: None,
            cwd: "C:/work".into(),
            model: None,
            effort: None,
            permission_mode: None,
            archived: false,
            deleting: None,
            pinned: false,
            section_id: None,
            forked_from: None,
            forked_through: None,
            model_at: None,
            effort_at: None,
            permission_mode_at: None,
            unseen: false,
            started_by: None,
        };
        // Admission has the session and its workspace, as once it is
        // created: a removal is decided there.
        let admission = Arc::new(Admission::default());
        admission.restore(crate::admission::Existing {
            projects: vec![(
                "p".into(),
                crate::admission::Folder {
                    host: "local".into(),
                    key: "c:/work".into(),
                },
            )],
            workspaces: vec![crate::admission::ExistingWorkspace {
                id: "w".into(),
                project: "p".into(),
                root: true,
                phase: crate::admission::WorkspacePhase::Ready,
            }],
            sessions: vec![row.clone()],
            sections: Vec::new(),
        });
        let manager = SessionManager::new(
            store,
            vec![Arc::clone(adapter) as Arc<dyn Adapter>],
            Arc::new(app_log),
            Arc::clone(&admission),
        );
        let handle = Arc::new(Handle::new(
            &row,
            now_rfc3339(),
            admission,
            None,
            adapter.as_ref(),
            Limits::default(),
        ));
        assert!(manager.attach(&handle));
        manager
    }

    /// Opens `s-gated`'s view from the start, as a client that subscribes
    /// with nobody else reading does, and lets the subscription go.
    async fn open_gated(manager: &SessionManager) {
        let transport: Arc<dyn Transport> = Arc::new(ersa_adapter::LocalTransport);
        let opened = manager
            .subscribe(
                "s-gated",
                0,
                |_| Some(Arc::clone(&transport)),
                mpsc::channel(16).0,
                Arc::new(watch::Sender::new(false)),
            )
            .await;
        assert!(opened.is_ok());
    }

    // Paused time: the reads' timeouts run out as soon as nothing else can.
    #[tokio::test(start_paused = true)]
    async fn opens_on_a_disk_whose_stats_hang_leave_one_version_check_not_one_each() {
        let dir = tempfile::tempdir().unwrap();
        let adapter = Arc::new(GatedReads::default());
        let manager = Arc::new(gated_manager(dir.path(), &adapter));
        for _ in 0..3 {
            adapter.stats_hang.store(false, Ordering::SeqCst);
            // An open starts a read of the record, which outlasts it.
            open_gated(&manager).await;
            // The next open joins that read...
            let joiner = tokio::spawn({
                let manager = Arc::clone(&manager);
                async move { open_gated(&manager).await }
            });
            tokio::time::sleep(Duration::from_millis(1)).await;
            // ...which finishes; then the disk stops answering stats, so
            // checking whether the record changed since never ends.
            adapter.stats_hang.store(true, Ordering::SeqCst);
            adapter.record.notify_one();
            joiner.await.unwrap();
        }
        // Every later open joined the check still running.
        assert_eq!(adapter.hung_stats.load(Ordering::SeqCst), 1);
    }

    /// What this test binary logs at warning level and above, every
    /// test's together: a test picks its own lines by something only it
    /// logs, such as its session's id.
    #[derive(Clone, Default)]
    struct Log(Arc<Mutex<Vec<u8>>>);

    impl Log {
        /// The log, its subscriber installed as the binary's global default
        /// on first use. Global, not per thread: `tracing` caches whether an
        /// event is wanted across threads, so a per-thread subscriber misses
        /// the event when another test's thread, with no subscriber, reached
        /// it first (#646).
        fn installed() -> Log {
            static LOG: std::sync::OnceLock<Log> = std::sync::OnceLock::new();
            LOG.get_or_init(|| {
                let log = Log::default();
                let writer = {
                    let log = log.clone();
                    move || log.clone()
                };
                let subscriber = tracing_subscriber::fmt()
                    .with_writer(writer)
                    .with_ansi(false)
                    .with_max_level(tracing::Level::WARN)
                    .finish();
                tracing::subscriber::set_global_default(subscriber).unwrap();
                log
            })
            .clone()
        }

        /// The lines written that hold every one of `texts`.
        fn lines_with(&self, texts: &[&str]) -> Vec<String> {
            String::from_utf8_lossy(&lock(&self.0))
                .lines()
                .filter(|line| texts.iter().all(|text| line.contains(text)))
                .map(str::to_string)
                .collect()
        }
    }

    impl io::Write for Log {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            lock(&self.0).extend_from_slice(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    /// Renames the session `id`, which is not running, through its record;
    /// the record's rewrite is not held up.
    async fn rename_gated(manager: &SessionManager, adapter: &GatedReads, id: &str, title: &str) {
        adapter.rename.notify_one();
        let transport: Arc<dyn Transport> = Arc::new(ersa_adapter::LocalTransport);
        let renamed = manager.set_title(id, title, |_| Some(transport)).await;
        assert!(renamed.is_ok(), "{renamed:?}");
    }

    // verifies: PROTO-AGENT-EVENTS-R15
    // Paused time: each rename's wait for the check runs out at once.
    #[tokio::test(start_paused = true)]
    async fn renames_while_the_registry_hangs_leave_one_open_elsewhere_check_not_one_each() {
        let dir = tempfile::tempdir().unwrap();
        let adapter = Arc::new(GatedReads::default());
        // An id no other test in this binary logs under.
        let id = "s-renamed-while-hung";
        let manager = gated_manager_as(dir.path(), &adapter, id);
        let log = Log::installed();
        adapter.open_checks_hang.store(true, Ordering::SeqCst);
        for title in ["One", "Two", "Three"] {
            rename_gated(&manager, &adapter, id, title).await;
        }
        // Every rename went on, and every later one joined the check the
        // first left running.
        assert_eq!(adapter.renames.load(Ordering::SeqCst), 3);
        assert_eq!(adapter.hung_open_checks.load(Ordering::SeqCst), 1);
        // Each could-not-tell answer says why, for the session it was.
        let session = format!("session={id}");
        let causes = log.lines_with(&["could not tell whether another process", &session]);
        assert_eq!(causes.len(), 3, "{causes:#?}");
        for line in causes {
            assert!(line.contains(" WARN "), "{line}");
            assert!(line.contains("did not answer within 5s"), "{line}");
        }
    }

    /// A delete's check waits on a check still running rather than start
    /// one beside it, and takes its answer only when it began at or after
    /// the delete's stop; otherwise it asks once more when that one ends.
    // Paused time: a rename's wait for the check runs out at once.
    #[tokio::test(start_paused = true)]
    async fn a_deletes_open_elsewhere_check_takes_no_answer_from_before_its_stop() {
        let dir = tempfile::tempdir().unwrap();
        let adapter = Arc::new(GatedReads::default());
        let manager = gated_manager(dir.path(), &adapter);
        let checks = || adapter.open_checks.load(Ordering::SeqCst);
        let transport = || -> Arc<dyn Transport> { Arc::new(ersa_adapter::LocalTransport) };
        // The registry answers the check left running while the delete's
        // check waits on it: the delete's is polled first, so it has joined.
        let answer_the_hung_check = async {
            adapter.open_checks_hang.store(false, Ordering::SeqCst);
            adapter.open_check_release.notify_one();
        };

        // A rename leaves a check running, begun before the stop.
        adapter.open_checks_hang.store(true, Ordering::SeqCst);
        rename_gated(&manager, &adapter, "s-gated", "One").await;
        let stopped = tokio::time::Instant::now();
        let (answer, ()) = tokio::join!(
            manager.open_elsewhere_since("s-gated", transport(), stopped),
            answer_the_hung_check,
        );
        assert_eq!(answer.unwrap(), OpenElsewhere::No);
        // Waited for, never started beside, then asked again.
        assert_eq!(adapter.hung_open_checks.load(Ordering::SeqCst), 1);
        assert_eq!(checks(), 2);

        // One begun after the stop is taken as it is.
        let stopped = tokio::time::Instant::now();
        adapter.open_checks_hang.store(true, Ordering::SeqCst);
        rename_gated(&manager, &adapter, "s-gated", "Two").await;
        let (answer, ()) = tokio::join!(
            manager.open_elsewhere_since("s-gated", transport(), stopped),
            async {
                adapter.open_checks_hang.store(false, Ordering::SeqCst);
                adapter.open_check_release.notify_one();
            },
        );
        assert_eq!(answer.unwrap(), OpenElsewhere::No);
        assert_eq!(checks(), 3);
    }

    // Paused time: the reads' timeouts run out as soon as nothing else can.
    #[tokio::test(start_paused = true)]
    async fn reads_that_outlive_a_removed_session_have_the_adapter_forget_its_record() {
        let dir = tempfile::tempdir().unwrap();
        let adapter = Arc::new(GatedReads::default());
        let manager = gated_manager(dir.path(), &adapter);

        // Opening it: the record read and then the summary read time out and
        // are left running.
        open_gated(&manager).await;

        manager.remove("s-gated").await.unwrap();
        assert_eq!(adapter.forgets.load(Ordering::SeqCst), 1);
        // Each read that ends after the removal forgets what it kept.
        adapter.record.notify_one();
        tokio::time::sleep(Duration::from_millis(1)).await;
        assert_eq!(adapter.forgets.load(Ordering::SeqCst), 2);
        adapter.summary.notify_one();
        tokio::time::sleep(Duration::from_millis(1)).await;
        assert_eq!(adapter.forgets.load(Ordering::SeqCst), 3);
    }

    /// Makes `s-gated` live by hand, as a launch does, and returns its
    /// sink, the sender that marks it finished, and the run as admission
    /// has it, which the session task drops when it lets go of the run.
    fn make_live(manager: &SessionManager) -> (Arc<CoreSink>, watch::Sender<bool>, UnderWay) {
        let sink = Arc::new(CoreSink::new(
            "s-gated",
            Arc::clone(&manager.app_log),
            Arc::clone(&manager.admission),
            Arc::default(),
            mpsc::unbounded_channel().0,
            harness_tools::Server::new(
                "s-gated",
                ersa_adapter::HarnessNeeds::default(),
                true,
                harness_tools::Reach::default(),
            ),
        ));
        let finished = watch::Sender::new(false);
        let live = Live {
            sink: Arc::clone(&sink),
            started: watch::channel(Started::Pending).1,
            cancel: watch::Sender::new(false),
            progress: watch::channel(Progress::default()).1,
            finished: finished.subscribe(),
        };
        // Launched as the session manager launches: admitted, with the
        // run's own attached in that step.
        let attached: Attached = Arc::new(live);
        let run = manager.admission.launch("s-gated", attached).unwrap();
        (sink, finished, run)
    }

    /// Announces a title for each line `title:<name>`, as Claude Code's
    /// `session_title_changed` does, and passes every line through.
    #[derive(Default)]
    struct Titling {
        announced: Option<(u64, String)>,
    }

    impl ersa_adapter::Projector for Titling {
        fn version(&self) -> u32 {
            1
        }
        fn project(&mut self, line: &RawLine) -> Vec<ersa_adapter::Projected> {
            if let Some(title) = line.line.strip_prefix("title:") {
                let count = self.announced.as_ref().map_or(0, |(n, _)| *n);
                self.announced = Some((count + 1, title.to_string()));
            }
            let passthrough = ersa_protocol::events::BackendPassthrough {
                backend: "gated".into(),
                kind: "line".into(),
                payload: serde_json::Value::String(line.line.clone()),
            };
            vec![ersa_adapter::Projected::from_line(
                line,
                Event::BackendPassthrough(passthrough),
            )]
        }
        fn announced_title(&self) -> Option<(u64, &str)> {
            self.announced.as_ref().map(|(n, t)| (*n, t.as_str()))
        }
    }

    /// `session.set_title` looks, under the hub's lock, at whether the
    /// backend announced a title while the rename was out, and leaves the
    /// title to that announcement when it did. So an announcement counted
    /// there must already be the session's title, or the rename answers
    /// with none.
    // verifies: PROTO-CLAUDE-CODE-STREAM-R36
    // verifies: PROTO-CORE-API-R200
    #[tokio::test(flavor = "multi_thread")]
    async fn an_announced_title_is_the_sessions_by_the_time_it_is_counted() {
        let adapter = Arc::new(GatedReads::default());
        let dir = tempfile::tempdir().unwrap();
        let manager = gated_manager(dir.path(), &adapter);
        let handle = manager.handle("s-gated").unwrap();
        let projector: Box<dyn ersa_adapter::Projector> = Box::<Titling>::default();
        let (view, events) = View::open("s-gated", "gated", Some(projector), &[]);
        lock(&handle.hub).install("s-gated", view, &events);
        let (fed, fed_rx) = mpsc::unbounded_channel();
        let pipeline = tokio::spawn(run_pipeline(Pipeline {
            store: manager.store.clone(),
            handle: Arc::clone(&handle),
            fed: fed_rx,
            progress: watch::channel(Progress::default()).0,
            tiles: manager.tiles.clone(),
            adapter: Arc::clone(&adapter) as Arc<dyn Adapter>,
            transport: Arc::new(ersa_adapter::LocalTransport),
            holds: Holds::default(),
            addresses: Arc::default(),
        }));

        // Held on a thread of its own, the session's title cannot be
        // written: the pipeline gets as far as writing it, and waits.
        let looking = Arc::clone(&handle);
        let looked = tokio::task::spawn_blocking(move || {
            let handle = looking;
            let presented = lock(&handle.presented);
            let line = RawLine {
                index: 0,
                ts: now_rfc3339(),
                dir: Direction::Backend,
                line: "title:Named".into(),
            };
            fed.send(Fed::Line(line)).unwrap();
            // Projecting once the pipeline holds the hub's lock, which
            // nothing else here takes: it then waits there for the title.
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            while handle.hub.try_lock().is_ok() {
                assert!(std::time::Instant::now() < deadline, "never projected");
                std::thread::sleep(Duration::from_millis(5));
            }
            // From then until the title is written, nobody who takes the
            // hub's lock finds the announcement counted.
            let until = std::time::Instant::now() + Duration::from_millis(500);
            while std::time::Instant::now() < until {
                if let Ok(hub) = handle.hub.try_lock() {
                    assert_eq!(
                        announced(&hub),
                        None,
                        "the announcement was counted before its title was the session's"
                    );
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            drop(presented);
        });
        if let Err(e) = looked.await {
            std::panic::resume_unwind(e.into_panic());
        }
        pipeline.await.unwrap();
        assert_eq!(lock(&handle.presented).title.as_deref(), Some("Named"));
    }

    /// A client that finds every line it expects in the raw log, and no
    /// event listed past the last it received, has every event those lines
    /// made: a raw line is readable only once its batch's events are
    /// published, never between the batch's projection and its publication
    /// (issue #808).
    #[tokio::test(flavor = "multi_thread")]
    async fn a_raw_line_is_readable_only_once_its_events_are_published() {
        let adapter = Arc::new(GatedReads::default());
        let dir = tempfile::tempdir().unwrap();
        let manager = gated_manager(dir.path(), &adapter);
        let handle = manager.handle("s-gated").unwrap();
        let projector: Box<dyn ersa_adapter::Projector> = Box::<Titling>::default();
        let (view, events) = View::open("s-gated", "gated", Some(projector), &[]);
        lock(&handle.hub).install("s-gated", view, &events);
        let (fed, fed_rx) = mpsc::unbounded_channel();
        let pipeline = tokio::spawn(run_pipeline(Pipeline {
            store: manager.store.clone(),
            handle: Arc::clone(&handle),
            fed: fed_rx,
            progress: watch::channel(Progress::default()).0,
            tiles: manager.tiles.clone(),
            adapter: Arc::clone(&adapter) as Arc<dyn Adapter>,
            transport: Arc::new(ersa_adapter::LocalTransport),
            holds: Holds::default(),
            addresses: Arc::default(),
        }));

        // What a client reads: the raw log's lines, and the last event
        // `session.list` reports, which is the last one published.
        let raw_lines = |manager: &SessionManager| {
            manager
                .raw_log("s-gated", 0, u64::MAX, usize::MAX, usize::MAX, |line| {
                    (line.index, 0)
                })
                .unwrap()
        };
        let before = lock(&handle.hub).last_seq();

        // Held here, the session's presented values cannot be written: the
        // pipeline projects the batch, lets the hub's lock go, and waits to
        // apply what the stream reported, before it publishes.
        let looking = Arc::clone(&handle);
        let manager = Arc::new(manager);
        let reading = Arc::clone(&manager);
        let looked = tokio::task::spawn_blocking(move || {
            let (handle, manager) = (looking, reading);
            let presented = lock(&handle.presented);
            let line = RawLine {
                index: 0,
                ts: now_rfc3339(),
                dir: Direction::Backend,
                line: "plain".into(),
            };
            fed.send(Fed::Line(line)).unwrap();
            // Wait until the view has projected the line: the pipeline is
            // then past projection and short of publication.
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            let projected = loop {
                if let Ok(hub) = handle.hub.try_lock() {
                    let projected = hub.view.as_ref().and_then(View::last_seq);
                    if projected != before {
                        break projected;
                    }
                }
                assert!(std::time::Instant::now() < deadline, "never projected");
                std::thread::sleep(Duration::from_millis(5));
            };
            // In that window the line is not yet readable, so a client that
            // finds it finds its events listed too.
            assert!(
                raw_lines(&manager).is_empty(),
                "the raw log holds a line whose events are not yet published"
            );
            assert_eq!(lock(&handle.hub).last_seq(), before);
            drop(presented);
            projected
        });
        let projected = match looked.await {
            Ok(projected) => projected,
            Err(e) => std::panic::resume_unwind(e.into_panic()),
        };
        pipeline.await.unwrap();
        // Once published, the line is readable and its events are listed.
        assert_eq!(raw_lines(&manager), vec![0]);
        assert_eq!(lock(&handle.hub).last_seq(), projected);
    }

    #[tokio::test]
    async fn an_exit_reported_after_its_run_was_let_go_of_does_not_end_a_later_run() {
        let adapter = Arc::new(GatedReads::default());
        let dir = tempfile::tempdir().unwrap();
        let manager = gated_manager(dir.path(), &adapter);
        // A run whose backend never reported its exit: its pipeline died,
        // the stop was not answered in time, and the task let go of it.
        let (old_sink, _finished, old_run) = make_live(&manager);
        old_sink.start_finished(Ok(()));
        old_sink.let_go();
        drop(old_run);
        // The session is started again.
        let (_sink, _finished, _run) = make_live(&manager);
        let run = |manager: &SessionManager| {
            manager
                .admission
                .snapshot()
                .session("s-gated")
                .map(|session| session.run)
        };
        assert_eq!(run(&manager), Some(crate::admission::Run::Running));
        // The old backend exits at last: that is not the new run's end.
        old_sink.process_exited(Ok(ProcessExit { code: Some(0) }));
        assert_eq!(run(&manager), Some(crate::admission::Run::Running));
    }

    // verifies: ARCH-CORE-R14
    #[tokio::test]
    async fn a_session_s_row_is_the_one_admission_keeps() {
        let adapter = Arc::new(GatedReads::default());
        let dir = tempfile::tempdir().unwrap();
        let manager = gated_manager(dir.path(), &adapter);
        let handle = manager.handle("s-gated").unwrap();
        assert_eq!(
            manager.row("s-gated").ok(),
            manager.admission.row("s-gated")
        );

        // A stored change is told to admission, and read from it.
        let session = manager.set_mode("s-gated", "plan".into()).await.unwrap();
        assert_eq!(session.mode.as_deref(), Some("plan"));
        let kept = manager.admission.row("s-gated").unwrap();
        assert_eq!(kept.mode.as_deref(), Some("plan"));
        assert_eq!(
            manager.get("s-gated").unwrap().mode.as_deref(),
            Some("plan")
        );

        // The session goes: admission keeps no row, and Core has let go of
        // nothing yet.
        manager.admission.report(Report::SessionGone {
            session: "s-gated".into(),
        });
        // A write for it keeps nothing, and its request is `not_found`.
        let written = manager.set_mode("s-gated", "build".into()).await;
        assert!(
            matches!(written, Err(SessionError::NotFound(_))),
            "{written:?}"
        );
        assert_eq!(manager.admission.row("s-gated"), None);
        // It is not listed, and a request that asks for it finds none.
        assert!(manager.list().is_empty());
        assert!(matches!(
            manager.get("s-gated"),
            Err(SessionError::NotFound(_))
        ));
        assert!(matches!(
            manager.row("s-gated"),
            Err(SessionError::NotFound(_))
        ));
        assert!(handle.describe().is_none());
    }

    /// Stores `s-gated`'s row, with its project and workspace, so a write
    /// to it finds a row.
    async fn store_gated(manager: &SessionManager) {
        let store = &manager.store;
        store.ensure_local_host("pc".into()).await.unwrap();
        let project = ersa_protocol::core_api::Project {
            id: "p".into(),
            host_id: persistence::LOCAL_HOST_ID.into(),
            path: "C:/work".into(),
            name: "work".into(),
            vcs: ersa_protocol::core_api::Vcs::Git,
            trusted: false,
        };
        let key = "c:/work".into();
        store
            .insert_project(project, "w".into(), key)
            .await
            .unwrap();
        let row = manager.row("s-gated").unwrap();
        store.insert_session(row).await.unwrap();
    }

    // verifies: ARCH-CORE-R14
    #[tokio::test]
    async fn a_delete_s_marks_are_told_to_admission_and_one_for_a_session_that_is_gone_is_not_found()
     {
        let adapter = Arc::new(GatedReads::default());
        let dir = tempfile::tempdir().unwrap();
        let manager = gated_manager(dir.path(), &adapter);
        store_gated(&manager).await;
        let deleting = |manager: &SessionManager| manager.get("s-gated").unwrap().deleting;
        assert_eq!(deleting(&manager), None);
        manager.mark_deleting("s-gated", true).await.unwrap();
        assert_eq!(deleting(&manager), Some(Deleting::Running));
        manager.mark_delete_failed("s-gated").await.unwrap();
        assert_eq!(deleting(&manager), Some(Deleting::Failed));
        let kept = manager.admission.row("s-gated").unwrap();
        let stored = manager.store.session("s-gated".into()).await.unwrap();
        assert_eq!(Some(kept), stored);

        // Gone: the mark is kept nowhere, and its request is `not_found`.
        manager.admission.report(Report::SessionGone {
            session: "s-gated".into(),
        });
        let marked = manager.mark_delete_failed("s-gated").await;
        assert!(
            matches!(marked, Err(SessionError::NotFound(_))),
            "{marked:?}"
        );
    }

    // verifies: ARCH-CORE-R14
    #[tokio::test]
    async fn a_write_to_a_stopped_session_waits_for_its_exclusive_operation() {
        let adapter = Arc::new(GatedReads::default());
        let dir = tempfile::tempdir().unwrap();
        let manager = Arc::new(gated_manager(dir.path(), &adapter));
        store_gated(&manager).await;
        // The rename's rewrite, once it has its turn, is not held up here.
        adapter.rename.notify_one();
        type Write = fn(Arc<SessionManager>) -> tokio::task::JoinHandle<bool>;
        let writes: [(&str, Write); 3] = [
            ("a mode change", |manager| {
                tokio::spawn(async move {
                    let mode = "plan".to_string();
                    manager.set_mode("s-gated", mode).await.is_ok()
                })
            }),
            ("a delete's failed mark", |manager| {
                tokio::spawn(async move { manager.mark_delete_failed("s-gated").await.is_ok() })
            }),
            // Its record is rewritten, so no start may begin meanwhile.
            ("a rename", |manager| {
                tokio::spawn(async move {
                    let transport: Arc<dyn Transport> = Arc::new(ersa_adapter::LocalTransport);
                    let found = |_: &str| Some(transport);
                    // Whatever the adapter answers: it was asked.
                    let _ = manager.set_title("s-gated", "Renamed", found).await;
                    true
                })
            }),
        ];
        for (name, write) in writes {
            // Something else has the session: a start, say.
            let held = manager.exclusive("s-gated").await.unwrap();
            let writing = write(Arc::clone(&manager));
            // The write waits its turn, held in admission.
            let wanted = Command::BeginExclusive {
                session: "s-gated".into(),
            };
            assert_eq!(held_in(&manager).await, [wanted], "{name}");
            assert!(!writing.is_finished(), "{name}");
            // With its turn it goes on, and lets go when it is done.
            drop(held);
            let done = tokio::time::timeout(Duration::from_secs(5), writing).await;
            assert!(done.expect("ended in time").expect("joined"), "{name}");
            let state = manager.admission.snapshot();
            assert_eq!(state.session("s-gated").unwrap().exclusive, None, "{name}");
        }
        assert_eq!(
            manager.get("s-gated").unwrap().mode.as_deref(),
            Some("plan")
        );
    }

    // verifies: ARCH-CORE-R16
    // Paused time: the request's limit passes when the test's clock says so.
    #[tokio::test(start_paused = true)]
    async fn a_rename_given_up_on_holds_its_session_until_the_record_is_written() {
        let adapter = Arc::new(GatedReads::default());
        let dir = tempfile::tempdir().unwrap();
        let manager = Arc::new(gated_manager(dir.path(), &adapter));
        // The record is on a disk that hangs: the request gives up on it.
        let transport: Arc<dyn Transport> = Arc::new(ersa_adapter::LocalTransport);
        let found = |_: &str| Some(transport);
        let renamed = manager.set_title("s-gated", "Renamed", found).await;
        let timed_out = |e: &io::Error| e.kind() == io::ErrorKind::TimedOut;
        assert!(
            matches!(&renamed, Err(SessionError::Adapter(AdapterError::Io(e))) if timed_out(e)),
            "{renamed:?}"
        );

        // The rewrite is still running, so the session is still held: a
        // start asked for now waits, and never begins on a record that is
        // being written.
        let under_way = |manager: &SessionManager| {
            let state = manager.admission.snapshot();
            state.session("s-gated").unwrap().exclusive.clone()
        };
        assert_eq!(
            under_way(&manager),
            Some(crate::admission::Exclusive::Other)
        );
        let start = Command::BeginStart {
            session: "s-gated".into(),
        };
        let starting = tokio::spawn({
            let (admission, start) = (Arc::clone(&manager.admission), start.clone());
            async move { admission.command(start).await }
        });
        assert_eq!(held_in(&manager).await, [start]);
        assert!(!starting.is_finished());

        // The rewrite ends: the start has its turn.
        adapter.rename.notify_one();
        let started = tokio::time::timeout(Duration::from_secs(5), starting).await;
        assert!(started.expect("answered in time").expect("joined").is_ok());
    }

    /// What admission holds, once it holds something.
    async fn held_in(manager: &SessionManager) -> Vec<Command> {
        let waiting = async {
            loop {
                let state = manager.admission.snapshot();
                if !state.held().is_empty() {
                    return state.held().to_vec();
                }
                tokio::task::yield_now().await;
            }
        };
        let waited = tokio::time::timeout(Duration::from_secs(5), waiting).await;
        waited.expect("a command is held in time")
    }

    // verifies: PROTO-CORE-API-R39
    #[tokio::test]
    async fn an_arrangement_into_a_section_and_the_section_s_removal_wait_for_each_other() {
        let adapter = Arc::new(GatedReads::default());
        let dir = tempfile::tempdir().unwrap();
        let manager = Arc::new(gated_manager(dir.path(), &adapter));
        store_gated(&manager).await;
        let admission = Arc::clone(&manager.admission);
        let section = manager
            .store
            .insert_section("Later".into(), move |section| {
                admission.report(Report::SectionStored {
                    section: section.id.clone(),
                });
            })
            .await
            .unwrap()
            .id;
        let into = |manager: Arc<SessionManager>, section: String| {
            tokio::spawn(async move {
                let section = Some(Some(section));
                manager.arrange("s-gated", None, section, None, false).await
            })
        };

        // A removal of the section is under way: an arrangement into it
        // waits, named to admission with the section it moves into.
        let remove = Command::RemoveSection {
            section: section.clone(),
        };
        let removing = manager.admission.command(remove.clone()).await.unwrap();
        let arranging = into(Arc::clone(&manager), section.clone());
        let arrange = Command::Arrange {
            session: "s-gated".into(),
            section: Some(section.clone()),
        };
        let held = held_in(&manager).await;
        assert_eq!(held.as_slice(), std::slice::from_ref(&arrange));
        // The removal fails: the section stays, and the arrangement goes on.
        drop(removing);
        let arranged = arranging.await.unwrap().unwrap();
        assert_eq!(arranged.section_id.as_ref(), Some(&section));

        // An arrangement into it is under way: its removal waits, and then
        // takes the session out of the section with the rest.
        let arranging = manager.admission.command(arrange).await.unwrap();
        let removing = tokio::spawn({
            let (manager, section) = (Arc::clone(&manager), section.clone());
            async move { manager.remove_section(&section).await }
        });
        assert_eq!(held_in(&manager).await, [remove]);
        drop(arranging);
        let removed = removing.await.unwrap().unwrap();
        assert_eq!(removed.map(|removed| removed.id), Some(section.clone()));
        assert_eq!(manager.get("s-gated").unwrap().section_id, None);
        assert_eq!(manager.admission.snapshot().section(&section), None);
        let stored = manager.store.session("s-gated".into()).await.unwrap();
        assert_eq!(stored.and_then(|row| row.section_id), None);

        // No such section now, for an arrangement or a removal.
        let missing = into(Arc::clone(&manager), section.clone()).await.unwrap();
        assert!(
            matches!(missing, Err(SessionError::NoSection(_))),
            "{missing:?}"
        );
        assert!(manager.remove_section(&section).await.unwrap().is_none());
        // That the session is being deleted is said before that.
        manager.mark_deleting("s-gated", false).await.unwrap();
        let deleting = into(Arc::clone(&manager), section).await.unwrap();
        let reason = ErrorReason::SessionDeleting;
        assert!(
            matches!(&deleting, Err(SessionError::Refused { reason: r, .. }) if *r == reason),
            "{deleting:?}"
        );
    }

    #[tokio::test]
    async fn a_send_to_and_a_delete_of_a_session_being_forked_are_refused() {
        let adapter = Arc::new(GatedReads::default());
        let dir = tempfile::tempdir().unwrap();
        let manager = gated_manager(dir.path(), &adapter);
        let handle = manager.handle("s-gated").unwrap();
        // Running, so that admission gives the send its slot.
        let (_sink, _finished, _run) = make_live(&manager);
        let send = || manager.send("s-gated", "hi".into(), Vec::new(), || {}, None);
        let slot = || {
            manager
                .admission
                .snapshot()
                .session("s-gated")
                .unwrap()
                .send
        };

        // A fork of it is reading its record.
        let fork = Command::Fork {
            session: "s-gated".into(),
        };
        let forking = manager.admission.command(fork).await.unwrap();
        let sent = send().await;
        assert!(
            matches!(&sent, Err(SessionError::InvalidState(m)) if m.contains("being forked")),
            "{sent:?}"
        );
        // It took no slot: the fork finds no message being sent.
        assert_eq!(slot(), None);
        assert_eq!(handle.send_phase(), None);
        // The fork has started, or given up: a message may go.
        drop(forking);
        let state = manager.admission.snapshot();
        assert!(!state.session("s-gated").unwrap().forking);
        let fork = Command::Fork {
            session: "s-gated".into(),
        };
        let forking = manager.admission.command(fork).await.unwrap();

        // Its own delete has its workspace too: that is said first, as
        // while the claim is held a send answers `busy`.
        let delete = Command::DeleteSession {
            session: "s-gated".into(),
        };
        // A delete of it is refused for the fork, with nothing held.
        let refused = manager.hold_for_delete("s-gated").await.map(drop);
        assert!(
            matches!(&refused, Err(SessionError::InvalidState(m)) if m.contains("being forked")),
            "{refused:?}"
        );
        assert!(!manager.admission.workspace_held("w"));
        drop(forking);
        let deleting = manager.admission.command(delete).await.unwrap();
        let sent = send().await;
        assert!(matches!(&sent, Err(SessionError::Busy(_))), "{sent:?}");
        assert_eq!(slot(), None);
        drop(deleting);
    }

    #[tokio::test]
    async fn a_manager_that_goes_takes_its_sessions_with_it() {
        let adapter = Arc::new(GatedReads::default());
        let dir = tempfile::tempdir().unwrap();
        let manager = gated_manager(dir.path(), &adapter);
        let handle = Arc::downgrade(&manager.handle("s-gated").unwrap());
        let admission = Arc::downgrade(&manager.admission);
        drop(manager);
        // Admission held the handle, and the handle admission.
        assert!(handle.upgrade().is_none());
        assert!(admission.upgrade().is_none());
    }

    #[tokio::test]
    async fn a_send_to_a_stopped_session_with_no_way_to_start_it_is_not_running() {
        let adapter = Arc::new(GatedReads::default());
        let dir = tempfile::tempdir().unwrap();
        let manager = gated_manager(dir.path(), &adapter);
        // No resumption: the sender cannot start the session's backend.
        let sent = manager
            .send("s-gated", "hi".into(), Vec::new(), || {}, None)
            .await;
        let reason = ErrorReason::SessionNotRunning;
        assert!(
            matches!(&sent, Err(SessionError::Refused { reason: r, .. }) if *r == reason),
            "{sent:?}"
        );
        // Nothing was begun: the slot is free.
        let state = manager.admission.snapshot();
        assert_eq!(state.session("s-gated").unwrap().send, None);
    }

    // verifies: PROTO-CORE-API-R71
    #[tokio::test]
    async fn a_row_with_no_permission_mode_reads_as_its_backend_s_default() {
        let adapter = Arc::new(GatedReads::default());
        let dir = tempfile::tempdir().unwrap();
        let manager = gated_manager(dir.path(), &adapter);
        let row = manager.row("s-gated").unwrap();
        assert_eq!(row.permission_mode, None);
        // A session loaded from before Core recorded the mode, or found in
        // the backend's records: its handle knows the default.
        let admission = Arc::clone(&manager.admission);
        let default = Some("default".to_string());
        let handle = Handle::new(
            &row,
            now_rfc3339(),
            admission,
            default,
            adapter.as_ref(),
            Limits::default(),
        );
        assert_eq!(
            handle.row().unwrap().permission_mode.as_deref(),
            Some("default")
        );
        let listed = handle.describe().unwrap().permission_mode;
        assert_eq!(listed, "default");
        // What admission keeps is the stored row, and a stored value wins.
        assert_eq!(
            manager.admission.row("s-gated").unwrap().permission_mode,
            None
        );
        let change = RowChange::Requested {
            setting: crate::admission::Setting::PermissionMode,
            value: "plan".into(),
            at: now_rfc3339(),
        };
        assert!(manager.admission.wrote("s-gated", change));
        assert_eq!(
            handle.row().unwrap().permission_mode.as_deref(),
            Some("plan")
        );
    }

    #[tokio::test]
    async fn nothing_is_launched_once_core_is_shutting_down() {
        let adapter = Arc::new(GatedReads::default());
        let dir = tempfile::tempdir().unwrap();
        let manager = gated_manager(dir.path(), &adapter);
        manager.stop_all().await;
        // Admission was told, so the launch of a start that was under way
        // is refused, and the session is not live.
        assert!(matches!(
            manager.admission.launch("s-gated", Arc::new(())),
            Err(Refusal::Closing)
        ));
        assert!(manager.handle("s-gated").unwrap().live().is_none());
    }

    // verifies: PROTO-CORE-API-R41
    // Paused time: the wind-down below takes as long as the test says.
    #[tokio::test(start_paused = true)]
    async fn a_session_whose_end_was_announced_is_removed_once_it_winds_down() {
        let adapter = Arc::new(GatedReads::default());
        // The two ways a session ends: its process exits, or its start fails.
        let endings: [fn(&CoreSink); 2] = [
            |sink| {
                sink.start_finished(Ok(()));
                sink.process_exited(Ok(ProcessExit { code: Some(0) }));
            },
            |sink| {
                sink.start_finished(Err(StartFailure {
                    message: "no".into(),
                    stopped_by_user: false,
                }))
            },
        ];
        for end in endings {
            let dir = tempfile::tempdir().unwrap();
            let manager = gated_manager(dir.path(), &adapter);
            let (sink, finished, run) = make_live(&manager);
            // Running and not ended: refused.
            assert!(matches!(
                manager.remove("s-gated").await,
                Err(SessionError::InvalidState(_))
            ));
            // Its end is queued, so a client may have seen `session.ended`,
            // while Core still holds it live for a while.
            end(&sink);
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(100)).await;
                drop(run);
                finished.send_replace(true);
            });
            manager.remove("s-gated").await.unwrap();
        }
    }

    // verifies: PROTO-CORE-API-R41
    // Paused time: the wait runs out as soon as nothing else can happen.
    #[tokio::test(start_paused = true)]
    async fn an_ended_session_that_never_winds_down_is_refused_without_holding_it() {
        let dir = tempfile::tempdir().unwrap();
        let adapter = Arc::new(GatedReads::default());
        let manager = Arc::new(gated_manager(dir.path(), &adapter));
        // Stored too, in a workspace of its own, so a removal shows there.
        let store = &manager.store;
        store.ensure_local_host("pc".into()).await.unwrap();
        let project = ersa_protocol::core_api::Project {
            id: "p".into(),
            host_id: persistence::LOCAL_HOST_ID.into(),
            path: "C:/work".into(),
            name: "work".into(),
            vcs: ersa_protocol::core_api::Vcs::Git,
            trusted: false,
        };
        let workspace = store
            .insert_project(project, persistence::new_id("w"), "c:/work".into())
            .await
            .unwrap();
        let mut row = manager.row("s-gated").unwrap();
        row.workspace_id = workspace.id;
        store.insert_session(row).await.unwrap();
        let (sink, _finished, _run) = make_live(&manager);
        sink.start_finished(Ok(()));
        sink.process_exited(Ok(ProcessExit { code: Some(0) }));
        let removing = tokio::spawn({
            let manager = Arc::clone(&manager);
            async move { manager.remove("s-gated").await }
        });
        tokio::time::sleep(Duration::from_millis(1)).await;
        // While it waits, the session's other operations are not held up.
        let other = tokio::time::timeout(Duration::from_millis(1), manager.exclusive("s-gated"));
        assert!(matches!(other.await, Ok(Ok(_))), "held up behind the wait");
        // The removal is under way in admission all the same, so a delete
        // of the session asked for now waits for it.
        let waiting = manager.admission.snapshot();
        assert!(waiting.session("s-gated").is_some_and(|s| s.removing));
        // Core's own wind-down is what stalled, and the error says so.
        match removing.await.unwrap() {
            Err(SessionError::Internal(message)) => {
                assert!(message.contains("has ended"), "{message}");
            }
            other => panic!("expected an internal error, got {other:?}"),
        }
        // Giving up removed nothing: the session, its row and what the
        // adapter keeps of its record are all still there.
        assert!(manager.handle("s-gated").is_ok());
        assert!(
            manager
                .store
                .session("s-gated".into())
                .await
                .unwrap()
                .is_some()
        );
        assert_eq!(adapter.forgets.load(Ordering::SeqCst), 0);
    }

    // verifies: PROTO-CORE-API-R130
    // Paused time: the wait runs out as soon as nothing else can happen.
    #[tokio::test(start_paused = true)]
    async fn a_rename_of_an_ended_session_that_never_winds_down_is_internal_and_renames_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let adapter = Arc::new(GatedReads::default());
        let manager = gated_manager(dir.path(), &adapter);
        // Its end is queued, so a client may have seen `session.ended`, and
        // Core never lets go of the run.
        let (sink, _finished, _run) = make_live(&manager);
        sink.start_finished(Ok(()));
        sink.process_exited(Ok(ProcessExit { code: Some(0) }));
        // A rename that reached the record would not be held up there.
        adapter.rename.notify_one();
        let transport: Arc<dyn Transport> = Arc::new(ersa_adapter::LocalTransport);
        let renamed = manager
            .set_title("s-gated", "Renamed", |_| Some(transport))
            .await;
        match renamed {
            Err(SessionError::Internal(message)) => {
                assert!(message.contains("has ended"), "{message}");
            }
            other => panic!("expected an internal error, got {other:?}"),
        }
        // Nothing renamed: not the record, and not the title Core shows.
        assert_eq!(adapter.renames.load(Ordering::SeqCst), 0);
        assert_eq!(manager.get("s-gated").unwrap().title, None);
    }

    #[tokio::test]
    async fn a_read_that_ends_after_its_session_is_removed_lets_go_of_what_it_kept() {
        let removed = AtomicBool::new(false);
        let forgot = AtomicBool::new(false);
        let forget = || forgot.store(true, Ordering::SeqCst);
        let gone = || removed.load(Ordering::SeqCst);
        assert_eq!(read_unless_removed(async { 1 }, gone, forget).await, 1);
        assert!(!forgot.load(Ordering::SeqCst));
        // The session is removed while the read runs: what it kept goes.
        let read = async {
            removed.store(true, Ordering::SeqCst);
            2
        };
        assert_eq!(read_unless_removed(read, gone, forget).await, 2);
        assert!(forgot.load(Ordering::SeqCst));
    }

    #[test]
    fn a_read_from_before_its_record_existed_does_not_hold_once_it_does() {
        let empty: RecordReadResult = Ok((None, Arc::default()));
        assert!(still_holds(&empty, None));
        assert!(!still_holds(&empty, Some("10:1")));
        let read: RecordReadResult = Ok((Some("10:1".into()), Arc::default()));
        assert!(still_holds(&read, Some("10:1")));
        assert!(!still_holds(&read, Some("20:2")));
        assert!(!still_holds(&read, None));
        // A read that failed is reported as it is.
        assert!(still_holds(&Err("denied".into()), Some("10:1")));
    }

    #[test]
    fn a_view_holds_its_latest_events_and_a_subscribe_from_before_them_starts_there() {
        let mut hub = Hub::default();
        for seq in 0..10 {
            let line = format!("event {seq:02}"); // 8 bytes each
            hub.hold_within(Arc::new(Published { seq, line }), 32);
        }
        assert_eq!(hub.first_seq, 6);
        assert_eq!(hub.last_seq(), Some(9));
        let (_, subscribed, backlog) = register(&mut hub, subscriber(), 2);
        assert_eq!(subscribed.first_seq, Some(6));
        assert_eq!(subscribed.last_seq, Some(9));
        let seqs: Vec<u64> = backlog.iter().map(|e| e.seq).collect();
        assert_eq!(seqs, [6, 7, 8, 9]);
        // From within what is held, as asked.
        let (_, _, backlog) = register(&mut hub, subscriber(), 8);
        assert_eq!(backlog.iter().map(|e| e.seq).collect::<Vec<_>>(), [8, 9]);
    }

    #[test]
    fn only_rfc3339_times_are_taken_from_a_record() {
        for good in ["2026-11-01T20:56:51.893Z", "2026-11-01T20:56:51Z"] {
            assert!(is_rfc3339(good), "{good}");
        }
        for bad in [
            "",
            "yesterday",
            "2026-11-01",
            "2026-11-01T20:56:51",
            "2026-11-01T20:56:51.Z",
            // Right, but would not sort among the times Core issues.
            "2026-11-01T20:56:51+02:00",
        ] {
            assert!(!is_rfc3339(bad), "{bad}");
        }
    }

    /// A dormant session's facts outlive the log's rotation, and one a
    /// crashed Core left running is ended at the first restart, adapter or
    /// not, so its end is dated then.
    // verifies: PROTO-CORE-API-R67
    #[tokio::test]
    async fn a_dormant_sessions_facts_are_kept_through_rotation() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("ersa.db")).unwrap();
        store.ensure_local_host("pc".into()).await.unwrap();
        let project = ersa_protocol::core_api::Project {
            id: "p".into(),
            host_id: persistence::LOCAL_HOST_ID.into(),
            path: "C:/work".into(),
            name: "work".into(),
            vcs: ersa_protocol::core_api::Vcs::None,
            trusted: false,
        };
        let workspace = store
            .insert_project(project, persistence::new_id("w"), "c:/work".into())
            .await
            .unwrap();
        store
            .insert_session(SessionRow {
                id: "s-dormant".into(),
                workspace_id: workspace.id,
                host_id: persistence::LOCAL_HOST_ID.into(),
                backend: "gone".into(),
                backend_session_id: None,
                mode: None,
                cwd: "C:/work".into(),
                model: None,
                effort: None,
                permission_mode: None,
                archived: false,
                deleting: None,
                pinned: false,
                section_id: None,
                forked_from: None,
                forked_through: None,
                model_at: None,
                effort_at: None,
                permission_mode_at: None,
                unseen: false,
                started_by: None,
            })
            .await
            .unwrap();
        // A previous Core started its backend, then died.
        let (log, _) = AppLog::open(dir.path()).unwrap();
        let started = LifecycleFact::ProcessStarted {
            backend: "gone".into(),
            backend_version: "1.0".into(),
        };
        log.write("s-dormant", "2026-01-01T00:00:00.000Z", &started);
        log.flushed().await;
        drop(log);

        // This Core has no adapter for it.
        let (log, facts) = AppLog::open(dir.path()).unwrap();
        let log = Arc::new(log);
        let manager = SessionManager::new(store, Vec::new(), Arc::clone(&log), Arc::default());
        manager.recover(&facts, |_| None).await.unwrap();
        assert!(manager.list().is_empty());
        // Enough facts about another session to rotate the log twice over.
        let filler = LifecycleFact::StartFailed {
            message: "x".repeat(1024),
            code: None,
            stopped_by_user: false,
        };
        for _ in 0..(crate::app_log::ROTATE_BYTES as usize / 1024) * 2 + 10 {
            log.write("s-other", "2026-01-02T00:00:00.000Z", &filler);
        }
        log.flushed().await;
        drop(manager);
        drop(log);

        let (_, facts) = AppLog::open(dir.path()).unwrap();
        let kept = &facts["s-dormant"];
        assert_eq!(kept.first.ts, "2026-01-01T00:00:00.000Z");
        assert_eq!(
            kept.last.as_ref().unwrap().fact,
            LifecycleFact::CoreRestarted
        );
    }
}
