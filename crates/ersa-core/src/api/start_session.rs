//! What the harness tools server's `start_session` does in Core
//! (PROTO-HARNESS-TOOLS, start_session): a session starts another in a new
//! isolated workspace of its project, as the Interface's `workspace.create`,
//! `session.create`, `session.set_title` and `session.send` would start one,
//! through the same handlers and so through admission (ADR 0037).
//!
//! Nobody else is there to clean up a start that fails before the new
//! session's backend runs, so this does: it removes the session and the
//! workspace it made. Once the backend runs, the session is the person's.

use std::sync::Arc;

use ersa_adapter::BackendChoices;
use ersa_protocol::core_api::{
    SessionCreateParams, SetTitleParams, Workspace, WorkspaceCreateParams,
};
use tokio::sync::watch;

use super::sessions::{self, Starting};
use super::{ApiError, handlers};
use crate::sessions::SessionError;
use crate::state::Core;

/// A title is fewer characters than this, as Claude Desktop's is.
pub const TITLE_LIMIT: usize = 60;

/// What the calling agent asked for.
pub struct Input {
    pub title: String,
    pub message: String,
    pub permission_mode: Option<String>,
}

/// The session started: Ersa's id for it, and its name.
pub struct Started {
    pub session_id: String,
    pub name: Name,
}

/// What a started session is called.
pub enum Name {
    /// The title asked for, as its backend announced it.
    Given(String),
    /// Its backend could not give it the title, for the reason in words.
    NotGiven(String),
}

/// Why `start_session` started nothing, or stopped part way: words for the
/// agent to read and pass on. `None` when the call was cancelled, which gets
/// no answer.
pub type Refused = Option<String>;

/// Says the call was cancelled when its sender is dropped: the backend
/// cancelled the call, and the adapter dropped the future that held it.
pub type Cancel = watch::Receiver<()>;

/// Starts a session for session `caller`, unless `cancel` says the call was
/// cancelled, in which case it starts no further step.
pub async fn start_session(
    core: &Arc<Core>,
    caller: &str,
    input: Input,
    mut cancel: Cancel,
) -> Result<Started, Refused> {
    let plan = plan(core, caller, &input).await.map_err(Some)?;
    let mut made = Made {
        core,
        project: plan.project.clone(),
        workspace: None,
        session: None,
    };

    // The workspace, as `workspace.create` without a base makes one: from
    // the repository's default branch. A project with no isolated
    // workspaces to give is refused here, before anything is made (R06).
    let workspace = handlers::workspace_create(
        core,
        WorkspaceCreateParams {
            project_id: plan.project.id.clone(),
            name: None,
            base: None,
        },
    )
    .await
    .map_err(|e| Some(step_failed("make its workspace", &e)))?;
    let workspace_id = workspace.id.clone();
    made.workspace = Some(workspace);
    if cancelled(&cancel) {
        return Err(made.undo().await);
    }

    // The session, with the caller's backend and settings (R03): its model
    // the one a fork of the caller gets, which can be the id the caller's
    // backend reported rather than one of `backend.list`'s choices. The
    // caller is its starting session, whose section it goes in (R10).
    let created = sessions::create_as(
        core,
        SessionCreateParams {
            workspace_id,
            backend: plan.backend.clone(),
            model: plan.model.clone(),
            effort: plan.effort.clone(),
            permission_mode: Some(plan.permission_mode.clone()),
            mode: None,
        },
        sessions::Model::AsAFork,
        Some(caller.to_string()),
    )
    .await;
    let session = match created {
        Ok(session) => session.id,
        Err(e) => {
            let why = step_failed("create the session", &e);
            made.undo().await;
            return Err(Some(why));
        }
    };
    made.session = Some(session.clone());
    // No client asked for it, so none knows to read `session.list` for it
    // (PROTO-CORE-API-R187).
    core.sessions.announce(&session);

    // Until its backend runs, a cancel stops the start where it is (R09).
    // Once it runs, the session is the person's, though the wait for its
    // start's lines to be projected may not have ended: a cancel then leaves
    // it.
    let running = tokio::select! {
        biased;
        running = core.sessions.wait_running(&session) => running,
        _ = cancel.changed() => {
            if core.sessions.runs(&session) {
                return Err(None);
            }
            return Err(made.undo().await);
        }
    };
    if let Err(e) = running {
        let why = step_failed("start the session's backend", &ApiError::from(e));
        made.undo().await;
        return Err(Some(why));
    }
    // From here the session is the person's, whatever happens next.
    if cancelled(&cancel) {
        return Err(None);
    }

    let named = sessions::set_title(
        core,
        SetTitleParams {
            id: session.clone(),
            title: plan.title.clone(),
        },
    )
    .await;
    let not_named = match named {
        Ok(_) => None,
        // The name is how the caller's own tool would reach it. Without
        // such a tool the work can go on under a name of the backend's.
        Err(e) if plan.name_needed => {
            return Err(Some(left_behind(
                &session,
                Some(&plan.title),
                "name it",
                &e,
            )));
        }
        Err(e) => Some(why(&e)),
    };
    if cancelled(&cancel) {
        return Err(None);
    }

    // The first message, as `session.send` sends one; a session whose
    // backend stopped meanwhile is not started again for it.
    let sent = core
        .sessions
        .send(&session, input.message, Vec::new(), || {}, None)
        .await;
    if let Err(e) = sent {
        let e = ApiError::from(e);
        // Not by a name it was refused.
        let title = not_named.is_none().then_some(plan.title.as_str());
        return Err(Some(left_behind(
            &session,
            title,
            "send it its first message",
            &e,
        )));
    }
    let name = match not_named {
        Some(why) => Name::NotGiven(why),
        // The name the backend announced, which is the one its own tools
        // address the session by (R08).
        None => {
            let listed = core.sessions.get(&session).ok();
            let title = listed.and_then(|listed| listed.title);
            Name::Given(title.unwrap_or(plan.title))
        }
    };
    Ok(Started {
        session_id: session,
        name,
    })
}

/// What the new session is to be, decided before anything is made: every
/// refusal of the call's input comes here, so a refused call starts nothing.
struct Plan {
    project: ersa_protocol::core_api::Project,
    backend: String,
    title: String,
    /// The caller's agent reaches the new session by its name.
    name_needed: bool,
    model: Option<String>,
    effort: Option<String>,
    permission_mode: String,
}

async fn plan(core: &Core, caller: &str, input: &Input) -> Result<Plan, String> {
    let gone = |e: SessionError| format!("Ersa can't find the session that asked: {e}");
    // The caller as `session.list` reports it now (R03, R04).
    let listed = core.sessions.get(caller).map_err(gone)?;
    let row = core.sessions.row(caller).map_err(gone)?;
    let adapter = core.sessions.adapter_of(&row.backend).map_err(gone)?;
    let choices = adapter.choices();

    // The title as `session.set_title` takes one, then shorter than
    // Claude Desktop's limit (R05).
    let unusable = |why: String| format!("The title can't be used: {why}.");
    let rules = core.sessions.title_rules(caller);
    let rules = rules.map_err(|e| unusable(e.to_string()))?;
    let title = sessions::checked_title(&input.title, rules).map_err(|e| unusable(e.0.message))?;
    if title.chars().count() >= TITLE_LIMIT {
        return Err(format!(
            "The title must be fewer than {TITLE_LIMIT} characters."
        ));
    }
    if input.message.is_empty() {
        return Err("The first message can't be empty.".into());
    }

    let offered: Vec<&str> = sessions::ids(&choices.permission_modes).collect();
    let default_mode = BackendChoices::default_of(&choices.permission_modes);
    // The caller's mode. `session.list` reports the backend's default for a
    // session whose row has none, so this is already R04's "the default
    // when none is reported".
    let callers_mode = listed.permission_mode.clone();
    let permission_mode = match &input.permission_mode {
        Some(mode) if !offered.contains(&mode.as_str()) => {
            return Err(format!(
                "The permission mode {mode:?} is not one this backend offers: {}.",
                offered.join(", ")
            ));
        }
        Some(mode) if adapter.asks_less(mode, &callers_mode) => {
            return Err(format!(
                "The permission mode {mode:?} asks the person less than yours, {callers_mode:?}; \
                 a session can't start one that asks less than it does."
            ));
        }
        Some(mode) => mode.clone(),
        // The caller's own when the backend lists it, else the default (R03).
        None if offered.contains(&callers_mode.as_str()) => callers_mode,
        None => default_mode,
    };

    let (_, project) = sessions::workspace_and_project(core, &row.workspace_id)
        .await
        .map_err(|e| format!("Ersa can't find your project: {}.", e.0.message))?;
    // The model a fork of the caller would get (PROTO-CORE-API-R104).
    let Starting { models, .. } = sessions::starting(core, &project, &row.backend)
        .await
        .map_err(|e| step_failed("find the backend", &e))?;
    let model = sessions::fork_model(&listed, &models);
    // The caller's effort, when `backend.list` lists it for the caller's
    // model, as `session.set_effort` checks one (R03).
    let effort = sessions::listed_effort(listed.effort.as_deref(), &listed, &models, &choices);
    Ok(Plan {
        project,
        backend: row.backend,
        title,
        name_needed: !adapter.harness_needs().message_sessions,
        model,
        effort,
        permission_mode,
    })
}

/// What a start has made so far, to remove when it fails or is cancelled
/// before the new session's backend runs (R07, R09).
struct Made<'a> {
    core: &'a Arc<Core>,
    project: ersa_protocol::core_api::Project,
    workspace: Option<Workspace>,
    session: Option<String>,
}

impl Made<'_> {
    /// Stops and removes the session, then removes the workspace, as Ersa
    /// does for a new session whose backend failed to start
    /// (FLOW-NEW-SESSION-R08). What can't be removed stays listed for the
    /// person, and is logged. Answers nothing: a cancelled call gets no
    /// answer, and a failed one says why itself.
    async fn undo(self) -> Refused {
        if let Some(session) = &self.session {
            // A backend still starting is stopped first: `remove` refuses a
            // live session.
            if let Err(e) = self.core.sessions.stop(session).await {
                tracing::warn!(session, error = %e, "could not stop a session start_session made");
            }
            if let Err(e) = self.core.sessions.remove(session).await {
                tracing::warn!(session, error = %e, "could not remove a session start_session made");
            }
        }
        if let Some(workspace) = &self.workspace {
            sessions::discard_workspace(self.core, &self.project, workspace).await;
        }
        None
    }
}

/// Whether the call has been cancelled: its sender is gone.
fn cancelled(cancel: &Cancel) -> bool {
    cancel.has_changed().is_err()
}

/// Says which step failed and why, nothing having been left behind.
fn step_failed(step: &str, e: &ApiError) -> String {
    format!(
        "Ersa could not start the session: it could not {step}: {}",
        why(e)
    )
}

/// An error's message, with the words of whatever refused (git's, say)
/// when it gave any.
fn why(e: &ApiError) -> String {
    match e.0.data.as_ref().and_then(|data| data.detail.as_deref()) {
        Some(detail) if !detail.trim().is_empty() => {
            format!("{} ({})", e.0.message, detail.trim())
        }
        _ => e.0.message.clone(),
    }
}

/// Says which step failed and why, once the new session runs: it stays, so
/// the answer names it.
fn left_behind(session: &str, title: Option<&str>, step: &str, e: &ApiError) -> String {
    let started = match title {
        Some(title) => format!("the session {title:?}"),
        None => "a session".into(),
    };
    format!(
        "Ersa started {started} ({session}), but could not {step}: {}. \
         The session stays, and the person can open it.",
        why(e)
    )
}
