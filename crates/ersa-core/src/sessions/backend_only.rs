//! Backend-only sessions (FLOW-RESUME-SESSION, step 5; ADR 0041): the
//! conversations a backend holds for the folders of the user's projects that
//! Core has no session for, answered for `session.list_outside` and never
//! stored. A backend-only session has no Ersa id: its backend and the backend's
//! id for it name it.
//!
//! Each folder is listed through its backend's adapter at once with the
//! others, within [`FOLDER_LISTING`], and one that cannot be listed is said
//! to be missing rather than taken for empty (PROTO-CORE-API-R199).

use std::collections::{HashMap, HashSet};
use std::io::ErrorKind;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ersa_adapter::{Adapter, AdapterError, RecordSummary, Transport};
use ersa_protocol::core_api::{OutsideSession, OutsideSessions, Workspace, WorkspaceState};

use super::{SUMMARY_READ, SessionError, SessionManager, UNKNOWN_TIME, is_rfc3339, lock};
use crate::platform;

/// How long asking a backend for the records of one folder may take
/// (PROTO-CORE-API-R199). A folder on a file system that stopped answering
/// is left out of this answer.
pub(super) const FOLDER_LISTING: Duration = Duration::from_secs(5);

/// The folders whose listing is still under way, by backend and path. A
/// listing past its time keeps its thread until the file system answers, so
/// a folder still being listed is not listed again: a file system that
/// stopped answering holds one thread per folder, however often Core lists.
/// `session.list_outside` and `session.bring_in` share one set; the record
/// summaries `session.list_outside` reads are kept the same way, by backend
/// and the backend's id.
pub(super) type InFlight = Arc<Mutex<HashSet<(String, String)>>>;

/// A folder's listing: each record the backend lists there, by the
/// backend's id, with the ids of its earlier records, those whose
/// conversation the backend carried on in it (ADR 0042).
pub(super) type Listed = HashMap<String, Vec<String>>;

/// A key held in an [`InFlight`] set until dropped, so a read that ends,
/// fails or panics always lets its key go.
struct Mark {
    set: InFlight,
    key: (String, String),
}

impl Mark {
    /// Holds `key` in `set`; `None` when it is held already.
    fn take(set: &InFlight, key: (String, String)) -> Option<Mark> {
        lock(set).insert(key.clone()).then(|| Mark {
            set: Arc::clone(set),
            key,
        })
    }
}

impl Drop for Mark {
    fn drop(&mut self) {
        lock(&self.set).remove(&self.key);
    }
}

/// One folder to list: a workspace's, for one backend.
pub(super) struct Folder {
    pub(super) adapter: Arc<dyn Adapter>,
    pub(super) transport: Arc<dyn Transport>,
    pub(super) workspace: Workspace,
    pub(super) host_id: String,
}

impl SessionManager {
    /// The folder of every `ready` workspace of every project, once for each
    /// registered backend; and whether the host of some project could not be
    /// reached, so its folders are not among them.
    async fn ready_folders(
        &self,
        transport_for: impl Fn(&str) -> Option<Arc<dyn Transport>>,
    ) -> Result<(Vec<Folder>, bool), SessionError> {
        let mut unreachable = false;
        let mut folders = Vec::new();
        for project in self.store.projects().await? {
            let Some(transport) = transport_for(&project.host_id) else {
                tracing::warn!(project = %project.id, host = %project.host_id, "could not reach the project's host to list the backends' sessions");
                unreachable = true;
                continue;
            };
            for workspace in self.store.workspaces(project.id.clone()).await? {
                if workspace.state != WorkspaceState::Ready {
                    continue;
                }
                for adapter in &self.adapters {
                    folders.push(Folder {
                        adapter: Arc::clone(adapter),
                        transport: Arc::clone(&transport),
                        workspace: workspace.clone(),
                        host_id: project.host_id.clone(),
                    });
                }
            }
        }
        Ok((folders, unreachable))
    }

    /// The backend-only sessions, for `session.list_outside`: every record a
    /// registered backend's adapter lists for the folder of each `ready`
    /// workspace of each project (the root workspace's being the project's
    /// own folder), counting only records that name that folder as their
    /// own, each in that workspace, and leaving out every record Core holds a
    /// session for, a dormant one and one marked deleting included, and
    /// every record among whose earlier records is such a record, so a
    /// conversation Core has a session in is not offered again
    /// (FLOW-RESUME-SESSION-R40). Every backend is asked whatever its status
    /// on the host: its records are there whether or not it can run now.
    ///
    /// Every folder is listed at once, each within [`FOLDER_LISTING`]; a
    /// folder that did not answer in time, whose listing failed, or whose
    /// earlier listing is still under way, for this method or for
    /// `session.bring_in`, is left out, and the answer is then `incomplete`,
    /// unless the listing failed only because the backend's command is not
    /// on the host (PROTO-CORE-API-R199). Nothing is stored or changed: no row, no
    /// admission command, no tile.
    pub async fn list_outside(
        &self,
        transport_for: impl Fn(&str) -> Option<Arc<dyn Transport>>,
    ) -> Result<OutsideSessions, SessionError> {
        // Only a `ready` workspace's backend-only sessions are offered: one put
        // away has no folder, and one being made or removed, or in error,
        // takes no session. A host that can't be reached is a folder that
        // could not be listed.
        let (folders, mut incomplete) = self.ready_folders(transport_for).await?;
        let listed = list_folders(&folders, &self.backend_only_in_flight).await;

        // Every session Core has stored, dormant and deleting ones included,
        // read once the folders are: one stored while they were read is
        // left out too.
        let known: HashSet<(String, String)> = self
            .store
            .sessions()
            .await?
            .into_iter()
            .filter_map(|row| Some((row.backend, row.backend_session_id?)))
            .collect();

        // Each backend-only session's title and times are read from its record, as
        // `session.list` reads them once the session is brought in; all at
        // once, each within its bound. Until then a row is untitled, with no
        // known creation time, which is what `session.list` would report for
        // it if its record could not be read.
        let mut rows = Vec::new();
        let mut summaries = tokio::task::JoinSet::new();
        for (folder, listed) in folders.iter().zip(listed) {
            // A folder that could not be listed says nothing of its sessions.
            let listed = match listed {
                Ok(listed) => listed,
                Err(Unlisted::NoBackend) => continue,
                Err(Unlisted::Failed) => {
                    incomplete = true;
                    continue;
                }
            };
            let backend = folder.adapter.backend().to_string();
            for (backend_id, earlier) in listed {
                // Its own record, or one of its conversation's earlier
                // records, is a session's: the conversation is Ersa's.
                let held = |id: &String| known.contains(&(backend.clone(), id.clone()));
                if held(&backend_id) || earlier.iter().any(held) {
                    continue;
                }
                let read = summarize(
                    Arc::clone(&self.backend_only_summaries),
                    Arc::clone(&folder.adapter),
                    Arc::clone(&folder.transport),
                    folder.workspace.path.clone(),
                    backend_id.clone(),
                );
                let index = rows.len();
                summaries.spawn(async move { (index, read.await) });
                rows.push(Some(OutsideSession {
                    backend: backend.clone(),
                    backend_session_id: backend_id,
                    workspace_id: folder.workspace.id.clone(),
                    host_id: folder.host_id.clone(),
                    title: None,
                    created_at: UNKNOWN_TIME.to_string(),
                    last_activity_at: None,
                }));
            }
        }

        // `summarize` answers for a read that panics too, so every task
        // answers; a row whose task did not stays untitled.
        while let Some(done) = summaries.join_next().await {
            let Ok((index, summary)) = done else {
                continue;
            };
            let Some(session) = rows[index].as_mut() else {
                continue;
            };
            match summary {
                Ok(Some(summary)) => {
                    // As `session.list` takes a record's summary for a session
                    // that is not running: a time not in Core's own form is
                    // not used.
                    session.title = summary.title;
                    if let Some(at) = summary.created_at.filter(|at| is_rfc3339(at)) {
                        session.created_at = at;
                    }
                    session.last_activity_at = summary.last_activity_at.filter(|at| is_rfc3339(at));
                }
                // The record went between the listing and the read: it is no
                // longer offered.
                Ok(None) => rows[index] = None,
                // Listed, but what it is called and when it ran can't be read:
                // offered untitled, since its folder was listed.
                Err(e) => {
                    tracing::warn!(backend = %session.backend, backend_session_id = %session.backend_session_id, error = %e, "could not read a backend-only session's record");
                }
            }
        }
        Ok(OutsideSessions {
            sessions: rows.into_iter().flatten().collect(),
            incomplete: incomplete.then_some(true),
        })
    }
}

/// Why a folder could not be listed for a backend.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Unlisted {
    /// The backend's command is not on the host.
    NoBackend,
    /// The listing failed, took too long or is still under way.
    Failed,
}

/// Lists every one of `folders` at once ([`list_folder`]), each answer in
/// its folder's place.
pub(super) async fn list_folders(
    folders: &[Folder],
    in_flight: &InFlight,
) -> Vec<Result<Listed, Unlisted>> {
    let mut listings = tokio::task::JoinSet::new();
    for (index, folder) in folders.iter().enumerate() {
        let listing = list_folder(
            Arc::clone(in_flight),
            Arc::clone(&folder.adapter),
            Arc::clone(&folder.transport),
            folder.workspace.clone(),
        );
        listings.spawn(async move { (index, listing.await) });
    }
    // A listing whose task was lost answers nothing, and so failed.
    let mut listed = vec![Err(Unlisted::Failed); folders.len()];
    while let Some(done) = listings.join_next().await {
        if let Ok((index, records)) = done {
            listed[index] = records;
        }
    }
    listed
}

/// The sessions `adapter`'s backend holds records of for `workspace`'s
/// folder, counting only records that name that folder as their own: a
/// backend may file two folders' records together, each with its earlier
/// records as the adapter reports them. An error when the folder
/// could not be listed within [`FOLDER_LISTING`], or is still being listed
/// from an earlier call, which is not begun again, so nothing is concluded
/// from it.
async fn list_folder(
    in_flight: InFlight,
    adapter: Arc<dyn Adapter>,
    transport: Arc<dyn Transport>,
    workspace: Workspace,
) -> Result<Listed, Unlisted> {
    let key = (adapter.backend().to_string(), workspace.path.clone());
    let Some(mark) = Mark::take(&in_flight, key) else {
        tracing::warn!(workspace = %workspace.id, backend = adapter.backend(), "the backend's sessions for the folder are still being listed from an earlier request");
        return Err(Unlisted::Failed);
    };
    // Its own task, which lets the folder go only when the listing ends,
    // past the bound too.
    let path = workspace.path.clone();
    let listing = {
        let adapter = Arc::clone(&adapter);
        tokio::spawn(async move {
            let _mark = mark;
            adapter.list_records(transport, &path).await
        })
    };
    let records = match tokio::time::timeout(FOLDER_LISTING, listing).await {
        Ok(Ok(Ok(records))) => records,
        // Nothing failed that anyone could mend: most people have only some
        // of the backends (PROTO-CORE-API-R199).
        Ok(Ok(Err(AdapterError::Io(e)))) if e.kind() == ErrorKind::NotFound => {
            tracing::debug!(workspace = %workspace.id, backend = adapter.backend(), "the backend is not on the host, so its sessions were not listed");
            return Err(Unlisted::NoBackend);
        }
        Ok(Ok(Err(e))) => {
            tracing::warn!(workspace = %workspace.id, backend = adapter.backend(), error = %e, "could not list the backend's sessions for the folder");
            return Err(Unlisted::Failed);
        }
        Ok(Err(e)) => {
            tracing::warn!(workspace = %workspace.id, backend = adapter.backend(), error = %e, "listing the backend's sessions for the folder failed");
            return Err(Unlisted::Failed);
        }
        Err(_) => {
            tracing::warn!(workspace = %workspace.id, backend = adapter.backend(), "listing the backend's sessions for the folder took too long");
            return Err(Unlisted::Failed);
        }
    };
    let folder = platform::path_key(&workspace.path);
    Ok(records
        .into_iter()
        .filter(|record| platform::path_key(&record.cwd) == folder)
        .map(|record| (record.backend_session_id, record.earlier_records))
        .collect())
}

/// The summary of record `backend_id` in folder `cwd`, read within
/// [`SUMMARY_READ`] on a task of its own, so a read that panics is an error
/// like any other. `Ok(None)` when the backend has no such record. A record
/// whose summary is still being read from an earlier call is not read again:
/// a file system that stopped answering holds one thread per record, however
/// often Core lists.
pub(super) async fn summarize(
    in_flight: InFlight,
    adapter: Arc<dyn Adapter>,
    transport: Arc<dyn Transport>,
    cwd: String,
    backend_id: String,
) -> Result<Option<RecordSummary>, String> {
    let key = (adapter.backend().to_string(), backend_id.clone());
    let Some(mark) = Mark::take(&in_flight, key) else {
        return Err("it is still being read from an earlier request".to_string());
    };
    let read = tokio::spawn(async move {
        let _mark = mark;
        adapter.summarize_record(transport, &cwd, &backend_id).await
    });
    match tokio::time::timeout(SUMMARY_READ, read).await {
        Ok(Ok(Ok(summary))) => Ok(summary),
        Ok(Ok(Err(e))) => Err(e.to_string()),
        Ok(Err(e)) => Err(e.to_string()),
        Err(_) => Err("reading it took too long".to_string()),
    }
}
