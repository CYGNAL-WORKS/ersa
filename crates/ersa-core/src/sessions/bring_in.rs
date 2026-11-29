//! Bringing an outside session in (FLOW-RESUME-SESSION, step 6; ADR 0041):
//! `session.bring_in` makes a conversation the backend holds for a
//! workspace's folder one of Core's sessions, stored as one Ersa started is,
//! with no mark of where it came from. Nothing is copied and no backend
//! starts: writing to it resumes it, as for any session that is not running.
//!
//! The record is found as `session.list_outside` finds it, by listing that
//! workspace's folder alone, so one the backend's own list hides, or one
//! that ran in another folder, is not found by its id (PROTO-CORE-API-R171).

use std::sync::Arc;
use std::sync::atomic::Ordering;

use ersa_adapter::{BackendChoices, Transport};
use ersa_protocol::core_api::{Session, Workspace};

use super::outside::{Folder, list_folders};
use super::{
    Handle, SessionError, SessionManager, UNKNOWN_TIME, busy, read_summary, send_current_tile,
    wait_for_summaries,
};
use crate::admission::{Command, RecordOf, Refusal, Report};
use crate::persistence::{self, SessionRow};

impl SessionManager {
    /// Brings record `backend_id` of `backend` in, as a session in
    /// `workspace` of host `host_id`, which `transport` reaches (`None`: it
    /// can't be reached), and answers it as `session.list` lists it
    /// (FLOW-RESUME-SESSION-R26).
    ///
    /// Refused, storing nothing, with the first of PROTO-CORE-API-R171's
    /// refusals that applies: admission decides those about Core and the
    /// workspace, before the folder is listed and again before the session
    /// is stored; then a listing that did not answer in time, failed or is
    /// still under way is `permission`, and one that does not hold the id
    /// `not_found`. Of two bring-ins of one record, admission lets the
    /// second wait for the first, and answers it as for a record Core
    /// holds once the first stored its session.
    pub async fn bring_in(
        &self,
        backend: &str,
        backend_id: &str,
        workspace: Workspace,
        host_id: String,
        transport: Option<Arc<dyn Transport>>,
    ) -> Result<Session, SessionError> {
        let adapter = self.adapter_of(backend)?;
        let record = RecordOf {
            backend: backend.to_string(),
            id: backend_id.to_string(),
        };
        let refused = |refusal| bring_in_refused(refusal, &workspace.id);
        // The record is reserved, and nothing else: no session is in the
        // workspace until its listing holds the record, so a bring-in that
        // fails here or below keeps no removal, delete, put-away or sweep
        // from what it would do without it. Dropped, it ends.
        let reserved = self
            .admission
            .command(Command::BringIn {
                workspace: workspace.id.clone(),
                record: record.clone(),
            })
            .await
            .map_err(refused)?;

        // A delete that lands while the folder is listed may remove a
        // session `session.list` found for this record meanwhile, and the
        // record with it: as `session.list` records nothing new then, this
        // stores nothing.
        let deletes_before = self.deletes.load(Ordering::SeqCst);
        let Some(transport) = transport else {
            return Err(unlisted(&workspace, "its host cannot be reached"));
        };
        let folder = Folder {
            adapter: Arc::clone(&adapter),
            transport: Arc::clone(&transport),
            workspace: workspace.clone(),
            host_id: host_id.clone(),
        };
        // As `session.list_outside` lists it: within its 5 seconds, and not
        // begun again while a listing of the folder for it, for an earlier
        // bring-in or for `session.list` is still under way.
        let listed = list_folders(
            std::slice::from_ref(&folder),
            &self.outside_in_flight,
            Some(&self.listing_in_flight),
        )
        .await;
        let Some(Some(listed)) = listed.into_iter().next() else {
            return Err(unlisted(
                &workspace,
                "it did not answer in time, its listing failed, or it is still being listed",
            ));
        };
        if !listed.contains(backend_id) {
            return Err(SessionError::Missing(format!(
                "no record {backend_id} of backend {backend} in the folder of workspace {}",
                workspace.id
            )));
        }

        let row = SessionRow {
            id: persistence::new_id("s"),
            workspace_id: workspace.id.clone(),
            host_id,
            backend: backend.to_string(),
            backend_session_id: Some(backend_id.to_string()),
            // No request of Core's: the record gives each (PROTO-CORE-API-R71).
            mode: None,
            model: None,
            effort: None,
            permission_mode: None,
            model_at: None,
            effort_at: None,
            permission_mode_at: None,
            cwd: workspace.path.clone(),
            // None of the user's arrangement yet.
            archived: false,
            deleting: None,
            pinned: false,
            section_id: None,
            forked_from: None,
            forked_through: None,
            // Stored as one Ersa started is: which id Core carries follows
            // the backend alone (FLOW-RESUME-SESSION-R32, R33).
            started_elsewhere: false,
            unseen: false,
        };
        let handle = {
            let _listing = self.listing.lock().await;
            if self.deletes.load(Ordering::SeqCst) != deletes_before {
                return Err(unlisted(
                    &workspace,
                    "a session was deleted while it was listed; list it again",
                ));
            }
            // Decided again: the workspace may have changed while it was
            // listed.
            let admitted = self
                .admission
                .command(Command::StoreBroughtIn {
                    workspace: workspace.id.clone(),
                    session: row.id.clone(),
                    record,
                })
                .await
                .map_err(refused)?;
            // `session.list` adds the sessions it finds in the backend's
            // records until FLOW-RESUME-SESSION-R24 is built, and names no
            // record to admission as it does: the store keeps a record to one
            // session, and the one that won is the answer.
            if !self.store.insert_session_for_record(row.clone()).await? {
                admitted.end(Report::SessionGone {
                    session: row.id.clone(),
                });
                let rows = self.store.sessions().await?;
                let holder = rows.into_iter().find(|held| {
                    held.backend == row.backend && held.backend_session_id == row.backend_session_id
                });
                return Err(match holder {
                    Some(held) => SessionError::RecordHeld { session: held.id },
                    None => SessionError::Internal(format!(
                        "record {backend_id} of backend {backend} could not be stored"
                    )),
                });
            }
            // With no request of Core's, the permission mode is the
            // backend's default until the record says otherwise.
            let default = BackendChoices::default_of(&adapter.choices().permission_modes);
            let default = (!default.is_empty()).then_some(default);
            let handle = Arc::new(Handle::new(
                &row,
                UNKNOWN_TIME.to_string(),
                Arc::clone(&self.admission),
                default,
                adapter.as_ref(),
            ));
            // Attached in the step that reports its row stored, so whoever
            // that step lets go finds the session loaded.
            let mine: Arc<Handle> = Arc::clone(&handle);
            admitted.end_stored(row.clone(), mine);
            handle
        };

        // Its title, times and settings come from its record, read before
        // the answer, so it shows titled and in its place; never waited on
        // past a bound. The read is the look that finds the record under
        // its id (FLOW-RESUME-SESSION-R19).
        let mut summaries = tokio::task::JoinSet::new();
        {
            let (store, tiles) = (self.store.clone(), self.tiles.clone());
            let handle = Arc::clone(&handle);
            summaries.spawn(async move {
                read_summary(&store, &handle, &tiles, adapter, transport, row).await;
            });
        }
        wait_for_summaries(summaries, "the record of a session brought in").await;
        // A window that did not ask learns of it as of any session it does
        // not know.
        send_current_tile(&self.tiles, &handle);
        drop(reserved);
        handle.session()
    }
}

/// The `permission` answer for a folder whose listing gave nothing.
fn unlisted(workspace: &Workspace, why: &str) -> SessionError {
    SessionError::Unlisted(format!(
        "the folder of workspace {} could not be listed: {why}",
        workspace.id
    ))
}

/// The answer for a bring-in admission refused, as R171 words it.
fn bring_in_refused(refusal: Refusal, workspace_id: &str) -> SessionError {
    match refusal {
        Refusal::NoWorkspace => SessionError::Missing(format!("no workspace {workspace_id}")),
        Refusal::RecordHeld { session } => SessionError::RecordHeld { session },
        Refusal::WorkspaceHeld => busy(workspace_id),
        Refusal::WorkspaceNotReady => {
            SessionError::InvalidState(format!("workspace {workspace_id} is not ready"))
        }
        // As `session.create` is answered while Core is closing.
        Refusal::Closing => {
            SessionError::InvalidState("Core is shutting down; no session can start".into())
        }
        // Answers to other commands, or a bring-in that lost its own
        // reservation: Core's fault.
        Refusal::AlreadyProject { .. }
        | Refusal::NoProject
        | Refusal::ProjectBusy { .. }
        | Refusal::ProjectHasSessions
        | Refusal::ProjectHasWorkspaces
        | Refusal::WorkspaceExists
        | Refusal::RootWorkspace
        | Refusal::WorkspaceBusy
        | Refusal::BeingArchived
        | Refusal::SessionDeleting
        | Refusal::Archived
        | Refusal::NotRunning
        | Refusal::SendInProgress
        | Refusal::NoSendToCancel
        | Refusal::BeingForked
        | Refusal::Forking
        | Refusal::NoSection
        | Refusal::WorkspaceHasSessions
        | Refusal::SessionInUse
        | Refusal::NotAllArchived
        | Refusal::SessionExists
        | Refusal::NotBringingIn
        | Refusal::NoSession
        | Refusal::Running
        | Refusal::GaveUp
        | Refusal::SigningIn
        | Refusal::NoSignIn => SessionError::Internal(format!(
            "admission refused bringing a session into workspace {workspace_id}: {refusal:?}"
        )),
    }
}
