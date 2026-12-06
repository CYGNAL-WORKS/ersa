//! The session manager's steps of `session.delete` (PROTO-CORE-API).

use super::*;

impl SessionManager {
    /// Refuses a delete while the session is starting, a turn is running
    /// in it (one waiting on the user included), or a message is being
    /// sent to it (FLOW-ARCHIVE-DELETE-SESSION-R05). `session.delete` asks
    /// once it holds the claim, so a send cannot start in between.
    pub fn check_deletable(&self, id: &str) -> Result<(), SessionError> {
        let handle = self.handle(id)?;
        if in_turn(&handle) {
            return Err(SessionError::refused(
                ErrorReason::SessionBusy,
                format!("session {id} is starting or working; stop it before deleting it"),
            ));
        }
        Ok(())
    }

    /// Holds session `id`'s workspace for its `session.delete`: admitted
    /// by admission, which refuses it `busy` while another delete or a
    /// removal holds the workspace. Dropping what this returns ends the
    /// delete there and releases the workspace.
    pub async fn hold_for_delete(&self, id: &str) -> Result<UnderWay, SessionError> {
        let workspace_id = self.row(id)?.workspace_id;
        let command = Command::DeleteSession {
            session: id.to_string(),
        };
        self.admission
            .command(command)
            .await
            .map_err(|refusal| refused_session(refusal, &workspace_id, id))
    }

    /// Refuses a request that would change workspace `workspace_id` while a
    /// delete or a removal holds it, as admission says.
    pub(super) fn refuse_if_claimed(&self, workspace_id: &str) -> Result<(), SessionError> {
        if self.admission.workspace_held(workspace_id) {
            return Err(busy(workspace_id));
        }
        Ok(())
    }

    /// Refuses a request about session `handle` while a delete is under
    /// way for it, as admission says, or its workspace went with one or with
    /// a removal; or it is marked deleting.
    pub(super) fn refuse_if_deleting(&self, handle: &Handle) -> Result<(), SessionError> {
        // One that is gone is not marked: its workspace says the rest.
        let deleting = handle.stored_row().and_then(|row| row.deleting);
        let workspace_id = &handle.workspace_id;
        if self.admission.deleting(workspace_id, &handle.id) {
            return Err(busy(workspace_id));
        }
        if deleting.is_some() {
            return Err(being_deleted(&handle.id));
        }
        Ok(())
    }

    /// Marks the session deleting, `running`, and records whether its
    /// delete takes the workspace's files: `files`, unless an earlier try
    /// recorded that they stay. Returns what is recorded. Stored first, then
    /// kept in memory, as an archive mark is.
    pub async fn mark_deleting(&self, id: &str, files: bool) -> Result<bool, SessionError> {
        let handle = self.handle(id)?;
        let _exclusive = self.exclusive(id).await?;
        let recorded = self
            .store
            .mark_session_deleting(id.to_string(), files)
            .await?;
        self.wrote(&handle, RowChange::Deleting(Deleting::Running))?;
        let workspace = handle.workspace_id.clone();
        // The store set the workspace to `error` with the mark.
        if recorded {
            self.admission
                .report(Report::WorkspaceErrored { workspace });
        }
        Ok(recorded)
    }

    /// Marks the session's delete failed, for the user to try again.
    pub async fn mark_delete_failed(&self, id: &str) -> Result<(), SessionError> {
        let handle = self.handle(id)?;
        let _exclusive = self.exclusive(id).await?;
        self.store.set_session_delete_failed(id.to_string()).await?;
        self.wrote(&handle, RowChange::Deleting(Deleting::Failed))
    }

    /// Deletes the session's record from its backend, on the host
    /// `transport` reaches (PROTO-CORE-API-R36), giving up after `limit`. A
    /// session its backend never named has no record to delete.
    ///
    /// However this returns, the deletion is called off on the way out
    /// (PROTO-CORE-API-R91): when Core gives up on it, or this request is
    /// dropped, the adapter begins no further deletion, so a record the user
    /// was told is kept is not deleted later. Calling off one that finished
    /// changes nothing.
    ///
    /// `held` is kept until the adapter's call has ended, however long that
    /// is after this returns: a delete's claim, so nothing begins a second
    /// deletion beside one still stuck.
    pub async fn delete_record(
        &self,
        id: &str,
        transport: Arc<dyn Transport>,
        limit: Duration,
        held: impl Send + 'static,
    ) -> Result<RecordDeletion, SessionError> {
        let row = self.row(id)?;
        let Some(backend_id) = row.backend_session_id else {
            return Ok(RecordDeletion::Deleted);
        };
        let adapter = self.adapter_of(&row.backend)?;
        let cwd = row.cwd;
        let call_off = CallOff::default();
        let _called_off_on_return = CallOffOnDrop(call_off.clone());
        within(limit, "the session's record was not deleted", async move {
            let _held = held;
            adapter
                .delete_record(transport, &cwd, &backend_id, &call_off)
                .await
        })
        .await
    }

    /// Removes a deleted session, and with it its workspace's row when
    /// `workspace_id` names one, in one transaction; then lets go of it as
    /// `session.remove` does.
    pub async fn finish_delete(
        &self,
        id: &str,
        workspace_id: Option<String>,
    ) -> Result<(), SessionError> {
        let handle = self.handle(id)?;
        let _exclusive = self.exclusive(id).await?;
        // Read before the session is gone: admission keeps no row after.
        let row = handle.row()?;
        let workspace_went = self
            .store
            .finish_session_delete(id.to_string(), workspace_id.clone())
            .await?;
        self.admission.report(Report::SessionGone {
            session: id.to_string(),
        });
        if let (true, Some(workspace)) = (workspace_went, workspace_id) {
            self.admission
                .report(Report::WorkspaceDeleted { workspace });
        }
        self.let_go(&handle, &row).await;
        Ok(())
    }
}
