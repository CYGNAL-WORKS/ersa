//! Outside sessions (FLOW-RESUME-SESSION, step 5; ADR 0041): the
//! conversations a backend holds for the folders of the user's projects that
//! Core has no session for, answered for `session.list_outside` and never
//! stored. An outside session has no Ersa id: its backend and the backend's
//! id for it name it.
//!
//! Each folder is listed through its backend's adapter at once with the
//! others, within [`FOLDER_LISTING`], and one that cannot be listed is said
//! to be missing rather than taken for empty (PROTO-CORE-API-R172).

use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ersa_adapter::{Adapter, Transport};
use ersa_protocol::core_api::{OutsideSession, OutsideSessions, Workspace, WorkspaceState};

use super::{SUMMARY_READ, SessionError, SessionManager, UNKNOWN_TIME, is_rfc3339, lock};
use crate::platform;

/// How long asking a backend for the records of one folder may take
/// (PROTO-CORE-API-R172). A folder on a file system that stopped answering
/// is left out of this answer.
pub(super) const FOLDER_LISTING: Duration = Duration::from_secs(5);

/// The folders whose listing is still under way, by backend and path. A
/// listing past its time keeps its thread until the file system answers, so
/// a folder still being listed is not listed again: a file system that
/// stopped answering holds one thread per folder, however often Core lists.
/// `session.list_outside` keeps a set of its own, so a folder it is still
/// listing is never skipped by the listing `session.list` makes.
pub(super) type InFlight = Arc<Mutex<HashSet<(String, String)>>>;

/// One folder to list: a `ready` workspace, for one backend.
struct Folder {
    adapter: Arc<dyn Adapter>,
    transport: Arc<dyn Transport>,
    workspace: Workspace,
    host_id: String,
}

impl SessionManager {
    /// The outside sessions, for `session.list_outside`: every record a
    /// registered backend's adapter lists for the folder of each `ready`
    /// workspace of each project (the root workspace's being the project's
    /// own folder), counting only records that name that folder as their
    /// own, each in that workspace, and leaving out every record Core holds a
    /// session for, a dormant one and one marked deleting included
    /// (FLOW-RESUME-SESSION-R25). Every backend is asked whatever its status
    /// on the host: its records are there whether or not it can run now.
    ///
    /// Every folder is listed at once, each within [`FOLDER_LISTING`]; a
    /// folder that did not answer in time, whose listing failed, or whose
    /// listing for an earlier call is still under way is left out, and the
    /// answer is then `incomplete` (PROTO-CORE-API-R172). Nothing is stored
    /// or changed: no row, no admission command, no tile.
    pub async fn list_outside(
        &self,
        transport_for: impl Fn(&str) -> Option<Arc<dyn Transport>>,
    ) -> Result<OutsideSessions, SessionError> {
        let mut incomplete = false;
        let mut folders = Vec::new();
        for project in self.store.projects().await? {
            let Some(transport) = transport_for(&project.host_id) else {
                // No way to reach the host: its folders could not be listed.
                tracing::warn!(project = %project.id, host = %project.host_id, "could not reach the project's host to list the backends' sessions");
                incomplete = true;
                continue;
            };
            for workspace in self.store.workspaces(project.id.clone()).await? {
                // Only a `ready` workspace's outside sessions are offered: one
                // put away has no folder, and one being made or removed, or in
                // error, takes no session.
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

        let mut listings = tokio::task::JoinSet::new();
        for (index, folder) in folders.iter().enumerate() {
            let listing = list_folder(
                Arc::clone(&self.outside_in_flight),
                Arc::clone(&folder.adapter),
                Arc::clone(&folder.transport),
                folder.workspace.clone(),
            );
            listings.spawn(async move { (index, listing.await) });
        }
        let mut listed: Vec<Option<HashSet<String>>> = vec![None; folders.len()];
        while let Some(done) = listings.join_next().await {
            if let Ok((index, records)) = done {
                listed[index] = records;
            }
        }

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

        // Each outside session's title and times are read from its record, as
        // `session.list` reads them once the session is brought in; all at
        // once, each within its bound.
        let mut summaries = tokio::task::JoinSet::new();
        for (folder, listed) in folders.iter().zip(listed) {
            // A folder that could not be listed says nothing of its sessions.
            let Some(listed) = listed else {
                incomplete = true;
                continue;
            };
            let backend = folder.adapter.backend().to_string();
            for backend_id in listed {
                if known.contains(&(backend.clone(), backend_id.clone())) {
                    continue;
                }
                let (adapter, transport) =
                    (Arc::clone(&folder.adapter), Arc::clone(&folder.transport));
                let (workspace_id, host_id) = (folder.workspace.id.clone(), folder.host_id.clone());
                let cwd = folder.workspace.path.clone();
                summaries.spawn(async move {
                    let read = adapter.summarize_record(transport, &cwd, &backend_id);
                    let summary = match tokio::time::timeout(SUMMARY_READ, read).await {
                        Ok(Ok(summary)) => Ok(summary),
                        Ok(Err(e)) => Err(e.to_string()),
                        Err(_) => Err("reading it took too long".to_string()),
                    };
                    let session = OutsideSession {
                        backend: adapter.backend().to_string(),
                        backend_session_id: backend_id,
                        workspace_id,
                        host_id,
                        title: None,
                        created_at: UNKNOWN_TIME.to_string(),
                        last_activity_at: None,
                    };
                    (session, summary)
                });
            }
        }

        let mut sessions = Vec::new();
        while let Some(done) = summaries.join_next().await {
            let Ok((mut session, summary)) = done else {
                incomplete = true;
                continue;
            };
            match summary {
                Ok(Some(summary)) => {
                    // As `session.list` takes a record's summary for a session
                    // that is not running: a time not in Core's own form is
                    // not used, and a session with no creation time sorts
                    // first.
                    session.title = summary.title;
                    if let Some(at) = summary.created_at.filter(|at| is_rfc3339(at)) {
                        session.created_at = at;
                    }
                    session.last_activity_at = summary.last_activity_at.filter(|at| is_rfc3339(at));
                    sessions.push(session);
                }
                // The record went between the listing and the read: it is no
                // longer offered.
                Ok(None) => {}
                // Listed, but what it is called and when it ran can't be read:
                // offered untitled and undated, as `session.list` would list
                // it once brought in, since the folder itself was listed.
                Err(e) => {
                    tracing::warn!(backend = %session.backend, backend_session_id = %session.backend_session_id, error = %e, "could not read an outside session's record");
                    sessions.push(session);
                }
            }
        }
        Ok(OutsideSessions {
            sessions,
            incomplete: incomplete.then_some(true),
        })
    }
}

/// The sessions `adapter`'s backend holds records of for `workspace`'s
/// folder, counting only records that name that folder as their own: a
/// backend may file two folders' records together. `None` when the folder
/// could not be listed within [`FOLDER_LISTING`], or is still being listed
/// from an earlier call, which is not begun again, so nothing is concluded
/// from it.
pub(super) async fn list_folder(
    in_flight: InFlight,
    adapter: Arc<dyn Adapter>,
    transport: Arc<dyn Transport>,
    workspace: Workspace,
) -> Option<HashSet<String>> {
    let key = (adapter.backend().to_string(), workspace.path.clone());
    if !lock(&in_flight).insert(key.clone()) {
        tracing::warn!(workspace = %workspace.id, backend = adapter.backend(), "the backend's sessions for the folder are still being listed from an earlier request");
        return None;
    }
    // Its own task, which lets the folder go only when the listing returns,
    // past the bound too.
    let path = workspace.path.clone();
    let listing = {
        let adapter = Arc::clone(&adapter);
        tokio::spawn(async move {
            let records = adapter.list_records(transport, &path).await;
            lock(&in_flight).remove(&key);
            records
        })
    };
    let records = match tokio::time::timeout(FOLDER_LISTING, listing).await {
        Ok(Ok(Ok(records))) => records,
        Ok(Ok(Err(e))) => {
            tracing::warn!(workspace = %workspace.id, backend = adapter.backend(), error = %e, "could not list the backend's sessions for the folder");
            return None;
        }
        Ok(Err(e)) => {
            tracing::warn!(workspace = %workspace.id, backend = adapter.backend(), error = %e, "listing the backend's sessions for the folder failed");
            return None;
        }
        Err(_) => {
            tracing::warn!(workspace = %workspace.id, backend = adapter.backend(), "listing the backend's sessions for the folder took too long");
            return None;
        }
    };
    let folder = platform::path_key(&workspace.path);
    Some(
        records
            .into_iter()
            .filter(|record| platform::path_key(&record.cwd) == folder)
            .map(|record| record.backend_session_id)
            .collect(),
    )
}
