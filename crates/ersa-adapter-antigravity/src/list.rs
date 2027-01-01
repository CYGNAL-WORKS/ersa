//! The CLI's session list, which is all Ersa reads of a session it has not
//! opened: its folder, title and last activity (PROTO-ANTIGRAVITY-ACP,
//! Session record, The list).
//!
//! Core asks for many folders and sessions side by side, and the server only
//! gives the whole list, so asks that come while a listing is on its way
//! share it. Nothing is kept once it has answered: the list is the backend's.

use std::io;
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::time::Duration;

use ersa_adapter::{AdapterError, AdapterSink, ListedRecord, RecordSummary, Transport, path_key};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::sync::watch;
use tokio::time::Instant;

use crate::connection::{Connection, RequestError};
use crate::driver::{AntigravityAdapter, initialize};
use crate::platform::host_path;
use crate::probe::{NoSession, STOP_GRACE, empty_folder};

/// How long a listing may take before its process is ended and it fails
/// (PROTO-ANTIGRAVITY-ACP, Requirements, The session record).
const LIST_LIMIT: Duration = Duration::from_secs(30);

/// The `updatedAt` of a session that has had no turn. The server lists one
/// only once it has been renamed (fixture 1.6.7/01).
const NEVER: &str = "0001-01-01T00:00:00Z";

/// What a listing found, shared by everyone who waited for it.
type Answer = Result<Arc<Vec<Entry>>, Arc<AdapterError>>;

/// Where a listing puts its answer: `None` until it has one.
type Listing = watch::Sender<Option<Answer>>;

/// The listing on its way, if there is one. Only the listing's own task
/// keeps it alive, so it is gone from here, answer and all, as soon as the
/// task lets go of it.
#[derive(Debug, Clone, Default)]
pub(crate) struct OnItsWay(Arc<Mutex<Weak<Listing>>>);

/// One session, as the server lists it.
#[derive(Debug, Clone)]
pub(crate) struct Entry {
    pub(crate) id: String,
    /// In the host's own form; `None` when the entry names no folder.
    cwd: Option<String>,
    title: Option<String>,
    updated_at: Option<String>,
}

impl Entry {
    /// Whether the session has had a turn. One that has not has no record to
    /// read or go on from, renamed or not (PROTO-ANTIGRAVITY-ACP-R55).
    pub(crate) fn has_record(&self) -> bool {
        self.updated_at.as_deref() != Some(NEVER)
    }

    /// `None` for an entry without an id, which nothing could ask for.
    fn read(entry: &Value) -> Option<Entry> {
        let text = |field: &str| entry[field].as_str().map(String::from);
        Some(Entry {
            id: text("sessionId")?,
            cwd: text("cwd").map(|cwd| host_path(&cwd)),
            title: text("title"),
            updated_at: text("updatedAt"),
        })
    }
}

/// The sessions of the folder `cwd`. The server's own filter by folder does
/// not filter, so they are picked here (PROTO-ANTIGRAVITY-ACP-R26).
pub(crate) async fn in_folder(
    adapter: &AntigravityAdapter,
    transport: Arc<dyn Transport>,
    cwd: &str,
) -> Result<Vec<ListedRecord>, AdapterError> {
    let entries = entries(adapter, transport).await?;
    let folder = path_key(cwd);
    let recorded = entries.iter().filter(|entry| entry.has_record());
    let of_folder = recorded.filter_map(|entry| {
        let cwd = entry.cwd.clone().filter(|cwd| path_key(cwd) == folder)?;
        Some(ListedRecord {
            backend_session_id: entry.id.clone(),
            cwd,
            // The server carries no session on in another.
            earlier_records: Vec::new(),
        })
    });
    Ok(of_folder.collect())
}

/// What the list says of session `id`; `None` when it does not hold it
/// (PROTO-ANTIGRAVITY-ACP-R28, R30). It gives no creation time and no
/// settings.
pub(crate) async fn summary(
    adapter: &AntigravityAdapter,
    transport: Arc<dyn Transport>,
    id: &str,
) -> Result<Option<RecordSummary>, AdapterError> {
    let entry = entry(adapter, transport, id).await?;
    Ok(entry.map(|entry| RecordSummary {
        title: entry.title,
        last_activity_at: entry.updated_at,
        ..RecordSummary::default()
    }))
}

/// The version of session `id`'s record: the time of its last turn, or an
/// empty one when its entry gives none. `None` only when the list does not
/// hold it, since a new session then takes its place
/// (PROTO-ANTIGRAVITY-ACP-R28, R42).
pub(crate) async fn version(
    adapter: &AntigravityAdapter,
    transport: Arc<dyn Transport>,
    id: &str,
) -> Result<Option<String>, AdapterError> {
    let entry = entry(adapter, transport, id).await?;
    Ok(entry.map(|entry| entry.updated_at.unwrap_or_default()))
}

/// Whether the server lists session `id`, and the empty folder it ran in. It
/// has exited by then, so it holds no conversation open.
///
/// A list of its own: one already on its way (PROTO-ANTIGRAVITY-ACP-R27) may
/// have been read before the session's first message, or before its deletion.
pub(crate) async fn holds(
    adapter: &AntigravityAdapter,
    transport: &dyn Transport,
    id: &str,
    deadline: Instant,
) -> Result<(TempDir, bool), AdapterError> {
    let (folder, connection) = open(adapter, transport, Arc::new(NoSession)).await?;
    let entries = ask(&connection, deadline).await;
    connection.close(STOP_GRACE).await;
    let listed = entries?.iter().any(|entry| entry.id == id);
    Ok((folder, listed))
}

async fn entry(
    adapter: &AntigravityAdapter,
    transport: Arc<dyn Transport>,
    id: &str,
) -> Result<Option<Entry>, AdapterError> {
    let entries = entries(adapter, transport).await?;
    let mut recorded = entries.iter().filter(|entry| entry.has_record());
    Ok(recorded.find(|entry| entry.id == id).cloned())
}

/// Every session the server lists: the answer of the listing on its way, or
/// of one started now (PROTO-ANTIGRAVITY-ACP-R27).
///
/// Core has one transport for each host and reaches only the local one, so a
/// listing is every asker's, whichever transport it came with.
async fn entries(
    adapter: &AntigravityAdapter,
    transport: Arc<dyn Transport>,
) -> Result<Arc<Vec<Entry>>, AdapterError> {
    let mut answer = {
        // Looked for and started under one lock, so two asks never both
        // start one. The `Weak` behind it is always whole.
        let OnItsWay(slot) = &adapter.listing;
        let mut slot = slot.lock().unwrap_or_else(PoisonError::into_inner);
        match slot.upgrade() {
            Some(listing) => listing.subscribe(),
            None => {
                let listing = Arc::new(watch::channel(None).0);
                *slot = Arc::downgrade(&listing);
                let answer = listing.subscribe();
                // On a task of its own, so an asker that goes away takes it
                // from nobody else.
                tokio::spawn(run(adapter.clone(), transport, listing));
                answer
            }
        }
    };
    // Fails only when the task died without an answer.
    let answer = answer
        .wait_for(Option::is_some)
        .await
        .map_err(|_| AdapterError::Protocol("listing Antigravity's sessions failed".into()))?;
    match answer.as_ref().expect("waited for") {
        Ok(entries) => Ok(Arc::clone(entries)),
        // The error is everyone's, so each gets its own of the same kind.
        Err(error) => Err(match error.as_ref() {
            AdapterError::Io(e) => AdapterError::Io(io::Error::new(e.kind(), e.to_string())),
            AdapterError::Protocol(detail) => AdapterError::Protocol(detail.clone()),
            other => AdapterError::Protocol(other.to_string()),
        }),
    }
}

/// Runs one listing and gives `listing` its answer.
async fn run(adapter: AntigravityAdapter, transport: Arc<dyn Transport>, listing: Arc<Listing>) {
    let deadline = Instant::now() + LIST_LIMIT;
    let answer = move |found: Result<Vec<Entry>, AdapterError>| {
        listing.send_replace(Some(found.map(Arc::new).map_err(Arc::new)));
        // Before the process is closed: whoever asks from here on gets a
        // listing of their own (PROTO-ANTIGRAVITY-ACP-R27).
        drop(listing);
    };
    let (folder, connection) = match open(&adapter, transport.as_ref(), Arc::new(NoSession)).await {
        Ok(server) => server,
        Err(error) => return answer(Err(error)),
    };
    answer(ask(&connection, deadline).await.map_err(Into::into));
    connection.close(STOP_GRACE).await;
    // Only now: Windows keeps a folder that a process runs in.
    drop(folder);
}

/// Starts a server in an empty folder of its own, for the reason
/// [`empty_folder`] gives. Its lines go to `sink`.
pub(crate) async fn open(
    adapter: &AntigravityAdapter,
    transport: &dyn Transport,
    sink: Arc<dyn AdapterSink>,
) -> Result<(TempDir, Connection), AdapterError> {
    let folder = empty_folder()?;
    let cwd = folder.path().to_string_lossy();
    let process = adapter.spawn(transport, &["acp"], &cwd).await?;
    let connection = Connection::open(process, sink, &[], |_, _| None)?;
    Ok((folder, connection))
}

/// The handshake, then the whole list: 1.5.31 returns it whatever folder it
/// is given. A list in pages is read to its last one, since a session missing
/// from it is taken to have no record (PROTO-ANTIGRAVITY-ACP-R26, R42).
pub(crate) async fn ask(
    connection: &Connection,
    deadline: Instant,
) -> Result<Vec<Entry>, RequestError> {
    let left = || deadline.saturating_duration_since(Instant::now());
    initialize(connection, left()).await?;
    let method = "session/list";
    let mut entries = Vec::new();
    let mut page = json!({});
    loop {
        let answer = connection.request(method, page, left()).await?;
        let sessions = answer["sessions"]
            .as_array()
            .ok_or(RequestError::Unreadable {
                method,
                missing: "a list of sessions",
            })?;
        entries.extend(sessions.iter().filter_map(Entry::read));
        match answer["nextCursor"].as_str() {
            Some(cursor) => page = json!({ "cursor": cursor }),
            None => return Ok(entries),
        }
    }
}
