//! The `session.*` methods (`PROTO-CORE-API`, Sessions). Each takes the
//! parsed params and returns the typed result or an [`ApiError`]; the work
//! is the session manager's.

use std::sync::Arc;
use std::time::Duration;

use ersa_adapter::{
    BackendChoices, Direction, ForkOf, PermissionDecision, QuestionReply, RawLine, SessionConfig,
    SessionControl, TitleRules, Transport,
};
use ersa_protocol::core_api::{
    AnswerQuestionParams, ArrangeParams, Attachment, AttachmentKind, BringInParams, Choice,
    DecidePermissionParams, Empty, ErrorReason, IdParams, InspectParams, Inspected, ModelChoice,
    OutsideSessions, Project, RAW_LOG_CLIP_MAX, RAW_LOG_CLIP_MIN, RawDirection, RawLogEntry,
    RawLogParams, Session, SessionCreateParams, SessionSendParams, SessionSendResult,
    SetArchivedParams, SetEffortParams, SetModeParams, SetModelParams, SetPermissionModeParams,
    SetTitleParams, SubscribeParams, SubscribeResult, Workspace, WorkspaceCreateParams,
    WorkspaceKind, WorkspaceState,
};
use serde_json::Value;

use super::{ApiError, Peer, handlers};
use crate::admission::{Command, Report, end_held};
use crate::attachments::{self, InspectError};
use crate::persistence::{self, LOCAL_HOST_ID, SessionRow};
use crate::raw_log;
use crate::sessions::{Asking, Forkable, PutBack, Resumption};
use crate::state::{Core, Point};
use crate::workspace;

/// The most raw lines one `session.raw_log` call returns, and the most bytes
/// its entries take as sent (PROTO-CORE-API-R139; one entry always comes
/// back, however long). A client pages through a longer log by asking again
/// from the last index it got plus one. Half the protocol's 16 MiB line cap,
/// so an answer with `clip` always fits on a line.
pub const RAW_LOG_LIMIT: usize = 1000;
pub const RAW_LOG_BYTES: usize = 8 * 1024 * 1024;

/// The sessions Core holds, and no other (FLOW-RESUME-SESSION-R24): no
/// backend's folder is listed here. A session whose record is gone stays
/// (R27); the backend's other conversations are `list_outside`'s.
pub(super) async fn list(core: &Core, _: Empty) -> Result<Vec<Session>, ApiError> {
    // A session whose conversation the backend carried on under a newer
    // record moves to it first (FLOW-RESUME-SESSION-R41), and turns taken
    // outside Ersa show in the list, by each record (PROTO-CORE-API-R75).
    core.sessions
        .follow_and_reread(|host| core.session_transport_for(host))
        .await;
    Ok(core.sessions.list())
}

/// The backend-only sessions (FLOW-RESUME-SESSION-R40, PROTO-CORE-API-R199).
/// A replay server's backend lists no records (`replay::Recordless`), so it
/// answers none.
pub(super) async fn list_outside(core: &Core, _: Empty) -> Result<OutsideSessions, ApiError> {
    Ok(core
        .sessions
        .list_outside(|host| core.session_transport_for(host))
        .await?)
}

/// `session.bring_in` (FLOW-RESUME-SESSION-R26): a backend-only session made one
/// of Core's, refused in PROTO-CORE-API-R171's order, a backend with no
/// adapter and a workspace that is not there first. A replay server
/// refuses it before it gets here.
pub(super) async fn bring_in(core: &Core, params: BringInParams) -> Result<Session, ApiError> {
    core.sessions.adapter_of(&params.backend)?;
    let (workspace, project) = workspace_and_project(core, &params.workspace_id).await?;
    let transport = core.session_transport_for(&project.host_id);
    Ok(core
        .sessions
        .bring_in(
            &params.backend,
            &params.backend_session_id,
            workspace,
            project.host_id,
            transport,
        )
        .await?)
}

async fn find(core: &Core, id: &str) -> Result<Session, ApiError> {
    Ok(core.sessions.get(id)?)
}

/// What starting a session in a workspace takes, looked up the same way
/// for a new session and a fork.
pub(super) struct Starting {
    pub(super) transport: Arc<dyn Transport>,
    /// The version detection found, until the backend announces its own.
    pub(super) backend_version: String,
    /// The models the backend reported on the host: none unless detection
    /// found it available (PROTO-CORE-API-R72).
    pub(super) models: Vec<ModelChoice>,
}

/// The workspace `id`, which must be `ready`, and its project.
async fn ready_workspace(core: &Core, id: &str) -> Result<(Workspace, Project), ApiError> {
    let (workspace, project) = workspace_and_project(core, id).await?;
    if workspace.state != WorkspaceState::Ready {
        return Err(ApiError::invalid_state(format!(
            "workspace {} is not ready",
            workspace.id
        )));
    }
    Ok((workspace, project))
}

/// The workspace `id` and its project.
pub(super) async fn workspace_and_project(
    core: &Core,
    id: &str,
) -> Result<(Workspace, Project), ApiError> {
    let workspace = core
        .store
        .workspace(id.to_string())
        .await?
        .ok_or_else(|| ApiError::not_found(format!("no workspace {id}")))?;
    let project = core
        .store
        .project(workspace.project_id.clone())
        .await?
        .ok_or_else(|| ApiError::not_found(format!("no project {}", workspace.project_id)))?;
    Ok((workspace, project))
}

pub(super) async fn starting(
    core: &Core,
    project: &Project,
    backend: &str,
) -> Result<Starting, ApiError> {
    let transport = core
        .session_transport_for(&project.host_id)
        .ok_or_else(|| {
            ApiError::new(
                ersa_protocol::core_api::ErrorKind::TransportError,
                format!("host {} cannot be reached", project.host_id),
            )
        })?;
    let detected = if project.host_id == LOCAL_HOST_ID {
        core.local_backends()
            .await
            .into_iter()
            .find(|d| d.name == backend)
    } else {
        None
    };
    let (backend_version, models) = detected
        .map(|d| (d.version.unwrap_or_default(), d.models))
        .unwrap_or_default();
    Ok(Starting {
        transport,
        backend_version,
        models,
    })
}

/// Whether the user trusts the project now. Read last before a session
/// starts, after whatever may have taken seconds: an answer the user changed
/// meanwhile is the one that counts.
async fn trusted_now(core: &Core, project: &Project) -> Result<bool, ApiError> {
    Ok(core
        .store
        .project(project.id.clone())
        .await?
        .is_some_and(|p| p.trusted))
}

pub(super) async fn create(core: &Core, params: SessionCreateParams) -> Result<Session, ApiError> {
    create_as(core, params, Model::Offered, None).await
}

/// Where a new session's model comes from, which says how it is checked.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Model {
    /// Named from `backend.list`'s choices, so one of them.
    Offered,
    /// The model a fork of a session gets (PROTO-CORE-API-R104), which may
    /// be the id its backend reported rather than a choice, as a fork's is.
    AsAFork,
}

/// `session.create`, its model checked as `model` says; `started_by` names
/// the session that started it through the harness tools server's
/// `start_session`, whose section the store then gives it
/// (PROTO-HARNESS-TOOLS-R10).
pub(super) async fn create_as(
    core: &Core,
    params: SessionCreateParams,
    model: Model,
    started_by: Option<String>,
) -> Result<Session, ApiError> {
    let (workspace, project) = ready_workspace(core, &params.workspace_id).await?;
    let adapter = core.sessions.adapter_of(&params.backend)?;
    let Starting {
        transport,
        backend_version,
        models,
    } = starting(core, &project, &params.backend).await?;
    // Only what `backend.list` offers: anything else would reach the
    // backend's command line. A backend that listed no models (missing, or
    // unable to report them) offers none.
    let choices = adapter.choices();
    if model == Model::Offered {
        check_choice("model", &params.model, models.iter().map(|m| m.id.as_str()))?;
    }
    check_choice("effort", &params.effort, effort_ids(&choices.efforts))?;
    check_choice(
        "permission_mode",
        &params.permission_mode,
        ids(&choices.permission_modes),
    )?;
    // The permission mode is always stated to the backend: the named one,
    // else the backend's default, which the session then started with.
    let permission_mode = params
        .permission_mode
        .clone()
        .unwrap_or_else(|| BackendChoices::default_of(&choices.permission_modes));

    let trusted = trusted_now(core, &project).await?;

    // A backend that starts a session under an id Ersa chooses gets one
    // now: stored with the row before the backend starts, so the session can
    // be renamed, and its record found, from the moment it exists
    // (PROTO-CLAUDE-CODE-STREAM-R35). Any other backend names it as it
    // starts.
    let backend_session_id = adapter.new_session_id();
    let requested = Stamped::now(&permission_mode);
    let session = SessionRow {
        id: persistence::new_id("s"),
        workspace_id: workspace.id,
        host_id: project.host_id,
        backend: params.backend,
        backend_session_id: backend_session_id.clone(),
        mode: params.mode,
        cwd: workspace.path.clone(),
        // Only the model and effort named; one left out is the backend's to
        // choose. Each kept with when Core gave it (PROTO-CORE-API-R71).
        model: params.model.clone(),
        effort: params.effort.clone(),
        permission_mode: (!permission_mode.is_empty()).then(|| permission_mode.clone()),
        model_at: requested.model,
        effort_at: requested.effort,
        permission_mode_at: requested.permission_mode,
        unseen: false,
        archived: false,
        deleting: None,
        pinned: false,
        // A started session's section is its starting session's, which the
        // store reads in the insert that stores it with its starting
        // session, so no client lists it without them (R10).
        section_id: None,
        forked_from: None,
        forked_through: None,
        started_by,
    };
    let config = SessionConfig {
        cwd: workspace.path,
        // Modes are presets of their own (milestone M3), not the backend's
        // permission mode.
        permission_mode,
        // Passed only when named, so the backend's own defaults apply
        // otherwise (PROTO-CLAUDE-CODE-STREAM, Invocation).
        model: params.model,
        effort: params.effort,
        // The project's own configuration loads only when the user trusts
        // it (ADR 0018).
        project_trusted: trusted,
        // What the user answered the trust question for; a backend that
        // keeps its own trust record is told of it (ADR 0018).
        project_path: project.path.clone(),
        backend_session_id,
        fork_of: None,
        resume: None,
        extra: Value::Null,
    };
    Ok(core
        .sessions
        .create(session, transport, config, backend_version)
        .await?)
}

/// A session's model choice, the one rule for which `backend.list` model a
/// session's model is (PROTO-CORE-API, the set methods; FLOW-NEW-SESSION-R33):
/// Core's request stands while the backend reports no model, or reports what
/// the requested choice resolves to (the default choice when Core made no
/// request), since an alias and the default can resolve to the same id;
/// otherwise the backend's report names the model.
struct SessionModel<'a> {
    /// Whether Core's request stands over the backend's report.
    request_stands: bool,
    /// The `backend.list` model the session's model is; `None` when it
    /// matches none, as one chosen in the backend's own tools.
    choice: Option<&'a ModelChoice>,
}

fn session_model<'a>(
    request: Option<&str>,
    report: Option<&str>,
    models: &'a [ModelChoice],
) -> SessionModel<'a> {
    let requested = match request {
        Some(request) => models.iter().find(|m| m.id == request),
        None => models.iter().find(|m| m.default),
    };
    match report {
        Some(report)
            if !requested.is_some_and(|choice| choice.resolved.as_deref() == Some(report)) =>
        {
            // The report by its id, else by the choice not marked default
            // that resolves to it: a live session reports the resolved id.
            let choice = models.iter().find(|m| m.id == report).or_else(|| {
                models
                    .iter()
                    .find(|m| !m.default && m.resolved.as_deref() == Some(report))
            });
            SessionModel {
                request_stands: false,
                choice,
            }
        }
        _ => SessionModel {
            request_stands: true,
            choice: requested,
        },
    }
}

/// `session.fork` (FLOW-FORK-SESSION): a new session from a copy of the
/// conversation of `params.id`, with its backend, model, effort, permission
/// mode and section, not pinned or archived. An original in an isolated
/// workspace forks into a new one, on a new branch from the commit it has
/// checked out; one in a root workspace shares it (R05).
pub(super) async fn fork(core: &Core, params: IdParams) -> Result<Session, ApiError> {
    // The first step, in admission: the original is marked as being
    // forked, or the fork is refused. A delete's `busy` is said here, first:
    // its claim turns the workspace away from `ready`, and `busy` is the
    // answer that says why. Every way out below lets go of the mark.
    let forking = core.sessions.begin_fork(&params.id).await?;
    let original = core.sessions.row(&params.id)?;
    // Whether the workspace is ready is one of `prepare_fork`'s checks, which
    // a resume of a fork with no record of its own shares (FLOW-RESUME-SESSION-R10).
    let (original_workspace, project) = workspace_and_project(core, &original.workspace_id).await?;
    let Starting {
        transport,
        backend_version,
        models,
    } = starting(core, &project, &original.backend).await?;
    // Every refusal comes before the workspace is made. What it returns
    // carries the mark on, so the original is neither sent to nor deleted
    // until the fork's backend is ready.
    let Forkable {
        backend_id,
        adapter,
        name,
        beginning,
    } = core
        .sessions
        .prepare_fork(&params.id, Arc::clone(&transport), forking)
        .await?;
    let trusted = trusted_now(core, &project).await?;
    let made_for_it = original_workspace.kind == WorkspaceKind::Isolated;
    let workspace = if made_for_it {
        new_workspace_at_head(core, &project, &original_workspace).await?
    } else {
        original_workspace
    };

    // The original's values as `session.list` reports them now: the
    // backend's newest, not only what Core last asked for (PROTO-CORE-API-R71).
    let listed = core.sessions.get(&params.id)?;
    let model = fork_model(&listed, &models);
    // As `session.list` reports it: the backend's default for a session
    // whose row has none.
    let permission_mode = listed.permission_mode;
    let requested = Stamped::now(&permission_mode);
    // Chosen and stored before the backend starts, as for a new session, so
    // a fork can be renamed before its first message (R38).
    let backend_session_id = adapter.new_session_id();
    let fork = SessionRow {
        id: persistence::new_id("s"),
        workspace_id: workspace.id.clone(),
        host_id: project.host_id.clone(),
        backend: original.backend,
        backend_session_id: backend_session_id.clone(),
        mode: original.mode,
        // The stored path, never the one the backend reports (R38).
        cwd: workspace.path.clone(),
        model: model.clone(),
        effort: listed.effort.clone(),
        permission_mode: (!permission_mode.is_empty()).then(|| permission_mode.clone()),
        model_at: requested.model,
        effort_at: requested.effort,
        permission_mode_at: requested.permission_mode,
        unseen: false,
        started_by: None,
        archived: false,
        deleting: None,
        pinned: false,
        section_id: original.section_id,
        forked_from: Some(backend_id.clone()),
        forked_through: beginning
            .record
            .iter()
            .rev()
            .find_map(|event| event.message_id.clone()),
    };
    let config = SessionConfig {
        cwd: workspace.path.clone(),
        permission_mode,
        model,
        effort: listed.effort,
        project_trusted: trusted,
        project_path: project.path.clone(),
        backend_session_id,
        fork_of: Some(ForkOf {
            original: backend_id,
            name,
        }),
        resume: None,
        extra: Value::Null,
    };
    let created = core
        .sessions
        .create_with(fork, beginning, adapter, transport, config, backend_version)
        .await;
    if created.is_err() && made_for_it {
        // In tests, the cleanup not yet begun.
        core.config.holds.stop(Point::ForkCleanup).await;
        discard_workspace(core, &project, &workspace).await;
    }
    Ok(created?)
}

/// The model a fork of `listed` starts with: its request while that stands,
/// which is nothing for a model left to the backend, else the model its
/// backend reports, so an alias or the default stays one
/// (PROTO-CORE-API-R104). A session another starts takes the same
/// (PROTO-HARNESS-TOOLS-R03).
pub(super) fn fork_model(listed: &Session, models: &[ModelChoice]) -> Option<String> {
    let original_model = session_model(
        listed.model_request.as_deref(),
        listed.model.as_deref(),
        models,
    );
    if original_model.request_stands {
        listed.model_request.clone()
    } else {
        listed.model.clone()
    }
}

/// The effort `listed`'s backend lists for its model choice
/// ([`session_model`]), as `session.set_effort` checks one: its model's
/// efforts, none for a model that takes none, and every effort the backend
/// offers for a model it does not list (PROTO-CORE-API-R101). `None` when
/// `effort` is not among them.
pub(super) fn listed_effort(
    effort: Option<&str>,
    listed: &Session,
    models: &[ModelChoice],
    choices: &BackendChoices,
) -> Option<String> {
    let effort = effort?;
    let model = session_model(
        listed.model_request.as_deref(),
        listed.model.as_deref(),
        models,
    )
    .choice;
    let listed = match model {
        Some(ModelChoice { efforts, .. }) => efforts
            .as_ref()
            .is_some_and(|efforts| efforts.iter().any(|id| id == effort)),
        None => effort_ids(&choices.efforts).any(|id| id == effort),
    };
    listed.then(|| effort.to_string())
}

/// A new isolated workspace on a new branch at the commit `from` has checked
/// out, made as `workspace.create` makes one; uncommitted changes stay behind.
/// For a put-away `from`, the tip of the branch it stored, or the commit
/// (PROTO-CORE-API-R123).
async fn new_workspace_at_head(
    core: &Core,
    project: &Project,
    from: &Workspace,
) -> Result<Workspace, ApiError> {
    let git = core
        .transport_for(&project.host_id)
        .ok_or_else(|| handlers::unreachable_host(&project.host_id))?;
    let stored = match from.state {
        WorkspaceState::PutAway => core.store.put_away_checkout(from.id.clone()).await?,
        WorkspaceState::Ready
        | WorkspaceState::Creating
        | WorkspaceState::Removing
        | WorkspaceState::Error => None,
    };
    // Resolved in the project's repository, which has every branch, since
    // the put-away folder is gone.
    let (at, revision) = match &stored {
        Some(workspace::Checkout::Branch(branch)) => {
            (&project.path, format!("refs/heads/{branch}"))
        }
        Some(workspace::Checkout::Commit(commit)) => (&project.path, commit.clone()),
        None => (&from.path, "HEAD".to_string()),
    };
    let head =
        workspace::git_resolve_commit(git.as_ref(), at, &revision, core.config.git_query_limit)
            .await?
            .ok_or_else(|| {
                ApiError::invalid_state(format!(
                    "workspace {} has no commit to start from",
                    from.id
                ))
            })?;
    handlers::workspace_create(
        core,
        WorkspaceCreateParams {
            project_id: project.id.clone(),
            name: None,
            base: Some(head),
        },
    )
    .await
}

/// Removes a workspace made for a fork that then wasn't created, as every
/// removal does (PROTO-CORE-API-R122): its folder, git's record and its
/// branch. What can't be removed stays listed; the fork answers with the
/// error that failed it either way.
pub(super) async fn discard_workspace(core: &Core, project: &Project, workspace: &Workspace) {
    let Some(git) = core.transport_for(&project.host_id) else {
        return;
    };
    // Through admission, as any removal: one refused, for a session that got
    // into the workspace meanwhile, leaves it as it is.
    let removal = Command::RemoveWorkspace {
        workspace: workspace.id.clone(),
        leftover_only: false,
    };
    let Ok(removing) = core.admission.command(removal).await else {
        return;
    };
    let removing = Arc::new(removing);
    let deleted = workspace::git_worktree_delete(
        git.as_ref(),
        &project.path,
        &workspace.path,
        &workspace.vcs_ref,
        // Forced: the fork never started, so nothing in it is the user's.
        workspace::RemovalChecks::FORCED,
        // Kept by each try at the folder until its thread returns, as
        // `workspace.remove` keeps it (PROTO-CORE-API-R107).
        workspace::TrySettings::from_config(&core.config).holding(Arc::clone(&removing) as _),
        &handlers::turns_of(core, &project.id),
    )
    .await;
    let id = workspace.id.clone();
    let failed = match deleted {
        Ok(_) => match core.store.delete_workspace(id.clone()).await {
            Ok(()) => {
                return end_held(removing, Report::WorkspaceRemoved { workspace: id });
            }
            // Its folder and branch went, its row did not: a failed removal.
            Err(e) => e.to_string(),
        },
        // Refused before git changed anything (a lock, no turn in time):
        // its row is as it was, `ready` and listed (PROTO-CORE-API-R127).
        Err(e) if e.is_refusal() => {
            tracing::warn!(workspace = %id, error = %e, "could not remove a fork's workspace");
            return end_held(removing, Report::WorkspaceRemovalRefused { workspace: id });
        }
        Err(e) => e.to_string(),
    };
    // Part of it may be gone, its folder among them: `error`, as a failed
    // `workspace.remove` leaves one, so no session starts in it
    // (PROTO-CORE-API-R128). Admission holds it as `error` even when the
    // store cannot say so.
    if let Err(stored) = core
        .store
        .set_workspace_state(id.clone(), WorkspaceState::Error)
        .await
    {
        tracing::warn!(workspace = %id, error = %stored, "could not mark a fork's workspace error");
    }
    end_held(
        removing,
        Report::WorkspaceRemovalFailed {
            workspace: id.clone(),
        },
    );
    tracing::warn!(workspace = %id, error = %failed, "could not remove a fork's workspace");
}

/// Refuses a `field` value that is not one of `offered`; absent is the
/// backend's default.
/// The ids of `choices`.
pub(super) fn ids(choices: &[Choice]) -> impl Iterator<Item = &str> {
    choices.iter().map(|c| c.id.as_str())
}

fn effort_ids(efforts: &[ersa_adapter::Effort]) -> impl Iterator<Item = &str> {
    efforts.iter().map(|e| e.id.as_str())
}

fn check_choice<'a>(
    field: &str,
    value: &Option<String>,
    offered: impl Iterator<Item = &'a str>,
) -> Result<(), ApiError> {
    let offered: Vec<&str> = offered.collect();
    match value {
        Some(id) if !offered.contains(&id.as_str()) => {
            let ids = offered;
            Err(ApiError::invalid_params(format!(
                "{field} {id:?} is not one this backend offers: [{}]",
                ids.join(", ")
            )))
        }
        _ => Ok(()),
    }
}

pub(super) async fn start(core: &Core, params: IdParams) -> Result<Session, ApiError> {
    find(core, &params.id).await?;
    if core.sessions.is_running(&params.id, Asking::Other).await? {
        return Err(ApiError::invalid_state(format!(
            "session {} is already running",
            params.id
        )));
    }
    Err(
        ApiError::invalid_state("the session is not running; starting it again is session.resume")
            .with_reason(ErrorReason::SessionNotRunning),
    )
}

/// `session.resume` (FLOW-RESUME-SESSION-R01). Core clears an archived
/// session's mark only once it accepts the resume, so a refused resume
/// leaves the session archived, as it was (PROTO-CORE-API-R43).
pub(super) async fn resume(core: &Core, params: IdParams) -> Result<Session, ApiError> {
    let how = resumption(core, &params.id).await?;
    Ok(core.sessions.resume(&params.id, how).await?)
}

/// What starting session `id`'s backend again takes, looked up as for a
/// new session: the host's transport, the backend's version, and the
/// project's trust as it is now.
async fn resumption(core: &Core, id: &str) -> Result<Resumption, ApiError> {
    let row = core.sessions.row(id)?;
    let (workspace, project) = workspace_and_project(core, &row.workspace_id).await?;
    let Starting {
        transport,
        backend_version,
        ..
    } = starting(core, &project, &row.backend).await?;
    let folder_tries = workspace::TrySettings::from_config(&core.config);
    let git = core.transport_for(&project.host_id).ok_or_else(|| {
        ApiError::new(
            ersa_protocol::core_api::ErrorKind::TransportError,
            format!("host {} cannot be reached", project.host_id),
        )
    })?;
    let put_back = PutBack {
        project_id: project.id.clone(),
        git,
        repo: project.path.clone(),
        workspace_id: workspace.id,
        path: workspace.path,
        turn_wait: core.config.worktree_turn_wait,
        folder_tries,
    };
    Ok(Resumption {
        transport,
        backend_version,
        project_trusted: project.trusted,
        project_path: project.path,
        put_back,
    })
}

/// `session.set_archived`: archiving stops a live session first, as
/// `session.stop` does.
pub(super) async fn set_archived(
    core: &Core,
    params: SetArchivedParams,
) -> Result<Session, ApiError> {
    let session = core
        .sessions
        .set_archived(&params.id, params.archived)
        .await?;
    // Its workspace may hold nothing an archived session needs now
    // (FLOW-CLEAN-UP-R06, R22).
    if params.archived {
        core.ask_for_sweep();
    }
    Ok(session)
}

/// `session.arrange`: changes the arrangement fields given and leaves the
/// others (FLOW-ORGANIZE-SESSIONS).
pub(super) async fn arrange(core: &Core, params: ArrangeParams) -> Result<Session, ApiError> {
    // `started_by` takes `null` alone, Detach to top level: a session gets a
    // starting session only by being started by one. Any other value is
    // refused before anything changes (PROTO-CORE-API-R189).
    let detach = match params.started_by {
        None => false,
        Some(None) => true,
        Some(Some(_)) => {
            return Err(ApiError::invalid_params(
                "session.arrange: started_by takes null alone",
            ));
        }
    };
    Ok(core
        .sessions
        .arrange(
            &params.id,
            params.pinned,
            params.section_id,
            params.unseen,
            detach,
        )
        .await?)
}

pub(super) async fn stop(core: &Core, params: IdParams) -> Result<Session, ApiError> {
    find(core, &params.id).await?;
    core.sessions.stop(&params.id).await?;
    find(core, &params.id).await
}

pub(super) async fn remove(core: &Core, params: IdParams) -> Result<Session, ApiError> {
    Ok(core.sessions.remove(&params.id).await?)
}

/// `session.send`. `peer` is the connection's, whose lane for this session
/// opens once the send has its slot: an interrupt or an answer sent behind
/// it never waits for its attachments to be checked and copied.
pub(super) async fn send(
    core: &Core,
    peer: &Peer,
    params: SessionSendParams,
) -> Result<SessionSendResult, ApiError> {
    find(core, &params.id).await?;
    for (index, attachment) in params.attachments.iter().enumerate() {
        well_formed(attachment)
            .map_err(|e| ApiError::invalid_params(format!("attachments[{index}]: {e}")))?;
    }
    // Looked up only for a session that is not running, which the send
    // resumes first (FLOW-RESUME-SESSION-R02).
    let resumption = if core.sessions.is_running(&params.id, Asking::Send).await? {
        None
    } else {
        Some(resumption(core, &params.id).await?)
    };
    let turn = core
        .sessions
        .send(
            &params.id,
            params.text,
            params.attachments,
            || peer.open_lane(),
            resumption,
        )
        .await?;
    Ok(SessionSendResult { turn })
}

/// An attachment of one of the schema's two shapes: a path, or a pasted
/// image's `media_type` and `data`.
fn well_formed(attachment: &Attachment) -> Result<(), &'static str> {
    let pasted = attachment.media_type.is_some() || attachment.data.is_some();
    match (attachment.kind, &attachment.path, pasted) {
        (_, Some(_), false) => Ok(()),
        (AttachmentKind::Image, None, true)
            if attachment.media_type.is_some() && attachment.data.is_some() =>
        {
            Ok(())
        }
        (AttachmentKind::Image, _, _) => Err("an image takes a path, or media_type and data"),
        _ => Err("a file or folder takes a path"),
    }
}

/// How long `attachment.inspect` may take.
const INSPECT_LIMIT: Duration = Duration::from_secs(30);

/// A workspace folder's resolution, once it is done: its canonical path, or
/// why it can't be read.
type Resolution = Option<Result<std::path::PathBuf, ()>>;

/// The workspace folders being resolved for `attachment.inspect`, by path.
/// Each folder is resolved by one thread at a time, which every inspect of
/// that workspace waits on, so a workspace on a drive that stops answering
/// holds one thread, never an inspect's place nor another workspace's answer.
static RESOLVING: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, tokio::sync::watch::Receiver<Resolution>>>,
> = std::sync::LazyLock::new(Default::default);

/// How long `attachment.inspect` waits for a workspace folder to resolve,
/// past which every file and folder is taken to be copied.
const RESOLVE_LIMIT: Duration = Duration::from_secs(5);

/// The workspace folder as send resolves it (`Err` when it can't be read),
/// or `None` when it does not answer in time.
async fn resolve_workspace(path: String) -> Option<Result<std::path::PathBuf, ()>> {
    let mut resolution = {
        let mut resolving = RESOLVING.lock().expect("resolving lock");
        match resolving.get(&path) {
            // Already being resolved: wait on that one.
            Some(rx) => rx.clone(),
            None => {
                let (tx, rx) = tokio::sync::watch::channel(None);
                resolving.insert(path.clone(), rx.clone());
                tokio::task::spawn_blocking(move || {
                    let resolved = std::fs::canonicalize(&path).map_err(|_| ());
                    let _ = tx.send(Some(resolved));
                    RESOLVING.lock().expect("resolving lock").remove(&path);
                });
                rx
            }
        }
    };
    let done = tokio::time::timeout(RESOLVE_LIMIT, resolution.wait_for(Option::is_some)).await;
    match done {
        Ok(Ok(resolved)) => resolved.clone(),
        _ => None,
    }
}

/// `attachment.inspect` (PROTO-CORE-API-R24, R44), on the local host: the
/// only one Core reaches yet. With a workspace, it also answers whether
/// sending would copy the path, by send's own decision.
pub(super) async fn inspect(core: &Core, params: InspectParams) -> Result<Inspected, ApiError> {
    // A workspace reads the path on its own host. A put-away one has no
    // folder for anything to be inside: as for a host, every file and
    // folder is copied (PROTO-CORE-API-R123).
    let (host, workspace) = match (params.workspace_id, params.host_id) {
        (Some(id), None) => {
            let workspace = core
                .store
                .workspace(id.clone())
                .await?
                .ok_or_else(|| ApiError::not_found(format!("no workspace {id}")))?;
            let project = core
                .store
                .project(workspace.project_id.clone())
                .await?
                .ok_or_else(|| {
                    ApiError::not_found(format!("no project {}", workspace.project_id))
                })?;
            let inside = (workspace.state != WorkspaceState::PutAway).then_some(workspace.path);
            (project.host_id, inside)
        }
        (None, Some(host)) => (host, None),
        _ => {
            return Err(ApiError::invalid_params(
                "name either the workspace or the host, not both",
            ));
        }
    };
    if host != LOCAL_HOST_ID {
        return Err(ApiError::not_found(format!("no host {host}")));
    }
    // Resolved before a place is taken. `Some(None)`: a workspace that did
    // not resolve in time, whose files and folders are taken to be copied.
    let workspace = match workspace {
        Some(path) => Some(resolve_workspace(path).await),
        None => None,
    };
    let images = core.sessions.image_types();
    let path = params.path;
    let place = Arc::clone(&core.attachment_reads)
        .try_acquire_owned()
        .map_err(|_| {
            ApiError::invalid_params(
                "too many paths asked about are not answering; try again once they do",
            )
        })?;
    // A blocking thread: a network drive that no longer answers holds that
    // thread, never the request, which is answered at the limit. The path is
    // read and answered first, then whether sending copies it is judged, so a
    // judgment that runs long never fails a path that was read; one deadline
    // covers both.
    let deadline = tokio::time::Instant::now() + INSPECT_LIMIT;
    let (read_tx, read_rx) = tokio::sync::oneshot::channel();
    let (judged_tx, judged_rx) = tokio::sync::oneshot::channel();
    let judging = match &workspace {
        Some(Some(Ok(resolved))) => Some(resolved.clone()),
        _ => None,
    };
    let judged_path = path.clone();
    let holds = core.config.holds.clone();
    tokio::task::spawn_blocking(move || {
        let _place = place;
        // In tests, the path that does not answer.
        holds.stop_blocking(Point::Inspect);
        let read = attachments::inspect(&path, &images);
        let kind = match &read {
            Ok(i) if i.kind != AttachmentKind::Image => Some(i.kind),
            _ => None,
        };
        let _ = read_tx.send(read);
        if let (Some(kind), Some(workspace)) = (kind, judging) {
            let folder = kind == AttachmentKind::Folder;
            let _ = judged_tx.send(attachments::copies(&judged_path, folder, &workspace));
        }
    });
    let mut inspected = match tokio::time::timeout_at(deadline, read_rx).await {
        Ok(Ok(Ok(inspected))) => inspected,
        Ok(Ok(Err(InspectError::NotFound(message)))) => return Err(ApiError::not_found(message)),
        Ok(Ok(Err(InspectError::Invalid(message)))) => {
            return Err(ApiError::invalid_params(message));
        }
        Ok(Err(e)) => return Err(ApiError::internal(format!("inspecting failed: {e}"))),
        Err(_) => {
            return Err(ApiError::invalid_params(format!(
                "the path did not answer within {INSPECT_LIMIT:?}"
            )));
        }
    };
    // An image goes inline, never copied; given a host, as for a new workspace
    // not made yet, every file and folder is. Where the workspace itself can't
    // be read, or did not resolve in time, or the judgment is not done by the
    // deadline, it is taken to be a copy, so the note never says one won't
    // happen when it may; the send judges it again. A folder holding the
    // workspace is refused (PROTO-CORE-API-R44).
    inspected.copied = match (&inspected.kind, &workspace) {
        (AttachmentKind::Image, _) => false,
        (_, None) | (_, Some(None)) | (_, Some(Some(Err(_)))) => true,
        (_, Some(Some(Ok(_)))) => match tokio::time::timeout_at(deadline, judged_rx).await {
            Ok(Ok(Ok(copied))) => copied,
            Ok(Ok(Err(reason))) => {
                return Err(ApiError::new(
                    ersa_protocol::core_api::ErrorKind::AttachmentRefused,
                    reason,
                ));
            }
            _ => true,
        },
    };
    Ok(inspected)
}

pub(super) async fn interrupt(core: &Core, params: IdParams) -> Result<Session, ApiError> {
    find(core, &params.id).await?;
    core.sessions.interrupt(&params.id).await?;
    find(core, &params.id).await
}

pub(super) async fn decide_permission(
    core: &Core,
    params: DecidePermissionParams,
) -> Result<Session, ApiError> {
    find(core, &params.id).await?;
    let decision = PermissionDecision {
        behavior: params.behavior,
        message: params.message,
        updated_input: params.updated_input,
        apply_suggestions: params.apply_suggestions.unwrap_or_default(),
    };
    core.sessions
        .decide_permission(&params.id, &params.request_id, decision)
        .await?;
    find(core, &params.id).await
}

pub(super) async fn answer_question(
    core: &Core,
    params: AnswerQuestionParams,
) -> Result<Session, ApiError> {
    find(core, &params.id).await?;
    // Declining says the user gave no answers, so it carries none.
    let reply = match (params.declined.unwrap_or(false), params.answers.is_empty()) {
        (true, true) => QuestionReply::Declined,
        (true, false) => {
            return Err(ApiError::invalid_params(
                "a declined question carries no answers",
            ));
        }
        (false, _) => QuestionReply::Answers(params.answers),
    };
    core.sessions
        .answer_question(&params.id, &params.request_id, reply)
        .await?;
    find(core, &params.id).await
}

/// `text` as one line: each run of spacing (a line break and a tab
/// included) as one space, none at the ends. `None` when it holds any other
/// control character. A session's title and a section's name both take
/// this form.
pub(super) fn one_line(text: &str) -> Option<String> {
    if text.chars().any(|c| c.is_control() && !c.is_whitespace()) {
        return None;
    }
    Some(text.split_whitespace().collect::<Vec<_>>().join(" "))
}

/// `text` with each run of spacing within a line as one space, none at the
/// ends of a line, and its line breaks kept, without blank lines at either
/// end. `None` when it holds a control character other than spacing.
fn spaced_lines(text: &str) -> Option<String> {
    // Each line as `one_line` takes it; `\r` is spacing, so a CRLF line
    // ends as an LF one does.
    let lines = text.split('\n').map(one_line).collect::<Option<Vec<_>>>()?;
    Some(lines.join("\n").trim().to_string())
}

/// `title` in the form its backend's `rules` take it (PROTO-CORE-API-R70),
/// or why it can't be a title.
pub(super) fn checked_title(title: &str, rules: TitleRules) -> Result<String, ApiError> {
    // The title goes into the backend's record for good and shows in its own
    // tools (for Claude Code, one line of at most 200 characters with every
    // run of spaces as one: PROTO-CLAUDE-CODE-STREAM, Listing). The title is
    // taken in that form, so Ersa shows what the backend's list will: a
    // longer title, or one holding a control character, would read
    // differently there. For a backend whose titles are one line, a line
    // break or a tab is spacing, and collapses like any other.
    let title = if rules.one_line {
        one_line(title)
    } else {
        spaced_lines(title)
    };
    let Some(title) = title else {
        return Err(ApiError::invalid_params(
            "a session's title can't hold control characters other than spacing",
        ));
    };
    if title.is_empty() {
        return Err(ApiError::invalid_params(
            "a session's title cannot be empty",
        ));
    }
    if title.chars().count() > rules.max_chars {
        return Err(ApiError::invalid_params(format!(
            "a session's title is at most {} characters",
            rules.max_chars
        )));
    }
    Ok(title)
}

/// Renames the session in its backend, which keeps the title where its own
/// tools show it too (ADR 0017, PROTO-CORE-API-R200).
pub(super) async fn set_title(core: &Core, params: SetTitleParams) -> Result<Session, ApiError> {
    let title = checked_title(&params.title, core.sessions.title_rules(&params.id)?)?;
    Ok(core
        .sessions
        .set_title(&params.id, &title, |host| core.session_transport_for(host))
        .await?)
}

/// `session.set_model` (PROTO-CORE-API-R73): a model `backend.list`
/// reports for the session's backend on its host.
pub(super) async fn set_model(core: &Core, params: SetModelParams) -> Result<Session, ApiError> {
    core.sessions.check_live(&params.id)?;
    let models = offered_models(core, &params.id).await?;
    check_choice(
        "model",
        &Some(params.model.clone()),
        models.iter().map(|m| m.id.as_str()),
    )?;
    let control = SessionControl::Model(params.model);
    Ok(core.sessions.change(&params.id, control).await?)
}

/// `session.set_effort` (PROTO-CORE-API-R82): an effort `backend.list`
/// lists for the session's model choice ([`session_model`]): the choice
/// Core requested while the backend reports what it resolves to, else the
/// one the backend's report names. A model the backend does not list is
/// checked against every effort the backend offers (PROTO-CORE-API-R101).
pub(super) async fn set_effort(core: &Core, params: SetEffortParams) -> Result<Session, ApiError> {
    core.sessions.check_live(&params.id)?;
    let session = core.sessions.get(&params.id)?;
    let models = offered_models(core, &params.id).await?;
    // The session's model choice, as the session controls name it.
    let model = session_model(
        session.model_request.as_deref(),
        session.model.as_deref(),
        &models,
    )
    .choice;
    let effort = Some(params.effort.clone());
    match model {
        Some(ModelChoice {
            id, efforts: None, ..
        }) => {
            return Err(ApiError::invalid_params(format!(
                "model {id:?} takes no effort"
            )));
        }
        Some(ModelChoice {
            efforts: Some(efforts),
            ..
        }) => check_choice("effort", &effort, efforts.iter().map(String::as_str))?,
        None => {
            let adapter = core.sessions.adapter_of(&session.backend)?;
            check_choice("effort", &effort, effort_ids(&adapter.choices().efforts))?;
        }
    }
    let control = SessionControl::Effort(params.effort);
    Ok(core.sessions.change(&params.id, control).await?)
}

/// `session.set_permission_mode` (PROTO-CORE-API-R74): a permission mode
/// `backend.list` offers for the session's backend.
pub(super) async fn set_permission_mode(
    core: &Core,
    params: SetPermissionModeParams,
) -> Result<Session, ApiError> {
    core.sessions.check_live(&params.id)?;
    let backend = core.sessions.row(&params.id)?.backend;
    let adapter = core.sessions.adapter_of(&backend)?;
    check_choice(
        "permission_mode",
        &Some(params.permission_mode.clone()),
        ids(&adapter.choices().permission_modes),
    )?;
    let control = SessionControl::PermissionMode(params.permission_mode);
    Ok(core.sessions.change(&params.id, control).await?)
}

/// The models `backend.list` reports for session `id`'s backend on its
/// host: none unless detection found the backend available there, as for
/// `session.create` (PROTO-CORE-API-R72).
async fn offered_models(core: &Core, id: &str) -> Result<Vec<ModelChoice>, ApiError> {
    let row = core.sessions.row(id)?;
    if row.host_id != LOCAL_HOST_ID {
        return Ok(Vec::new());
    }
    Ok(core
        .local_backends()
        .await
        .into_iter()
        .find(|d| d.name == row.backend)
        .map(|d| d.models)
        .unwrap_or_default())
}

/// Takes effect on the session's next start.
pub(super) async fn set_mode(core: &Core, params: SetModeParams) -> Result<Session, ApiError> {
    Ok(core.sessions.set_mode(&params.id, params.mode).await?)
}

/// Subscribes this connection to a session's events; a second subscription
/// to the same session replaces the first. Opens the session first when it
/// needs opening, which reads its record on its host.
pub(super) async fn subscribe(
    core: &Core,
    peer: &Peer,
    params: SubscribeParams,
) -> Result<SubscribeResult, ApiError> {
    let outbound = peer
        .outbound
        .upgrade()
        .ok_or_else(|| ApiError::invalid_state("the connection is closing"))?;
    let (subscription, subscribed) = core
        .sessions
        .subscribe(
            &params.id,
            params.from_seq,
            |host| core.session_transport_for(host),
            outbound,
            peer.kick.clone(),
        )
        .await?;
    // A replay starts playing once someone is watching it.
    crate::replay::subscribed(core);
    // Only now is the old subscription, if any, dropped: a resubscribe that
    // fails leaves the client the stream it had. It is dropped outside the
    // lock.
    let old = crate::lock(&peer.subscriptions).insert(params.id, subscription);
    drop(old);
    Ok(SubscribeResult {
        last_seq: subscribed.last_seq,
        view: subscribed.view,
        first_seq: subscribed.first_seq,
    })
}

pub(super) fn unsubscribe(peer: &Peer, params: IdParams) -> Result<Empty, ApiError> {
    let old = crate::lock(&peer.subscriptions).remove(&params.id);
    drop(old);
    Ok(Empty {})
}

/// Raw lines `from..=to`, exactly as they crossed (PROTO-CORE-API-R08), at
/// most [`RAW_LOG_LIMIT`] of them and [`RAW_LOG_BYTES`] as sent; a line longer
/// than `clip` comes back as its head and size (PROTO-CORE-API-R138).
pub(super) async fn raw_log(
    core: &Core,
    params: RawLogParams,
) -> Result<Vec<RawLogEntry>, ApiError> {
    let clip = match params.clip {
        None => None,
        Some(clip) if (RAW_LOG_CLIP_MIN..=RAW_LOG_CLIP_MAX).contains(&clip) => {
            // At most 1 MiB, so it fits a `usize` on every platform.
            Some(clip as usize)
        }
        Some(clip) => {
            return Err(ApiError::invalid_params(format!(
                "clip must be from {RAW_LOG_CLIP_MIN} to {RAW_LOG_CLIP_MAX} bytes, not {clip}"
            )));
        }
    };
    let entries = core.sessions.raw_log(
        &params.id,
        params.from.unwrap_or(0),
        params.to.unwrap_or(u64::MAX),
        RAW_LOG_LIMIT,
        RAW_LOG_BYTES,
        |line| {
            let entry = raw_log_entry(line, clip);
            // What the entry takes in the answer: its JSON, as Core writes
            // it, and the comma before the next one. Escaping can make that
            // several times the line's own length (PROTO-CORE-API-R139).
            let cost = serde_json::to_vec(&entry).map_or(usize::MAX, |json| json.len() + 1);
            (entry, cost)
        },
    )?;
    Ok(entries)
}

/// One raw line as an entry: whole, or its head and size when it is longer
/// than `clip` bytes.
fn raw_log_entry(line: &RawLine, clip: Option<usize>) -> RawLogEntry {
    let (text, head, size) = match clip {
        Some(clip) if line.line.len() > clip => (
            None,
            Some(raw_log::head(&line.line, clip).to_string()),
            Some(line.line.len() as u64),
        ),
        _ => (Some(line.line.clone()), None, None),
    };
    RawLogEntry {
        index: line.index,
        ts: line.ts.clone(),
        dir: match line.dir {
            Direction::Backend => RawDirection::Backend,
            Direction::Host => RawDirection::Host,
        },
        line: text,
        head,
        size,
    }
}

/// When Core gives a new session's backend its model, effort and permission
/// mode: now, on the host's clock (PROTO-CORE-API-R71). A model or effort
/// left out is a request for the backend's default, made now too, so a turn
/// before it never counts against it (PROTO-CORE-API-R98). Core runs on the
/// only host it reaches, so its clock is the host's, which the backend's
/// record uses.
struct Stamped {
    model: Option<String>,
    effort: Option<String>,
    permission_mode: Option<String>,
}

impl Stamped {
    fn now(permission_mode: &str) -> Self {
        let now = persistence::now_rfc3339();
        Stamped {
            model: Some(now.clone()),
            effort: Some(now.clone()),
            permission_mode: (!permission_mode.is_empty()).then(|| now.clone()),
        }
    }
}
