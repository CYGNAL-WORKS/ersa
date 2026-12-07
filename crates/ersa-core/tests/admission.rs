//! Admission's one function, fed inputs directly (ARCH-CORE, Admission): the
//! table that decides every change to which projects, workspaces and sessions
//! exist. No Core runs here and nothing waits: an ordering is a list of
//! inputs.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::hash::{BuildHasher, BuildHasherDefault, Hasher};
use std::num::NonZeroUsize;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};

use ersa_core::admission::{
    Admission, Command, Exclusive, Existing, ExistingWorkspace, Folder, Input, Operation, Outcome,
    ProjectEntry, ProjectPhase, RecordOf, Refusal, Replaced, Report, RowChange, Run, SectionPhase,
    SendIs, SendStage, Sending, SessionEntry, Setting, SignInOf, SignInPhase, State,
    WorkspaceEntry, WorkspacePhase, step,
};
use ersa_core::persistence::SessionRow;
use ersa_protocol::core_api::Deleting;

const P: &str = "p1";
const ROOT: &str = "w0";
const W: &str = "w1";

fn folder() -> Folder {
    Folder {
        host: "local".into(),
        key: "c:/work".into(),
    }
}

/// One project with its root workspace and one isolated workspace, both
/// `ready`, and no session.
fn world() -> State {
    State::restored(existing())
}

fn existing() -> Existing {
    Existing {
        projects: vec![(P.into(), folder())],
        workspaces: vec![
            ExistingWorkspace {
                id: ROOT.into(),
                project: P.into(),
                root: true,
                phase: WorkspacePhase::Ready,
            },
            ExistingWorkspace {
                id: W.into(),
                project: P.into(),
                root: false,
                phase: WorkspacePhase::Ready,
            },
        ],
        sessions: Vec::new(),
        sections: Vec::new(),
    }
}

/// Session `id`'s row as it is first stored, in workspace `workspace`.
fn row(id: &str, workspace: &str) -> SessionRow {
    SessionRow {
        id: id.into(),
        workspace_id: workspace.into(),
        host_id: "local".into(),
        backend: "fake".into(),
        backend_session_id: None,
        mode: None,
        model: None,
        effort: None,
        permission_mode: None,
        model_at: None,
        effort_at: None,
        permission_mode_at: None,
        cwd: format!("c:/work/{workspace}"),
        archived: false,
        deleting: None,
        pinned: false,
        section_id: None,
        forked_from: None,
        forked_through: None,
        unseen: false,
        started_by: None,
    }
}

/// The report that a session Ersa started in the isolated workspace has
/// its row stored.
fn session_stored(session: &str) -> Report {
    stored_in(W, session)
}

/// The report that session `session` in workspace `workspace` has its row
/// stored.
fn stored_in(workspace: &str, session: &str) -> Report {
    Report::SessionStored {
        row: Box::new(row(session, workspace)),
    }
}

fn command(state: &mut State, command: Command) -> Outcome {
    step(state, Input::Command(command)).outcome
}

fn report(state: &mut State, report: Report) -> Outcome {
    step(state, Input::Report(report)).outcome
}

fn create_session(workspace: &str, session: &str) -> Command {
    Command::CreateSession {
        workspace: workspace.into(),
        session: session.into(),
    }
}

fn remove_workspace(workspace: &str) -> Command {
    Command::RemoveWorkspace {
        workspace: workspace.into(),
        leftover_only: false,
    }
}

fn put_away(workspace: &str) -> Command {
    Command::PutAway {
        workspace: workspace.into(),
        archived_only: false,
    }
}

/// A put-away for the sweep (FLOW-CLEAN-UP-R22).
fn put_away_archived(workspace: &str) -> Command {
    Command::PutAway {
        workspace: workspace.into(),
        archived_only: true,
    }
}

fn remove_leftover(workspace: &str) -> Command {
    Command::RemoveWorkspace {
        workspace: workspace.into(),
        leftover_only: true,
    }
}

fn put_back(workspace: &str) -> Command {
    Command::PutBack {
        workspace: workspace.into(),
    }
}

fn remove_project() -> Command {
    Command::RemoveProject { project: P.into() }
}

/// An add of the one folder as `project`, whose root workspace is [`ROOT`]
/// for [`P`].
fn add_project(project: &str) -> Command {
    let root = if project == P {
        ROOT.to_string()
    } else {
        format!("{project}-root")
    };
    Command::AddProject {
        project: project.into(),
        root,
        folder: folder(),
    }
}

fn admitted(operation: Operation) -> Outcome {
    Outcome::Admitted(operation)
}

fn phase(state: &State, workspace: &str) -> Option<WorkspacePhase> {
    state.workspace(workspace).map(|w| w.phase)
}

// -- A session against a workspace's removal, both orders ------------------

// verifies: ARCH-CORE-R14
#[test]
fn a_session_created_first_refuses_the_workspaces_removal() {
    let mut state = world();
    assert_eq!(
        command(&mut state, create_session(W, "s1")),
        admitted(Operation::CreateSession("s1".into()))
    );
    // Counted from the step that admits it, stored or not.
    assert_eq!(
        command(&mut state, remove_workspace(W)),
        Outcome::Refused(Refusal::WorkspaceHasSessions)
    );
    assert_eq!(phase(&state, W), Some(WorkspacePhase::Ready));
}

// verifies: ARCH-CORE-R14
#[test]
fn a_removal_admitted_first_refuses_a_session_in_the_workspace() {
    let mut state = world();
    assert_eq!(
        command(&mut state, remove_workspace(W)),
        admitted(Operation::RemoveWorkspace(W.into()))
    );
    assert_eq!(
        command(&mut state, create_session(W, "s1")),
        Outcome::Refused(Refusal::WorkspaceNotReady)
    );
    assert!(state.session("s1").is_none());
}

// -- The sweep removing a leftover (FLOW-CLEAN-UP-R23) ---------------------

/// A leftover is a workspace no session refers to: the sweep's removal is
/// refused, never held, while any session is there, arriving or stored,
/// and while a delete holds it. With none, it is admitted as any removal, and a session asked
/// for after it is refused.
// verifies: FLOW-CLEAN-UP-R23
#[test]
fn the_sweep_removes_a_workspace_only_while_no_session_is_there() {
    // Arriving: admitted, its row not stored yet.
    let mut state = world();
    command(&mut state, create_session(W, "s1"));
    assert_eq!(
        command(&mut state, remove_leftover(W)),
        Outcome::Refused(Refusal::WorkspaceHasSessions)
    );
    // Stored when Core started.
    let mut stored = existing();
    stored.sessions.push(row("s1", W));
    let mut state = State::restored(stored);
    assert_eq!(
        command(&mut state, remove_leftover(W)),
        Outcome::Refused(Refusal::WorkspaceHasSessions)
    );
    assert_eq!(phase(&state, W), Some(WorkspacePhase::Ready));

    let mut state = world();
    assert_eq!(
        command(&mut state, remove_leftover(W)),
        admitted(Operation::RemoveWorkspace(W.into()))
    );
    assert_eq!(
        command(&mut state, create_session(W, "s1")),
        Outcome::Refused(Refusal::WorkspaceNotReady)
    );
}

/// A removal of a workspace or a project forgets no session: any session
/// in it refuses the removal, stored or still arriving, stopped, starting,
/// running or winding down, one brought in alike, and the session stays as
/// it was. Once no
/// session is there, the removal is admitted.
// verifies: FLOW-RESUME-SESSION-R28
// verifies: ARCH-CORE-R14
#[test]
fn any_session_refuses_the_removal_of_its_workspace_and_its_project() {
    let workspace = || Outcome::Refused(Refusal::WorkspaceHasSessions);
    let project = || Outcome::Refused(Refusal::ProjectHasSessions);
    // The project's own folder alone, so only a session there refuses it.
    let bare = |sessions: &[SessionRow]| {
        let mut existing = existing();
        existing.workspaces.truncate(1);
        existing.sessions.extend(sessions.iter().cloned());
        State::restored(existing)
    };
    let isolated = |sessions: &[SessionRow]| {
        let mut existing = existing();
        existing.sessions.extend(sessions.iter().cloned());
        State::restored(existing)
    };

    // Stored, started in Ersa.
    let state = isolated(&[row("s1", W)]);
    assert_eq!(refused_unchanged(&state, remove_workspace(W)), workspace());
    let state = bare(&[row("s1", ROOT)]);
    assert_eq!(refused_unchanged(&state, remove_project()), project());
    // Brought in, its row holding the backend's record.
    let state = isolated(&[row_for_record("s1", W)]);
    assert_eq!(refused_unchanged(&state, remove_workspace(W)), workspace());
    let state = bare(&[row_for_record("s1", ROOT)]);
    assert_eq!(refused_unchanged(&state, remove_project()), project());

    // Arriving: admitted, its row not stored yet, a bring-in's included.
    let mut state = world();
    command(&mut state, create_session(W, "s1"));
    assert_eq!(refused_unchanged(&state, remove_workspace(W)), workspace());
    let mut state = world();
    command(&mut state, bring_in(W));
    command(&mut state, store_brought_in(W, "s1"));
    assert_eq!(refused_unchanged(&state, remove_workspace(W)), workspace());
    let mut state = bare(&[]);
    command(&mut state, create_session(ROOT, "s1"));
    assert_eq!(refused_unchanged(&state, remove_project()), project());

    // Starting, running and winding down: refused throughout, and still
    // once Core has let go of the run.
    let mut state = isolated(&[row("s1", W)]);
    command(&mut state, begin_start("s1"));
    assert_eq!(refused_unchanged(&state, remove_workspace(W)), workspace());
    command(&mut state, launch("s1"));
    assert_eq!(refused_unchanged(&state, remove_workspace(W)), workspace());
    report(&mut state, run_ending("s1"));
    assert_eq!(refused_unchanged(&state, remove_workspace(W)), workspace());
    step(&mut state, run_ended("s1"));
    report(&mut state, Report::Ended(Operation::Exclusive("s1".into())));
    assert_eq!(refused_unchanged(&state, remove_workspace(W)), workspace());
    assert!(state.row("s1").is_some());

    // Gone, by its own removal: the workspace is removed, and then the
    // project, with nothing forgotten.
    report(
        &mut state,
        Report::SessionGone {
            session: "s1".into(),
        },
    );
    assert_eq!(
        command(&mut state, remove_workspace(W)),
        admitted(Operation::RemoveWorkspace(W.into()))
    );
    report(
        &mut state,
        Report::WorkspaceRemoved {
            workspace: W.into(),
        },
    );
    assert_eq!(
        command(&mut state, remove_project()),
        admitted(Operation::RemoveProject(P.into()))
    );
}
#[test]
fn a_workspace_being_made_or_removed_is_busy_for_a_removal() {
    let mut state = world();
    command(&mut state, remove_workspace(W));
    assert_eq!(
        command(&mut state, remove_workspace(W)),
        Outcome::Refused(Refusal::WorkspaceBusy)
    );
    command(
        &mut state,
        Command::CreateWorkspace {
            project: P.into(),
            workspace: "w2".into(),
        },
    );
    assert_eq!(
        command(&mut state, remove_workspace("w2")),
        Outcome::Refused(Refusal::WorkspaceBusy)
    );
    assert_eq!(
        command(&mut state, remove_workspace(ROOT)),
        Outcome::Refused(Refusal::RootWorkspace)
    );
    assert_eq!(
        command(&mut state, remove_workspace("w9")),
        Outcome::Refused(Refusal::NoWorkspace)
    );
}

// -- What a refused or failed removal leaves (PROTO-CORE-API-R94) ----------

// verifies: PROTO-CORE-API-R94
#[test]
fn a_removal_git_refuses_puts_back_the_state_it_replaced() {
    let mut state = world();
    command(&mut state, remove_workspace(W));
    assert_eq!(
        phase(&state, W),
        Some(WorkspacePhase::Removing {
            replaced: Replaced::Ready
        })
    );
    report(
        &mut state,
        Report::WorkspaceRemovalRefused {
            workspace: W.into(),
        },
    );
    assert_eq!(phase(&state, W), Some(WorkspacePhase::Ready));
}

// verifies: PROTO-CORE-API-R94
#[test]
fn an_error_mark_set_before_a_removal_is_admitted_stays_when_git_refuses() {
    let mut state = world();
    // As `session.delete` marks a workspace whose files it takes.
    report(
        &mut state,
        Report::WorkspaceErrored {
            workspace: W.into(),
        },
    );
    command(&mut state, remove_workspace(W));
    report(
        &mut state,
        Report::WorkspaceRemovalRefused {
            workspace: W.into(),
        },
    );
    assert_eq!(phase(&state, W), Some(WorkspacePhase::Error));
    assert_eq!(
        command(&mut state, create_session(W, "s1")),
        Outcome::Refused(Refusal::WorkspaceNotReady)
    );
}

// verifies: PROTO-CORE-API-R94
#[test]
fn an_error_mark_set_while_a_removal_holds_the_workspace_stays_when_it_is_refused() {
    let mut state = world();
    // A report fits any state: one that marks the workspace while the
    // removal holds it is kept, though no delete is admitted meanwhile.
    command(&mut state, remove_workspace(W));
    report(
        &mut state,
        Report::WorkspaceErrored {
            workspace: W.into(),
        },
    );
    assert_eq!(
        phase(&state, W),
        Some(WorkspacePhase::Removing {
            replaced: Replaced::Error
        })
    );
    report(
        &mut state,
        Report::WorkspaceRemovalRefused {
            workspace: W.into(),
        },
    );
    assert_eq!(phase(&state, W), Some(WorkspacePhase::Error));
}

#[test]
fn a_removal_that_fails_leaves_the_workspace_in_error_and_removable() {
    let mut state = world();
    command(&mut state, remove_workspace(W));
    report(
        &mut state,
        Report::WorkspaceRemovalFailed {
            workspace: W.into(),
        },
    );
    assert_eq!(phase(&state, W), Some(WorkspacePhase::Error));
    assert_eq!(
        command(&mut state, remove_workspace(W)),
        admitted(Operation::RemoveWorkspace(W.into()))
    );
    assert_eq!(
        phase(&state, W),
        Some(WorkspacePhase::Removing {
            replaced: Replaced::Error
        })
    );
}

// -- Making a workspace ----------------------------------------------------

#[test]
fn a_workspace_takes_sessions_only_once_it_is_ready() {
    let mut state = world();
    let made = Command::CreateWorkspace {
        project: P.into(),
        workspace: "w2".into(),
    };
    assert_eq!(
        command(&mut state, made),
        admitted(Operation::CreateWorkspace("w2".into()))
    );
    assert_eq!(
        command(&mut state, create_session("w2", "s1")),
        Outcome::Refused(Refusal::WorkspaceNotReady)
    );
    report(
        &mut state,
        Report::WorkspaceReady {
            workspace: "w2".into(),
        },
    );
    assert_eq!(
        command(&mut state, create_session("w2", "s1")),
        admitted(Operation::CreateSession("s1".into()))
    );
}

#[test]
fn a_workspace_whose_making_failed_is_gone_or_kept_in_error() {
    let mut state = world();
    for (id, kept) in [("w2", false), ("w3", true)] {
        command(
            &mut state,
            Command::CreateWorkspace {
                project: P.into(),
                workspace: id.into(),
            },
        );
        report(
            &mut state,
            Report::WorkspaceCreateFailed {
                workspace: id.into(),
                kept,
            },
        );
    }
    assert_eq!(phase(&state, "w2"), None);
    assert_eq!(phase(&state, "w3"), Some(WorkspacePhase::Error));
}

// -- Projects ---------------------------------------------------------------

// verifies: ARCH-CORE-R17
#[test]
fn a_second_add_of_a_folder_is_held_then_refused_with_the_first_ones_project() {
    let mut state = State::default();
    assert_eq!(
        command(&mut state, add_project("p1")),
        admitted(Operation::AddProject("p1".into()))
    );
    assert_eq!(command(&mut state, add_project("p2")), Outcome::Held);
    assert_eq!(state.held().len(), 1);

    let stored = step(
        &mut state,
        Input::Report(Report::ProjectStored {
            project: "p1".into(),
        }),
    );
    assert_eq!(stored.outcome, Outcome::Noted);
    assert_eq!(
        stored.released,
        [(
            0,
            Outcome::Refused(Refusal::AlreadyProject {
                existing: "p1".into()
            })
        )]
    );
    assert!(state.held().is_empty());
    assert_eq!(phase(&state, ROOT), Some(WorkspacePhase::Ready));
}

// verifies: ARCH-CORE-R17
#[test]
fn a_held_add_is_admitted_when_the_first_ends_without_storing_its_project() {
    let mut state = State::default();
    command(&mut state, add_project("p1"));
    command(&mut state, add_project("p2"));
    let ended = step(
        &mut state,
        Input::Report(Report::Ended(Operation::AddProject("p1".into()))),
    );
    assert_eq!(
        ended.released,
        [(0, admitted(Operation::AddProject("p2".into())))]
    );
    assert!(state.project("p1").is_none());
    assert_eq!(
        state.project("p2").map(|p| p.phase),
        Some(ProjectPhase::Adding)
    );
}

// verifies: ARCH-CORE-R17
#[test]
fn a_request_about_a_project_whose_add_has_not_reported_waits_for_it() {
    // The project's rows may be stored, and listed, before its add reports.
    let mut state = State::default();
    command(&mut state, add_project(P));
    let made = Command::CreateWorkspace {
        project: P.into(),
        workspace: W.into(),
    };
    assert_eq!(command(&mut state, made), Outcome::Held);
    assert_eq!(
        command(&mut state, create_session(ROOT, "s1")),
        Outcome::Held
    );
    assert_eq!(command(&mut state, remove_project()), Outcome::Held);

    // Answered in the order they arrived: the workspace and the session
    // are admitted, so the removal is refused for the session.
    let stored = step(
        &mut state,
        Input::Report(Report::ProjectStored { project: P.into() }),
    );
    assert_eq!(
        stored.released,
        [
            (0, admitted(Operation::CreateWorkspace(W.into()))),
            (1, admitted(Operation::CreateSession("s1".into()))),
            (2, Outcome::Refused(Refusal::ProjectHasSessions)),
        ]
    );

    // An add that ends with nothing stored answers them as for no project.
    let mut state = State::default();
    command(&mut state, add_project(P));
    command(&mut state, create_session(ROOT, "s1"));
    command(&mut state, remove_project());
    let ended = step(
        &mut state,
        Input::Report(Report::Ended(Operation::AddProject(P.into()))),
    );
    assert_eq!(
        ended.released,
        [
            (0, Outcome::Refused(Refusal::NoWorkspace)),
            (1, Outcome::Refused(Refusal::NoProject)),
        ]
    );
    assert!(state.workspace(ROOT).is_none());
}

#[test]
fn a_project_removal_is_refused_for_sessions_in_its_folder_before_its_workspaces() {
    let mut state = world();
    // An isolated workspace alone.
    assert_eq!(
        command(&mut state, remove_project()),
        Outcome::Refused(Refusal::ProjectHasWorkspaces)
    );
    // With a session in the project's own folder too, that is the answer.
    command(&mut state, create_session(ROOT, "s1"));
    assert_eq!(
        command(&mut state, remove_project()),
        Outcome::Refused(Refusal::ProjectHasSessions)
    );
}

/// The world without its isolated workspace: a project that can be removed.
fn bare_project() -> State {
    let mut existing = existing();
    existing.workspaces.truncate(1);
    State::restored(existing)
}

// verifies: ARCH-CORE-R14
#[test]
fn a_project_removal_admitted_first_decides_a_session_and_holds_a_workspace() {
    let mut state = bare_project();
    assert_eq!(
        command(&mut state, remove_project()),
        admitted(Operation::RemoveProject(P.into()))
    );
    // A session in its folder is refused as busy.
    assert_eq!(
        command(&mut state, create_session(ROOT, "s1")),
        Outcome::Refused(Refusal::WorkspaceHeld)
    );
    // A second removal is busy, and a new workspace waits for the first.
    assert_eq!(
        command(&mut state, remove_project()),
        Outcome::Refused(Refusal::ProjectBusy {
            root: Some(ROOT.into())
        })
    );
    let made = Command::CreateWorkspace {
        project: P.into(),
        workspace: "w2".into(),
    };
    assert_eq!(command(&mut state, made), Outcome::Held);

    let removed = step(
        &mut state,
        Input::Report(Report::ProjectRemoved { project: P.into() }),
    );
    assert_eq!(
        removed.released,
        [(0, Outcome::Refused(Refusal::NoProject))]
    );
    assert!(state.project(P).is_none());
    assert!(state.workspace(ROOT).is_none());
}

// verifies: ARCH-CORE-R14
#[test]
fn a_workspace_or_session_admitted_first_refuses_the_projects_removal() {
    let mut state = bare_project();
    command(
        &mut state,
        Command::CreateWorkspace {
            project: P.into(),
            workspace: "w2".into(),
        },
    );
    // Counted while it is still being made.
    assert_eq!(
        command(&mut state, remove_project()),
        Outcome::Refused(Refusal::ProjectHasWorkspaces)
    );

    let mut state = bare_project();
    command(&mut state, create_session(ROOT, "s1"));
    assert_eq!(
        command(&mut state, remove_project()),
        Outcome::Refused(Refusal::ProjectHasSessions)
    );
}

#[test]
fn a_project_removal_that_is_refused_lets_a_held_workspace_be_made() {
    let mut state = bare_project();
    command(&mut state, remove_project());
    command(
        &mut state,
        Command::CreateWorkspace {
            project: P.into(),
            workspace: "w2".into(),
        },
    );
    let refused = step(
        &mut state,
        Input::Report(Report::ProjectRemovalRefused { project: P.into() }),
    );
    assert_eq!(
        refused.released,
        [(0, admitted(Operation::CreateWorkspace("w2".into())))]
    );
    assert_eq!(phase(&state, "w2"), Some(WorkspacePhase::Creating));
}

// -- A delete's reports -----------------------------------------------------

#[test]
fn a_finished_delete_takes_its_workspace_only_once_no_session_is_in_it() {
    let mut state = world();
    command(&mut state, create_session(W, "s1"));
    let deleted = Report::WorkspaceDeleted {
        workspace: W.into(),
    };
    assert_eq!(report(&mut state, deleted.clone()), Outcome::Stale);
    report(
        &mut state,
        Report::SessionGone {
            session: "s1".into(),
        },
    );
    assert_eq!(report(&mut state, deleted), Outcome::Noted);
    assert!(state.workspace(W).is_none());
}

// -- A delete's hold on its workspace, and a session's removal --------------

fn delete_session(session: &str) -> Command {
    Command::DeleteSession {
        session: session.into(),
    }
}

fn remove_session(session: &str) -> Command {
    Command::RemoveSession {
        session: session.into(),
    }
}

// -- A session's row (ARCH-CORE-R14) ----------------------------------------

const SECTION: &str = "sec1";

/// One of each kind of write to a session's row.
fn writes(_session: &str) -> Vec<RowChange> {
    vec![
        RowChange::Archived(true),
        RowChange::Arranged {
            pinned: Some(true),
            section: Some(Some(SECTION.into())),
            unseen: None,
            detach: false,
        },
        RowChange::Deleting(Deleting::Running),
        RowChange::Mode("plan".into()),
        RowChange::BackendId("b-1".into()),
        RowChange::Requested {
            setting: Setting::Effort,
            value: "high".into(),
            at: "2026-11-16T09:00:00Z".into(),
        },
        RowChange::ForkLinkCleared,
    ]
}

fn wrote(state: &mut State, session: &str, change: RowChange) -> Outcome {
    let session = session.into();
    report(state, Report::RowWritten { session, change })
}

// verifies: ARCH-CORE-R14
#[test]
fn a_session_s_row_enters_the_state_when_it_is_stored_and_leaves_with_the_session() {
    let mut state = world();
    command(&mut state, create_session(W, "s1"));
    assert_eq!(state.row("s1"), None);
    // Only the row of the session that was admitted, in its workspace.
    assert_eq!(report(&mut state, stored_in(ROOT, "s1")), Outcome::Stale);
    assert_eq!(state.row("s1"), None);
    assert_eq!(report(&mut state, session_stored("s1")), Outcome::Noted);
    assert_eq!(state.row("s1"), Some(&row("s1", W)));

    // A second report never replaces it.
    wrote(&mut state, "s1", RowChange::Archived(true));
    assert_eq!(report(&mut state, session_stored("s1")), Outcome::Stale);
    assert!(state.row("s1").is_some_and(|row| row.archived));

    let gone = Report::SessionGone {
        session: "s1".into(),
    };
    assert_eq!(report(&mut state, gone), Outcome::Noted);
    assert_eq!(state.row("s1"), None);

    // What the store held when Core started is there from the start, an
    // archived one included, and no removal of its workspace takes it
    // (FLOW-RESUME-SESSION-R28).
    let mut stored = existing();
    let mut archived = row("s2", W);
    archived.archived = true;
    stored.sessions.push(archived.clone());
    let mut state = State::restored(stored);
    assert_eq!(state.row("s2"), Some(&archived));
    assert_eq!(
        command(&mut state, remove_workspace(W)),
        Outcome::Refused(Refusal::WorkspaceHasSessions)
    );
    assert_eq!(state.row("s2"), Some(&archived));
}

// verifies: ARCH-CORE-R14
#[test]
fn each_write_changes_the_row_it_names_and_no_other() {
    let mut state = world_with(&["s1", "s2"]);
    let untouched = row("s2", W);
    let mut expected = row("s1", W);

    assert_eq!(
        wrote(&mut state, "s1", RowChange::Archived(true)),
        Outcome::Noted
    );
    expected.archived = true;
    assert_eq!(state.row("s1"), Some(&expected));

    // Arranging changes only what is given.
    let pin = RowChange::Arranged {
        pinned: Some(true),
        section: None,
        unseen: None,
        detach: false,
    };
    wrote(&mut state, "s1", pin);
    expected.pinned = true;
    assert_eq!(state.row("s1"), Some(&expected));
    let into_section = RowChange::Arranged {
        pinned: None,
        section: Some(Some(SECTION.into())),
        unseen: None,
        detach: false,
    };
    wrote(&mut state, "s1", into_section);
    expected.section_id = Some(SECTION.into());
    assert_eq!(state.row("s1"), Some(&expected));
    let unpin = RowChange::Arranged {
        pinned: Some(false),
        section: None,
        unseen: None,
        detach: false,
    };
    wrote(&mut state, "s1", unpin);
    expected.pinned = false;
    assert_eq!(state.row("s1"), Some(&expected));
    let out_of_it = RowChange::Arranged {
        pinned: Some(true),
        section: Some(None),
        unseen: None,
        detach: false,
    };
    wrote(&mut state, "s1", out_of_it);
    (expected.pinned, expected.section_id) = (true, None);
    assert_eq!(state.row("s1"), Some(&expected));
    let mark_unseen = RowChange::Arranged {
        pinned: None,
        section: None,
        unseen: Some(true),
        detach: false,
    };
    wrote(&mut state, "s1", mark_unseen);
    expected.unseen = true;
    assert_eq!(state.row("s1"), Some(&expected));
    let mark_seen = RowChange::Arranged {
        pinned: None,
        section: None,
        unseen: Some(false),
        detach: false,
    };
    wrote(&mut state, "s1", mark_seen);
    expected.unseen = false;
    assert_eq!(state.row("s1"), Some(&expected));

    wrote(&mut state, "s1", RowChange::Deleting(Deleting::Running));
    expected.deleting = Some(Deleting::Running);
    assert_eq!(state.row("s1"), Some(&expected));
    wrote(&mut state, "s1", RowChange::Deleting(Deleting::Failed));
    expected.deleting = Some(Deleting::Failed);
    assert_eq!(state.row("s1"), Some(&expected));

    wrote(&mut state, "s1", RowChange::Mode("plan".into()));
    expected.mode = Some("plan".into());
    wrote(&mut state, "s1", RowChange::BackendId("b-1".into()));
    expected.backend_session_id = Some("b-1".into());
    assert_eq!(state.row("s1"), Some(&expected));

    // Each value Core gave the backend, with its own time.
    for (setting, value, at) in [
        (Setting::Model, "opus", "t2"),
        (Setting::Effort, "high", "t3"),
        (Setting::PermissionMode, "plan", "t4"),
    ] {
        let (value, at) = (value.to_string(), at.to_string());
        wrote(
            &mut state,
            "s1",
            RowChange::Requested { setting, value, at },
        );
    }
    (expected.model, expected.model_at) = (Some("opus".into()), Some("t2".into()));
    (expected.effort, expected.effort_at) = (Some("high".into()), Some("t3".into()));
    expected.permission_mode = Some("plan".into());
    expected.permission_mode_at = Some("t4".into());
    assert_eq!(state.row("s1"), Some(&expected));

    // A fork's link to what it was copied from.
    let mut stored = existing();
    let mut fork = row("s3", W);
    fork.forked_from = Some("b-0".into());
    fork.forked_through = Some("m-9".into());
    stored.sessions.push(fork);
    let mut forked = State::restored(stored);
    wrote(&mut forked, "s3", RowChange::ForkLinkCleared);
    assert_eq!(forked.row("s3"), Some(&row("s3", W)));

    wrote(&mut state, "s1", RowChange::Archived(false));
    expected.archived = false;
    assert_eq!(state.row("s1"), Some(&expected));
    assert_eq!(state.row("s2"), Some(&untouched));
}

// verifies: ARCH-CORE-R14
#[test]
fn a_write_for_a_session_that_is_gone_or_not_stored_yet_is_stale_and_keeps_nothing() {
    let mut state = world_with(&["s1"]);
    command(&mut state, create_session(W, "s2"));
    let before = state.clone();
    for session in ["s2", "s9"] {
        for change in writes(session) {
            assert_eq!(wrote(&mut state, session, change), Outcome::Stale);
        }
    }
    assert_eq!(state, before);

    // Gone since: the row does not come back with a late write.
    let gone = Report::SessionGone {
        session: "s1".into(),
    };
    report(&mut state, gone);
    let before = state.clone();
    assert_eq!(
        wrote(&mut state, "s1", RowChange::Archived(true)),
        Outcome::Stale
    );
    assert_eq!(state, before);
}

// verifies: PROTO-CORE-API-R39
#[test]
fn a_section_that_is_removed_leaves_every_row_that_named_it_and_no_other() {
    let mut stored = existing();
    for (id, section) in [("s1", Some(SECTION)), ("s2", Some("sec2")), ("s3", None)] {
        let mut row = row(id, W);
        row.section_id = section.map(str::to_string);
        row.pinned = true;
        stored.sessions.push(row);
    }
    let mut also = row("s4", ROOT);
    also.section_id = Some(SECTION.into());
    stored.sessions.push(also);
    stored.sections = vec![SECTION.into(), "sec2".into()];
    let mut state = State::restored(stored);

    let removed = Report::SectionRemoved {
        section: SECTION.into(),
    };
    // Said only by a removal under way: before one, it changes nothing.
    let before = state.clone();
    assert_eq!(report(&mut state, removed.clone()), Outcome::Stale);
    assert_eq!(state, before);
    command(&mut state, remove_section(SECTION));
    assert_eq!(report(&mut state, removed), Outcome::Noted);
    assert_eq!(state.section(SECTION), None);
    assert_eq!(state.section("sec2"), Some(SectionPhase::Present));
    let section = |state: &State, id: &str| state.row(id).and_then(|row| row.section_id.clone());
    assert_eq!(section(&state, "s1"), None);
    assert_eq!(section(&state, "s4"), None);
    assert_eq!(section(&state, "s2"), Some("sec2".into()));
    assert_eq!(section(&state, "s3"), None);
    // Nothing else about a row changes.
    assert!(state.row("s1").is_some_and(|row| row.pinned));
}

// -- Archive, arrange and sections (ARCH-CORE-R14) --------------------------

fn archive(session: &str) -> Command {
    Command::Archive {
        session: session.into(),
    }
}

fn arrange(session: &str, section: Option<&str>) -> Command {
    Command::Arrange {
        session: session.into(),
        section: section.map(str::to_string),
    }
}

fn remove_section(section: &str) -> Command {
    Command::RemoveSection {
        section: section.into(),
    }
}

/// A `session.send` from a sender that can start the session again.
fn send(session: &str) -> Command {
    Command::Send {
        session: session.into(),
        resumes: true,
    }
}

/// One from a sender that cannot.
fn send_to_running(session: &str) -> Command {
    Command::Send {
        session: session.into(),
        resumes: false,
    }
}

fn fork(session: &str) -> Command {
    Command::Fork {
        session: session.into(),
    }
}

fn forking(state: &State, session: &str) -> bool {
    state.session(session).is_some_and(|entry| entry.forking)
}

fn interrupt(session: &str) -> Command {
    Command::Interrupt {
        session: session.into(),
    }
}

fn await_send(session: &str, until: SendIs) -> Command {
    Command::AwaitSend {
        session: session.into(),
        until,
    }
}

fn stage(state: &mut State, session: &str, stage: SendStage) -> Outcome {
    let session = session.into();
    report(state, Report::SendStage { session, stage })
}

fn sending(state: &State, session: &str) -> Option<Sending> {
    state.session(session).and_then(|entry| entry.send)
}

fn ended(state: &mut State, operation: Operation) -> ersa_core::admission::Step {
    step(state, Input::Report(Report::Ended(operation)))
}

/// [`world_with`], and the section [`SECTION`].
fn world_with_section(sessions: &[&str]) -> State {
    let mut existing = existing();
    for session in sessions {
        existing.sessions.push(row(session, W));
    }
    existing.sections.push(SECTION.into());
    State::restored(existing)
}

// verifies: ARCH-CORE-R16
#[test]
fn two_archives_at_once_both_have_their_turn() {
    let mut state = world_with(&["s1"]);
    let archiving = admitted(Operation::Archive("s1".into()));
    assert_eq!(command(&mut state, archive("s1")), archiving);
    // The second waits for the first, as any exclusive operation does, and
    // so does anything else asked of the session meanwhile.
    assert_eq!(command(&mut state, archive("s1")), Outcome::Held);
    assert_eq!(command(&mut state, begin_exclusive("s1")), Outcome::Held);
    wrote(&mut state, "s1", RowChange::Archived(true));

    // The first ends: the second has its turn, and finds the session
    // archived.
    let first = ended(&mut state, Operation::Archive("s1".into()));
    assert_eq!(first.released, [(0, archiving.clone())]);
    assert!(state.row("s1").is_some_and(|row| row.archived));
    let second = ended(&mut state, Operation::Archive("s1".into()));
    let other = admitted(Operation::Exclusive("s1".into()));
    assert_eq!(second.released, [(0, other)]);
    ended(&mut state, Operation::Exclusive("s1".into()));
    assert!(!exclusive(&state, "s1"));
    assert!(state.held().is_empty());

    // An archive of a session that is gone is refused.
    assert_eq!(
        command(&mut state, archive("s9")),
        Outcome::Refused(Refusal::NoSession)
    );
}

// verifies: ARCH-CORE-R16
#[test]
fn an_operation_s_end_ends_only_its_own_kind() {
    let mut state = world_with(&["s1"]);
    command(&mut state, archive("s1"));
    let before = state.clone();
    for other in [
        Operation::Exclusive("s1".into()),
        Operation::Arrange("s1".into()),
    ] {
        assert_eq!(ended(&mut state, other).outcome, Outcome::Stale);
    }
    assert_eq!(state, before);
    assert_eq!(
        ended(&mut state, Operation::Archive("s1".into())).outcome,
        Outcome::Noted
    );

    command(&mut state, arrange("s1", None));
    let before = state.clone();
    for other in [
        Operation::Exclusive("s1".into()),
        Operation::Archive("s1".into()),
    ] {
        assert_eq!(ended(&mut state, other).outcome, Outcome::Stale);
    }
    assert_eq!(state, before);
    assert_eq!(
        ended(&mut state, Operation::Arrange("s1".into())).outcome,
        Outcome::Noted
    );
    assert!(!exclusive(&state, "s1"));
}

// verifies: PROTO-CORE-API-R85
#[test]
fn a_send_is_refused_while_an_archive_is_under_way_or_waiting_its_turn() {
    let mut state = world_with(&["s1", "s2"]);
    let sent = |state: &mut State, session: &str| {
        let admitted = command(state, send(session));
        ended(state, Operation::Send(session.into()));
        admitted
    };
    let may_go = admitted(Operation::Send("s1".into()));
    assert_eq!(sent(&mut state, "s1"), may_go);

    // An archive waiting its turn, here behind a view being opened, already
    // refuses a send: none starts only to be stopped by the archive.
    command(&mut state, begin_exclusive("s1"));
    assert_eq!(sent(&mut state, "s1"), may_go);
    assert_eq!(command(&mut state, archive("s1")), Outcome::Held);
    assert!(state.being_archived("s1"));
    let refused = Outcome::Refused(Refusal::BeingArchived);
    assert_eq!(command(&mut state, send("s1")), refused);
    assert_eq!(sending(&state, "s1"), None);
    // Another session's sends go on.
    assert_eq!(
        sent(&mut state, "s2"),
        admitted(Operation::Send("s2".into()))
    );
    assert!(!state.being_archived("s2"));

    // Under way: still refused.
    let opened = ended(&mut state, Operation::Exclusive("s1".into()));
    assert_eq!(
        opened.released,
        [(0, admitted(Operation::Archive("s1".into())))]
    );
    assert_eq!(command(&mut state, send("s1")), refused);

    // Over, and not archived after all: a send may go.
    ended(&mut state, Operation::Archive("s1".into()));
    assert!(!state.being_archived("s1"));
    assert_eq!(sent(&mut state, "s1"), may_go);

    // An unarchive, or any other exclusive operation, refuses no send.
    command(&mut state, begin_exclusive("s1"));
    assert_eq!(sent(&mut state, "s1"), may_go);
}

// -- The send slot (ARCH-CORE-R14) ------------------------------------------

// verifies: ARCH-CORE-R14
// verifies: ARCH-CORE-R16
#[test]
fn a_second_send_is_refused_while_one_holds_the_slot() {
    let mut state = world_with(&["s1", "s2"]);
    let first = admitted(Operation::Send("s1".into()));
    assert_eq!(command(&mut state, send("s1")), first);
    let checking = Sending {
        stage: SendStage::Checking,
        canceled: false,
    };
    assert_eq!(sending(&state, "s1"), Some(checking));

    // One at a time: refused, never queued, and nothing changes.
    let before = state.clone();
    let in_progress = Outcome::Refused(Refusal::SendInProgress);
    assert_eq!(command(&mut state, send("s1")), in_progress);
    assert_eq!(state, before);
    // Another session has a slot of its own.
    assert_eq!(
        command(&mut state, send("s2")),
        admitted(Operation::Send("s2".into()))
    );

    // Through its stages, each once and in order.
    assert_eq!(stage(&mut state, "s1", SendStage::Checking), Outcome::Stale);
    assert_eq!(stage(&mut state, "s1", SendStage::Starting), Outcome::Noted);
    assert_eq!(stage(&mut state, "s1", SendStage::Starting), Outcome::Stale);
    assert_eq!(command(&mut state, send("s1")), in_progress);
    assert_eq!(
        stage(&mut state, "s1", SendStage::HandingOver),
        Outcome::Noted
    );
    assert_eq!(stage(&mut state, "s1", SendStage::Starting), Outcome::Stale);
    assert_eq!(
        stage(&mut state, "s1", SendStage::HandingOver),
        Outcome::Stale
    );
    assert_eq!(command(&mut state, send("s1")), in_progress);

    // However it ends, the slot is free, and only once.
    assert_eq!(
        ended(&mut state, Operation::Send("s1".into())).outcome,
        Outcome::Noted
    );
    assert_eq!(sending(&state, "s1"), None);
    assert_eq!(
        ended(&mut state, Operation::Send("s1".into())).outcome,
        Outcome::Stale
    );
    assert_eq!(command(&mut state, send("s1")), first);
    // A stage reported for a session with no send is stale.
    ended(&mut state, Operation::Send("s1".into()));
    assert_eq!(stage(&mut state, "s1", SendStage::Starting), Outcome::Stale);
}

// verifies: PROTO-CORE-API-R25
#[test]
fn an_interrupt_cancels_a_send_or_finds_it_handed_over_never_both() {
    let no_send = Outcome::Refused(Refusal::NoSendToCancel);

    // The interrupt first: the send is cancelled, and is not handed over.
    for started in [false, true] {
        let mut state = world_with(&["s1"]);
        assert_eq!(command(&mut state, interrupt("s1")), no_send);
        command(&mut state, send("s1"));
        if started {
            stage(&mut state, "s1", SendStage::Starting);
        }
        assert_eq!(command(&mut state, interrupt("s1")), Outcome::Done);
        assert!(sending(&state, "s1").is_some_and(|send| send.canceled));
        let before = state.clone();
        assert_eq!(
            stage(&mut state, "s1", SendStage::HandingOver),
            Outcome::Stale
        );
        assert_eq!(state, before);
        // A second interrupt of it is the same answer.
        assert_eq!(command(&mut state, interrupt("s1")), Outcome::Done);
        // Stopped, its slot is free, and a new send is not cancelled.
        ended(&mut state, Operation::Send("s1".into()));
        command(&mut state, send("s1"));
        assert!(sending(&state, "s1").is_some_and(|send| !send.canceled));
    }

    // The hand-over first: the interrupt finds no send to cancel, and goes
    // on to the turn.
    let mut state = world_with(&["s1"]);
    command(&mut state, send("s1"));
    assert_eq!(
        stage(&mut state, "s1", SendStage::HandingOver),
        Outcome::Noted
    );
    let before = state.clone();
    assert_eq!(command(&mut state, interrupt("s1")), no_send);
    assert_eq!(state, before);
    assert!(sending(&state, "s1").is_some_and(|send| !send.canceled));

    // A session that is gone has none.
    assert_eq!(
        command(&mut state, interrupt("s9")),
        Outcome::Refused(Refusal::NoSession)
    );
}

// verifies: ARCH-CORE-R14
#[test]
fn a_send_is_told_why_it_may_not_go_in_one_order() {
    let refused = |state: &mut State, command_: Command| match command(state, command_) {
        Outcome::Refused(refusal) => refusal,
        other => panic!("not refused: {other:?}"),
    };
    // Every reason at once, taken away one at a time.
    let mut state = world_with(&["s1"]);
    command(&mut state, delete_session("s1"));
    wrote(&mut state, "s1", RowChange::Deleting(Deleting::Failed));
    wrote(&mut state, "s1", RowChange::Archived(true));
    command(&mut state, begin_exclusive("s1"));
    command(&mut state, archive("s1"));
    command(&mut state, send_to_running("s1"));
    assert_eq!(sending(&state, "s1"), None);

    // Its own delete has its workspace.
    assert_eq!(refused(&mut state, send("s1")), Refusal::WorkspaceHeld);
    ended(&mut state, Operation::DeleteSession("s1".into()));
    // It is marked deleting.
    assert_eq!(refused(&mut state, send("s1")), Refusal::SessionDeleting);

    // Without the mark: being archived comes before archived, and archived
    // before not running, so nothing resumes an archived session.
    let mut state = world_with(&["s1"]);
    wrote(&mut state, "s1", RowChange::Archived(true));
    command(&mut state, begin_exclusive("s1"));
    command(&mut state, archive("s1"));
    assert_eq!(
        refused(&mut state, send_to_running("s1")),
        Refusal::BeingArchived
    );
    ended(&mut state, Operation::Exclusive("s1".into()));
    ended(&mut state, Operation::Archive("s1".into()));
    assert_eq!(
        refused(&mut state, send_to_running("s1")),
        Refusal::Archived
    );
    assert_eq!(refused(&mut state, send("s1")), Refusal::Archived);
    wrote(&mut state, "s1", RowChange::Archived(false));

    // Stopped: only a sender that can start it again may send.
    assert_eq!(
        refused(&mut state, send_to_running("s1")),
        Refusal::NotRunning
    );
    // Not running comes before a send already under way.
    command(&mut state, send("s1"));
    assert_eq!(
        refused(&mut state, send_to_running("s1")),
        Refusal::NotRunning
    );
    assert_eq!(refused(&mut state, send("s1")), Refusal::SendInProgress);
    ended(&mut state, Operation::Send("s1".into()));

    // Running, or ending (the start the send asks for waits for that): any
    // sender.
    command(&mut state, launch("s1"));
    assert_eq!(
        command(&mut state, send_to_running("s1")),
        admitted(Operation::Send("s1".into()))
    );
    ended(&mut state, Operation::Send("s1".into()));
    report(&mut state, run_ending("s1"));
    assert_eq!(
        command(&mut state, send_to_running("s1")),
        admitted(Operation::Send("s1".into()))
    );

    // A session that is gone, or whose row is not stored yet.
    assert_eq!(refused(&mut state, send("s9")), Refusal::NoSession);
    command(&mut state, create_session(W, "s2"));
    assert_eq!(refused(&mut state, send("s2")), Refusal::NoSession);
    // Another session's delete in the same workspace refuses no send here.
    let mut state = world_with(&["s1", "s2"]);
    command(&mut state, delete_session("s2"));
    assert_eq!(
        command(&mut state, send("s1")),
        admitted(Operation::Send("s1".into()))
    );
}

// verifies: PROTO-CORE-API-R90
#[test]
fn a_waiting_send_s_reporter_hears_of_a_send_that_takes_the_slot_and_of_its_end() {
    let mut state = world_with(&["s1", "s2"]);
    // No send has the slot: "free" is so already, "taken" waits.
    assert_eq!(
        command(&mut state, await_send("s1", SendIs::Free)),
        Outcome::Done
    );
    assert_eq!(
        command(&mut state, await_send("s1", SendIs::Taken)),
        Outcome::Held
    );
    // Another session's send is not this one's.
    command(&mut state, send("s2"));
    assert_eq!(state.held().len(), 1);

    // A send takes the slot: the reporter hears of it in that step, however
    // short the send turns out to be.
    let taken = step(&mut state, Input::Command(send("s1")));
    assert_eq!(taken.outcome, admitted(Operation::Send("s1".into())));
    assert_eq!(taken.released, [(0, Outcome::Done)]);
    assert_eq!(
        command(&mut state, await_send("s1", SendIs::Taken)),
        Outcome::Done
    );

    // And then waits for it to end, however it ends.
    assert_eq!(
        command(&mut state, await_send("s1", SendIs::Free)),
        Outcome::Held
    );
    stage(&mut state, "s1", SendStage::HandingOver);
    assert_eq!(state.held().len(), 1);
    let freed = ended(&mut state, Operation::Send("s1".into()));
    assert_eq!(freed.released, [(0, Outcome::Done)]);
    assert!(state.held().is_empty());

    // A session that goes while its reporter waits: there is nothing to
    // report for.
    command(&mut state, await_send("s1", SendIs::Taken));
    let gone = Report::SessionGone {
        session: "s1".into(),
    };
    let went = step(&mut state, Input::Report(gone));
    assert_eq!(went.released, [(0, Outcome::Refused(Refusal::NoSession))]);
}

// verifies: PROTO-CORE-API-R25
#[test]
fn a_send_hears_in_admission_that_it_was_cancelled() {
    let cancelled = || await_send("s1", SendIs::Cancelled);
    let no_send = Outcome::Refused(Refusal::NoSendToCancel);
    let mut state = world_with(&["s1"]);
    // No send: nothing to hear of.
    assert_eq!(command(&mut state, cancelled()), no_send);

    // The send waits to hear, and an interrupt tells it in its own step.
    command(&mut state, send("s1"));
    assert_eq!(command(&mut state, cancelled()), Outcome::Held);
    let interrupted = step(&mut state, Input::Command(interrupt("s1")));
    assert_eq!(interrupted.outcome, Outcome::Done);
    assert_eq!(interrupted.released, [(0, Outcome::Done)]);
    // One that asks after it was cancelled is told at once.
    assert_eq!(command(&mut state, cancelled()), Outcome::Done);
    ended(&mut state, Operation::Send("s1".into()));

    // A send that ends without being cancelled: its wait ends with it, and
    // a later send's cancel is not heard by it.
    command(&mut state, send("s1"));
    assert_eq!(command(&mut state, cancelled()), Outcome::Held);
    let over = ended(&mut state, Operation::Send("s1".into()));
    assert_eq!(over.released, [(0, no_send.clone())]);
    command(&mut state, send("s1"));
    let interrupted = step(&mut state, Input::Command(interrupt("s1")));
    assert!(interrupted.released.is_empty());

    // An interrupt that finds the send handed over tells nobody.
    let mut state = world_with(&["s1"]);
    command(&mut state, send("s1"));
    command(&mut state, cancelled());
    stage(&mut state, "s1", SendStage::HandingOver);
    let late = step(&mut state, Input::Command(interrupt("s1")));
    assert_eq!(late.outcome, no_send);
    assert!(late.released.is_empty());
    assert_eq!(state.held().len(), 1);
}

// -- Why a start failed (ARCH-CORE-R14) --------------------------------------

fn start_ended(state: &mut State, session: &str, failure: Option<&str>) -> Outcome {
    let (session, failure) = (session.into(), failure.map(str::to_string));
    report(state, Report::StartEnded { session, failure })
}

fn start_failure(state: &State, session: &str) -> Option<String> {
    state.session(session)?.start_failure.clone()
}

// verifies: FLOW-NEW-SESSION-R08
#[test]
fn a_start_s_failure_is_kept_until_a_later_start_succeeds() {
    let mut state = world_with(&["s1", "s2"]);
    assert_eq!(start_failure(&state, "s1"), None);

    // The backend did not start: this is why, in its own words.
    let run = admitted(Operation::Run("s1".into()));
    assert_eq!(command(&mut state, launch("s1")), run);
    assert_eq!(
        start_ended(&mut state, "s1", Some("not signed in")),
        Outcome::Noted
    );
    ended(&mut state, Operation::Run("s1".into()));
    assert_eq!(start_failure(&state, "s1"), Some("not signed in".into()));
    assert_eq!(start_failure(&state, "s2"), None);

    // A start that is stopped before it ends says nothing: the reason
    // stays, through the launch and the run's end.
    assert_eq!(command(&mut state, launch("s1")), run);
    ended(&mut state, Operation::Run("s1".into()));
    assert_eq!(start_failure(&state, "s1"), Some("not signed in".into()));

    // A newer failure replaces it; a start that succeeds forgets it.
    command(&mut state, launch("s1"));
    start_ended(&mut state, "s1", Some("no such model"));
    assert_eq!(start_failure(&state, "s1"), Some("no such model".into()));
    ended(&mut state, Operation::Run("s1".into()));
    command(&mut state, launch("s1"));
    assert_eq!(start_ended(&mut state, "s1", None), Outcome::Noted);
    assert_eq!(start_failure(&state, "s1"), None);

    // None is kept for a session that is gone.
    let before = state.clone();
    assert_eq!(start_ended(&mut state, "s9", Some("late")), Outcome::Stale);
    assert_eq!(state, before);
}

// -- A fork's mark on its original (ARCH-CORE-R14) --------------------------

// verifies: FLOW-FORK-SESSION-R03
#[test]
fn a_fork_starting_refuses_a_send_a_delete_and_a_second_fork_and_nothing_else() {
    let mut state = world_with(&["s1", "s2"]);
    command(&mut state, launch("s1"));
    let marked = admitted(Operation::Fork("s1".into()));
    assert_eq!(command(&mut state, fork("s1")), marked);
    assert!(forking(&state, "s1"));

    // No message, no delete, no second fork, and none of them changes
    // anything: a delete refused for the fork holds no workspace.
    let before = state.clone();
    let being_forked = Outcome::Refused(Refusal::BeingForked);
    assert_eq!(command(&mut state, send("s1")), being_forked);
    assert_eq!(command(&mut state, send_to_running("s1")), being_forked);
    assert_eq!(command(&mut state, delete_session("s1")), being_forked);
    assert_eq!(
        command(&mut state, fork("s1")),
        Outcome::Refused(Refusal::Forking)
    );
    assert_eq!(state, before);
    assert!(!state.workspace_held(W));

    // Another session is not marked: it takes a message and is forked.
    assert_eq!(
        command(&mut state, send("s2")),
        admitted(Operation::Send("s2".into()))
    );
    ended(&mut state, Operation::Send("s2".into()));
    assert_eq!(
        command(&mut state, fork("s2")),
        admitted(Operation::Fork("s2".into()))
    );
    ended(&mut state, Operation::Fork("s2".into()));

    // The original is stopped, archived and arranged meanwhile: the mark is
    // not its exclusive operation.
    for begun in [begin_exclusive("s1"), archive("s1"), arrange("s1", None)] {
        let operation = match command(&mut state, begun) {
            Outcome::Admitted(operation) => operation,
            other => panic!("not admitted: {other:?}"),
        };
        assert_eq!(ended(&mut state, operation).outcome, Outcome::Noted);
    }
    assert!(forking(&state, "s1"));

    // The fork has started, or never will: the mark goes, and only once.
    assert_eq!(
        ended(&mut state, Operation::Fork("s1".into())).outcome,
        Outcome::Noted
    );
    assert!(!forking(&state, "s1"));
    assert_eq!(
        ended(&mut state, Operation::Fork("s1".into())).outcome,
        Outcome::Stale
    );
    assert_eq!(
        command(&mut state, send_to_running("s1")),
        admitted(Operation::Send("s1".into()))
    );
}

// verifies: FLOW-FORK-SESSION-R03
#[test]
fn a_fork_is_told_why_it_may_not_begin_in_one_order() {
    let refused = |state: &mut State| match command(state, fork("s1")) {
        Outcome::Refused(refusal) => refusal,
        other => panic!("not refused: {other:?}"),
    };
    // Every reason at once, taken away one at a time.
    let mut state = world_with(&["s1", "s2"]);
    command(&mut state, fork("s1"));
    ended(&mut state, Operation::Fork("s1".into()));
    command(&mut state, send("s1"));
    wrote(&mut state, "s1", RowChange::Deleting(Deleting::Failed));
    command(&mut state, delete_session("s1"));
    let before = state.clone();

    // Its own delete has its workspace.
    assert_eq!(refused(&mut state), Refusal::WorkspaceHeld);
    assert_eq!(state, before);
    ended(&mut state, Operation::DeleteSession("s1".into()));
    // It is marked deleting: said before a hold of its workspace that is
    // not its own delete's.
    command(&mut state, delete_session("s2"));
    assert_eq!(refused(&mut state), Refusal::SessionDeleting);

    // Something else holds its workspace, here another session's delete.
    let mut state = world_with(&["s1", "s2"]);
    command(&mut state, send("s1"));
    command(&mut state, delete_session("s2"));
    assert_eq!(refused(&mut state), Refusal::WorkspaceHeld);
    assert!(!forking(&state, "s1"));

    // A message is on its way: the turn it starts would be copied part way.
    let mut state = world_with(&["s1"]);
    command(&mut state, send("s1"));
    assert_eq!(refused(&mut state), Refusal::SendInProgress);
    assert!(!forking(&state, "s1"));
    ended(&mut state, Operation::Send("s1".into()));
    assert_eq!(
        command(&mut state, fork("s1")),
        admitted(Operation::Fork("s1".into()))
    );

    // A session that is gone, or whose row is not stored yet.
    assert_eq!(
        command(&mut state, fork("s9")),
        Outcome::Refused(Refusal::NoSession)
    );
    command(&mut state, create_session(W, "s2"));
    assert_eq!(
        command(&mut state, fork("s2")),
        Outcome::Refused(Refusal::NoSession)
    );
}

// verifies: PROTO-CORE-API-R41
#[test]
fn an_original_is_removed_while_a_fork_of_it_is_starting() {
    let mut state = world_with(&["s1"]);
    command(&mut state, fork("s1"));
    assert_eq!(
        command(&mut state, remove_session("s1")),
        admitted(Operation::RemoveSession("s1".into()))
    );
    assert_eq!(
        command(&mut state, begin_removal("s1")),
        admitted(Operation::Exclusive("s1".into()))
    );
    let gone = Report::SessionGone {
        session: "s1".into(),
    };
    assert_eq!(report(&mut state, gone), Outcome::Noted);
    // The fork's holders let go later, of nothing; and a fork that asks
    // again finds no session.
    let before = state.clone();
    assert_eq!(
        ended(&mut state, Operation::Fork("s1".into())).outcome,
        Outcome::Stale
    );
    assert_eq!(
        command(&mut state, fork("s1")),
        Outcome::Refused(Refusal::NoSession)
    );
    assert_eq!(state, before);
}

// verifies: PROTO-CORE-API-R41
#[test]
fn a_session_is_removed_while_a_message_to_it_is_still_copying() {
    // A send to a stopped session, still copying its attachments.
    let mut state = world_with(&["s1"]);
    command(&mut state, send("s1"));

    // A removal does not wait for it.
    assert_eq!(
        command(&mut state, remove_session("s1")),
        admitted(Operation::RemoveSession("s1".into()))
    );
    assert_eq!(
        command(&mut state, begin_removal("s1")),
        admitted(Operation::Exclusive("s1".into()))
    );
    let gone = Report::SessionGone {
        session: "s1".into(),
    };
    assert_eq!(report(&mut state, gone), Outcome::Noted);
    assert_eq!(sending(&state, "s1"), None);

    // Every later step of the send finds no session: it starts nothing,
    // hands nothing over, and its end frees nothing.
    let before = state.clone();
    assert_eq!(stage(&mut state, "s1", SendStage::Starting), Outcome::Stale);
    assert_eq!(
        command(&mut state, begin_start("s1")),
        Outcome::Refused(Refusal::NoSession)
    );
    assert_eq!(
        stage(&mut state, "s1", SendStage::HandingOver),
        Outcome::Stale
    );
    assert_eq!(
        ended(&mut state, Operation::Send("s1".into())).outcome,
        Outcome::Stale
    );
    assert_eq!(state, before);
}

// verifies: PROTO-CORE-API-R39
#[test]
fn a_section_s_removal_and_an_arrangement_into_it_land_in_one_order() {
    let section = |state: &State, id: &str| state.row(id).and_then(|row| row.section_id.clone());
    let into = || RowChange::Arranged {
        pinned: None,
        section: Some(Some(SECTION.into())),
        unseen: None,
        detach: false,
    };
    let removed = || Report::SectionRemoved {
        section: SECTION.into(),
    };

    // The arrangement first: the removal waits for it, and then takes the
    // session out of the section with the rest.
    let mut state = world_with_section(&["s1", "s2"]);
    let arranging = admitted(Operation::Arrange("s1".into()));
    assert_eq!(command(&mut state, arrange("s1", Some(SECTION))), arranging);
    assert_eq!(command(&mut state, remove_section(SECTION)), Outcome::Held);
    assert_eq!(state.section(SECTION), Some(SectionPhase::Present));
    wrote(&mut state, "s1", into());
    let arranged = ended(&mut state, Operation::Arrange("s1".into()));
    let removing = admitted(Operation::RemoveSection(SECTION.into()));
    assert_eq!(arranged.released, [(0, removing.clone())]);
    assert_eq!(state.section(SECTION), Some(SectionPhase::Removing));
    report(&mut state, removed());
    assert_eq!(section(&state, "s1"), None);
    assert_eq!(state.section(SECTION), None);

    // The removal first: an arrangement into the section waits for it, and
    // then finds no such section. One that does not move its session into
    // that section does not wait.
    let mut state = world_with_section(&["s1", "s2"]);
    assert_eq!(command(&mut state, remove_section(SECTION)), removing);
    assert_eq!(
        command(&mut state, arrange("s1", Some(SECTION))),
        Outcome::Held
    );
    assert!(!exclusive(&state, "s1"));
    assert_eq!(
        command(&mut state, arrange("s2", None)),
        admitted(Operation::Arrange("s2".into()))
    );
    // A second removal of it waits too.
    assert_eq!(command(&mut state, remove_section(SECTION)), Outcome::Held);
    let gone = step(&mut state, Input::Report(removed()));
    let no_section = Outcome::Refused(Refusal::NoSection);
    assert_eq!(
        gone.released,
        [(0, no_section.clone()), (1, no_section.clone())]
    );
    assert_eq!(section(&state, "s1"), None);
    assert!(!exclusive(&state, "s1"));

    // A removal that fails leaves the section, and what waited goes on.
    let mut state = world_with_section(&["s1"]);
    command(&mut state, remove_section(SECTION));
    command(&mut state, arrange("s1", Some(SECTION)));
    let failed = ended(&mut state, Operation::RemoveSection(SECTION.into()));
    assert_eq!(failed.released, [(0, arranging)]);
    assert_eq!(state.section(SECTION), Some(SectionPhase::Present));
}

// verifies: PROTO-CORE-API-R39
#[test]
fn a_section_that_does_not_exist_is_neither_arranged_into_nor_removed() {
    let mut state = world_with_section(&["s1"]);
    let before = state.clone();
    let no_section = Outcome::Refused(Refusal::NoSection);
    assert_eq!(command(&mut state, arrange("s1", Some("sec9"))), no_section);
    assert_eq!(command(&mut state, remove_section("sec9")), no_section);
    // A session that is gone is said first.
    assert_eq!(
        command(&mut state, arrange("s9", Some("sec9"))),
        Outcome::Refused(Refusal::NoSession)
    );
    assert_eq!(state, before);

    // A section is there once it is stored, and only once.
    let stored = || Report::SectionStored {
        section: "sec9".into(),
    };
    assert_eq!(report(&mut state, stored()), Outcome::Noted);
    assert_eq!(state.section("sec9"), Some(SectionPhase::Present));
    assert_eq!(report(&mut state, stored()), Outcome::Stale);
    assert_eq!(
        command(&mut state, arrange("s1", Some("sec9"))),
        admitted(Operation::Arrange("s1".into()))
    );
}

// verifies: PROTO-CORE-API-R39
#[test]
fn a_row_stored_in_a_section_that_went_meanwhile_is_kept_in_none() {
    // A fork is stored in its original's section. A removal of that section
    // that lands between the store and the report took the row out of it
    // there, so admission keeps it in none.
    let mut state = world_with_section(&["s1"]);
    command(&mut state, create_session(W, "s2"));
    command(&mut state, remove_section(SECTION));
    report(
        &mut state,
        Report::SectionRemoved {
            section: SECTION.into(),
        },
    );
    let mut fork = row("s2", W);
    fork.section_id = Some(SECTION.into());
    let stored = Report::SessionStored {
        row: Box::new(fork.clone()),
    };
    assert_eq!(report(&mut state, stored), Outcome::Noted);
    assert_eq!(state.row("s2"), Some(&row("s2", W)));

    // In a section that is there, it stays.
    let mut state = world_with_section(&["s1"]);
    command(&mut state, create_session(W, "s2"));
    let stored = Report::SessionStored {
        row: Box::new(fork.clone()),
    };
    report(&mut state, stored);
    assert_eq!(state.row("s2"), Some(&fork));
}

/// [`world`] with `sessions` Ersa started, stored, in the isolated
/// workspace.
fn world_with(sessions: &[&str]) -> State {
    let mut existing = existing();
    for session in sessions {
        existing.sessions.push(row(session, W));
    }
    State::restored(existing)
}

// verifies: ARCH-CORE-R14
#[test]
fn a_delete_admitted_first_refuses_what_would_change_its_workspace() {
    let mut state = world_with(&["s1", "s2"]);
    assert_eq!(
        command(&mut state, delete_session("s1")),
        admitted(Operation::DeleteSession("s1".into()))
    );
    assert!(state.workspace_held(W));
    let held = state.clone();

    // `session.create` and a fork's session, and a bring-in.
    for new in [create_session(W, "s3"), bring_in(W)] {
        assert_eq!(
            command(&mut state, new),
            Outcome::Refused(Refusal::WorkspaceHeld)
        );
    }
    // `session.remove` of another session there, a second `session.delete`
    // of another, and the same delete asked again.
    for other in [
        remove_session("s2"),
        delete_session("s2"),
        delete_session("s1"),
    ] {
        assert_eq!(
            command(&mut state, other),
            Outcome::Refused(Refusal::WorkspaceHeld)
        );
    }
    // Refused, each changed nothing.
    assert_eq!(state, held);

    // Another workspace is not held.
    assert_eq!(
        command(&mut state, create_session(ROOT, "s3")),
        admitted(Operation::CreateSession("s3".into()))
    );
}

// verifies: ARCH-CORE-R14
#[test]
fn what_was_admitted_before_a_delete_is_seen_by_it() {
    // A session created first and still being stored: the delete waits for
    // its row, so what the delete counts in the workspace includes it.
    let mut state = world_with(&["s1"]);
    command(&mut state, create_session(W, "s2"));
    assert_eq!(command(&mut state, delete_session("s1")), Outcome::Held);
    assert!(!state.workspace_held(W));
    let stored = step(&mut state, Input::Report(session_stored("s2")));
    assert_eq!(
        stored.released,
        [(0, admitted(Operation::DeleteSession("s1".into())))]
    );
    assert!(state.workspace_held(W));

    // A removal of another session first: it goes on, and so does the
    // delete.
    let mut state = world_with(&["s1", "s2"]);
    assert_eq!(
        command(&mut state, remove_session("s2")),
        admitted(Operation::RemoveSession("s2".into()))
    );
    assert_eq!(
        command(&mut state, delete_session("s1")),
        admitted(Operation::DeleteSession("s1".into()))
    );

    // Another delete in the workspace first: the second is busy.
    let mut state = world_with(&["s1", "s2"]);
    command(&mut state, delete_session("s2"));
    assert_eq!(
        command(&mut state, delete_session("s1")),
        Outcome::Refused(Refusal::WorkspaceHeld)
    );
}

#[test]
fn a_delete_of_a_session_being_removed_waits_and_then_finds_no_session() {
    let mut state = world_with(&["s1"]);
    command(&mut state, remove_session("s1"));
    // A second removal of it, and a delete of it, wait for the first.
    assert_eq!(command(&mut state, remove_session("s1")), Outcome::Held);
    assert_eq!(command(&mut state, delete_session("s1")), Outcome::Held);
    let gone = step(
        &mut state,
        Input::Report(Report::SessionGone {
            session: "s1".into(),
        }),
    );
    assert_eq!(
        gone.released,
        [
            (0, Outcome::Refused(Refusal::NoSession)),
            (1, Outcome::Refused(Refusal::NoSession)),
        ]
    );

    // A removal that ends without removing it lets the delete go on.
    let mut state = world_with(&["s1"]);
    command(&mut state, remove_session("s1"));
    command(&mut state, delete_session("s1"));
    let ended = step(
        &mut state,
        Input::Report(Report::Ended(Operation::RemoveSession("s1".into()))),
    );
    assert_eq!(
        ended.released,
        [(0, admitted(Operation::DeleteSession("s1".into())))]
    );
}

// verifies: ARCH-CORE-R14
#[test]
fn a_delete_holds_back_the_removal_of_its_workspace_or_project_until_it_ends() {
    // The session there refuses the removal first, as before the delete
    // was asked for (FLOW-RESUME-SESSION-R28).
    let mut state = world_with(&["s1"]);
    command(&mut state, delete_session("s1"));
    assert_eq!(
        command(&mut state, remove_workspace(W)),
        Outcome::Refused(Refusal::WorkspaceHasSessions)
    );
    // Once the delete has taken the session's row it still holds the
    // workspace, until it ends.
    let gone = Report::SessionGone {
        session: "s1".into(),
    };
    report(&mut state, gone.clone());
    assert_eq!(
        command(&mut state, remove_workspace(W)),
        Outcome::Refused(Refusal::WorkspaceHeld)
    );
    report(
        &mut state,
        Report::Ended(Operation::DeleteSession("s1".into())),
    );
    assert_eq!(
        command(&mut state, remove_workspace(W)),
        admitted(Operation::RemoveWorkspace(W.into()))
    );

    // The same in a project's own folder.
    let mut in_root = existing();
    in_root.workspaces.truncate(1);
    in_root.sessions.push(row("s1", ROOT));
    let mut state = State::restored(in_root);
    command(&mut state, delete_session("s1"));
    assert_eq!(
        command(&mut state, remove_project()),
        Outcome::Refused(Refusal::ProjectHasSessions)
    );
    report(&mut state, gone);
    assert_eq!(
        command(&mut state, remove_project()),
        Outcome::Refused(Refusal::ProjectBusy {
            root: Some(ROOT.into())
        })
    );
}
// -- A session's one exclusive operation ------------------------------------

fn begin_exclusive(session: &str) -> Command {
    Command::BeginExclusive {
        session: session.into(),
    }
}

fn exclusive(state: &State, session: &str) -> bool {
    state
        .session(session)
        .is_some_and(|s| s.exclusive.is_some())
}

// verifies: ARCH-CORE-R14
#[test]
fn a_second_exclusive_operation_waits_and_is_admitted_when_the_first_ends() {
    let mut state = world_with(&["s1", "s2"]);
    assert_eq!(
        command(&mut state, begin_exclusive("s1")),
        admitted(Operation::Exclusive("s1".into()))
    );
    assert!(exclusive(&state, "s1"));
    // Another session's is its own.
    assert_eq!(
        command(&mut state, begin_exclusive("s2")),
        admitted(Operation::Exclusive("s2".into()))
    );
    // A second and a third on the first session wait, in the order they came.
    assert_eq!(command(&mut state, begin_exclusive("s1")), Outcome::Held);
    assert_eq!(command(&mut state, begin_exclusive("s1")), Outcome::Held);

    // The first ends, however its task ended: the second is admitted, and
    // the third still waits, behind it.
    let ended = step(
        &mut state,
        Input::Report(Report::Ended(Operation::Exclusive("s1".into()))),
    );
    assert_eq!(
        ended.released,
        [(0, admitted(Operation::Exclusive("s1".into())))]
    );
    assert!(exclusive(&state, "s1"));
    assert_eq!(state.held().len(), 1);

    // One asked of a session admission does not have is refused.
    assert_eq!(
        command(&mut state, begin_exclusive("s9")),
        Outcome::Refused(Refusal::NoSession)
    );
}

// verifies: ARCH-CORE-R14
#[test]
fn a_removal_takes_the_exclusive_operation_as_a_second_step() {
    // A removal asked for marks the session, so a delete of it waits, and
    // does not yet have the session's exclusive operation: while it waits
    // for a run that is winding down, another operation goes on.
    let mut state = world_with(&["s1"]);
    command(&mut state, remove_session("s1"));
    assert!(!exclusive(&state, "s1"));
    assert_eq!(command(&mut state, delete_session("s1")), Outcome::Held);
    assert_eq!(
        command(&mut state, begin_exclusive("s1")),
        admitted(Operation::Exclusive("s1".into()))
    );
    // The removal's own, asked for next, waits for that one to end.
    assert_eq!(command(&mut state, begin_exclusive("s1")), Outcome::Held);
    let ended = step(
        &mut state,
        Input::Report(Report::Ended(Operation::Exclusive("s1".into()))),
    );
    assert_eq!(
        ended.released,
        [(1, admitted(Operation::Exclusive("s1".into())))]
    );

    // The session goes: the delete that waited finds none, and so does an
    // operation asked for behind the removal's.
    command(&mut state, begin_exclusive("s1"));
    let gone = step(
        &mut state,
        Input::Report(Report::SessionGone {
            session: "s1".into(),
        }),
    );
    assert_eq!(
        gone.released,
        [
            (0, Outcome::Refused(Refusal::NoSession)),
            (1, Outcome::Refused(Refusal::NoSession)),
        ]
    );
}

#[test]
fn an_operation_asked_of_a_session_still_being_stored_waits_for_its_row() {
    let mut state = world();
    command(&mut state, create_session(W, "s1"));
    assert_eq!(command(&mut state, begin_exclusive("s1")), Outcome::Held);
    let stored = step(&mut state, Input::Report(session_stored("s1")));
    assert_eq!(
        stored.released,
        [(0, admitted(Operation::Exclusive("s1".into())))]
    );
}

// -- A session's run, and shutdown -------------------------------------------

fn begin_start(session: &str) -> Command {
    Command::BeginStart {
        session: session.into(),
    }
}

fn begin_removal(session: &str) -> Command {
    Command::BeginRemoval {
        session: session.into(),
    }
}

fn launch(session: &str) -> Command {
    Command::Launch {
        session: session.into(),
    }
}

fn await_run_end(session: &str) -> Command {
    Command::AwaitRunEnd {
        session: session.into(),
    }
}

fn run_of(state: &State, session: &str) -> Option<Run> {
    state.session(session).map(|s| s.run)
}

/// The end of `session`'s run: Core has let go of it.
fn run_ended(session: &str) -> Input {
    Input::Report(Report::Ended(Operation::Run(session.into())))
}

fn run_ending(session: &str) -> Report {
    Report::RunEnding {
        session: session.into(),
    }
}

// verifies: ARCH-CORE-R14
#[test]
fn nothing_starts_once_core_is_closing() {
    let mut state = world_with(&["s1"]);
    // A start admitted before shutdown, about to launch.
    command(&mut state, begin_start("s1"));
    assert_eq!(report(&mut state, Report::Closing), Outcome::Noted);
    assert!(state.closing());

    // Its launch, reported after shutdown, is refused: no backend starts.
    assert_eq!(
        command(&mut state, launch("s1")),
        Outcome::Refused(Refusal::Closing)
    );
    assert_eq!(run_of(&state, "s1"), Some(Run::Stopped));
    // So are a new session and, once the first start has ended, another.
    assert_eq!(
        command(&mut state, create_session(W, "s2")),
        Outcome::Refused(Refusal::Closing)
    );
    assert_eq!(command(&mut state, begin_start("s1")), Outcome::Held);
    let ended = step(
        &mut state,
        Input::Report(Report::Ended(Operation::Exclusive("s1".into()))),
    );
    assert_eq!(ended.released, [(0, Outcome::Refused(Refusal::Closing))]);

    // Before shutdown, the launch begins the run.
    let mut state = world_with(&["s1"]);
    command(&mut state, begin_start("s1"));
    assert_eq!(
        command(&mut state, launch("s1")),
        admitted(Operation::Run("s1".into()))
    );
    assert_eq!(run_of(&state, "s1"), Some(Run::Running));
}

/// A start again is told apart from the session's other exclusive
/// operations by the row that admits it, and ends as they do: from its
/// admission, through its launch, until its end is reported, the session is
/// being started again, and its view is kept whoever leaves it.
// verifies: PROTO-AGENT-EVENTS-R27
// verifies: ARCH-CORE-R14
#[test]
fn a_start_again_is_told_apart_until_it_ends() {
    let under_way = |state: &State| state.session("s1").and_then(|s| s.exclusive.clone());
    let mut state = world_with(&["s1"]);
    assert_eq!(
        command(&mut state, begin_start("s1")),
        admitted(Operation::Exclusive("s1".into()))
    );
    assert_eq!(under_way(&state), Some(Exclusive::Start));
    // Its launch leaves it a start until the start lets go.
    command(&mut state, launch("s1"));
    assert_eq!(under_way(&state), Some(Exclusive::Start));
    let ended = Report::Ended(Operation::Exclusive("s1".into()));
    assert_eq!(report(&mut state, ended.clone()), Outcome::Noted);
    assert_eq!(under_way(&state), None);

    // A removal's turn, and any other exclusive operation, is not a start.
    let mut state = world_with(&["s1"]);
    command(&mut state, begin_removal("s1"));
    assert_eq!(under_way(&state), Some(Exclusive::Other));
    report(&mut state, ended.clone());
    command(&mut state, begin_exclusive("s1"));
    assert_eq!(under_way(&state), Some(Exclusive::Other));
}

/// `s1`, stored in the isolated workspace, with a run that was announced
/// ended and that Core has not let go of.
fn winding_down() -> State {
    let mut state = world_with(&["s1"]);
    command(&mut state, launch("s1"));
    assert_eq!(report(&mut state, run_ending("s1")), Outcome::Noted);
    assert_eq!(run_of(&state, "s1"), Some(Run::Ending));
    state
}

// verifies: PROTO-CORE-API-R41
#[test]
fn a_removal_behind_a_run_that_is_ending_waits_for_it_or_gives_up() {
    // A client saw the session end and removes it before Core has let go
    // of the run: the removal waits, and goes on when the run has ended.
    let mut state = winding_down();
    command(&mut state, remove_session("s1"));
    assert_eq!(command(&mut state, begin_removal("s1")), Outcome::Held);
    // While it waits, another operation on the session is not held up.
    assert_eq!(
        command(&mut state, begin_exclusive("s1")),
        admitted(Operation::Exclusive("s1".into()))
    );
    step(
        &mut state,
        Input::Report(Report::Ended(Operation::Exclusive("s1".into()))),
    );
    let ended = step(&mut state, run_ended("s1"));
    assert_eq!(
        ended.released,
        [(0, admitted(Operation::Exclusive("s1".into())))]
    );

    // Its time limit passes first: it is answered "gave up", and nothing
    // else changes.
    let mut state = winding_down();
    command(&mut state, remove_session("s1"));
    command(&mut state, begin_removal("s1"));
    let before = state.clone();
    let gave_up = step(&mut state, Input::Report(Report::GaveUp { place: 0 }));
    assert_eq!(gave_up.outcome, Outcome::Noted);
    assert_eq!(gave_up.released, [(0, Outcome::Refused(Refusal::GaveUp))]);
    assert!(state.held().is_empty());
    assert_eq!(
        state.sessions().collect::<Vec<_>>(),
        before.sessions().collect::<Vec<_>>()
    );
    // A limit reported for nothing that waits changes nothing.
    assert_eq!(
        report(&mut state, Report::GaveUp { place: 0 }),
        Outcome::Stale
    );

    // A session that runs is not removed: it is stopped first.
    let mut state = world_with(&["s1"]);
    command(&mut state, launch("s1"));
    command(&mut state, remove_session("s1"));
    assert_eq!(
        command(&mut state, begin_removal("s1")),
        Outcome::Refused(Refusal::Running)
    );
}

// verifies: FLOW-RESUME-SESSION-R02
#[test]
fn a_start_behind_a_run_that_is_ending_waits_for_it_or_gives_up() {
    // A message sent just after the backend exited resumes the session
    // rather than finding it still running.
    let mut state = winding_down();
    assert_eq!(command(&mut state, begin_start("s1")), Outcome::Held);
    let ended = step(&mut state, run_ended("s1"));
    assert_eq!(
        ended.released,
        [(0, admitted(Operation::Exclusive("s1".into())))]
    );
    assert_eq!(
        command(&mut state, launch("s1")),
        admitted(Operation::Run("s1".into()))
    );

    let mut state = winding_down();
    command(&mut state, begin_start("s1"));
    let gave_up = step(&mut state, Input::Report(Report::GaveUp { place: 0 }));
    assert_eq!(gave_up.released, [(0, Outcome::Refused(Refusal::GaveUp))]);

    // A session that runs needs no start.
    let mut state = world_with(&["s1"]);
    command(&mut state, launch("s1"));
    assert_eq!(
        command(&mut state, begin_start("s1")),
        Outcome::Refused(Refusal::Running)
    );
}

// verifies: PROTO-CORE-API-R90
#[test]
fn a_send_asks_whether_the_session_runs_and_waits_for_a_run_that_is_ending() {
    // A message sent just after the session ended waits for Core to let go
    // of the run, to know that it resumes; it begins nothing by asking.
    let mut state = winding_down();
    let before = state.clone();
    assert_eq!(command(&mut state, await_run_end("s1")), Outcome::Held);
    let ended = step(&mut state, run_ended("s1"));
    assert_eq!(ended.released, [(0, Outcome::Done)]);
    assert!(!exclusive(&state, "s1"));

    // Its time limit passes first.
    let mut state = before;
    command(&mut state, await_run_end("s1"));
    let gave_up = step(&mut state, Input::Report(Report::GaveUp { place: 0 }));
    assert_eq!(gave_up.released, [(0, Outcome::Refused(Refusal::GaveUp))]);

    // Running: so it says. Stopped: done, and nothing changed.
    let mut state = world_with(&["s1"]);
    assert_eq!(command(&mut state, await_run_end("s1")), Outcome::Done);
    command(&mut state, launch("s1"));
    let running = state.clone();
    assert_eq!(
        command(&mut state, await_run_end("s1")),
        Outcome::Refused(Refusal::Running)
    );
    assert_eq!(state, running);
    assert_eq!(
        command(&mut state, await_run_end("s9")),
        Outcome::Refused(Refusal::NoSession)
    );
}

// verifies: ARCH-CORE-R17
#[test]
fn a_time_limit_answers_the_command_at_its_place_and_no_other_like_it() {
    // Two resumes of one session wait behind its run that is ending: the
    // same command twice. The second's limit passes: it alone is answered,
    // and the first still waits, and is admitted when the run ends.
    let mut state = winding_down();
    command(&mut state, begin_start("s1"));
    command(&mut state, begin_start("s1"));
    let gave_up = step(&mut state, Input::Report(Report::GaveUp { place: 1 }));
    assert_eq!(gave_up.released, [(1, Outcome::Refused(Refusal::GaveUp))]);
    assert_eq!(state.held().len(), 1);
    let ended = step(&mut state, run_ended("s1"));
    assert_eq!(
        ended.released,
        [(0, admitted(Operation::Exclusive("s1".into())))]
    );
    // A place nothing waits at: nothing changes.
    assert_eq!(
        report(&mut state, Report::GaveUp { place: 0 }),
        Outcome::Stale
    );
}

// verifies: ARCH-CORE-R17
#[test]
fn a_stop_waits_for_a_start_and_a_start_and_a_view_opening_wait_for_each_other() {
    // A stop asked for while a resume is under way waits until the session
    // is live, then has something to stop.
    let mut state = world_with(&["s1"]);
    command(&mut state, begin_start("s1"));
    assert_eq!(command(&mut state, begin_exclusive("s1")), Outcome::Held);
    command(&mut state, launch("s1"));
    let started = step(
        &mut state,
        Input::Report(Report::Ended(Operation::Exclusive("s1".into()))),
    );
    assert_eq!(
        started.released,
        [(0, admitted(Operation::Exclusive("s1".into())))]
    );
    assert_eq!(run_of(&state, "s1"), Some(Run::Running));

    // A resume asked for while a view is being opened waits for it.
    let mut state = world_with(&["s1"]);
    command(&mut state, begin_exclusive("s1"));
    assert_eq!(command(&mut state, begin_start("s1")), Outcome::Held);
    let opened = step(
        &mut state,
        Input::Report(Report::Ended(Operation::Exclusive("s1".into()))),
    );
    assert_eq!(
        opened.released,
        [(0, admitted(Operation::Exclusive("s1".into())))]
    );

    // And a view asked for while a resume is under way waits for the start.
    let mut state = world_with(&["s1"]);
    command(&mut state, begin_start("s1"));
    assert_eq!(command(&mut state, begin_exclusive("s1")), Outcome::Held);

    // A resume and a removal asked for while a stop is under way on a
    // running session wait for the stop, and are decided against what it
    // leaves: the session stopped. The first to have come starts it.
    let mut state = world_with(&["s1"]);
    command(&mut state, launch("s1"));
    command(&mut state, begin_exclusive("s1"));
    assert_eq!(command(&mut state, begin_start("s1")), Outcome::Held);
    command(&mut state, remove_session("s1"));
    assert_eq!(command(&mut state, begin_removal("s1")), Outcome::Held);
    report(&mut state, run_ending("s1"));
    step(&mut state, run_ended("s1"));
    let stopped = step(
        &mut state,
        Input::Report(Report::Ended(Operation::Exclusive("s1".into()))),
    );
    assert_eq!(
        stopped.released,
        [(0, admitted(Operation::Exclusive("s1".into())))]
    );
    assert_eq!(state.held().len(), 1);
}

// -- Bringing a session in (PROTO-CORE-API-R171) ----------------------------

/// The fake backend's record `r1`, which the bring-ins here name.
const R: &str = "r1";

fn record() -> RecordOf {
    RecordOf {
        backend: "fake".into(),
        id: R.into(),
    }
}

fn bring_in(workspace: &str) -> Command {
    Command::BringIn {
        workspace: workspace.into(),
        record: record(),
    }
}

fn store_brought_in(workspace: &str, session: &str) -> Command {
    Command::StoreBroughtIn {
        workspace: workspace.into(),
        session: session.into(),
        record: record(),
        earlier: Vec::new(),
    }
}

/// The fake backend's record `r2`, which carries on the conversation of
/// [`R`]: the listing reports `r1` as its earlier record (ADR 0042).
const CONTINUING: &str = "r2";

fn continuing() -> RecordOf {
    RecordOf {
        backend: "fake".into(),
        id: CONTINUING.into(),
    }
}

fn bring_in_continuing(workspace: &str) -> Command {
    Command::BringIn {
        workspace: workspace.into(),
        record: continuing(),
    }
}

/// The session a bring-in of [`CONTINUING`] makes, its listing having
/// reported [`R`] as its earlier record.
fn store_continuing(workspace: &str, session: &str) -> Command {
    Command::StoreBroughtIn {
        workspace: workspace.into(),
        session: session.into(),
        record: continuing(),
        earlier: vec![record()],
    }
}

/// The session a bring-in of [`CONTINUING`] makes from a listing that did
/// not report [`R`] as its earlier record, as one read before the backend
/// carried the conversation on.
fn store_continuing_unreported(workspace: &str, session: &str) -> Command {
    Command::StoreBroughtIn {
        workspace: workspace.into(),
        session: session.into(),
        record: continuing(),
        earlier: Vec::new(),
    }
}

fn stored_for_continuing(workspace: &str, session: &str) -> Report {
    Report::SessionStored {
        row: Box::new(SessionRow {
            backend_session_id: Some(CONTINUING.into()),
            ..row(session, workspace)
        }),
    }
}

/// Session `id`'s row in `workspace`, holding record [`R`], as a bring-in
/// stores it: with no mark of where it came from.
fn row_for_record(id: &str, workspace: &str) -> SessionRow {
    SessionRow {
        backend_session_id: Some(R.into()),
        ..row(id, workspace)
    }
}

fn stored_for_record(workspace: &str, session: &str) -> Report {
    Report::SessionStored {
        row: Box::new(row_for_record(session, workspace)),
    }
}

/// The world with session `id`'s row in `workspace` holding [`R`].
fn holding_the_record(id: &str, workspace: &str) -> State {
    let mut existing = existing();
    existing.sessions.push(row_for_record(id, workspace));
    State::restored(existing)
}

/// Asks `command` of `state`, and checks a refusal changed nothing.
fn refused_unchanged(state: &State, asked: Command) -> Outcome {
    let mut after = state.clone();
    let outcome = command(&mut after, asked);
    if let Outcome::Refused(_) = outcome {
        assert_eq!(&after, state, "a refusal changed the state");
    }
    outcome
}

/// R171's refusals, each where it is the first that applies, and each
/// changing nothing: Core closing, no such workspace, a record a session
/// already holds (whatever else is true of the workspace), a delete, a
/// removal or a put-away holding the workspace, and a workspace that is not
/// `ready`, one being put back included.
// verifies: PROTO-CORE-API-R171
#[test]
fn a_bring_in_is_refused_with_the_first_refusal_that_applies() {
    let mut closing = world();
    report(&mut closing, Report::Closing);
    assert_eq!(
        refused_unchanged(&closing, bring_in(W)),
        Outcome::Refused(Refusal::Closing)
    );
    assert_eq!(
        refused_unchanged(&world(), bring_in("w9")),
        Outcome::Refused(Refusal::NoWorkspace)
    );

    // Held by a session, stored, dormant or marked deleting alike: its id is
    // the answer, ahead of the workspace's own state.
    let held = || {
        Outcome::Refused(Refusal::RecordHeld {
            session: "s1".into(),
        })
    };
    let state = holding_the_record("s1", W);
    assert_eq!(refused_unchanged(&state, bring_in(W)), held());
    assert_eq!(refused_unchanged(&state, bring_in(ROOT)), held());
    let mut deleting = state.clone();
    command(&mut deleting, delete_session("s1"));
    assert_eq!(refused_unchanged(&deleting, bring_in(W)), held());
    let mut being_removed = holding_the_record("s1", ROOT);
    command(&mut being_removed, remove_workspace(W));
    assert_eq!(phase(&being_removed, W).map(removing), Some(true));
    assert_eq!(refused_unchanged(&being_removed, bring_in(W)), held());

    // Held by a delete, a removal or a put-away: `busy`, though not `ready`
    // holds too for each of the last two.
    let busy = || Outcome::Refused(Refusal::WorkspaceHeld);
    let mut deleting = with_a_stopped_session();
    command(&mut deleting, delete_session("s1"));
    assert_eq!(refused_unchanged(&deleting, bring_in(W)), busy());
    let mut removing_it = world();
    command(&mut removing_it, remove_workspace(W));
    assert_eq!(refused_unchanged(&removing_it, bring_in(W)), busy());
    let mut putting_away = with_a_stopped_session();
    command(&mut putting_away, put_away(W));
    assert_eq!(phase(&putting_away, W), Some(WorkspacePhase::PuttingAway));
    assert_eq!(refused_unchanged(&putting_away, bring_in(W)), busy());
    let mut root_only = existing();
    root_only.workspaces.truncate(1);
    let mut removing_the_project = State::restored(root_only);
    assert_eq!(
        command(&mut removing_the_project, remove_project()),
        admitted(Operation::RemoveProject(P.into()))
    );
    assert_eq!(
        refused_unchanged(&removing_the_project, bring_in(ROOT)),
        busy()
    );

    // Not `ready`: being made, in error, put away and being put back.
    let not_ready = || Outcome::Refused(Refusal::WorkspaceNotReady);
    let mut creating = world();
    let create = Command::CreateWorkspace {
        project: P.into(),
        workspace: "w2".into(),
    };
    command(&mut creating, create);
    assert_eq!(refused_unchanged(&creating, bring_in("w2")), not_ready());
    let mut errored = creating.clone();
    let failed = Report::WorkspaceCreateFailed {
        workspace: "w2".into(),
        kept: true,
    };
    report(&mut errored, failed);
    assert_eq!(phase(&errored, "w2"), Some(WorkspacePhase::Error));
    assert_eq!(refused_unchanged(&errored, bring_in("w2")), not_ready());
    let mut put_away_state = putting_away.clone();
    report(
        &mut put_away_state,
        Report::WorkspacePutAway {
            workspace: W.into(),
        },
    );
    report(
        &mut put_away_state,
        Report::Ended(Operation::PutAway(W.into())),
    );
    assert_eq!(phase(&put_away_state, W), Some(WorkspacePhase::PutAway));
    assert_eq!(refused_unchanged(&put_away_state, bring_in(W)), not_ready());
    let mut putting_back = put_away_state.clone();
    command(&mut putting_back, put_back(W));
    assert_eq!(phase(&putting_back, W), Some(WorkspacePhase::PuttingBack));
    assert_eq!(refused_unchanged(&putting_back, bring_in(W)), not_ready());
}

fn removing(phase: WorkspacePhase) -> bool {
    matches!(phase, WorkspacePhase::Removing { .. })
}

/// Admitted, a bring-in reserves the record and nothing else: no session is
/// in the workspace until the listing holds the record and the session is
/// admitted, so the sweep, a removal, a delete and a put-away there see the
/// workspace as they would without it, and a bring-in that ends without a
/// session leaves the state as it found it.
// verifies: PROTO-CORE-API-R171
#[test]
fn an_admitted_bring_in_reserves_the_record_and_counts_as_no_session() {
    let mut state = with_a_stopped_session();
    let before = state.clone();
    assert_eq!(
        command(&mut state, bring_in(W)),
        admitted(Operation::BringIn(record()))
    );
    assert_eq!(
        state.bringing_in().collect::<Vec<_>>(),
        [(&record(), &None)]
    );
    assert!(state.sessions().all(|(id, _)| id == "s1"));
    for (asked, answer) in [
        (put_away(W), admitted(Operation::PutAway(W.into()))),
        (
            delete_session("s1"),
            admitted(Operation::DeleteSession("s1".into())),
        ),
    ] {
        let mut now = state.clone();
        assert_eq!(command(&mut now, asked.clone()), answer, "{asked:?}");
    }
    let mut empty = world();
    command(&mut empty, bring_in(W));
    for asked in [remove_leftover(W), remove_workspace(W)] {
        let mut now = empty.clone();
        assert_eq!(
            command(&mut now, asked.clone()),
            admitted(Operation::RemoveWorkspace(W.into())),
            "{asked:?}"
        );
    }

    // Refused by its listing: it ends, and nothing is left of it.
    report(&mut state, Report::Ended(Operation::BringIn(record())));
    assert_eq!(state, before);
}

/// Of two bring-ins of one record at once, the second waits for the first:
/// refused with the first's session once that is stored, admitted when the
/// first ended without one.
// verifies: PROTO-CORE-API-R171
#[test]
fn of_two_bring_ins_of_one_record_one_brings_it_in() {
    let mut state = world();
    command(&mut state, bring_in(W));
    assert_eq!(command(&mut state, bring_in(W)), Outcome::Held);
    assert_eq!(command(&mut state, bring_in(ROOT)), Outcome::Held);
    // The session the first brings in is admitted: the others still wait.
    let created = step(&mut state, Input::Command(store_brought_in(W, "s1")));
    assert_eq!(
        created.outcome,
        admitted(Operation::CreateSession("s1".into()))
    );
    assert!(created.released.is_empty());
    // Stored: each is answered as for a record a session holds.
    let stored = step(&mut state, Input::Report(stored_for_record(W, "s1")));
    let held = Outcome::Refused(Refusal::RecordHeld {
        session: "s1".into(),
    });
    assert_eq!(stored.released, [(0, held.clone()), (1, held)]);
    assert!(state.held().is_empty());
    report(&mut state, Report::Ended(Operation::BringIn(record())));
    assert_eq!(state.bringing_in().count(), 0);

    let mut state = world();
    command(&mut state, bring_in(W));
    command(&mut state, bring_in(ROOT));
    let ended = step(
        &mut state,
        Input::Report(Report::Ended(Operation::BringIn(record()))),
    );
    assert_eq!(
        ended.released,
        [(0, admitted(Operation::BringIn(record())))]
    );
    assert_eq!(
        state.bringing_in().collect::<Vec<_>>(),
        [(&record(), &None)]
    );
}

/// The session that holds `record` and that a person sees, restated: the
/// first by Ersa id whose stored row is on it (a dormant one and one marked
/// deleting included), or whose move to it is under way.
fn stored_holder(state: &State, record: &RecordOf) -> Option<String> {
    let holds = |s: &SessionEntry| {
        let moving_to = matches!(&s.exclusive, Some(Exclusive::Move { to }) if to == record);
        let on_it = s.row.as_ref().is_some_and(|row| {
            row.backend == record.backend && row.backend_session_id.as_ref() == Some(&record.id)
        });
        moving_to || on_it
    };
    let (session, _) = state.sessions().find(|(_, s)| holds(s))?;
    Some(session.clone())
}

/// The session admitted for `record` whose row is not stored yet, restated.
fn arriving_holder(state: &State, record: &RecordOf) -> Option<String> {
    let arriving = |s: &SessionEntry| s.row.is_none() && s.arriving_for.as_ref() == Some(record);
    let (session, _) = state.sessions().find(|(_, s)| arriving(s))?;
    Some(session.clone())
}

/// Which session a `RecordHeld` refusal names when more than one holds the
/// record, restated: a stored one, the session a person sees, before one
/// admitted and not yet stored, which nobody is shown yet.
fn expected_holder(state: &State, record: &RecordOf) -> Option<String> {
    stored_holder(state, record).or_else(|| arriving_holder(state, record))
}

/// The first of R171's refusals that admission decides which applies in
/// `state`, restated for the explorer to hold every reachable state to; or
/// `Held` while the project is still being added.
fn expected_refusal(state: &State, workspace: &str, record: &RecordOf) -> Option<Outcome> {
    let refused = |refusal| Some(Outcome::Refused(refusal));
    if state.closing() {
        return refused(Refusal::Closing);
    }
    let Some(entry) = state.workspace(workspace) else {
        return refused(Refusal::NoWorkspace);
    };
    if let Some(session) = stored_holder(state, record) {
        return refused(Refusal::RecordHeld { session });
    }
    let project = state.project(&entry.project).map(|p| p.phase);
    let busy = entry.deleting.is_some()
        || project == Some(ProjectPhase::Removing)
        || matches!(
            entry.phase,
            WorkspacePhase::Removing { .. } | WorkspacePhase::PuttingAway
        );
    if busy {
        return refused(Refusal::WorkspaceHeld);
    }
    if entry.phase != WorkspacePhase::Ready {
        return refused(Refusal::WorkspaceNotReady);
    }
    if project == Some(ProjectPhase::Adding) {
        return Some(Outcome::Held);
    }
    None
}

/// The session a bring-in makes is decided again once the folder was
/// listed, in R171's order: a removal or a put-away begun meanwhile is
/// `busy`, and a workspace removed meanwhile is not there. It is admitted
/// once per bring-in, and only for one under way.
// verifies: PROTO-CORE-API-R171
#[test]
fn a_bring_ins_session_is_decided_again_after_the_listing() {
    let mut reserved = world();
    command(&mut reserved, bring_in(W));

    let mut removing_it = reserved.clone();
    command(&mut removing_it, remove_workspace(W));
    assert_eq!(
        refused_unchanged(&removing_it, store_brought_in(W, "s1")),
        Outcome::Refused(Refusal::WorkspaceHeld)
    );
    let mut removed = removing_it.clone();
    report(
        &mut removed,
        Report::WorkspaceRemoved {
            workspace: W.into(),
        },
    );
    assert_eq!(
        refused_unchanged(&removed, store_brought_in(W, "s1")),
        Outcome::Refused(Refusal::NoWorkspace)
    );
    let mut putting_away = reserved.clone();
    command(&mut putting_away, put_away(W));
    assert_eq!(
        refused_unchanged(&putting_away, store_brought_in(W, "s1")),
        Outcome::Refused(Refusal::WorkspaceHeld)
    );

    // Not under way, or under way with its session already: refused.
    assert_eq!(
        refused_unchanged(&world(), store_brought_in(W, "s1")),
        Outcome::Refused(Refusal::NotBringingIn)
    );
    let mut state = reserved.clone();
    assert_eq!(
        command(&mut state, store_brought_in(W, "s1")),
        admitted(Operation::CreateSession("s1".into()))
    );
    assert_eq!(
        state.bringing_in().collect::<Vec<_>>(),
        [(&record(), &Some("s1".to_string()))]
    );
    // A session of Core's like any: it holds its workspace back.
    assert_eq!(
        refused_unchanged(&state, remove_workspace(W)),
        Outcome::Refused(Refusal::WorkspaceHasSessions)
    );
    // Its session is arriving for the record: a second is refused with it.
    assert_eq!(
        refused_unchanged(&state, store_brought_in(W, "s2")),
        Outcome::Refused(Refusal::RecordHeld {
            session: "s1".into()
        })
    );
    report(&mut state, stored_for_record(W, "s1"));
    report(&mut state, Report::Ended(Operation::BringIn(record())));
    assert_eq!(
        refused_unchanged(&state, store_brought_in(W, "s2")),
        Outcome::Refused(Refusal::RecordHeld {
            session: "s1".into()
        })
    );
}

/// A record that carries on the conversation of a record a session holds is
/// refused with that session when it would be stored, whoever holds it: a
/// session stored, dormant or marked deleting, or one admitted and not yet
/// stored. R171's refusals still come first, and a record whose earlier
/// records no session holds is admitted.
// verifies: PROTO-CORE-API-R186
#[test]
fn a_record_of_a_conversation_a_session_holds_is_refused_with_that_session_when_stored() {
    let held = |session: &str| {
        Outcome::Refused(Refusal::RecordHeld {
            session: session.into(),
        })
    };
    // Its earlier record r1 a stored session's, as it is, archived, or
    // marked deleting: decided when the session would be stored, after the
    // listing, so the bring-in itself was admitted.
    for arranged in [
        row_for_record("s1", W),
        SessionRow {
            archived: true,
            ..row_for_record("s1", W)
        },
        SessionRow {
            deleting: Some(Deleting::Running),
            ..row_for_record("s1", W)
        },
    ] {
        let mut existing = existing();
        existing.sessions.push(arranged.clone());
        let mut state = State::restored(existing);
        assert!(matches!(
            command(&mut state, bring_in_continuing(W)),
            Outcome::Admitted(_)
        ));
        assert_eq!(
            refused_unchanged(&state, store_continuing(W, "s2")),
            held("s1"),
            "{arranged:?}"
        );
        // Without the earlier record, the same session is admitted.
        let alone = Command::StoreBroughtIn {
            workspace: W.into(),
            session: "s2".into(),
            record: continuing(),
            earlier: Vec::new(),
        };
        assert_eq!(
            command(&mut state, alone),
            admitted(Operation::CreateSession("s2".into()))
        );
    }

    // Another bring-in made r1 a session that is not stored yet: refused
    // with it too.
    let mut state = world();
    command(&mut state, bring_in(W));
    command(&mut state, store_brought_in(W, "s1"));
    command(&mut state, bring_in_continuing(W));
    assert_eq!(
        refused_unchanged(&state, store_continuing(W, "s2")),
        held("s1")
    );
    // Once stored and its bring-in ended, still.
    report(&mut state, stored_for_record(W, "s1"));
    report(&mut state, Report::Ended(Operation::BringIn(record())));
    assert_eq!(
        refused_unchanged(&state, store_continuing(W, "s2")),
        held("s1")
    );

    // R171's refusals come first: a workspace being removed is `busy`.
    let mut existing = existing();
    existing.sessions.push(row_for_record("s1", ROOT));
    let mut removing = State::restored(existing);
    command(&mut removing, bring_in_continuing(W));
    command(&mut removing, remove_workspace(W));
    assert_eq!(
        refused_unchanged(&removing, store_continuing(W, "s2")),
        Outcome::Refused(Refusal::WorkspaceHeld)
    );
}

/// Every input of a bring-in's world in every state it reaches, each
/// bring-in answered as R171 orders, with one command held at a time.
// verifies: PROTO-CORE-API-R171
#[test]
fn every_input_in_every_reachable_state_of_a_bring_in_keeps_what_admission_promises() {
    let states = explored("brought in");
    // A second bring-in of the record waiting on the first, and the first's
    // session admitted and stored.
    assert!(states.iter().any(|s| {
        s.bringing_in().count() == 1
            && s.held()
                .iter()
                .any(|held| matches!(held, Command::BringIn { .. }))
    }));
    assert!(states.iter().any(|s| {
        s.bringing_in().any(|(_, session)| session.is_some()) && s.holder_of(&record()).is_some()
    }));
}

/// What admission answers a bring-in in `state`: a refusal R171 orders,
/// else held behind another bring-in of the record, else admitted.
fn expected_bring_in(state: &State, workspace: &str, record: &RecordOf) -> Outcome {
    let behind_another = state.bringing_in().any(|(r, _)| r == record)
        || state
            .sessions()
            .any(|(_, s)| s.row.is_none() && s.arriving_for.as_ref() == Some(record));
    match expected_refusal(state, workspace, record) {
        Some(Outcome::Held) | None if behind_another => Outcome::Held,
        Some(outcome) => outcome,
        None => Outcome::Admitted(Operation::BringIn(record.clone())),
    }
}

/// What admission answers the session of a bring-in in `state`: R171's
/// refusals again, then the session holding the record or one of its
/// `earlier` records, stored or arriving (PROTO-CORE-API-R186), then
/// admitted only for a bring-in of the record under way with no session
/// yet.
fn expected_store_brought_in(
    state: &State,
    workspace: &str,
    session: &str,
    record: &RecordOf,
    earlier: &[RecordOf],
) -> Outcome {
    let first = expected_refusal(state, workspace, record);
    if let Some(Outcome::Refused(refusal)) = first {
        return Outcome::Refused(refusal);
    }
    if state.session(session).is_some() {
        return Outcome::Refused(Refusal::SessionExists);
    }
    if let Some(session) = arriving_holder(state, record) {
        return Outcome::Refused(Refusal::RecordHeld { session });
    }
    // The first earlier record a session holds: stored, moving to it, or
    // admitted and not yet stored.
    if let Some(session) = earlier.iter().find_map(|e| expected_holder(state, e)) {
        return Outcome::Refused(Refusal::RecordHeld { session });
    }
    let reserved = state.bringing_in().find(|(r, _)| *r == record);
    if !matches!(reserved, Some((_, None))) {
        return Outcome::Refused(Refusal::NotBringingIn);
    }
    match first {
        Some(held) => held,
        None => Outcome::Admitted(Operation::CreateSession(session.to_string())),
    }
}

/// The inputs a bring-in's row reads, with the bring-ins: one session that
/// may be stored for the record or not, a delete and a removal of it, the
/// project and its workspaces coming and going and put away and back, and
/// two bring-ins of the record into the two workspaces and their end.
fn brought_in_inputs() -> Vec<Input> {
    let mut inputs = every_input(&["s1"], false, false, false);
    inputs.extend(putting_away());
    for workspace in [ROOT, W] {
        inputs.push(Input::Command(bring_in(workspace)));
        inputs.push(Input::Command(store_brought_in(workspace, "s1")));
        inputs.push(Input::Report(stored_for_record(workspace, "s1")));
    }
    inputs.push(Input::Report(Report::Ended(Operation::BringIn(record()))));
    // A second record that carries on the first's conversation, brought in
    // as its own session (PROTO-CORE-API-R186).
    inputs.push(Input::Command(bring_in_continuing(W)));
    inputs.push(Input::Command(store_continuing(W, "s2")));
    inputs.push(Input::Report(stored_for_continuing(W, "s2")));
    inputs.push(Input::Report(Report::Ended(Operation::BringIn(
        continuing(),
    ))));
    inputs
}

// -- A session following its conversation (FLOW-RESUME-SESSION-R41, R42) ----

/// Session `session`'s move from [`R`] to [`CONTINUING`], which carries
/// [`R`]'s conversation on.
fn move_on(session: &str) -> Command {
    Command::Move {
        session: session.into(),
        from: R.into(),
        to: continuing(),
    }
}

/// The move's write: the session's backend id is [`CONTINUING`]'s.
fn moved_on(session: &str) -> Report {
    Report::RowWritten {
        session: session.into(),
        change: RowChange::BackendId(CONTINUING.into()),
    }
}

fn exclusive_of(state: &State, session: &str) -> Option<Exclusive> {
    state.session(session).and_then(|s| s.exclusive.clone())
}

/// A move is admitted only for a stopped session still on the record its
/// listing was read for, with nothing else under way on it and its new
/// record nobody else's; each refusal is the first that applies and
/// changes nothing, and none is held: the next listing asks again.
// verifies: FLOW-RESUME-SESSION-R42
#[test]
fn a_move_is_admitted_only_while_nothing_else_is_under_way_on_the_session() {
    let on_the_record = || holding_the_record("s1", W);

    // Admitted: the session's exclusive operation is the move, and that is
    // all that changes.
    let mut state = on_the_record();
    let before = state.clone();
    assert_eq!(
        command(&mut state, move_on("s1")),
        admitted(Operation::Move("s1".into()))
    );
    assert!(matches!(
        exclusive_of(&state, "s1"),
        Some(Exclusive::Move { .. })
    ));
    ended(&mut state, Operation::Move("s1".into()));
    assert_eq!(state, before);

    // Core closing.
    let mut closing = on_the_record();
    report(&mut closing, Report::Closing);
    assert_eq!(
        refused_unchanged(&closing, move_on("s1")),
        Outcome::Refused(Refusal::Closing)
    );

    // No such session, or one whose row is not stored yet.
    let no_session = Outcome::Refused(Refusal::NoSession);
    assert_eq!(refused_unchanged(&world(), move_on("s1")), no_session);
    let mut arriving = world();
    command(&mut arriving, create_session(W, "s1"));
    assert_eq!(refused_unchanged(&arriving, move_on("s1")), no_session);

    // No longer on the record the listing was read for: another id, or the
    // same id of another backend.
    let changed = Outcome::Refused(Refusal::RecordChanged);
    let mut elsewhere = on_the_record();
    wrote(&mut elsewhere, "s1", RowChange::BackendId("r9".into()));
    assert_eq!(refused_unchanged(&elsewhere, move_on("s1")), changed);
    let other_backend = Command::Move {
        session: "s1".into(),
        from: R.into(),
        to: RecordOf {
            backend: "other".into(),
            id: CONTINUING.into(),
        },
    };
    assert_eq!(refused_unchanged(&on_the_record(), other_backend), changed);

    // Running, and winding down.
    let mut running = on_the_record();
    command(&mut running, begin_start("s1"));
    command(&mut running, launch("s1"));
    ended(&mut running, Operation::Exclusive("s1".into()));
    assert_eq!(run_of(&running, "s1"), Some(Run::Running));
    let is_running = Outcome::Refused(Refusal::Running);
    assert_eq!(refused_unchanged(&running, move_on("s1")), is_running);
    report(&mut running, run_ending("s1"));
    assert_eq!(run_of(&running, "s1"), Some(Run::Ending));
    assert_eq!(refused_unchanged(&running, move_on("s1")), is_running);

    // Starting, or any other operation under way on it.
    let in_use = Outcome::Refused(Refusal::SessionInUse);
    for begun in [
        begin_start("s1"),
        begin_exclusive("s1"),
        archive("s1"),
        arrange("s1", None),
        send("s1"),
        fork("s1"),
        remove_session("s1"),
        delete_session("s1"),
        move_on("s1"),
    ] {
        let mut state = on_the_record();
        let outcome = command(&mut state, begun.clone());
        assert!(matches!(outcome, Outcome::Admitted(_)), "{begun:?}");
        assert_eq!(
            refused_unchanged(&state, move_on("s1")),
            in_use,
            "{begun:?}"
        );
    }
    let mut marked = on_the_record();
    wrote(&mut marked, "s1", RowChange::Deleting(Deleting::Running));
    assert_eq!(refused_unchanged(&marked, move_on("s1")), in_use);

    // Its new record another session's: stored, or admitted and arriving.
    let mut held = on_the_record();
    command(&mut held, create_session(W, "s2"));
    report(&mut held, stored_for_continuing(W, "s2"));
    let held_by_s2 = Outcome::Refused(Refusal::RecordHeld {
        session: "s2".into(),
    });
    assert_eq!(refused_unchanged(&held, move_on("s1")), held_by_s2);
    let mut brought = on_the_record();
    command(&mut brought, bring_in_continuing(W));
    // Being brought in, with no session yet.
    assert_eq!(refused_unchanged(&brought, move_on("s1")), in_use);
    // A listing that did not report the conversation's earlier record.
    let unreported = store_continuing_unreported(W, "s2");
    assert!(matches!(
        command(&mut brought, unreported),
        Outcome::Admitted(_)
    ));
    assert_eq!(refused_unchanged(&brought, move_on("s1")), held_by_s2);
}

/// What arrives while a move is under way waits for it, a fork and a
/// delete included, and then finds the session on the record it moved to;
/// a message takes the slot, and the start it needs waits; a removal is
/// noted, and its turn waits. Nothing is brought in on either record.
// verifies: FLOW-RESUME-SESSION-R42
#[test]
fn what_arrives_during_a_move_waits_for_it_and_acts_on_the_moved_record() {
    let mut state = holding_the_record("s1", W);
    assert_eq!(
        command(&mut state, move_on("s1")),
        admitted(Operation::Move("s1".into()))
    );
    let waiting = [
        fork("s1"),
        delete_session("s1"),
        begin_start("s1"),
        begin_exclusive("s1"),
        archive("s1"),
        arrange("s1", None),
    ];
    for asked in &waiting {
        assert_eq!(
            command(&mut state, asked.clone()),
            Outcome::Held,
            "{asked:?}"
        );
    }
    assert_eq!(state.held(), &waiting);

    // Neither record is brought in meanwhile: the session holds the one,
    // and is the conversation of the other.
    let holds_it = Outcome::Refused(Refusal::RecordHeld {
        session: "s1".into(),
    });
    for brought in [store_brought_in(W, "s2"), store_continuing(W, "s2")] {
        let mut asked = state.clone();
        let record = match &brought {
            Command::StoreBroughtIn { record, .. } => record.clone(),
            other => panic!("{other:?}"),
        };
        let bring = Command::BringIn {
            workspace: W.into(),
            record,
        };
        let outcome = command(&mut asked, bring);
        if matches!(outcome, Outcome::Admitted(_)) {
            assert_eq!(command(&mut asked, brought), holds_it);
        } else {
            assert_eq!(outcome, holds_it);
        }
    }

    // The move's write lands, then its end: the first that waited, the
    // fork, is admitted on the moved record; the delete waits for the fork
    // to start, as it always has; the start waits its turn behind no
    // exclusive operation now.
    assert_eq!(report(&mut state, moved_on("s1")), Outcome::Noted);
    let stepped = ended(&mut state, Operation::Move("s1".into()));
    assert_eq!(stepped.outcome, Outcome::Noted);
    let row = state.session("s1").and_then(|s| s.row.clone()).unwrap();
    assert_eq!(row.backend_session_id.as_deref(), Some(CONTINUING));
    assert_eq!(
        stepped.released.first(),
        Some(&(0, admitted(Operation::Fork("s1".into()))))
    );
    assert!(forking(&state, "s1"));
    // The delete was answered: refused for the fork, as before any move.
    assert!(
        stepped
            .released
            .contains(&(1, Outcome::Refused(Refusal::BeingForked))),
        "{:?}",
        stepped.released
    );
    // The start took the exclusive operation; the others wait their turn.
    assert!(
        stepped
            .released
            .contains(&(2, admitted(Operation::Exclusive("s1".into())))),
        "{:?}",
        stepped.released
    );
    assert_eq!(state.held(), &waiting[3..]);

    // A message, a removal and its turn, asked during a move.
    let mut state = holding_the_record("s1", W);
    command(&mut state, move_on("s1"));
    assert_eq!(
        command(&mut state, send("s1")),
        admitted(Operation::Send("s1".into()))
    );
    assert_eq!(command(&mut state, begin_start("s1")), Outcome::Held);
    assert_eq!(
        command(&mut state, remove_session("s1")),
        admitted(Operation::RemoveSession("s1".into()))
    );
    assert_eq!(command(&mut state, begin_removal("s1")), Outcome::Held);
    report(&mut state, moved_on("s1"));
    let stepped = ended(&mut state, Operation::Move("s1".into()));
    assert_eq!(
        stepped.released.first(),
        Some(&(0, admitted(Operation::Exclusive("s1".into()))))
    );
    let row = state.session("s1").and_then(|s| s.row.clone()).unwrap();
    assert_eq!(row.backend_session_id.as_deref(), Some(CONTINUING));
}

/// A move holds the record it goes to from its admission, before its write
/// lands: a second session's move to that record, and a bring-in of it, are
/// refused with the moving session. A move that ends unwritten lets it go;
/// written, the session's row holds it as any row does.
// verifies: FLOW-RESUME-SESSION-R41
// verifies: FLOW-RESUME-SESSION-R42
#[test]
fn a_move_holds_its_new_record_from_its_admission() {
    let mut existing = existing();
    existing.sessions.push(row_for_record("s1", W));
    existing.sessions.push(SessionRow {
        backend_session_id: Some("r0".into()),
        ..row("s2", W)
    });
    let mut state = State::restored(existing);
    assert_eq!(
        command(&mut state, move_on("s1")),
        admitted(Operation::Move("s1".into()))
    );
    let second = Command::Move {
        session: "s2".into(),
        from: "r0".into(),
        to: continuing(),
    };
    let held_by_s1 = Outcome::Refused(Refusal::RecordHeld {
        session: "s1".into(),
    });
    assert_eq!(refused_unchanged(&state, second.clone()), held_by_s1);
    assert_eq!(
        refused_unchanged(&state, bring_in_continuing(W)),
        held_by_s1
    );

    let mut unwritten = state.clone();
    ended(&mut unwritten, Operation::Move("s1".into()));
    assert_eq!(
        command(&mut unwritten, second.clone()),
        admitted(Operation::Move("s2".into()))
    );

    report(&mut state, moved_on("s1"));
    ended(&mut state, Operation::Move("s1".into()));
    assert_eq!(refused_unchanged(&state, second), held_by_s1);
}

/// When two sessions are on one record, a stored one and one admitted for
/// it and not yet stored, a bring-in's refusal names the stored one: the
/// session a person sees, where the other is not shown yet. A bring-in of
/// the record, and one whose earlier records hold it, say so; a move onto
/// the record, whose refusal nobody is shown, names it the same way. The
/// scheduled walks reached this state when a backend named a session with a record another
/// session was admitted for, which admission takes as the backend names it
/// and which changes nothing of the other session (issue #856).
// verifies: PROTO-CORE-API-R192
// verifies: PROTO-CORE-API-R186
// verifies: FLOW-RESUME-SESSION-R45
#[test]
fn a_record_two_sessions_hold_is_refused_with_the_one_a_person_sees() {
    let mut existing = existing();
    existing.sessions.push(row("s2", W));
    existing.sessions.push(SessionRow {
        backend_session_id: Some("r0".into()),
        ..row("s3", W)
    });
    let mut state = State::restored(existing);
    // `s1` is admitted for the record and not stored; then `s2` is written
    // onto it. "s1" comes first by id, so naming it would be the id order.
    assert!(matches!(
        command(&mut state, bring_in_continuing(W)),
        Outcome::Admitted(_)
    ));
    assert!(matches!(
        command(&mut state, store_continuing_unreported(W, "s1")),
        Outcome::Admitted(_)
    ));
    let arriving = state.session("s1").cloned();
    assert_eq!(
        wrote(&mut state, "s2", RowChange::BackendId(CONTINUING.into())),
        Outcome::Noted
    );
    let named = state
        .row("s2")
        .and_then(|row| row.backend_session_id.clone());
    assert_eq!(named.as_deref(), Some(CONTINUING));
    assert_eq!(state.session("s1").cloned(), arriving);
    let held_by_s2 = Outcome::Refused(Refusal::RecordHeld {
        session: "s2".into(),
    });
    let onto_it = |session: &str| Command::Move {
        session: session.into(),
        from: "r0".into(),
        to: continuing(),
    };
    assert_eq!(refused_unchanged(&state, onto_it("s3")), held_by_s2);

    // A bring-in of the record itself, asked and stored.
    assert_eq!(
        refused_unchanged(&state, bring_in_continuing(W)),
        held_by_s2
    );
    assert_eq!(
        refused_unchanged(&state, store_continuing_unreported(W, "s4")),
        held_by_s2
    );

    // A bring-in of a record that carries the conversation on.
    let later = RecordOf {
        backend: "fake".into(),
        id: "r3".into(),
    };
    let bring = Command::BringIn {
        workspace: W.into(),
        record: later.clone(),
    };
    assert!(matches!(command(&mut state, bring), Outcome::Admitted(_)));
    let store = Command::StoreBroughtIn {
        workspace: W.into(),
        session: "s4".into(),
        record: later,
        earlier: vec![continuing()],
    };
    assert_eq!(refused_unchanged(&state, store), held_by_s2);
}

/// A move's end ends the move alone, and no other end ends a move.
// verifies: FLOW-RESUME-SESSION-R42
#[test]
fn a_move_ends_only_by_its_own_end() {
    let mut state = holding_the_record("s1", W);
    command(&mut state, move_on("s1"));
    for other in [
        Operation::Exclusive("s1".into()),
        Operation::Archive("s1".into()),
        Operation::Arrange("s1".into()),
    ] {
        assert_eq!(ended(&mut state, other).outcome, Outcome::Stale);
        assert!(matches!(
            exclusive_of(&state, "s1"),
            Some(Exclusive::Move { .. })
        ));
    }
    command(&mut state, begin_exclusive("s1"));
    let mut other = state.clone();
    ended(&mut other, Operation::Move("s1".into()));
    assert_eq!(exclusive_of(&other, "s1"), Some(Exclusive::Other));
    assert_eq!(
        ended(&mut other, Operation::Move("s1".into())).outcome,
        Outcome::Stale
    );
}

/// A workspace's turn to have its sessions follow their conversation.
fn follow(workspace: &str) -> Command {
    Command::Follow {
        workspace: workspace.into(),
    }
}

/// One run at a time follows a workspace's sessions: a second waits for the
/// first's end and then has its turn; another workspace's is not held; and
/// a second that waits too long gives up, refused so, leaving the first's
/// turn as it was.
// verifies: FLOW-RESUME-SESSION-R41
// verifies: FLOW-CLEAN-UP-R34
#[test]
fn one_run_at_a_time_follows_a_workspaces_sessions() {
    let mut state = world();
    assert_eq!(
        command(&mut state, follow(W)),
        admitted(Operation::Follow(W.into()))
    );
    assert_eq!(command(&mut state, follow(W)), Outcome::Held);
    assert_eq!(
        command(&mut state, follow(ROOT)),
        admitted(Operation::Follow(ROOT.into()))
    );

    let mut gave_up = state.clone();
    let step_out = step(&mut gave_up, Input::Report(Report::GaveUp { place: 0 }));
    assert_eq!(
        step_out.released,
        vec![(0, Outcome::Refused(Refusal::GaveUp))]
    );
    assert!(gave_up.held().is_empty());
    assert!(gave_up.following().any(|w| w == W));

    let stepped = ended(&mut state, Operation::Follow(W.into()));
    assert_eq!(stepped.outcome, Outcome::Noted);
    assert_eq!(
        stepped.released,
        vec![(0, admitted(Operation::Follow(W.into())))]
    );
    ended(&mut state, Operation::Follow(W.into()));
    ended(&mut state, Operation::Follow(ROOT.into()));
    assert_eq!(state.following().count(), 0);
    assert_eq!(
        ended(&mut state, Operation::Follow(W.into())).outcome,
        Outcome::Stale
    );
}

/// Two runs' turns on one workspace, their ends, and giving up.
fn following_inputs() -> Vec<Input> {
    vec![
        Input::Command(follow(W)),
        Input::Command(follow(ROOT)),
        Input::Report(Report::Ended(Operation::Follow(W.into()))),
        Input::Report(Report::Ended(Operation::Follow(ROOT.into()))),
        Input::Report(Report::GaveUp { place: 0 }),
        Input::Report(Report::GaveUp { place: 1 }),
    ]
}

/// Every input of the following world in every state it reaches, with two
/// commands held.
// verifies: FLOW-RESUME-SESSION-R41
#[test]
fn every_input_in_every_reachable_state_of_following_keeps_what_admission_promises() {
    let states = explored("following");
    assert!(states.iter().any(|s| s.following().count() == 2));
    assert!(
        states
            .iter()
            .any(|s| s.held().iter().any(|h| matches!(h, Command::Follow { .. })))
    );
}

/// What a move's rows read, with the move: one session in the isolated
/// workspace, stored on [`R`], with its start and run, a stop's exclusive
/// operation, its delete and removal, a message and a fork, a wait for the
/// run's end and for the message's slot, a delete marked
/// in its row, and shutdown; its move to [`CONTINUING`], its write and its
/// end; and a second session brought in on [`CONTINUING`], which takes the
/// move's record. Nothing else: the project and its workspaces stay as
/// they are, since a move reads neither, and the other worlds take every
/// other input of the session.
fn moved_inputs() -> Vec<Input> {
    let s1 = || "s1".to_string();
    let commands = [
        create_session(W, "s1"),
        begin_start("s1"),
        launch("s1"),
        begin_exclusive("s1"),
        delete_session("s1"),
        remove_session("s1"),
        begin_removal("s1"),
        await_run_end("s1"),
        send("s1"),
        await_send("s1", SendIs::Taken),
        fork("s1"),
        move_on("s1"),
        bring_in_continuing(W),
        store_continuing_unreported(W, "s2"),
        // A second session, on another record of the conversation, moving
        // to the same record.
        create_session(W, "s3"),
        Command::Move {
            session: "s3".into(),
            from: "r0".into(),
            to: continuing(),
        },
    ];
    let reports = [
        stored_for_record(W, "s1"),
        Report::RowWritten {
            session: s1(),
            change: RowChange::Deleting(Deleting::Running),
        },
        moved_on("s1"),
        run_ending("s1"),
        Report::SessionGone { session: s1() },
        Report::Closing,
        stored_for_continuing(W, "s2"),
        Report::Ended(Operation::CreateSession(s1())),
        Report::Ended(Operation::Exclusive(s1())),
        Report::Ended(Operation::Run(s1())),
        Report::Ended(Operation::DeleteSession(s1())),
        Report::Ended(Operation::RemoveSession(s1())),
        Report::Ended(Operation::Send(s1())),
        Report::Ended(Operation::Fork(s1())),
        Report::Ended(Operation::Move(s1())),
        Report::Ended(Operation::BringIn(continuing())),
        Report::SessionStored {
            row: Box::new(SessionRow {
                backend_session_id: Some("r0".into()),
                ..row("s3", W)
            }),
        },
        Report::Ended(Operation::Move("s3".into())),
        Report::GaveUp { place: 0 },
    ];
    let mut inputs: Vec<Input> = commands.into_iter().map(Input::Command).collect();
    inputs.extend(reports.into_iter().map(Input::Report));
    inputs
}

/// Every input of the moved world in every state it reaches, with one
/// command held at a time: each move answered as its rows say, and nothing
/// that waits for one admitted beside it (`check_step`).
// verifies: FLOW-RESUME-SESSION-R42
#[test]
fn every_input_in_every_reachable_state_of_a_move_keeps_what_admission_promises() {
    let states = explored("moved");
    let moving = |s: &State| matches!(exclusive_of(s, "s1"), Some(Exclusive::Move { .. }));
    // A move under way with a command waiting for it, a message sent
    // beside one, and a session moved.
    assert!(states.iter().any(|s| moving(s) && !s.held().is_empty()));
    let sending = |s: &State| s.session("s1").is_some_and(|e| e.send.is_some());
    assert!(states.iter().any(|s| moving(s) && sending(s)));
    assert!(states.iter().any(|s| {
        let row = s.session("s1").and_then(|e| e.row.as_ref());
        row.and_then(|r| r.backend_session_id.as_deref()) == Some(CONTINUING)
    }));
}

/// What a move may begin from, given every input of the moved world: the
/// first refusal [`a_move_is_admitted_only_while_nothing_else_is_under_way_on_the_session`]
/// names, or the move.
fn expected_move(state: &State, session: &str, from: &str, to: &RecordOf) -> Outcome {
    if state.closing() {
        return Outcome::Refused(Refusal::Closing);
    }
    let Some(entry) = state.session(session) else {
        return Outcome::Refused(Refusal::NoSession);
    };
    let Some(row) = &entry.row else {
        return Outcome::Refused(Refusal::NoSession);
    };
    if row.backend != to.backend || row.backend_session_id.as_deref() != Some(from) {
        return Outcome::Refused(Refusal::RecordChanged);
    }
    if entry.run != Run::Stopped {
        return Outcome::Refused(Refusal::Running);
    }
    let own_delete = state
        .workspace(&entry.workspace)
        .and_then(|w| w.deleting.clone());
    if entry.exclusive.is_some()
        || entry.send.is_some()
        || entry.forking
        || entry.removing
        || row.deleting.is_some()
        || own_delete.as_deref() == Some(session)
    {
        return Outcome::Refused(Refusal::SessionInUse);
    }
    // Read from every session here, not through `holder_of`: one whose row
    // is on `to`, one moving to it, or one arriving for it holds it.
    if let Some(session) = expected_holder(state, to) {
        return Outcome::Refused(Refusal::RecordHeld { session });
    }
    if state.bringing_in().any(|(record, _)| record == to) {
        return Outcome::Refused(Refusal::SessionInUse);
    }
    admitted(Operation::Move(session.to_string()))
}

// -- Every input in every state (ARCH-CORE-R28) -----------------------------

/// Every command and report over a world of one project in one folder, its
/// root and one isolated workspace, and `sessions`. Without `runs`, those
/// that begin or end a run, wait for one, or close Core are left out.
fn every_input(sessions: &[&str], runs: bool, sections: bool, sends: bool) -> Vec<Input> {
    // The send's world leaves the project and its workspaces as they are:
    // a send's row reads its session, its session's own delete, an archive
    // and the run, never a project's or a workspace's phase, and the other
    // worlds take those through every phase.
    inputs_of(sessions, runs, sections, sends, !sends)
}

/// The inputs of each world explored on every check, by name. Together
/// they hold every input of the table (`every_input_is_in_a_world`); each
/// leaves out a kind of input only where no row of an input it keeps reads
/// what that kind changes. A new input's world is built by hand from the
/// inputs its rows read, as `brought_in_inputs` and `moved_inputs` are: one
/// built from `every_input` with every kind turned on takes minutes to
/// explore on every check.
///
/// Each world is explored by a test of its own, so the worlds run side by
/// side and a failure names its world: `cargo test -p ersa-core --test
/// admission <that test> -- --exact` explores it alone.
fn worlds() -> Vec<World> {
    // How many commands may be held at once, whether the writes a row reads
    // are explored from ([`explore`]), and how many states the world reaches
    // go with each world's inputs. The count is exact, so a world that comes
    // to reach fewer states, or more, fails until its count is written here
    // again on purpose.
    let world = |name, held, sends, states, inputs| World {
        name,
        held,
        sends,
        states,
        inputs,
    };
    vec![
        // One project, its two workspaces, one session, its run, and
        // arranging it, which takes its exclusive operation as a start does.
        world("small", 2, false, 52_192, small_inputs()),
        // Two sessions in the workspaces they share, without their runs,
        // and the second's fork and message.
        world("pairs", 1, false, 21_785, pairs_inputs()),
        // Archive, arrange and a section, beside a start and a removal,
        // without a run.
        world("arranged", 2, false, 62_353, arranged_inputs()),
        // The send slot, the fork's mark, the run and the archive, in a
        // project and workspaces that stay as they are.
        world(
            "sent",
            1,
            true,
            51_282,
            every_input(&["s1"], true, false, true),
        ),
        // A fork with the project and its workspaces coming and going.
        world("forked", 1, false, 692, forked_inputs()),
        // Changes to the repository's worktrees, with the project and its
        // workspaces coming and going: no other row reads them.
        world("worktrees", 2, false, 109, worktrees_inputs()),
        // Putting a workspace away, against everything that can be under
        // way on a session there or on the workspace.
        world("put away", 1, false, 39_680, put_away_world()),
        // Two backends' sign-ins and shutdown: a sign-in touches no
        // project, workspace, session or section, and no row of theirs
        // reads one.
        world("signing in", 2, false, 100, signing_in_world()),
        // A sign-in waiting in the queue beside a command of another kind:
        // the queue is the one part of the state both read.
        world("signing in beside", 2, false, 4_530, signing_in_beside()),
        // Bringing a record in, against everything its row reads.
        world("brought in", 1, false, 19_770, brought_in_inputs()),
        // A session's move to a newer record, against everything under way
        // on the session and a second session taking that record.
        world("moved", 1, true, 54_294, moved_inputs()),
        // Runs taking a workspace's turn to follow its sessions: nothing
        // else reads a turn, and a turn reads nothing else.
        world("following", 2, false, 28, following_inputs()),
    ]
}

/// The small world: every input of one session, its run and Core
/// closing, and arranging it into no section, which takes the session's one
/// exclusive operation as a start does.
fn small_inputs() -> Vec<Input> {
    let mut inputs = every_input(&["s1"], true, false, false);
    inputs.push(Input::Command(arrange("s1", None)));
    inputs.push(Input::Report(Report::Ended(Operation::Arrange(
        "s1".into(),
    ))));
    inputs
}

/// Two sessions in the workspaces they share, without their runs, and a
/// fork and a message of the second: a delete of either holds the
/// workspace, which the other's fork and message read.
fn pairs_inputs() -> Vec<Input> {
    let mut inputs = every_input(&["s1", "s2"], false, false, false);
    inputs.push(Input::Command(fork("s2")));
    inputs.push(Input::Command(send("s2")));
    for operation in [Operation::Fork, Operation::Send] {
        inputs.push(Input::Report(Report::Ended(operation("s2".into()))));
    }
    inputs
}

/// Archiving, arranging and a section, beside a start and a removal: a
/// held arrangement a section's removal answers waits on the exclusive
/// operation they take. Their run is left to the small world: an
/// arrangement reads no run.
fn arranged_inputs() -> Vec<Input> {
    let mut inputs = every_input(&["s1"], false, true, false);
    inputs.push(Input::Command(begin_start("s1")));
    inputs.push(Input::Command(begin_removal("s1")));
    inputs
}

/// One of the [`worlds`]: its inputs, and how it is explored.
struct World {
    name: &'static str,
    /// How many commands may be held at once.
    held: usize,
    /// Whether the writes a row reads are explored from ([`explore`]).
    sends: bool,
    /// How many states it reaches, exactly: a world that loses or gains
    /// some fails its tests.
    states: usize,
    inputs: Vec<Input>,
}

/// The one of the [`worlds`] named `name`.
fn world_named(name: &str) -> World {
    let world = worlds().into_iter().find(|world| world.name == name);
    world.expect("a world of that name")
}

/// Every state the world `name` reaches, explored as [`worlds`] says, and
/// as many as it says.
fn explored(name: &str) -> HashSet<State> {
    let World {
        held,
        sends,
        states,
        inputs,
        ..
    } = world_named(name);
    let reached = explore_with(inputs, held, sends);
    assert_eq!(reached.len(), states, "the states {name} reaches");
    reached
}

/// The backend `backend`'s sign-in on the local host.
fn sign_in_of(backend: &str) -> SignInOf {
    SignInOf {
        host: "local".into(),
        backend: backend.into(),
    }
}

/// Every input of two backends' sign-ins.
fn signing_in() -> Vec<Input> {
    let mut inputs = Vec::new();
    for backend in ["a", "b"] {
        let of = || sign_in_of(backend);
        inputs.push(Input::Command(Command::SignIn(of())));
        inputs.push(Input::Command(Command::CancelSignIn(of())));
        inputs.push(Input::Report(Report::SignInStarted(of())));
        inputs.push(Input::Report(Report::SignInEnding(of())));
        inputs.push(Input::Report(Report::Ended(Operation::SignIn(of()))));
    }
    inputs
}

/// Two backends' sign-ins, and shutdown.
fn signing_in_world() -> Vec<Input> {
    let mut inputs = signing_in();
    inputs.push(Input::Report(Report::Closing));
    inputs
}

/// Two backends' sign-ins and shutdown, beside the project, its workspaces
/// and changes to its repository's worktrees: a command that waits for its
/// turn as a sign-in asked for while one ends does.
fn signing_in_beside() -> Vec<Input> {
    let mut inputs = signing_in_world();
    inputs.extend(worktrees_inputs());
    inputs
}

/// Putting either workspace away and back, and every way a put-away or a
/// put-back ends.
fn putting_away() -> Vec<Input> {
    let mut inputs = Vec::new();
    for workspace in [ROOT, W] {
        let workspace = || workspace.to_string();
        inputs.push(Input::Command(put_away(&workspace())));
        inputs.push(Input::Command(put_back(&workspace())));
        for report in [
            Report::WorkspacePutAway {
                workspace: workspace(),
            },
            Report::PutAwayRefused {
                workspace: workspace(),
            },
            Report::Ended(Operation::PutAway(workspace())),
            Report::WorkspacePutBack {
                workspace: workspace(),
            },
            Report::PutBackRefused {
                workspace: workspace(),
            },
            Report::Ended(Operation::PutBack(workspace())),
        ] {
            inputs.push(Input::Report(report));
        }
    }
    inputs
}

/// A put-away reads every operation that can be under way on a session in
/// its workspace, and the workspace's own phase and hold: here, one
/// session with a start, a removal and its run, a message and a fork, an
/// archive, an arrangement and a move to a newer record, the project and
/// its workspaces coming and going, and the put-away. A run's other inputs
/// and shutdown act on the session alone; the small world has them.
fn put_away_world() -> Vec<Input> {
    let mut inputs = every_input(&["s1"], false, false, false);
    inputs.extend(putting_away());
    for command in [
        begin_start("s1"),
        begin_removal("s1"),
        launch("s1"),
        send("s1"),
        await_send("s1", SendIs::Taken),
        fork("s1"),
        archive("s1"),
        arrange("s1", None),
        move_on("s1"),
    ] {
        inputs.push(Input::Command(command));
    }
    for operation in [
        Operation::Run,
        Operation::Send,
        Operation::Fork,
        Operation::Archive,
        Operation::Arrange,
        Operation::Move,
    ] {
        inputs.push(Input::Report(Report::Ended(operation("s1".to_string()))));
    }
    inputs.push(Input::Report(run_ending("s1")));
    inputs.push(Input::Report(stored_for_record(W, "s1")));
    inputs.push(Input::Report(moved_on("s1")));
    inputs
}

/// A change to the worktrees of `P`'s repository, and its end.
fn worktree_change() -> Vec<Input> {
    let project = || P.to_string();
    vec![
        Input::Command(Command::Worktrees { project: project() }),
        Input::Report(Report::Ended(Operation::Worktrees(project()))),
    ]
}

/// The repository's worktrees are changed by operations on the project and
/// its workspaces, and read by nothing but the next change: here, every
/// input of the project and its workspaces, without a session.
fn worktrees_inputs() -> Vec<Input> {
    let mut inputs = inputs_of(&[], false, false, false, true);
    inputs.extend(worktree_change());
    inputs
}

/// A fork's row reads whether its session's workspace is held, by a delete
/// or by a removal of the workspace or the project, and the send's world
/// leaves the removals out. Here: one session, a fork of it, and every
/// input of the project, its workspaces and the session's own coming and
/// going, without a run or a send.
fn forked_inputs() -> Vec<Input> {
    let mut inputs = every_input(&["s1"], false, false, false);
    inputs.push(Input::Command(fork("s1")));
    let ended = Report::Ended(Operation::Fork("s1".into()));
    inputs.push(Input::Report(ended));
    inputs
}

/// Every input there is, of every kind at once: the whole world.
fn every_input_of_the_whole_world(sessions: &[&str]) -> Vec<Input> {
    let mut inputs = inputs_of(sessions, true, true, true, true);
    inputs.extend(worktree_change());
    inputs.extend(putting_away());
    inputs.extend(signing_in());
    for workspace in [ROOT, W] {
        inputs.push(Input::Command(bring_in(workspace)));
        for &session in sessions {
            inputs.push(Input::Command(store_brought_in(workspace, session)));
            inputs.push(Input::Report(stored_for_record(workspace, session)));
        }
    }
    inputs.push(Input::Report(Report::Ended(Operation::BringIn(record()))));
    inputs.push(Input::Command(bring_in_continuing(W)));
    for &session in sessions {
        inputs.push(Input::Command(store_continuing(W, session)));
        inputs.push(Input::Report(stored_for_continuing(W, session)));
    }
    inputs.push(Input::Report(Report::Ended(Operation::BringIn(
        continuing(),
    ))));
    inputs.extend(following_inputs());
    inputs.push(Input::Command(create_session(W, "s3")));
    inputs.push(Input::Command(Command::Move {
        session: "s3".into(),
        from: "r0".into(),
        to: continuing(),
    }));
    inputs.push(Input::Report(Report::SessionStored {
        row: Box::new(SessionRow {
            backend_session_id: Some("r0".into()),
            ..row("s3", W)
        }),
    }));
    inputs.push(Input::Report(Report::Ended(Operation::Move("s3".into()))));
    for &session in sessions {
        inputs.push(Input::Command(store_continuing_unreported(W, session)));
        inputs.push(Input::Command(move_on(session)));
        inputs.push(Input::Report(moved_on(session)));
        inputs.push(Input::Report(Report::Ended(Operation::Move(
            session.to_string(),
        ))));
    }
    inputs
}

fn inputs_of(
    sessions: &[&str],
    runs: bool,
    sections: bool,
    sends: bool,
    places: bool,
) -> Vec<Input> {
    let mut inputs = Vec::new();
    let workspaces = [ROOT, W];
    inputs.push(Input::Command(add_project(P)));
    inputs.push(Input::Command(remove_project()));
    for workspace in workspaces {
        inputs.push(Input::Command(remove_workspace(workspace)));
        for &session in sessions {
            inputs.push(Input::Command(create_session(workspace, session)));
        }
    }
    for &session in sessions {
        inputs.push(Input::Command(delete_session(session)));
        inputs.push(Input::Command(remove_session(session)));
        inputs.push(Input::Command(begin_exclusive(session)));
        if sections {
            inputs.push(Input::Command(archive(session)));
            inputs.push(Input::Command(arrange(session, None)));
            inputs.push(Input::Command(arrange(session, Some(SECTION))));
        }
        if sends {
            inputs.push(Input::Command(archive(session)));
            inputs.push(Input::Command(send(session)));
            inputs.push(Input::Command(send_to_running(session)));
            inputs.push(Input::Command(interrupt(session)));
            inputs.push(Input::Command(fork(session)));
            let ended = Report::Ended(Operation::Fork(session.to_string()));
            inputs.push(Input::Report(ended));
            for until in [SendIs::Taken, SendIs::Free, SendIs::Cancelled] {
                inputs.push(Input::Command(await_send(session, until)));
            }
            for stage in [
                SendStage::Checking,
                SendStage::Starting,
                SendStage::HandingOver,
            ] {
                let session = session.to_string();
                inputs.push(Input::Report(Report::SendStage { session, stage }));
            }
            for operation in [Operation::Send, Operation::Archive] {
                let ended = Report::Ended(operation(session.to_string()));
                inputs.push(Input::Report(ended));
            }
            // The writes a send's row reads.
            for change in [
                RowChange::Archived(true),
                RowChange::Archived(false),
                RowChange::Deleting(Deleting::Running),
            ] {
                let session = session.to_string();
                inputs.push(Input::Report(Report::RowWritten { session, change }));
            }
        }
        if runs {
            inputs.push(Input::Command(begin_start(session)));
            inputs.push(Input::Command(begin_removal(session)));
            inputs.push(Input::Command(launch(session)));
            inputs.push(Input::Command(await_run_end(session)));
        }
    }
    inputs.push(Input::Command(Command::CreateWorkspace {
        project: P.into(),
        workspace: W.into(),
    }));

    if sections {
        inputs.push(Input::Command(remove_section(SECTION)));
        let section = || SECTION.to_string();
        for report in [
            Report::SectionStored { section: section() },
            Report::SectionRemoved { section: section() },
            Report::Ended(Operation::RemoveSection(section())),
        ] {
            inputs.push(Input::Report(report));
        }
        for &session in sessions {
            for operation in [Operation::Archive, Operation::Arrange] {
                let ended = Report::Ended(operation(session.to_string()));
                inputs.push(Input::Report(ended));
            }
        }
    }
    let mut reports = vec![
        Report::ProjectStored { project: P.into() },
        Report::ProjectRemoved { project: P.into() },
        Report::ProjectRemovalRefused { project: P.into() },
        Report::Ended(Operation::AddProject(P.into())),
        Report::Ended(Operation::RemoveProject(P.into())),
    ];
    for workspace in workspaces {
        let workspace = workspace.to_string();
        reports.extend([
            Report::WorkspaceReady {
                workspace: workspace.clone(),
            },
            Report::WorkspaceCreateFailed {
                workspace: workspace.clone(),
                kept: false,
            },
            Report::WorkspaceCreateFailed {
                workspace: workspace.clone(),
                kept: true,
            },
            Report::WorkspaceRemoved {
                workspace: workspace.clone(),
            },
            Report::WorkspaceRemovalRefused {
                workspace: workspace.clone(),
            },
            Report::WorkspaceRemovalFailed {
                workspace: workspace.clone(),
            },
            Report::WorkspaceErrored {
                workspace: workspace.clone(),
            },
            Report::WorkspaceDeleted {
                workspace: workspace.clone(),
            },
            Report::Ended(Operation::CreateWorkspace(workspace.clone())),
            Report::Ended(Operation::RemoveWorkspace(workspace)),
        ]);
    }
    for &session in sessions {
        let session = session.to_string();
        // Its row, as any of the commands that admit it would store it.
        for workspace in workspaces {
            reports.push(stored_in(workspace, &session));
        }
        // Every kind of write, checked and not explored from; in a world
        // with sends, the writes a send's row reads are explored, above.
        // The send's own world holds only those; the whole world, every one.
        if !sends || places {
            reports.extend(
                writes(&session)
                    .into_iter()
                    .map(|change| Report::RowWritten {
                        session: session.clone(),
                        change,
                    }),
            );
        }
        reports.push(Report::StartEnded {
            session: session.clone(),
            failure: Some("it did not start".into()),
        });
        reports.extend([
            Report::SessionGone {
                session: session.clone(),
            },
            Report::Ended(Operation::CreateSession(session.clone())),
            Report::Ended(Operation::DeleteSession(session.clone())),
            Report::Ended(Operation::RemoveSession(session.clone())),
            Report::Ended(Operation::Exclusive(session.clone())),
        ]);
        if runs {
            reports.extend([
                Report::Ended(Operation::Run(session.clone())),
                run_ending(&session),
            ]);
        }
    }
    if runs {
        reports.push(Report::Closing);
    }
    // Whoever waits at any place of the queue may stop waiting.
    for place in 0..3 {
        reports.push(Report::GaveUp { place });
    }
    inputs.extend(reports.into_iter().map(Input::Report));
    if !places {
        inputs.retain(|input| !about_a_place(input));
    }
    inputs
}

/// Whether `input` is about a project or a workspace, not a session.
fn about_a_place(input: &Input) -> bool {
    let operation = |operation: &Operation| {
        matches!(
            operation,
            Operation::AddProject(_)
                | Operation::RemoveProject(_)
                | Operation::CreateWorkspace(_)
                | Operation::RemoveWorkspace(_)
                | Operation::PutAway(_)
                | Operation::PutBack(_)
        )
    };
    match input {
        Input::Command(command) => matches!(
            command,
            Command::AddProject { .. }
                | Command::RemoveProject { .. }
                | Command::CreateWorkspace { .. }
                | Command::RemoveWorkspace { .. }
                | Command::PutAway { .. }
                | Command::PutBack { .. }
        ),
        Input::Report(Report::Ended(ended)) => operation(ended),
        Input::Report(report) => matches!(
            report,
            Report::ProjectStored { .. }
                | Report::ProjectRemoved { .. }
                | Report::ProjectRemovalRefused { .. }
                | Report::WorkspaceReady { .. }
                | Report::WorkspaceCreateFailed { .. }
                | Report::WorkspaceRemoved { .. }
                | Report::WorkspaceRemovalRefused { .. }
                | Report::WorkspaceRemovalFailed { .. }
                | Report::WorkspaceErrored { .. }
                | Report::WorkspaceDeleted { .. }
                | Report::WorkspacePutAway { .. }
                | Report::PutAwayRefused { .. }
                | Report::WorkspacePutBack { .. }
                | Report::PutBackRefused { .. }
        ),
    }
}

/// The sessions in `workspace`, stored or arriving: every one is a session
/// Core holds (FLOW-RESUME-SESSION-R24).
fn sessions_in(state: &State, workspace: &str) -> usize {
    state
        .sessions()
        .filter(|(_, s)| s.workspace == workspace)
        .count()
}

/// What must hold of every state, whatever led to it.
fn check_state(state: &State) {
    for (id, session) in state.sessions() {
        assert!(
            state.workspace(&session.workspace).is_some(),
            "session {id} is in no workspace: {state:#?}"
        );
        // An arrangement under way into a section: the section is there,
        // and is not being removed.
        if let Some(Exclusive::Arrange { into: Some(into) }) = &session.exclusive {
            assert_eq!(
                state.section(into),
                Some(SectionPhase::Present),
                "{state:#?}"
            );
        }
        // A send is cancelled or handed over, never both.
        if let Some(send) = session.send {
            assert!(
                !(send.canceled && send.stage == SendStage::HandingOver),
                "{state:#?}"
            );
        }
        // A row is the row of the session it is kept for.
        if let Some(row) = &session.row {
            let named = (&row.id, &row.workspace_id);
            let kept = (id, &session.workspace);
            assert_eq!(named, kept, "{state:#?}");
        }
    }
    for (id, workspace) in state.workspaces() {
        let project = state.project(&workspace.project);
        assert!(
            project.is_some(),
            "workspace {id} has no project: {state:#?}"
        );
        let removal = match workspace.phase {
            WorkspacePhase::Removing { .. } => true,
            WorkspacePhase::Creating
            | WorkspacePhase::Ready
            | WorkspacePhase::Error
            | WorkspacePhase::PutAway
            | WorkspacePhase::PuttingAway
            | WorkspacePhase::PuttingBack => {
                workspace.root && project.map(|p| p.phase) == Some(ProjectPhase::Removing)
            }
        };
        // Putting away keeps the workspace and its sessions, and takes its
        // folder; putting back makes the folder again. Either holds it.
        let putting_away = matches!(
            workspace.phase,
            WorkspacePhase::PuttingAway | WorkspacePhase::PuttingBack
        );
        // The user's own folder is never put away, so never put back.
        assert!(
            !(workspace.root
                && matches!(
                    workspace.phase,
                    WorkspacePhase::PutAway
                        | WorkspacePhase::PuttingAway
                        | WorkspacePhase::PuttingBack
                )),
            "root workspace {id} is put away: {state:#?}"
        );
        // No workspace is held for removal with a session in it, whoever
        // started it (FLOW-RESUME-SESSION-R28).
        assert!(
            !removal || sessions_in(state, id) == 0,
            "workspace {id} is held for removal with a session: {state:#?}"
        );
        // No backend runs in a folder on its way out.
        let runs = state
            .sessions()
            .any(|(_, s)| &s.workspace == id && s.run != Run::Stopped);
        assert!(
            !((removal || putting_away) && runs),
            "workspace {id} is held for removal with a session running: {state:#?}"
        );
        // A workspace has one holder at most: a removal, a put-away or a
        // delete (PROTO-CORE-API-R131).
        assert!(
            !((removal || putting_away) && workspace.deleting.is_some()),
            "workspace {id} is held twice: {state:#?}"
        );
        // No session Ersa starts is in a workspace with no folder, or one
        // whose folder is still being made.
        let gone = matches!(
            workspace.phase,
            WorkspacePhase::PutAway | WorkspacePhase::PuttingAway | WorkspacePhase::PuttingBack
        );
        assert!(
            !(gone && runs),
            "a session runs in workspace {id}, which has no folder: {state:#?}"
        );
    }
    for (id, project) in state.projects() {
        if project.phase == ProjectPhase::Removing {
            let isolated = state
                .workspaces()
                .filter(|(_, w)| &w.project == id && !w.root)
                .count();
            assert_eq!(
                isolated, 0,
                "a project is removed with workspaces: {state:#?}"
            );
        }
    }
    // Nothing waits that could be answered: a held command is still held
    // when decided again.
    for held in state.held() {
        let mut again = state.clone();
        assert_eq!(
            step(&mut again, Input::Command(held.clone())).outcome,
            Outcome::Held,
            "{held:?} waits though it could be answered: {state:#?}"
        );
    }
}

/// A report that ends each thing under way in `state`, as its handle's
/// drop would, or stores what is being stored.
fn ends_of_what_is_under_way(state: &State) -> Vec<Report> {
    let mut reports = Vec::new();
    for (of, _) in state.sign_ins() {
        reports.push(Report::Ended(Operation::SignIn(of.clone())));
    }
    for (record, _) in state.bringing_in() {
        reports.push(Report::Ended(Operation::BringIn(record.clone())));
    }
    for workspace in state.following() {
        reports.push(Report::Ended(Operation::Follow(workspace.clone())));
    }
    for (id, phase) in state.sections() {
        match phase {
            SectionPhase::Removing => {
                reports.push(Report::Ended(Operation::RemoveSection(id.clone())));
            }
            SectionPhase::Present => {}
        }
    }
    for (id, project) in state.projects() {
        match project.phase {
            ProjectPhase::Adding => reports.push(Report::Ended(Operation::AddProject(id.clone()))),
            ProjectPhase::Removing => {
                reports.push(Report::Ended(Operation::RemoveProject(id.clone())));
            }
            ProjectPhase::Present => {}
        }
        if project.worktrees {
            reports.push(Report::Ended(Operation::Worktrees(id.clone())));
        }
    }
    for (id, workspace) in state.workspaces() {
        match workspace.phase {
            WorkspacePhase::Creating => {
                reports.push(Report::Ended(Operation::CreateWorkspace(id.clone())));
            }
            WorkspacePhase::Removing { .. } => {
                reports.push(Report::Ended(Operation::RemoveWorkspace(id.clone())));
            }
            WorkspacePhase::PuttingAway => {
                reports.push(Report::Ended(Operation::PutAway(id.clone())));
            }
            WorkspacePhase::PuttingBack => {
                reports.push(Report::Ended(Operation::PutBack(id.clone())));
            }
            WorkspacePhase::Ready | WorkspacePhase::Error | WorkspacePhase::PutAway => {}
        }
        if let Some(session) = &workspace.deleting {
            reports.push(Report::Ended(Operation::DeleteSession(session.clone())));
        }
    }
    for (id, session) in state.sessions() {
        if !session.stored() {
            reports.push(Report::Ended(Operation::CreateSession(id.clone())));
        }
        if session.removing {
            reports.push(Report::Ended(Operation::RemoveSession(id.clone())));
        }
        match &session.exclusive {
            Some(Exclusive::Archive) => {
                reports.push(Report::Ended(Operation::Archive(id.clone())));
            }
            Some(Exclusive::Arrange { .. }) => {
                reports.push(Report::Ended(Operation::Arrange(id.clone())));
            }
            Some(Exclusive::Other | Exclusive::Start) => {
                reports.push(Report::Ended(Operation::Exclusive(id.clone())));
            }
            Some(Exclusive::Move { .. }) => {
                reports.push(Report::Ended(Operation::Move(id.clone())));
            }
            None => {}
        }
        if session.send.is_some() {
            reports.push(Report::Ended(Operation::Send(id.clone())));
        }
        if session.forking {
            reports.push(Report::Ended(Operation::Fork(id.clone())));
        }
        match session.run {
            Run::Running | Run::Ending => {
                reports.push(Report::Ended(Operation::Run(id.clone())));
            }
            Run::Stopped => {}
        }
    }
    reports
}

/// No held command waits for ever, or on another in a cycle: once
/// everything under way has ended, and what the released commands began
/// has ended in turn, nothing is held (ARCH-CORE-R17).
fn check_every_held_command_is_answered(state: &State) {
    if state.held().is_empty() {
        return;
    }
    // A reporter waiting for a send to take the slot waits on nothing that
    // is under way: it leaves when its reporter does (`Admission::ask`
    // withdraws it).
    let for_a_beginning = |held: &Command| {
        let until = SendIs::Taken;
        matches!(held, Command::AwaitSend { until: u, .. } if *u == until)
    };
    let mut settling = state.clone();
    for _ in 0..16 {
        if settling.held().iter().all(for_a_beginning) {
            return;
        }
        let ends = ends_of_what_is_under_way(&settling);
        assert!(
            !ends.is_empty(),
            "held with nothing under way to wait for: {settling:#?}\nfrom {state:#?}"
        );
        for end in ends {
            step(&mut settling, Input::Report(end));
        }
    }
    panic!("still held after everything ended: {settling:#?}\nfrom {state:#?}");
}

/// What must hold of every step from `before` to `after`.
fn check_step(before: &State, input: &Input, outcome: &Outcome, after: &State) {
    let context = || format!("{input:?} -> {outcome:?}\nbefore {before:#?}\nafter {after:#?}");
    // A sign-in's step changes its sign-ins and the sign-ins waiting in
    // the queue, and nothing else; every other step leaves sign-ins as
    // they were. The worlds without sign-ins leave them out on that ground
    // (see `no_row_of_an_input_the_world_keeps_reads_a_sign_in`).
    if about_a_sign_in(input) {
        assert!(same_but_sign_ins(before, after), "{}", context());
    } else {
        assert!(before.sign_ins().eq(after.sign_ins()), "{}", context());
    }
    // A refusal, a hold's own state aside, and a report that does not fit
    // change nothing.
    match (input, outcome) {
        // An interrupt that is done marks the send cancelled, and that is
        // all it changes.
        (Input::Command(Command::Interrupt { session }), Outcome::Done) => {
            let was = before.session(session).and_then(|entry| entry.send);
            let was = was.expect("a send to cancel");
            assert_ne!(was.stage, SendStage::HandingOver, "{}", context());
            let mut marked = before.clone();
            step(&mut marked, input.clone());
            assert_eq!(&marked, after, "{}", context());
            let now = after.session(session).and_then(|entry| entry.send);
            let cancelled = Sending {
                canceled: true,
                ..was
            };
            assert_eq!(now, Some(cancelled), "{}", context());
            let unmarked = |state: &State| {
                let sessions = state.sessions().map(|(id, entry)| {
                    let mut entry = entry.clone();
                    entry.send = None;
                    (id.clone(), entry)
                });
                sessions.collect::<Vec<_>>()
            };
            assert_eq!(unmarked(before), unmarked(after), "{}", context());
            // And whoever waited to hear of it is told.
            let told = await_send(session, SendIs::Cancelled);
            let still: Vec<_> = before.held().iter().filter(|held| **held != told).collect();
            assert_eq!(
                still,
                after.held().iter().collect::<Vec<_>>(),
                "{}",
                context()
            );
        }
        // A cancel that is done stops the sign-in, and that is all it
        // changes: once that sign-in ends, the two states are one.
        (Input::Command(Command::CancelSignIn(of)), Outcome::Done) => {
            let ended = |state: &State| {
                let mut state = state.clone();
                let end = Report::Ended(Operation::SignIn(of.clone()));
                step(&mut state, Input::Report(end));
                state
            };
            assert_eq!(ended(before), ended(after), "{}", context());
        }
        (_, Outcome::Refused(_) | Outcome::Done | Outcome::Stale) => {
            assert_eq!(before, after, "{}", context());
        }
        (_, Outcome::Admitted(_) | Outcome::Held | Outcome::Noted) => {}
    }
    // A send is given the slot only when it is free, and its session is
    // neither being archived, archived, nor being deleted.
    if let (Input::Command(Command::Send { session, resumes }), Outcome::Admitted(_)) =
        (input, outcome)
    {
        let was = before.session(session).expect("an admitted session");
        let row = was.row.as_ref().expect("a stored row");
        assert_eq!(was.send, None, "{}", context());
        assert!(!was.forking, "{}", context());
        assert!(!before.being_archived(session), "{}", context());
        assert!(!row.archived && row.deleting.is_none(), "{}", context());
        let own_delete = before
            .workspace(&was.workspace)
            .and_then(|w| w.deleting.clone());
        assert_ne!(own_delete.as_ref(), Some(session), "{}", context());
        assert!(*resumes || was.run != Run::Stopped, "{}", context());
    }
    // No session is deleted while a fork of it is starting, and a fork
    // begins only when no message is on its way to its original, no other
    // fork of it is starting, and its workspace is not held.
    if let (Input::Command(Command::DeleteSession { session }), Outcome::Admitted(_)) =
        (input, outcome)
    {
        let was = before.session(session).expect("an admitted session");
        assert!(!was.forking, "{}", context());
        // Nor while a move changes the record it deletes
        // (FLOW-RESUME-SESSION-R42).
        assert!(
            !matches!(was.exclusive, Some(Exclusive::Move { .. })),
            "{}",
            context()
        );
    }
    if let (Input::Command(Command::Fork { session }), Outcome::Admitted(_)) = (input, outcome) {
        let was = before.session(session).expect("an admitted session");
        assert!(was.send.is_none() && !was.forking, "{}", context());
        assert!(
            !matches!(was.exclusive, Some(Exclusive::Move { .. })),
            "{}",
            context()
        );
        assert!(!before.workspace_held(&was.workspace), "{}", context());
        assert!(
            was.row.as_ref().is_some_and(|row| row.deleting.is_none()),
            "{}",
            context()
        );
    }
    // git changes a repository's worktrees one change at a time: one is
    // admitted only when none is under way there, and held while one is.
    if let Input::Command(Command::Worktrees { project }) = input
        && let Some(was) = before.project(project)
    {
        let expected = if was.worktrees {
            Outcome::Held
        } else {
            Outcome::Admitted(Operation::Worktrees(project.clone()))
        };
        assert_eq!(outcome, &expected, "{}", context());
    }
    // One sign-in at a time for a backend on a host: one is admitted only
    // when none is under way for it and Core is not closing, and starting;
    // a second while one is under way is refused, to join it
    // (PROTO-CORE-API-R156). A cancel stops one however far it got, and
    // only a start no cancel overtook counts (R160).
    if let Input::Command(Command::SignIn(of)) = input {
        let expected = match (before.closing(), before.sign_in(of)) {
            (true, _) => Outcome::Refused(Refusal::Closing),
            (false, Some(SignInPhase::Starting | SignInPhase::Started)) => {
                Outcome::Refused(Refusal::SigningIn)
            }
            // One on its way out is waited for, never joined.
            (false, Some(SignInPhase::Ending)) => Outcome::Held,
            (false, None) => Outcome::Admitted(Operation::SignIn(of.clone())),
        };
        assert_eq!(outcome, &expected, "{}", context());
        if let Outcome::Admitted(_) = outcome {
            assert_eq!(
                after.sign_in(of),
                Some(SignInPhase::Starting),
                "{}",
                context()
            );
        }
    }
    // A bring-in is answered as R171 orders its refusals, and admitted, it
    // reserves its record and changes nothing else (PROTO-CORE-API-R171).
    if let Input::Command(Command::BringIn { workspace, record }) = input {
        let expected = expected_bring_in(before, workspace, record);
        assert_eq!(outcome, &expected, "{}", context());
        if let Outcome::Admitted(_) = outcome {
            let mut unreserved = after.clone();
            step(
                &mut unreserved,
                Input::Report(Report::Ended(Operation::BringIn(record.clone()))),
            );
            assert_eq!(&unreserved, before, "{}", context());
        }
    }
    if let Input::Command(Command::StoreBroughtIn {
        workspace,
        session,
        record,
        earlier,
    }) = input
    {
        let expected = expected_store_brought_in(before, workspace, session, record, earlier);
        assert_eq!(outcome, &expected, "{}", context());
    }
    // A move is answered as its rows say, and admitted, it is the session's
    // one exclusive operation and changes nothing else
    // (FLOW-RESUME-SESSION-R42).
    if let Input::Command(Command::Move { session, from, to }) = input {
        let expected = expected_move(before, session, from, to);
        assert_eq!(outcome, &expected, "{}", context());
        if let Outcome::Admitted(_) = outcome {
            let mut ended = after.clone();
            let end = Report::Ended(Operation::Move(session.clone()));
            step(&mut ended, Input::Report(end));
            assert_eq!(&ended, before, "{}", context());
        }
    }
    if let Input::Command(Command::CancelSignIn(of)) = input {
        match before.sign_in(of) {
            None => assert_eq!(
                outcome,
                &Outcome::Refused(Refusal::NoSignIn),
                "{}",
                context()
            ),
            Some(_) => {
                assert_eq!(outcome, &Outcome::Done, "{}", context());
                assert_eq!(
                    after.sign_in(of),
                    Some(SignInPhase::Ending),
                    "{}",
                    context()
                );
            }
        }
    }
    if let Input::Report(Report::SignInStarted(of)) = input {
        let started = before.sign_in(of) == Some(SignInPhase::Starting);
        assert_eq!(outcome == &Outcome::Noted, started, "{}", context());
    }
    if let Input::Report(Report::SignInEnding(of)) = input {
        let started = before.sign_in(of) == Some(SignInPhase::Started);
        assert_eq!(outcome == &Outcome::Noted, started, "{}", context());
    }
    // A send is handed over only when it was not cancelled.
    if let (Input::Report(Report::SendStage { session, stage }), Outcome::Noted) = (input, outcome)
        && *stage == SendStage::HandingOver
    {
        let was = before.session(session).and_then(|entry| entry.send);
        assert!(was.is_some_and(|send| !send.canceled), "{}", context());
    }
    // No session is forgotten (FLOW-RESUME-SESSION-R28): one leaves only
    // when it is reported gone, or when it was never stored and its
    // admission ended.
    for (id, entry) in before.sessions() {
        let let_go = match input {
            Input::Report(Report::SessionGone { session }) => session == id,
            Input::Report(Report::Ended(Operation::CreateSession(session))) => {
                session == id && !entry.stored()
            }
            Input::Command(_) | Input::Report(_) => false,
        };
        assert!(
            after.session(id).is_some() || let_go,
            "session {id} was forgotten: {}",
            context()
        );
    }
    // No input takes a workspace from `error` to `ready`.
    for (id, workspace) in before.workspaces() {
        let was_error = matches!(
            workspace.phase,
            WorkspacePhase::Error
                | WorkspacePhase::Removing {
                    replaced: Replaced::Error
                }
        );
        let now = after.workspace(id).map(|w| w.phase);
        assert!(
            !(was_error && now == Some(WorkspacePhase::Ready)),
            "{id} went from error to ready: {}",
            context()
        );
        // No workspace goes with a session in it: no session is forgotten
        // (FLOW-RESUME-SESSION-R28).
        assert!(
            now.is_some() || sessions_in(before, id) == 0,
            "{id} went with a session: {}",
            context()
        );
    }
    // An archive or an arrangement is the session's one exclusive
    // operation: admitted only when none was under way.
    if let (
        Input::Command(Command::Archive { session } | Command::Arrange { session, .. }),
        Outcome::Admitted(_),
    ) = (input, outcome)
    {
        let was = before.session(session).expect("an admitted session");
        assert_eq!(was.exclusive, None, "{}", context());
    }
    // A section is removed only by a removal of it that is under way.
    for (id, _) in before.sections() {
        let removing = before.section(id) == Some(SectionPhase::Removing);
        assert!(after.section(id).is_some() || removing, "{}", context());
    }
    // No session is admitted into a workspace that is not ready or is
    // held: by its removal, by its project's, by a put-away or by a delete.
    if let Input::Command(Command::CreateSession { workspace, .. }) = input
        && matches!(outcome, Outcome::Admitted(_))
    {
        let entry = before.workspace(workspace).expect("an admitted workspace");
        assert_eq!(entry.phase, WorkspacePhase::Ready, "{}", context());
        assert!(!before.workspace_held(workspace), "{}", context());
        assert_eq!(
            before.project(&entry.project).map(|p| p.phase),
            Some(ProjectPhase::Present),
            "{}",
            context()
        );
    }
    // A delete, a removal of a session, and a removal of a workspace are
    // admitted only where nothing holds the workspace.
    let about = match (input, outcome) {
        (
            Input::Command(Command::DeleteSession { session } | Command::RemoveSession { session }),
            Outcome::Admitted(_),
        ) => before.session(session).map(|s| s.workspace.clone()),
        (Input::Command(Command::RemoveWorkspace { workspace, .. }), Outcome::Admitted(_)) => {
            Some(workspace.clone())
        }
        _ => None,
    };
    if let Some(workspace) = about {
        assert!(!before.workspace_held(&workspace), "{}", context());
    }
    // A run begins only on a stopped session, and never once Core is
    // closing; nor does a start, asked for or answered from the queue, nor
    // is a session created then.
    for (id, session) in after.sessions() {
        let was = before.session(id).map(|s| s.run);
        let began = session.run == Run::Running && was != Some(Run::Running);
        if began {
            assert_eq!(was, Some(Run::Stopped), "{}", context());
            assert!(!before.closing(), "{}", context());
        }
        let starting = |entry: Option<&SessionEntry>| {
            entry.is_some_and(|entry| entry.exclusive == Some(Exclusive::Start))
        };
        if starting(Some(session)) && !starting(before.session(id)) {
            assert!(
                !before.closing(),
                "a start began while closing: {}",
                context()
            );
        }
        assert!(
            was.is_some() || !before.closing(),
            "a session was created while closing: {}",
            context()
        );
    }
    // A session has one exclusive operation at most: one is admitted only
    // on a session with none.
    if let (
        Input::Command(
            Command::BeginExclusive { session }
            | Command::BeginStart { session }
            | Command::BeginRemoval { session },
        ),
        Outcome::Admitted(_),
    ) = (input, outcome)
    {
        assert!(!exclusive(before, session), "{}", context());
    }
}

/// Whether `before` and `after` differ in nothing but the rows of the
/// sessions `changed` names.
fn same_but_rows(before: &State, after: &State, changed: impl Fn(&str) -> bool) -> bool {
    let masked = |state: &State| {
        let sessions = state.sessions().map(|(id, entry)| {
            let mut entry = entry.clone();
            if changed(id) {
                entry.row = entry.row.map(|row| self::row(&row.id, &row.workspace_id));
            }
            (id.clone(), entry)
        });
        sessions.collect::<Vec<_>>()
    };
    masked(before) == masked(after)
        && before.projects().eq(after.projects())
        && before.workspaces().eq(after.workspaces())
        && before.held() == after.held()
        && before.closing() == after.closing()
}

/// Whether `input` begins, cancels or reports on a backend's sign-in.
fn about_a_sign_in(input: &Input) -> bool {
    kind_of(input).1 == Part::SignIns
}

/// Whether `before` and `after` differ in nothing but their sign-ins and
/// the sign-ins waiting in the queue: every other part, and every other
/// held command in its order.
fn same_but_sign_ins(before: &State, after: &State) -> bool {
    let others = |state: &State| -> Vec<Command> {
        let held = state.held().iter();
        held.filter(|c| !matches!(c, Command::SignIn(_)))
            .cloned()
            .collect()
    };
    before.projects().eq(after.projects())
        && before.workspaces().eq(after.workspaces())
        && before.sessions().eq(after.sessions())
        && before.sections().eq(after.sections())
        && before.bringing_in().eq(after.bringing_in())
        && before.closing() == after.closing()
        && others(before) == others(after)
}

/// Whether a row of the table reads what `change` writes: a send's or a
/// fork's, whether the session is archived or marked deleting; a move's
/// and a bring-in's, the record the session is on.
fn read_by_a_row(change: &RowChange) -> bool {
    match change {
        RowChange::Archived(_) | RowChange::Deleting(_) | RowChange::BackendId(_) => true,
        RowChange::Arranged { .. }
        | RowChange::Mode(_)
        | RowChange::Requested { .. }
        | RowChange::ForkLinkCleared => false,
    }
}

/// Only a step that changed the state answers a held command, and a
/// sign-in's step answers only a held sign-in: nothing else waits for one.
fn check_released(before: &State, input: &Input, stepped: &ersa_core::admission::Step) {
    if about_a_sign_in(input) {
        for (place, _) in &stepped.released {
            let answered = &before.held()[*place];
            assert!(
                matches!(answered, Command::SignIn(_)),
                "{input:?} answered {answered:?}"
            );
        }
    }
    match (input, &stepped.outcome) {
        // An interrupt that is done marked a send cancelled.
        (Input::Command(Command::Interrupt { .. }), Outcome::Done) => {}
        (_, Outcome::Refused(_) | Outcome::Done | Outcome::Held | Outcome::Stale) => {
            assert!(stepped.released.is_empty(), "{input:?}");
        }
        (_, Outcome::Admitted(_) | Outcome::Noted) => {}
    }
}

/// Hashes a fingerprint by its low half: it is spread evenly already, and
/// hashing it again would cost every step of an exploration time.
#[derive(Default)]
struct Spread(u64);

impl Hasher for Spread {
    fn write(&mut self, _: &[u8]) {
        unreachable!("only fingerprints are hashed with this");
    }

    fn write_u128(&mut self, fingerprint: u128) {
        // The low half; the high half picks the shard (`Reached::insert`).
        self.0 = (fingerprint & u128::from(u64::MAX)) as u64;
    }

    fn finish(&self) -> u64 {
        self.0
    }
}

/// How many locks the reached states are split under: many more than an
/// exploration has threads, so two seldom want the same one.
const SHARDS: usize = 256;

/// The states an exploration has reached, each kept as a 128-bit
/// fingerprint of the whole state: two independent 64-bit hashes of it.
/// A state takes kilobytes and a fingerprint 16 bytes, so the threads of
/// an exploration share the set without copying states into it. Two
/// different states share a fingerprint with a chance of about n²/2¹²⁹
/// for n states: below 10⁻²⁹ for the largest world on a check, far below
/// the chance of a fault in the machine that runs it.
struct Reached {
    shards: Vec<Mutex<HashSet<u128, BuildHasherDefault<Spread>>>>,
}

impl Reached {
    fn new() -> Self {
        let shards = (0..SHARDS).map(|_| Mutex::default()).collect();
        Reached { shards }
    }

    /// Whether `state` is reached for the first time.
    fn insert(&self, state: &State) -> bool {
        let hashing = BuildHasherDefault::<DefaultHasher>::default();
        let high = hashing.hash_one((0u8, state));
        let low = hashing.hash_one((1u8, state));
        let fingerprint = (u128::from(high) << 64) | u128::from(low);
        let shard = usize::try_from(high >> 56).expect("eight bits") % SHARDS;
        lock(&self.shards[shard]).insert(fingerprint)
    }

    fn len(&self) -> usize {
        self.shards.iter().map(|shard| lock(shard).len()).sum()
    }
}

/// The lock's value, even when a thread panicked holding it: a failed
/// check panics, and the other threads only need to learn to stop.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// How many threads explore at once in this whole test binary: as many as a
/// CI runner has processors, and no more. Each world is a test of its own and
/// libtest runs tests side by side, so the explorations share these few
/// processors rather than each taking its own: the binary then explores on
/// no more threads than one exploration did, and leaves the rest of it to the
/// test binaries running beside it and to the person whose machine it is.
fn exploring_threads() -> usize {
    std::thread::available_parallelism()
        .map_or(1, NonZeroUsize::get)
        .min(4)
}

/// How many threads are exploring now, across every exploration.
static EXPLORING: Mutex<usize> = Mutex::new(0);
/// Signalled when a thread stops exploring for a while.
static TURN_ENDED: Condvar = Condvar::new();

/// One thread's turn to explore, of the [`exploring_threads`] there are;
/// the turn ends when this is dropped, a panic's unwinding included.
struct Turn;

impl Turn {
    /// Waits for a turn.
    fn take() -> Turn {
        let mut exploring = lock(&EXPLORING);
        while *exploring >= exploring_threads() {
            exploring = TURN_ENDED
                .wait(exploring)
                .unwrap_or_else(PoisonError::into_inner);
        }
        *exploring += 1;
        Turn
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        *lock(&EXPLORING) -= 1;
        TURN_ENDED.notify_one();
    }
}
/// How each state an exploration reached was first reached: the place in
/// the level before of the state it came from, and the input that led from
/// there. Kept this way a state takes five bytes, and is made again when its
/// inputs are applied: whole, it takes kilobytes.
#[derive(Default)]
struct Level {
    from: Vec<u32>,
    by: Vec<u8>,
}

impl Level {
    fn len(&self) -> usize {
        self.from.len()
    }

    fn push(&mut self, from: usize, by: usize) {
        self.from
            .push(u32::try_from(from).expect("fewer than 2^32 states a level"));
        self.by
            .push(u8::try_from(by).expect("fewer than 256 inputs"));
    }

    fn extend(&mut self, other: Level) {
        self.from.extend(other.from);
        self.by.extend(other.by);
    }
}

/// How many states of a level a thread takes at a time.
const CHUNK: usize = 256;

/// What an exploration's threads share.
struct Explorers<'a> {
    inputs: &'a [Input],
    held: usize,
    sends: bool,
    visit: &'a (dyn Fn(&State) + Sync),
    reached: Reached,
    /// The states it starts from; the first level holds their places.
    starts: Vec<State>,
    /// A check failed on one thread: the others stop.
    failed: AtomicBool,
}

impl Explorers<'_> {
    /// Checks a state reached for the first time and shows it to `visit`.
    fn arrive(&self, state: &State) {
        check_state(state);
        check_every_held_command_is_answered(state);
        (self.visit)(state);
    }

    /// The state at `place` in the last of `levels`, made again from where
    /// it started by the inputs of its route.
    fn remake(&self, levels: &[Level], place: usize) -> State {
        let (first, later) = levels.split_first().expect("a first level");
        let mut route = Vec::with_capacity(later.len());
        let mut place = place;
        for level in later.iter().rev() {
            route.push(level.by[place]);
            place = level.from[place] as usize;
        }
        let mut state = self.starts[first.from[place] as usize].clone();
        for &by in route.iter().rev() {
            step(&mut state, self.inputs[usize::from(by)].clone());
        }
        state
    }

    /// Applies every input in each state of the last of `levels`, on every
    /// thread, and returns the states first reached from them, as the next
    /// level, and how many steps it took.
    fn expand(&self, levels: &[Level], threads: usize) -> (Level, usize) {
        let last = levels.last().expect("a level");
        let chunks = last.len().div_ceil(CHUNK);
        let taken = AtomicUsize::new(0);
        let work = || {
            // A failed check panics; this stops the other threads at their
            // next chunk rather than let them finish the level.
            struct Stop<'a>(&'a AtomicBool);
            impl Drop for Stop<'_> {
                fn drop(&mut self) {
                    if std::thread::panicking() {
                        self.0.store(true, Ordering::Relaxed);
                    }
                }
            }
            let _stop = Stop(&self.failed);
            let mut made = Vec::new();
            let mut steps = 0;
            // States of one level are made from the level before, and those
            // that share a state they came from lie next to each other: the
            // last one made again is kept for the next.
            let mut kept: Option<(usize, State)> = None;
            loop {
                // A turn for each chunk, so the explorations under way take
                // turns on the binary's few processors.
                let _turn = Turn::take();
                let chunk = taken.fetch_add(1, Ordering::Relaxed);
                if chunk >= chunks || self.failed.load(Ordering::Relaxed) {
                    break;
                }
                let mut next = Level::default();
                for place in chunk * CHUNK..last.len().min((chunk + 1) * CHUNK) {
                    let state = match levels.split_last() {
                        Some((_, [])) | None => self.remake(levels, place),
                        Some((level, before)) => {
                            let from = level.from[place] as usize;
                            if kept.as_ref().is_none_or(|(at, _)| *at != from) {
                                kept = Some((from, self.remake(before, from)));
                            }
                            let (_, parent) = kept.as_ref().expect("kept above");
                            let mut state = parent.clone();
                            step(
                                &mut state,
                                self.inputs[usize::from(level.by[place])].clone(),
                            );
                            state
                        }
                    };
                    steps += self.apply_every_input(&state, place, &mut next);
                }
                made.push((chunk, next));
            }
            (made, steps)
        };
        let mut made = Vec::new();
        let mut steps = 0;
        std::thread::scope(|scope| {
            let workers: Vec<_> = (0..threads).map(|_| scope.spawn(work)).collect();
            for worker in workers {
                let (chunks, taken) = worker
                    .join()
                    .unwrap_or_else(|panic| std::panic::resume_unwind(panic));
                made.extend(chunks);
                steps += taken;
            }
        });
        // In the order of the states they came from, so those that share
        // one lie next to each other.
        made.sort_unstable_by_key(|(chunk, _)| *chunk);
        let mut next = Level::default();
        for (_, level) in made {
            next.extend(level);
        }
        (next, steps)
    }

    /// Applies every input in `before`, at `place` in its level, checks
    /// each step, and adds each state first reached to `next`. Returns how
    /// many steps it took.
    fn apply_every_input(&self, before: &State, place: usize, next: &mut Level) -> usize {
        for (by, input) in self.inputs.iter().enumerate() {
            let mut after = before.clone();
            // Every input has an answer in every state: `step` never panics.
            let stepped = step(&mut after, input.clone());
            check_step(before, input, &stepped.outcome, &after);
            check_released(before, input, &stepped);
            // A write changes one session's row and nothing else, answers no
            // held command, and no row of the table reads a row's contents:
            // the state it leads to decides every input as this one does, so
            // it is checked here and not explored again.
            match input {
                // So is how a start ended: it changes why the session's
                // last start failed, which no row of the table reads.
                Input::Report(Report::StartEnded { session, .. }) => {
                    assert!(stepped.released.is_empty(), "{input:?}");
                    let mut same = after.clone();
                    let forgotten = Input::Report(Report::StartEnded {
                        session: session.clone(),
                        failure: None,
                    });
                    step(&mut same, forgotten);
                    assert_eq!(&same, before, "{input:?}");
                    continue;
                }
                Input::Report(Report::RowWritten { session, change })
                    if !self.sends || !read_by_a_row(change) =>
                {
                    assert!(stepped.released.is_empty(), "{input:?}");
                    assert!(
                        same_but_rows(before, &after, |id| id == session),
                        "{input:?}"
                    );
                    check_state(&after);
                    continue;
                }
                Input::Command(_) | Input::Report(_) => {}
            }
            if after.held().len() <= self.held && self.reached.insert(&after) {
                self.arrive(&after);
                next.push(place, by);
            }
        }
        self.inputs.len()
    }
}

/// Every state `inputs` reach with at most `held` commands held, each
/// checked and shown to `visit` once, with every input applied in it.
/// `sends`: whether the inputs hold the writes a row reads (a send's, a
/// move's: [`read_by_a_row`]), which are then explored from. Explored a level at a time, the states one step
/// further than the last, on up to four threads. Returns how many states
/// there are.
fn explore(inputs: &[Input], held: usize, sends: bool, visit: &(dyn Fn(&State) + Sync)) -> usize {
    explore_from(vec![State::default(), world()], inputs, held, sends, visit)
}

/// [`explore`], from `starts`.
fn explore_from(
    starts: Vec<State>,
    inputs: &[Input],
    held: usize,
    sends: bool,
    visit: &(dyn Fn(&State) + Sync),
) -> usize {
    let threads = exploring_threads();

    let mut explorers = Explorers {
        inputs,
        held,
        sends,
        visit,
        reached: Reached::new(),
        starts: Vec::new(),
        failed: AtomicBool::new(false),
    };
    for start in starts {
        if explorers.reached.insert(&start) {
            explorers.arrive(&start);
            explorers.starts.push(start);
        }
    }
    let mut first = Level::default();
    for place in 0..explorers.starts.len() {
        // A start came from nowhere: its place is its own.
        first.push(place, 0);
    }
    let mut levels = vec![first];
    let mut steps = 0;
    while levels.last().is_some_and(|level| level.len() > 0) {
        let (next, taken) = explorers.expand(&levels, threads);
        steps += taken;
        levels.push(next);
    }
    let states = explorers.reached.len();
    assert!(steps > states);
    states
}

/// The states [`explore`] reaches, for a small world's checks of what is
/// among them.
fn explore_with(inputs: Vec<Input>, held: usize, sends: bool) -> HashSet<State> {
    let states = Mutex::new(HashSet::new());
    explore(&inputs, held, sends, &|state| {
        lock(&states).insert(state.clone());
    });
    states.into_inner().unwrap_or_else(PoisonError::into_inner)
}

/// `input` with the second session's name for the first's: an input about
/// one session is the same row of the table as about another.
fn of_the_first_session(input: &Input) -> String {
    format!("{input:?}").replace("\"s2\"", "\"s1\"")
}

// verifies: ARCH-CORE-R28
#[test]
fn every_input_is_in_a_world() {
    let explored: HashSet<String> = worlds()
        .iter()
        .flat_map(|world| world.inputs.iter().map(of_the_first_session))
        .collect();
    let whole: HashSet<String> = every_input_of_the_whole_world(&["s1", "s2"])
        .iter()
        .map(of_the_first_session)
        .collect();
    // Every input of the table is explored in some world: one added to the
    // whole world and to no smaller one fails here.
    let mut left_out: Vec<&String> = whole.difference(&explored).collect();
    left_out.sort();
    assert!(left_out.is_empty(), "in no world: {left_out:#?}");
    // And the whole world holds every input any world explores.
    let mut missing: Vec<&String> = explored.difference(&whole).collect();
    missing.sort();
    assert!(missing.is_empty(), "not in the whole world: {missing:#?}");
    // Every kind of command, report, operation's end and row write there
    // is, not only those listed here: a new one fails to compile in
    // `kind_of` until it is named, and the count fails until some input of
    // it is in the world.
    let whole = every_input_of_the_whole_world(&["s1"]);
    let kinds: HashSet<&str> = whole.iter().map(|input| kind_of(input).0).collect();
    assert_eq!(kinds.len(), 28 + 25 + 21 + 7, "{kinds:#?}");
    for change in writes("s1") {
        let (session, change) = ("s1".to_string(), change);
        let written = Input::Report(Report::RowWritten { session, change });
        assert!(whole.contains(&written), "{written:?}");
    }
}

// Every world's test checks every step and every state it reaches as R28,
// R15 and R17 say; each asserts what only its world reaches.
// verifies: ARCH-CORE-R28
// verifies: ARCH-CORE-R15
// verifies: ARCH-CORE-R17
#[test]
fn every_input_in_every_reachable_state_of_the_small_world_keeps_what_admission_promises() {
    // The small world: one project, its two workspaces and one session,
    // given every input there is, with up to two commands held at once.
    // Every phase of a project, a workspace, a session and its run, every
    // operation, shutdown, and every way one command waits behind another
    // is reached.
    let whole = explored("small");
    for wanted in [
        WorkspacePhase::Creating,
        WorkspacePhase::Ready,
        WorkspacePhase::Error,
        WorkspacePhase::Removing {
            replaced: Replaced::Ready,
        },
        WorkspacePhase::Removing {
            replaced: Replaced::Error,
        },
    ] {
        assert!(
            whole.iter().any(|s| phase(s, W) == Some(wanted)),
            "{wanted:?} was never reached"
        );
    }
    for wanted in [Run::Stopped, Run::Running, Run::Ending] {
        assert!(
            whole.iter().any(|s| run_of(s, "s1") == Some(wanted)),
            "{wanted:?} was never reached"
        );
    }
    assert!(whole.iter().any(|s| s.closing()));
    assert!(whole.iter().any(|s| s.held().len() == 2));
    // A start again told apart from the session's other exclusive
    // operations, before its launch and once its run is admitted
    // (PROTO-AGENT-EVENTS-R27).
    let starting = |s: &State, run: Run| {
        s.session("s1")
            .is_some_and(|entry| entry.exclusive == Some(Exclusive::Start) && entry.run == run)
    };
    assert!(whole.iter().any(|s| starting(s, Run::Stopped)));
    assert!(whole.iter().any(|s| starting(s, Run::Running)));
    assert!(
        whole
            .iter()
            .any(|s| s.workspace(W).is_some_and(|w| w.deleting.is_some()))
    );
    assert!(whole.iter().any(|s| exclusive(s, "s1")));
}

// verifies: ARCH-CORE-R28
// verifies: ARCH-CORE-R15
// verifies: ARCH-CORE-R17
#[test]
fn every_input_in_every_reachable_state_of_two_sessions_keeps_what_admission_promises() {
    // Two sessions with every input is over a million states, minutes of
    // run. What two sessions add is what one does to the other through
    // the workspace they share: a delete's hold, which the other's fork
    // and message read, a row still being stored, a removal that waits or
    // is refused. Those are explored with two
    // sessions and one command held at a time, without the inputs of a
    // run, which act on one session alone: a removal reads whether any
    // session is there, never whether one runs.
    let pairs = explored("pairs");
    assert!(
        pairs
            .iter()
            .any(|s| s.sessions().filter(|(_, session)| session.stored()).count() == 2)
    );
}

// verifies: ARCH-CORE-R28
// verifies: ARCH-CORE-R15
// verifies: ARCH-CORE-R17
#[test]
fn every_input_in_every_reachable_state_of_a_fork_keeps_what_admission_promises() {
    // A fork against the removals: its row reads whether the session's
    // workspace is held, which the send's world below never changes by a
    // removal. One session, one command held at a time.
    let forked = explored("forked");
    let with_fork =
        |wanted: fn(&State) -> bool| forked.iter().any(|s| forking(s, "s1") && wanted(s));
    // A fork under way while another workspace is removed, and while the
    // session's own delete holds its workspace: each began before the hold,
    // and none begins under one (`check_step`). Its project is never
    // removed meanwhile: the session refuses that (FLOW-RESUME-SESSION-R28).
    assert!(with_fork(|s| matches!(
        phase(s, W),
        Some(WorkspacePhase::Removing { .. })
    )));
    assert!(with_fork(|s| s
        .workspaces()
        .any(|(_, w)| w.deleting.is_some())));
    assert!(
        forked
            .iter()
            .any(|s| !forking(s, "s1") && s.session("s1").is_some())
    );
}

// verifies: ARCH-CORE-R28
// verifies: ARCH-CORE-R15
// verifies: ARCH-CORE-R17
#[test]
fn every_input_in_every_reachable_state_of_a_put_away_keeps_what_admission_promises() {
    // Putting a workspace away against everything under way on a session
    // there and on the workspace: one session, its run, a message and a
    // fork, one command held at a time. Each phase of a put-away is
    // reached, and a removal of a put-away workspace.
    let put = explored("put away");
    for wanted in [
        WorkspacePhase::PuttingAway,
        WorkspacePhase::PutAway,
        WorkspacePhase::PuttingBack,
        WorkspacePhase::Removing {
            replaced: Replaced::PutAway,
        },
    ] {
        assert!(
            put.iter()
                .any(|s| phase(s, W) == Some(wanted) && s.session("s1").is_some()),
            "{wanted:?} was never reached with a session"
        );
    }
}

// verifies: ARCH-CORE-R28
// verifies: ARCH-CORE-R15
// verifies: ARCH-CORE-R17
#[test]
fn every_input_in_every_reachable_state_of_arranging_keeps_what_admission_promises() {
    // Archive, arrange, a section's coming and going, and a send's
    // question, with every other input but a run's: their rows read the
    // session's exclusive operation, whether its row is stored, and the
    // section's phase, never the run. One session, one section, up to two
    // commands held at once.
    let arranged = explored("arranged");
    for wanted in [SectionPhase::Present, SectionPhase::Removing] {
        assert!(
            arranged.iter().any(|s| s.section(SECTION) == Some(wanted)),
            "{wanted:?} was never reached"
        );
    }
    let has = |wanted: fn(&Exclusive) -> bool| {
        let under_way = |s: &State| s.session("s1").and_then(|entry| entry.exclusive.clone());
        arranged
            .iter()
            .any(|s| under_way(s).as_ref().is_some_and(wanted))
    };
    assert!(has(|e| matches!(e, Exclusive::Archive)));
    assert!(has(|e| matches!(e, Exclusive::Arrange { into: Some(_) })));
    assert!(has(|e| matches!(e, Exclusive::Arrange { into: None })));
    assert!(has(|e| matches!(e, Exclusive::Other)));
    // An archive waiting its turn, and a removal waiting for an arrangement.
    let held = |wanted: fn(&Command) -> bool| arranged.iter().any(|s| s.held().iter().any(wanted));
    assert!(held(|c| matches!(c, Command::Archive { .. })));
    assert!(held(|c| matches!(c, Command::RemoveSection { .. })));
    assert!(held(|c| matches!(c, Command::Arrange { .. })));
}

// verifies: ARCH-CORE-R28
// verifies: ARCH-CORE-R15
// verifies: ARCH-CORE-R17
#[test]
fn every_input_in_every_reachable_state_of_a_send_keeps_what_admission_promises() {
    // The send slot: one session, with every input of a run (a stopped
    // session takes a message only from a sender that can start it), the
    // archive, the session's delete and the row's marks a send is refused
    // for, and one command held at a time.
    let sent = explored("sent");
    let reached = |wanted: Sending| sent.iter().any(|s| sending(s, "s1") == Some(wanted));
    for stage in [
        SendStage::Checking,
        SendStage::Starting,
        SendStage::HandingOver,
    ] {
        let canceled = false;
        assert!(reached(Sending { stage, canceled }), "{stage:?}");
    }
    for stage in [SendStage::Checking, SendStage::Starting] {
        let canceled = true;
        assert!(reached(Sending { stage, canceled }), "{stage:?} cancelled");
    }
    // A send under way in a session that has since been archived, marked
    // deleting, or lost its run: each was let in before.
    let with_send =
        |wanted: fn(&State) -> bool| sent.iter().any(|s| sending(s, "s1").is_some() && wanted(s));
    assert!(with_send(|s| s.row("s1").is_some_and(|row| row.archived)));
    assert!(with_send(|s| s
        .row("s1")
        .is_some_and(|row| row.deleting.is_some())));
    assert!(with_send(|s| run_of(s, "s1") == Some(Run::Ending)));
    // A fork starting, on its own, beside the original's exclusive
    // operation, and in a session that has since been marked deleting.
    let with_fork = |wanted: fn(&State) -> bool| sent.iter().any(|s| forking(s, "s1") && wanted(s));
    assert!(with_fork(|s| !exclusive(s, "s1")));
    assert!(with_fork(|s| exclusive(s, "s1")));
    assert!(with_fork(|s| s
        .row("s1")
        .is_some_and(|row| row.deleting.is_some())));
    assert!(
        !sent
            .iter()
            .any(|s| forking(s, "s1") && sending(s, "s1").is_some())
    );
}

// verifies: ARCH-CORE-R28
// verifies: ARCH-CORE-R15
// verifies: ARCH-CORE-R17
#[test]
fn every_input_in_every_reachable_state_of_worktree_changes_keeps_what_admission_promises() {
    // Changes to the repository's worktrees, with the project and its
    // workspaces through every phase, up to two changes waiting.
    let changed = explored("worktrees");
    let changing = |s: &State| s.project(P).is_some_and(|p| p.worktrees);
    assert!(changed.iter().any(|s| changing(s) && s.held().len() == 2));
    assert!(changed.iter().any(|s| {
        let removing = ProjectPhase::Removing;
        changing(s) && s.project(P).is_some_and(|p| p.phase == removing)
    }));
}

/// Numbers that are the same on every machine for a seed (xorshift).
struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % sides as u64).unwrap()
    }
}

/// Says which walk failed, and where, when a check panics, and stops the
/// walks on other threads.
struct Walking<'a> {
    seed: u64,
    step: usize,
    failed: &'a AtomicBool,
}

impl Drop for Walking<'_> {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.failed.store(true, Ordering::Relaxed);
            let (seed, step) = (self.seed, self.step);
            eprintln!("the walk failed at step {step} under ERSA_WALK={seed}");
        }
    }
}

/// Every input of the world the walks go through: every input there is,
/// two sessions' worth. `walk` takes it with and without shutdown.
struct Walks {
    inputs: Vec<Input>,
    open: Vec<Input>,
}

impl Walks {
    fn new() -> Self {
        let inputs = every_input_of_the_whole_world(&["s1", "s2"]);
        let closing = Input::Report(Report::Closing);
        let open = inputs.iter().filter(|i| **i != closing).cloned().collect();
        Walks { inputs, open }
    }

    /// One walk of 300 steps, at random from `seed`, checking every step
    /// and every state `first` says it reaches for the first time. The
    /// same seed walks the same way on every machine.
    fn walk(&self, seed: u64, failed: &AtomicBool, first: &mut dyn FnMut(&State) -> bool) {
        let mut walking = Walking {
            seed,
            step: 0,
            failed,
        };
        let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        // From nothing, and from a project that is there already.
        let mut state = if seed.is_multiple_of(2) {
            State::default()
        } else {
            world()
        };
        // Shutdown ends a walk: nothing starts after it. One walk in four
        // may meet it; the others go on without.
        let inputs = if seed.is_multiple_of(4) {
            &self.inputs
        } else {
            &self.open
        };
        for step_number in 0..300 {
            walking.step = step_number;
            let input = inputs[dice.roll(inputs.len())].clone();
            let before = state.clone();
            let stepped = step(&mut state, input.clone());
            check_step(&before, &input, &stepped.outcome, &state);
            check_released(&before, &input, &stepped);
            // More held than three: the walk does not go there.
            if state.held().len() > 3 {
                state = before;
                continue;
            }
            if first(&state) {
                check_state(&state);
                check_every_held_command_is_answered(&state);
            }
        }
    }
}

/// Seeds the scheduled run (ARCH-CORE-R24) found a walk breaking a check
/// from, walked on every check besides the counted ones so what they found
/// stays found. Both reached a record that two sessions held, a stored one
/// and one admitted and not yet stored, and a move onto it whose refusal
/// the model named the other session for (issue #856).
const FOUND_BY_THE_SCHEDULE: [u64; 2] = [1_796_565_498_022_457, 1_796_478_331_038_011];

// The exhaustive worlds above each leave some kind of input out, with the
// reason no row they keep reads it. This takes no such reason on trust: it
// walks the one world with every input there is (two sessions, sections,
// sends, forks, runs, sign-ins, the project and its workspaces, shutdown,
// up to three commands held), at random from a seed, and checks every step
// and every state it passes as the exhaustive worlds do. A walk that fails
// prints its seed; `ERSA_WALK=<seed>` walks that one alone, here.
// verifies: ARCH-CORE-R20
#[test]
fn a_walk_over_the_whole_world_keeps_what_admission_promises() {
    let walks = Walks::new();
    let one = std::env::var("ERSA_WALK").ok();
    let seeds: Vec<u64> = match &one {
        Some(seed) => vec![seed.parse().expect("ERSA_WALK is a number")],
        None => (1..=2_000).chain(FOUND_BY_THE_SCHEDULE).collect(),
    };
    let mut passed: HashSet<State> = HashSet::new();
    let failed = AtomicBool::new(false);
    for seed in seeds {
        walks.walk(seed, &failed, &mut |state| passed.insert(state.clone()));
    }
    // One walk run alone says nothing of where they all go.
    if one.is_some() {
        return;
    }
    // It went somewhere: thousands of states, with what only this world
    // has together: both sessions stored, a run beside a send, a workspace
    // on its way out while a section is, Core closing with a command held.
    assert!(passed.len() > 5_000, "only {} states", passed.len());
    let reached = |wanted: fn(&State) -> bool| passed.iter().any(wanted);
    assert!(reached(|s| s
        .sessions()
        .filter(|(_, e)| e.stored())
        .count()
        == 2));
    assert!(reached(
        |s| run_of(s, "s1") == Some(Run::Running) && sending(s, "s2").is_some()
    ));
    assert!(reached(|s| {
        let removing = matches!(phase(s, W), Some(WorkspacePhase::Removing { .. }));
        removing && s.section(SECTION) == Some(SectionPhase::Removing)
    }));
    assert!(reached(|s| s.closing() && !s.held().is_empty()));
}

/// How long the scheduled run walks.
const SCHEDULED_WALKING: std::time::Duration = std::time::Duration::from_secs(30 * 60);

// The scheduled run: the walks above, from seeds of its own for each run,
// on four threads for half an hour, each state checked as it is passed (a
// set of the states passed would grow for as long as it runs). Its seeds
// count up from the time it starts, far past the walks above. Too long for
// every check: `cargo test -p ersa-core --release --test admission --
// --ignored walks_from_new_seeds`.
// verifies: ARCH-CORE-R24
#[test]
#[ignore = "half an hour"]
fn walks_from_new_seeds_for_half_an_hour_keep_what_admission_promises() {
    let walks = Walks::new();
    let since_1970 = std::time::UNIX_EPOCH.elapsed().expect("a clock past 1970");
    let first_seed = since_1970.as_secs() * 1_000_000;
    eprintln!("walking from seed {first_seed} for {SCHEDULED_WALKING:?}");
    let started = std::time::Instant::now();
    let next_seed = AtomicU64::new(first_seed);
    let failed = AtomicBool::new(false);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                while started.elapsed() < SCHEDULED_WALKING && !failed.load(Ordering::Relaxed) {
                    let seed = next_seed.fetch_add(1, Ordering::Relaxed);
                    walks.walk(seed, &failed, &mut |_| true);
                }
            });
        }
    });
    let walked = next_seed.load(Ordering::Relaxed) - first_seed;
    eprintln!("{walked} walks of 300 steps in {:?}", started.elapsed());
}

/// Three backends' sign-ins, one in each phase, begun in `state`.
fn with_sign_ins(mut state: State) -> State {
    let [starting, started, ending] = ["x", "y", "z"].map(sign_in_of);
    command(&mut state, Command::SignIn(starting));
    command(&mut state, Command::SignIn(started.clone()));
    report(&mut state, Report::SignInStarted(started));
    command(&mut state, Command::SignIn(ending.clone()));
    command(&mut state, Command::CancelSignIn(ending));
    state
}

/// `state` with every sign-in in it ended, which must answer nothing held.
fn without_sign_ins(state: &State) -> State {
    let mut without = state.clone();
    for (of, _) in state.sign_ins() {
        let ended = Input::Report(Report::Ended(Operation::SignIn(of.clone())));
        let stepped = step(&mut without, ended);
        assert!(stepped.released.is_empty(), "{state:#?}");
    }
    without
}

/// A sign-in and its phase, owned.
fn owned((of, phase): (&SignInOf, &SignInPhase)) -> (SignInOf, SignInPhase) {
    (of.clone(), *phase)
}

// Most worlds leave sign-ins out because no row of an input they keep reads
// a sign-in. Together the worlds below hold every input but a sign-in's
// (`every_input_is_in_a_world`); each is explored from its starts with three
// sign-ins under way, one in each phase, and in every state every input is
// applied with and without them: the same answer, the same commands
// answered, the same change. That a sign-in's step changes nothing but
// sign-ins, and no other step changes one, `check_step` and
// `check_released` check on every step of every world.
//
// One test per world, so they run side by side and a failure names its
// world; the list of worlds and the tests come from the one list below.
macro_rules! no_row_reads_a_sign_in_in {
    ($($test:ident: $world:literal,)*) => {
        /// Every world with no sign-in, each checked by a test of its own.
        const WITHOUT_SIGN_INS: &[&str] = &[$($world),*];
        $(
            #[test]
            fn $test() {
                no_row_of_an_input_the_world_keeps_reads_a_sign_in($world);
            }
        )*
    };
}

// verifies: ARCH-CORE-R30
no_row_reads_a_sign_in_in! {
    no_row_of_an_input_the_small_world_keeps_reads_a_sign_in: "small",
    no_row_of_an_input_of_two_sessions_reads_a_sign_in: "pairs",
    no_row_of_an_input_of_arranging_reads_a_sign_in: "arranged",
    no_row_of_an_input_of_a_send_reads_a_sign_in: "sent",
    no_row_of_an_input_of_a_fork_reads_a_sign_in: "forked",
    no_row_of_an_input_of_worktree_changes_reads_a_sign_in: "worktrees",
    no_row_of_an_input_of_a_put_away_reads_a_sign_in: "put away",
    no_row_of_an_input_of_a_bring_in_reads_a_sign_in: "brought in",
    no_row_of_an_input_of_a_move_reads_a_sign_in: "moved",
    no_row_of_an_input_of_following_reads_a_sign_in: "following",
}

// verifies: ARCH-CORE-R30
#[test]
fn every_world_without_a_sign_in_is_checked_for_one() {
    let without: HashSet<&str> = worlds()
        .iter()
        .filter(|world| !world.inputs.iter().any(about_a_sign_in))
        .map(|world| world.name)
        .collect();
    let checked: HashSet<&str> = WITHOUT_SIGN_INS.iter().copied().collect();
    assert_eq!(
        checked, without,
        "every world with no sign-in, and no other"
    );
}

/// Explores the world `name` with three sign-ins under way, applying every
/// input with and without them in every state it reaches.
fn no_row_of_an_input_the_world_keeps_reads_a_sign_in(name: &str) {
    let World {
        held,
        sends,
        states,
        inputs,
        ..
    } = world_named(name);
    let starts = vec![with_sign_ins(State::default()), with_sign_ins(world())];
    let under_way: Vec<_> = starts[0].sign_ins().map(owned).collect();
    assert_eq!(under_way.len(), 3);
    let reached = explore_from(starts, &inputs, held, sends, &|state| {
        // Nothing the world holds ends or changes a sign-in.
        assert!(state.sign_ins().map(owned).eq(under_way.iter().cloned()));
        let bare = without_sign_ins(state);
        for input in &inputs {
            let mut with = state.clone();
            let stepped = step(&mut with, input.clone());
            let mut alone = bare.clone();
            let stepped_alone = step(&mut alone, input.clone());
            let context = || format!("{name}: {input:?}\nin {state:#?}");
            assert_eq!(stepped.outcome, stepped_alone.outcome, "{}", context());
            assert_eq!(stepped.released, stepped_alone.released, "{}", context());
            // The same change, and the sign-ins as they were.
            assert!(same_but_sign_ins(&with, &alone), "{}", context());
            assert!(with.sign_ins().eq(state.sign_ins()), "{}", context());
        }
    });
    // The sign-ins under way change no state's count, so as many as without.
    assert_eq!(reached, states, "the states {name} reaches with sign-ins");
}

// A held sign-in waits in the one queue beside commands of every other
// kind: a time limit names a place in it, and a release answers its
// commands in order. Here two backends' sign-ins and changes to a
// repository's worktrees, with shutdown, up to two commands held at once:
// a sign-in waiting before or after another kind of command.
// verifies: ARCH-CORE-R28
#[test]
fn a_held_sign_in_waits_beside_a_held_command_of_another_kind() {
    let states = explored("signing in beside");
    let held = |first: fn(&Command) -> bool, second: fn(&Command) -> bool| {
        states
            .iter()
            .any(|s| matches!(s.held(), [a, b] if first(a) && second(b)))
    };
    let sign_in = |c: &Command| matches!(c, Command::SignIn(_));
    let worktrees = |c: &Command| matches!(c, Command::Worktrees { .. });
    assert!(held(sign_in, worktrees));
    assert!(held(worktrees, sign_in));
    // Shutdown answers a held sign-in at once (nothing starts once Core is
    // closing), and leaves the change to the worktrees waiting beside a
    // sign-in still under way.
    assert!(
        states
            .iter()
            .all(|s| !(s.closing() && s.held().iter().any(sign_in)))
    );
    assert!(states.iter().any(|s| {
        s.closing() && s.sign_ins().next().is_some() && s.held().iter().any(worktrees)
    }));
}

// -- What no world holds together (ARCH-CORE-R29) ---------------------------

/// The parts of admission's state, as the inputs that change them fall into:
/// an input left out of a world is put in each phase its part reaches,
/// together with the other inputs of its part that world leaves out.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Part {
    /// Projects and their workspaces coming and going.
    Places,
    /// Putting a workspace away and back.
    PuttingAway,
    /// A session's coming and going.
    Sessions,
    /// What is written to a session's stored row.
    Rows,
    /// A session's exclusive operation, a start among them, and its run.
    Runs,
    Sends,
    Forks,
    /// Archiving, arranging, and the sections arranged into.
    Sections,
    BringingIn,
    Moves,
    Worktrees,
    Following,
    SignIns,
    Closing,
    /// Giving up a place in the queue of held commands.
    Queue,
}

/// The row of the table `input` is decided by, as its name, and the part
/// of the state it is about. Two inputs of one kind on other sessions,
/// workspaces or records are one row: a world holds the row with the names
/// it takes. A new kind of command or report fails to compile here until
/// it is named and given a part.
fn kind_of(input: &Input) -> (&'static str, Part) {
    use Part::*;
    match input {
        Input::Command(command) => match command {
            Command::AddProject { .. } => ("AddProject", Places),
            Command::RemoveProject { .. } => ("RemoveProject", Places),
            Command::CreateWorkspace { .. } => ("CreateWorkspace", Places),
            Command::RemoveWorkspace { .. } => ("RemoveWorkspace", Places),
            Command::PutAway { .. } => ("PutAway", PuttingAway),
            Command::PutBack { .. } => ("PutBack", PuttingAway),
            Command::CreateSession { .. } => ("CreateSession", Sessions),
            Command::Move { .. } => ("Move", Moves),
            Command::BringIn { .. } => ("BringIn", BringingIn),
            Command::StoreBroughtIn { .. } => ("StoreBroughtIn", BringingIn),
            Command::DeleteSession { .. } => ("DeleteSession", Sessions),
            Command::RemoveSession { .. } => ("RemoveSession", Sessions),
            Command::BeginExclusive { .. } => ("BeginExclusive", Runs),
            Command::Archive { .. } => ("Archive", Sections),
            Command::Arrange { .. } => ("Arrange", Sections),
            Command::RemoveSection { .. } => ("RemoveSection", Sections),
            Command::Send { .. } => ("Send", Sends),
            Command::Interrupt { .. } => ("Interrupt", Sends),
            Command::Fork { .. } => ("Fork", Forks),
            Command::AwaitSend { .. } => ("AwaitSend", Sends),
            Command::BeginStart { .. } => ("BeginStart", Runs),
            Command::BeginRemoval { .. } => ("BeginRemoval", Runs),
            Command::Launch { .. } => ("Launch", Runs),
            Command::AwaitRunEnd { .. } => ("AwaitRunEnd", Runs),
            Command::Worktrees { .. } => ("Worktrees", Worktrees),
            Command::Follow { .. } => ("Follow", Following),
            Command::SignIn(_) => ("SignIn", SignIns),
            Command::CancelSignIn(_) => ("CancelSignIn", SignIns),
        },
        Input::Report(Report::Ended(operation)) => match operation {
            Operation::AddProject(_) => ("Ended(AddProject)", Places),
            Operation::RemoveProject(_) => ("Ended(RemoveProject)", Places),
            Operation::CreateWorkspace(_) => ("Ended(CreateWorkspace)", Places),
            Operation::RemoveWorkspace(_) => ("Ended(RemoveWorkspace)", Places),
            Operation::PutAway(_) => ("Ended(PutAway)", PuttingAway),
            Operation::PutBack(_) => ("Ended(PutBack)", PuttingAway),
            Operation::CreateSession(_) => ("Ended(CreateSession)", Sessions),
            Operation::BringIn(_) => ("Ended(BringIn)", BringingIn),
            Operation::DeleteSession(_) => ("Ended(DeleteSession)", Sessions),
            Operation::RemoveSession(_) => ("Ended(RemoveSession)", Sessions),
            Operation::Exclusive(_) => ("Ended(Exclusive)", Runs),
            Operation::Archive(_) => ("Ended(Archive)", Sections),
            Operation::Arrange(_) => ("Ended(Arrange)", Sections),
            Operation::Move(_) => ("Ended(Move)", Moves),
            Operation::Send(_) => ("Ended(Send)", Sends),
            Operation::Fork(_) => ("Ended(Fork)", Forks),
            Operation::RemoveSection(_) => ("Ended(RemoveSection)", Sections),
            Operation::Run(_) => ("Ended(Run)", Runs),
            Operation::Worktrees(_) => ("Ended(Worktrees)", Worktrees),
            Operation::Follow(_) => ("Ended(Follow)", Following),
            Operation::SignIn(_) => ("Ended(SignIn)", SignIns),
        },
        Input::Report(Report::RowWritten { change, .. }) => match change {
            RowChange::Archived(_) => ("RowWritten(Archived)", Rows),
            RowChange::Arranged { .. } => ("RowWritten(Arranged)", Rows),
            RowChange::Deleting(_) => ("RowWritten(Deleting)", Rows),
            RowChange::Mode(_) => ("RowWritten(Mode)", Rows),
            RowChange::BackendId(_) => ("RowWritten(BackendId)", Rows),
            RowChange::Requested { .. } => ("RowWritten(Requested)", Rows),
            RowChange::ForkLinkCleared => ("RowWritten(ForkLinkCleared)", Rows),
        },
        Input::Report(report) => match report {
            Report::ProjectStored { .. } => ("ProjectStored", Places),
            Report::ProjectRemoved { .. } => ("ProjectRemoved", Places),
            Report::ProjectRemovalRefused { .. } => ("ProjectRemovalRefused", Places),
            Report::WorkspaceReady { .. } => ("WorkspaceReady", Places),
            Report::WorkspaceCreateFailed { .. } => ("WorkspaceCreateFailed", Places),
            Report::WorkspaceRemoved { .. } => ("WorkspaceRemoved", Places),
            Report::WorkspaceRemovalRefused { .. } => ("WorkspaceRemovalRefused", Places),
            Report::WorkspaceRemovalFailed { .. } => ("WorkspaceRemovalFailed", Places),
            Report::WorkspaceErrored { .. } => ("WorkspaceErrored", Places),
            Report::WorkspaceDeleted { .. } => ("WorkspaceDeleted", Places),
            Report::WorkspacePutAway { .. } => ("WorkspacePutAway", PuttingAway),
            Report::PutAwayRefused { .. } => ("PutAwayRefused", PuttingAway),
            Report::WorkspacePutBack { .. } => ("WorkspacePutBack", PuttingAway),
            Report::PutBackRefused { .. } => ("PutBackRefused", PuttingAway),
            Report::SessionStored { .. } => ("SessionStored", Sessions),
            Report::SectionStored { .. } => ("SectionStored", Sections),
            Report::SectionRemoved { .. } => ("SectionRemoved", Sections),
            Report::SendStage { .. } => ("SendStage", Sends),
            Report::StartEnded { .. } => ("StartEnded", Runs),
            Report::SessionGone { .. } => ("SessionGone", Sessions),
            Report::RunEnding { .. } => ("RunEnding", Runs),
            Report::SignInStarted(_) => ("SignInStarted", SignIns),
            Report::SignInEnding(_) => ("SignInEnding", SignIns),
            Report::Closing => ("Closing", Closing),
            Report::GaveUp { .. } => ("GaveUp", Queue),
            Report::Ended(_) | Report::RowWritten { .. } => unreachable!("matched above"),
        },
    }
}

/// How two inputs stand to each other's sessions: on the same session, on
/// two sessions, or with at least one of them on none. A world holds two
/// kinds together only in the relations it puts them in: one that takes
/// both on its one session leaves them out on two.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
enum Relation {
    SameSession,
    OtherSessions,
    NoSession,
}

fn relation(one: &Input, other: &Input) -> Relation {
    match (session_named(one), session_named(other)) {
        (Some(one), Some(other)) if one == other => Relation::SameSession,
        (Some(_), Some(_)) => Relation::OtherSessions,
        _ => Relation::NoSession,
    }
}

/// Two kinds of input, and how they stand to each other's sessions.
type Pair = (&'static str, &'static str, Relation);

/// Every two kinds of input some world holds together, in each relation it
/// holds them in, each pair both ways.
fn held_together() -> HashSet<Pair> {
    let mut together = HashSet::new();
    for world in worlds() {
        for one in &world.inputs {
            for other in &world.inputs {
                together.insert((kind_of(one).0, kind_of(other).0, relation(one, other)));
            }
        }
    }
    together
}

/// The session `input` names, if it names one.
fn session_named(input: &Input) -> Option<&'static str> {
    let named = format!("{input:?}");
    ["s1", "s2", "s3"]
        .into_iter()
        .find(|session| named.contains(&format!("\"{session}\"")))
}

/// A step that led to a phase: the input, its answer, and the held
/// commands it answered, each with its answer.
type Led = (Input, Outcome, Vec<(Command, Outcome)>);

/// The held commands `released` answered, by command: where a command
/// waits in the queue is the one order every held command reads, which is
/// left to the random sequences (R29).
fn answered(before: &State, released: &[(usize, Outcome)]) -> Vec<(Command, Outcome)> {
    let held = before.held();
    let answered = released
        .iter()
        .map(|(place, outcome)| (held[*place].clone(), outcome.clone()));
    answered.collect()
}

/// The states `from` reaches through `inputs` alone, each with the steps
/// that led there: every phase those inputs reach beside what `from`
/// holds. The kinds of input whose step changed the state are added to
/// `changing`. A step that is held is not taken: it changes only the
/// queue's order.
fn phases_of(
    from: &State,
    inputs: &[Input],
    changing: &mut HashSet<&'static str>,
) -> Vec<(State, Vec<Led>)> {
    let (mut at, mut path) = (from.clone(), Vec::new());
    let mut seen: HashSet<State> = HashSet::from([from.clone()]);
    let mut phases: Vec<(State, Vec<Led>)> = Vec::new();
    // Breadth first: `phases[next]` is the next phase to take steps from.
    let mut next = 0;
    loop {
        for input in inputs {
            let mut after = at.clone();
            let stepped = step(&mut after, input.clone());
            if after == at || stepped.outcome == Outcome::Held {
                continue;
            }
            changing.insert(kind_of(input).0);
            if seen.insert(after.clone()) {
                let mut led = path.clone();
                let released = answered(&at, &stepped.released);
                led.push((input.clone(), stepped.outcome, released));
                phases.push((after, led));
            }
        }
        let Some((state, led)) = phases.get(next) else {
            break;
        };
        (at, path) = (state.clone(), led.clone());
        next += 1;
        // One part's phases, on one session, are few; more means the
        // inputs grouped together are not one part.
        assert!(
            phases.len() < 2_000,
            "{} phases through {:?}",
            phases.len(),
            inputs
                .iter()
                .map(|input| format!("{input:?}"))
                .collect::<Vec<_>>()
        );
    }
    phases
}

/// Whether a held command and its answer is about a command `state` holds.
fn held_in(state: &State) -> impl Fn(&(Command, Outcome)) -> bool + '_ {
    |(command, _)| state.held().contains(command)
}

/// How `input` in `with`, a phase `led` to from `state`, differs from it in
/// `state` alone, if it does: its answer, the held commands it answers, or
/// its change, seen by taking the steps that led to the phase after it.
/// Those steps must give the answers they gave, which checks the other way
/// too: they read nothing `input` changed. A held command only one of the
/// two answers, because the other answered it first, is the queue's order.
fn compare(state: &State, with: &State, led: &[Led], input: &Input) -> Option<String> {
    let mut alone = state.clone();
    let stepped_alone = step(&mut alone, input.clone());
    let mut beside = with.clone();
    let stepped = step(&mut beside, input.clone());
    if stepped.outcome != stepped_alone.outcome {
        let (with, without) = (stepped.outcome, stepped_alone.outcome);
        return Some(format!(
            "answered {with:?} beside them, {without:?} without"
        ));
    }
    let mut alone_answered = answered(state, &stepped_alone.released);
    alone_answered.retain(held_in(with));
    let mut beside_answered = answered(with, &stepped.released);
    beside_answered.retain(held_in(state));
    if alone_answered != beside_answered {
        return Some(format!(
            "answered {beside_answered:?} beside them, {alone_answered:?} without"
        ));
    }
    // A command it answered from the queue changes the state by its own
    // row, and what led to the phase is not taken again after that: the
    // owner's choice (#806), left to the random sequences, as holding them
    // together would grow a world by half again. Its change is still
    // compared, field by field.
    if !stepped_alone.released.is_empty() {
        return changed_alike(state, &alone, with, &beside);
    }
    let mut after = alone;
    for (other, answer, released) in led {
        let before = after.clone();
        let again = step(&mut after, other.clone());
        if &again.outcome != answer {
            let now = again.outcome;
            return Some(format!(
                "{other:?} answered {now:?} after it, {answer:?} before"
            ));
        }
        let mut then = released.clone();
        then.retain(held_in(&before));
        let now = answered(&before, &again.released);
        if now != then {
            return Some(format!(
                "{other:?} answered {now:?} after it, {then:?} before"
            ));
        }
    }
    (after != beside).then(|| "changed the state otherwise beside them".into())
}

/// Every field of `state` but the held commands, each by name, with its
/// value. A new field of an entry fails to compile here until it is named.
fn fields(state: &State) -> BTreeMap<String, String> {
    let mut fields = BTreeMap::new();
    let mut put = |name: String, value: &dyn std::fmt::Debug| {
        fields.insert(name, format!("{value:?}"));
    };
    for (id, project) in state.projects() {
        let ProjectEntry {
            folder,
            phase,
            worktrees,
        } = project;
        put(format!("project {id} folder"), folder);
        put(format!("project {id} phase"), phase);
        put(format!("project {id} worktrees"), worktrees);
    }
    for (id, workspace) in state.workspaces() {
        let WorkspaceEntry {
            project,
            root,
            phase,
            deleting,
        } = workspace;
        put(format!("workspace {id} project"), project);
        put(format!("workspace {id} root"), root);
        put(format!("workspace {id} phase"), phase);
        put(format!("workspace {id} deleting"), deleting);
    }
    for (id, session) in state.sessions() {
        let SessionEntry {
            workspace,
            arriving_for,
            row,
            removing,
            exclusive,
            send,
            start_failure,
            forking,
            run,
        } = session;
        put(format!("session {id} workspace"), workspace);
        put(format!("session {id} arriving for"), arriving_for);
        put(format!("session {id} row"), row);
        put(format!("session {id} removing"), removing);
        put(format!("session {id} exclusive"), exclusive);
        put(format!("session {id} send"), send);
        put(format!("session {id} start failure"), start_failure);
        put(format!("session {id} forking"), forking);
        put(format!("session {id} run"), run);
    }
    for (id, phase) in state.sections() {
        put(format!("section {id}"), phase);
    }
    for (of, phase) in state.sign_ins() {
        put(format!("sign-in {of:?}"), phase);
    }
    for (record, session) in state.bringing_in() {
        put(format!("bringing in {record:?}"), session);
    }
    for workspace in state.following() {
        put(format!("following {workspace}"), &());
    }
    put("closing".into(), &state.closing());
    fields
}

/// Whether an input changed `state` to `alone` and `with` to `beside`
/// alike, field by field, leaving what changed `state` to `with` as it was.
fn changed_alike(state: &State, alone: &State, with: &State, beside: &State) -> Option<String> {
    let [state, alone, with, beside] = [state, alone, with, beside].map(fields);
    let names: BTreeSet<&String> = [&state, &alone, &with, &beside]
        .iter()
        .flat_map(|fields| fields.keys())
        .collect();
    for name in names {
        let [was, now, theirs, both] =
            [&state, &alone, &with, &beside].map(|fields| fields.get(name));
        let ours = was != now;
        let other = was != theirs;
        let alike = match (ours, other) {
            (true, true) => false,
            (_, false) => both == now,
            (false, true) => both == theirs,
        };
        if !alike {
            return Some(format!(
                "{name} changed otherwise beside them: {both:?}, not {now:?}"
            ));
        }
    }
    None
}

/// What one world's exploration found: each kind of its inputs that read
/// what left-out inputs change, with the kinds of those inputs, how often
/// and a first example; and every pair it compared.
#[derive(Default)]
struct Compared {
    read: BTreeMap<(&'static str, Vec<&'static str>), (usize, String)>,
    pairs: HashSet<Pair>,
}

/// Explores `world`, and in every state it reaches puts the inputs it
/// leaves out in each phase they reach: one part of the state at a time,
/// on one session at a time, which keeps the phases few. Each input of the
/// world is compared with and without the phase where no world holds it
/// beside those inputs in the relation they stand in ([`compare`]).
///
/// What it leaves out is put on a second session only in [`TWO_SESSIONS`];
/// every other world has it on its first session, or on none.
fn compare_with_what_it_leaves_out(world: &World, together: &HashSet<Pair>) -> Compared {
    let two = TWO_SESSIONS.contains(&world.name);
    let ours = |session: Option<&str>| two || session.is_none_or(|session| session == "s1");
    // The inputs of the walk's world, which holds every input. Sign-ins
    // have their own check, on every check, and giving up a place in the
    // queue reads only its order.
    let candidates: Vec<Input> = every_input_of_the_whole_world(&["s1", "s2"])
        .into_iter()
        .filter(|input| !matches!(kind_of(input).1, Part::SignIns | Part::Queue))
        .filter(|input| ours(session_named(input)))
        .collect();
    let apart = |one: &Input, other: &Input| {
        !together.contains(&(kind_of(one).0, kind_of(other).0, relation(one, other)))
    };
    // For each part and session, the world's inputs grouped by which of
    // those left-out inputs no world holds beside them: those are put in
    // their phases together, and only those inputs compared against them.
    let mut overlays: Vec<(Vec<Input>, Vec<Input>)> = Vec::new();
    let groups: HashSet<(Part, Option<&str>)> = candidates
        .iter()
        .map(|input| (kind_of(input).1, session_named(input)))
        .collect();
    for (part, session) in groups {
        for input in &world.inputs {
            let phased: Vec<Input> = candidates
                .iter()
                .filter(|other| kind_of(other).1 == part && session_named(other) == session)
                .filter(|other| apart(input, other))
                .cloned()
                .collect();
            if phased.is_empty() {
                continue;
            }
            match overlays.iter_mut().find(|(others, _)| *others == phased) {
                Some((_, checked)) => checked.push(input.clone()),
                None => overlays.push((phased, vec![input.clone()])),
            }
        }
    }
    let found = Mutex::new(Compared::default());
    let reached = explore(&world.inputs, world.held, world.sends, &|state| {
        for (phased, checked) in &overlays {
            let mut changing = HashSet::new();
            let phases = phases_of(state, phased, &mut changing);
            if phases.is_empty() {
                continue;
            }
            let mut read = Vec::new();
            for (with, led) in &phases {
                for input in checked {
                    // A session the phase brings into being is read by
                    // every input on it, as a session's creation is in
                    // every world: not compared again for each way in.
                    let made = |session| state.session(session).is_none();
                    if session_named(input).is_some_and(made) {
                        continue;
                    }
                    if let Some(why) = compare(state, with, led, input) {
                        read.push((input, led, why));
                    }
                }
            }
            let mut found = lock(&found);
            for input in checked {
                for other in phased
                    .iter()
                    .filter(|other| changing.contains(kind_of(other).0))
                {
                    let pair = (kind_of(input).0, kind_of(other).0, relation(input, other));
                    found.pairs.insert(pair);
                }
            }
            for (input, led, why) in read {
                let mut others: Vec<&str> =
                    led.iter().map(|(other, ..)| kind_of(other).0).collect();
                others.sort_unstable();
                others.dedup();
                let steps: Vec<&Input> = led.iter().map(|(other, ..)| other).collect();
                let example = || format!("{why}: {input:?}\nafter {steps:?}\nfrom {state:#?}");
                let entry = found.read.entry((kind_of(input).0, others));
                entry.or_insert_with(|| (0, example())).0 += 1;
            }
        }
    });
    let name = world.name;
    assert_eq!(reached, world.states, "the states {name} reaches");
    found.into_inner().unwrap_or_else(PoisonError::into_inner)
}

/// The worlds whose leave-outs are put on a second session too: they hold
/// two sessions and each one's coming and going. A read across two sessions
/// by a part neither holds is left to the random sequences: the owner's
/// choice (#806), as putting every part on a second session in every world
/// took about thirteen minutes.
const TWO_SESSIONS: [&str; 2] = ["pairs", "brought in"];

// Each world leaves inputs out, and two kinds no world holds together must
// read nothing the other changes (R29). This checks every such pair against
// the table, as the sign-in check above does for sign-ins: in every state
// of every world, what it leaves out is put in each phase it reaches, and
// every input of the world that no world holds beside it, in the relation
// they stand in to each other's sessions, must answer alike, answer the
// same held commands and change the state alike. Then it checks that every
// two kinds of input no world holds together on one session, or with one
// on none, were compared so in some world: a world without a session can
// put no send in a phase, so a send and a change to the worktrees are
// compared in the send's world.
//
// Left to the random sequences: sign-ins, which have their own check on
// every check; giving up a place in the queue (`GaveUp`), which reads only
// its order; two sessions, outside [`TWO_SESSIONS`]; a phase that needs an
// input of another part the world leaves out; a session's coming into
// being, against each way in; and what led to a phase, after an input that
// answered a held command.
//
// About six minutes in an optimized build, so it runs in the daily run,
// not on every check: `cargo test -p ersa-core --release --test admission --
// --ignored no_input`. `ERSA_WORLD=<name>` checks that world alone.
// verifies: ARCH-CORE-R29
#[test]
#[ignore = "minutes"]
fn no_input_reads_what_an_input_no_world_holds_beside_it_changes() {
    let together = held_together();
    let one = std::env::var("ERSA_WORLD").ok();
    let mut compared: HashSet<Pair> = HashSet::new();
    let mut read = Vec::new();
    for world in worlds() {
        if one.as_deref().is_some_and(|one| one != world.name) {
            continue;
        }
        let started = std::time::Instant::now();
        let found = compare_with_what_it_leaves_out(&world, &together);
        eprintln!("{} in {:?}", world.name, started.elapsed());
        compared.extend(found.pairs);
        for ((kind, others), (times, example)) in found.read {
            read.push(format!(
                "{}: {kind} reads {others:?} ({times} states): {example}",
                world.name
            ));
        }
    }
    assert!(read.is_empty(), "{}", read.join("\n\n"));
    if one.is_some() {
        return;
    }
    // Every two kinds no world holds together, on one session or with at
    // least one on none, compared one way or the other in some world. On
    // two sessions, only those [`TWO_SESSIONS`] reach are compared.
    let whole: Vec<Input> = every_input_of_the_whole_world(&["s1", "s2"])
        .into_iter()
        .filter(|input| !matches!(kind_of(input).1, Part::SignIns | Part::Queue))
        .collect();
    let mut never: Vec<Pair> = Vec::new();
    for one in &whole {
        for other in &whole {
            let pair = (kind_of(one).0, kind_of(other).0, relation(one, other));
            let turned = (pair.1, pair.0, pair.2);
            let seen = compared.contains(&pair) || compared.contains(&turned);
            let one_session = pair.2 != Relation::OtherSessions;
            let apart = !together.contains(&pair);
            if pair.0 <= pair.1 && one_session && apart && !seen && !never.contains(&pair) {
                never.push(pair);
            }
        }
    }
    never.sort_unstable();
    assert!(
        never.is_empty(),
        "{} compared in no world: {never:#?}",
        never.len()
    );
}

// -- One change to a repository's worktrees at a time ----------------------

/// [`world`] and a second project in another folder, with its root.
fn two_projects() -> State {
    let mut existing = existing();
    let other = Folder {
        host: "local".into(),
        key: "c:/other".into(),
    };
    existing.projects.push(("p2".into(), other));
    existing.workspaces.push(ExistingWorkspace {
        id: "p2-root".into(),
        project: "p2".into(),
        root: true,
        phase: WorkspacePhase::Ready,
    });
    State::restored(existing)
}

fn worktrees(project: &str) -> Command {
    Command::Worktrees {
        project: project.into(),
    }
}

// git dies when two of its worktree commands run in one repository at once
// (each reads the others' records while one is half written): a second
// change waits for the first, and begins when it ends.
// verifies: PROTO-CORE-API-R118
#[test]
fn a_second_change_to_a_repositorys_worktrees_waits_for_the_first() {
    let mut state = two_projects();
    let first = Operation::Worktrees(P.into());
    assert_eq!(command(&mut state, worktrees(P)), admitted(first.clone()));
    assert_eq!(command(&mut state, worktrees(P)), Outcome::Held);
    assert_eq!(command(&mut state, worktrees(P)), Outcome::Held);
    // Another repository's worktrees wait for nothing of this one's.
    let other = Operation::Worktrees("p2".into());
    assert_eq!(command(&mut state, worktrees("p2")), admitted(other));
    // The first ends: the one that waited longest begins, and only it.
    let ended = step(&mut state, Input::Report(Report::Ended(first.clone())));
    assert_eq!(ended.outcome, Outcome::Noted);
    assert_eq!(ended.released, vec![(0, admitted(first.clone()))]);
    assert_eq!(state.held(), &[worktrees(P)]);
    let ended = step(&mut state, Input::Report(Report::Ended(first.clone())));
    assert_eq!(ended.released, vec![(0, admitted(first.clone()))]);
    assert!(state.held().is_empty());
    // With none under way, a change begins at once.
    report(&mut state, Report::Ended(first.clone()));
    assert!(!state.project(P).unwrap().worktrees);
    assert_eq!(command(&mut state, worktrees(P)), admitted(first));
}

#[test]
fn a_change_to_the_worktrees_of_no_project_is_refused() {
    let mut state = world();
    let before = state.clone();
    let outcome = command(&mut state, worktrees("p2"));
    assert_eq!(outcome, Outcome::Refused(Refusal::NoProject));
    assert_eq!(state, before);
    // And an end for a change that is not under way changes nothing.
    let ended = Report::Ended(Operation::Worktrees(P.into()));
    assert_eq!(report(&mut state, ended), Outcome::Stale);
}

// A delete or a removal already under way when Core begins to close
// finishes its git work: its turn is not refused.
#[test]
fn a_change_to_the_worktrees_is_not_refused_while_core_closes() {
    let mut state = world();
    report(&mut state, Report::Closing);
    let outcome = command(&mut state, worktrees(P));
    assert_eq!(outcome, admitted(Operation::Worktrees(P.into())));
}

// -- Operations under way and waiters (the wrapper around the function) -----

async fn admit(admission: &Arc<Admission>, command: Command) -> ersa_core::admission::UnderWay {
    let waited = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        admission.command(command),
    );
    waited.await.expect("answered in time").expect("admitted")
}

/// Waits until a command is held: it is in admission's state, not answered.
async fn until_held(admission: &Admission) {
    let held = async {
        while admission.snapshot().held().is_empty() {
            tokio::task::yield_now().await;
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(5), held)
        .await
        .expect("the command is held in time");
}

// verifies: ARCH-CORE-R16
#[tokio::test]
async fn an_operation_dropped_without_a_report_is_ended() {
    let admission = Arc::new(Admission::default());
    admission.restore(existing());

    // A removal whose task ended without saying how: the workspace is left
    // in error, not held for ever.
    let removal = admit(&admission, remove_workspace(W)).await;
    drop(removal);
    assert_eq!(phase(&admission.snapshot(), W), Some(WorkspacePhase::Error));

    // A session admitted and never stored is not left in its workspace.
    let session = admit(&admission, create_session(ROOT, "s1")).await;
    drop(session);
    assert!(admission.snapshot().session("s1").is_none());

    // One that reported its end is not ended again when dropped.
    let session = admit(&admission, create_session(ROOT, "s2")).await;
    session.end(stored_in(ROOT, "s2"));
    assert!(
        admission
            .snapshot()
            .session("s2")
            .is_some_and(|s| s.stored())
    );
}

// verifies: ARCH-CORE-R17
#[tokio::test]
async fn a_held_command_is_answered_when_what_it_waits_for_reports() {
    let admission = Arc::new(Admission::default());
    let first = admit(&admission, add_project("p1")).await;
    let second = tokio::spawn({
        let admission = Arc::clone(&admission);
        async move { admission.command(add_project("p2")).await.map(|_| ()) }
    });
    until_held(&admission).await;
    first.end(Report::ProjectStored {
        project: "p1".into(),
    });
    let answered = tokio::time::timeout(std::time::Duration::from_secs(5), second)
        .await
        .expect("answered in time")
        .expect("joined");
    assert_eq!(
        answered,
        Err(Refusal::AlreadyProject {
            existing: "p1".into()
        })
    );
}

// verifies: ARCH-CORE-R16
#[tokio::test]
async fn a_delete_whose_task_ends_without_a_report_releases_its_workspace() {
    let admission = Arc::new(Admission::default());
    let mut stored = existing();
    stored.sessions.push(row("s1", W));
    admission.restore(stored);

    let deleting = admit(&admission, delete_session("s1")).await;
    assert!(admission.workspace_held(W));
    assert!(admission.deleting(W, "s1"));
    // The delete's task ends, by a refusal, a failure or a panic: its
    // handle is dropped, and nothing more is said.
    drop(deleting);
    assert!(!admission.workspace_held(W));
    assert!(!admission.deleting(W, "s1"));
    // The workspace takes a session again.
    let created = admit(&admission, create_session(W, "s2")).await;
    drop(created);
}

// verifies: ARCH-CORE-R17
// Paused time: each limit passes when the test's clock says so.
#[tokio::test(start_paused = true)]
async fn each_waiter_gives_up_at_its_own_limit_and_withdraws_only_its_own_command() {
    use std::time::Duration;
    let admission = Arc::new(Admission::default());
    let mut stored = existing();
    stored.sessions.push(row("s1", W));
    admission.restore(stored);
    // A run that was announced ended and that Core never lets go of.
    let _run = admission.launch("s1", Arc::new(())).expect("launched");
    admission.report(run_ending("s1"));

    let began = tokio::time::Instant::now();
    let start = |limit: u64| {
        let admission = Arc::clone(&admission);
        async move {
            let answer = admission
                .begin_start("s1", Duration::from_secs(limit))
                .await
                .map(|_| ());
            (answer, began.elapsed().as_secs())
        }
    };
    // Two resumes: the same command, held twice. The one that came first
    // waits longer, so the one behind it in the queue gives up first.
    let patient = tokio::spawn(start(60));
    tokio::time::sleep(Duration::from_secs(10)).await;
    let second = tokio::spawn(start(30));
    // And a send asking whether the session runs, five seconds later.
    tokio::time::sleep(Duration::from_secs(5)).await;
    let asking = tokio::spawn({
        let admission = Arc::clone(&admission);
        async move {
            let answer = admission.run_settled("s1", Duration::from_secs(30)).await;
            (answer, began.elapsed().as_secs())
        }
    });

    // Never left waiting past every limit: a waiter that withdrew another's
    // command would wait for ever on its own.
    let all = async {
        (
            second.await.expect("joined"),
            asking.await.expect("joined"),
            patient.await.expect("joined"),
        )
    };
    let (second, asking, patient) = tokio::time::timeout(Duration::from_secs(600), all)
        .await
        .expect("every waiter was answered");
    assert_eq!(second, (Err(Refusal::GaveUp), 40));
    assert_eq!(asking, (Err(Refusal::GaveUp), 45));
    // The first to come was not answered by the others' limits.
    assert_eq!(patient, (Err(Refusal::GaveUp), 60));
    assert!(admission.snapshot().held().is_empty());
}

/// Something of Core's to attach: a label, and a count of how many hold it.
fn mine(label: &str) -> Arc<String> {
    Arc::new(label.to_string())
}

fn label(attached: Option<ersa_core::admission::Attached>) -> Option<String> {
    let attached = attached?.downcast::<String>().ok()?;
    Some(attached.as_ref().clone())
}

// verifies: ARCH-CORE-R14
#[tokio::test]
async fn what_core_attaches_to_a_session_is_found_there_and_goes_with_it() {
    let admission = Arc::new(Admission::default());
    let mut stored = existing();
    stored.sessions.push(row("s1", W));
    stored.sessions.push(row("s2", ROOT));
    admission.restore(stored);

    // Attached to a session admission has, and found again; nothing is
    // attached to one it does not have.
    let (first, second) = (mine("first"), mine("second"));
    assert!(admission.attach("s1", first.clone()));
    assert!(admission.attach("s2", second.clone()));
    assert!(!admission.attach("s9", mine("nobody's")));
    assert_eq!(label(admission.attached("s1")), Some("first".into()));
    assert_eq!(label(admission.attached("s9")), None);
    assert_eq!(admission.all_attached().len(), 2);

    // A session admitted and not stored yet takes one too: it is found
    // from the step that admits it.
    let creating = admit(&admission, create_session(W, "s3")).await;
    assert!(admission.attach("s3", mine("third")));
    // The store fails: the session is not, and what was attached goes.
    drop(creating);
    assert_eq!(label(admission.attached("s3")), None);

    // It goes in the step that reports the session gone, and admission
    // lets go of it: only the test still holds it.
    admission.report(Report::SessionGone {
        session: "s1".into(),
    });
    assert_eq!(label(admission.attached("s1")), None);
    assert_eq!(Arc::strong_count(&first), 1);
    assert_eq!(label(admission.attached("s2")), Some("second".into()));

    // What is attached to the other session goes with it alone.
    admission.report(Report::SessionGone {
        session: "s2".into(),
    });
    assert_eq!(label(admission.attached("s2")), None);
    assert_eq!(Arc::strong_count(&second), 1);
    assert!(admission.all_attached().is_empty());
}

// verifies: ARCH-CORE-R14
#[tokio::test]
async fn a_row_reported_stored_for_a_session_that_went_attaches_nothing() {
    let admission = Arc::new(Admission::default());
    admission.restore(existing());
    let late = admit(&admission, create_session(ROOT, "s2")).await;
    admission.report(Report::SessionGone {
        session: "s2".into(),
    });
    let nobody = mine("nobody's");
    late.end_stored(row("s2", ROOT), nobody.clone());
    assert_eq!(label(admission.attached("s2")), None);
    assert_eq!(Arc::strong_count(&nobody), 1);
}

// verifies: ARCH-CORE-R14
#[tokio::test]
async fn a_new_session_is_found_from_the_step_that_admits_its_launch() {
    let admission = Arc::new(Admission::default());
    admission.restore(existing());
    for session in ["s1", "s2"] {
        let creating = admit(&admission, create_session(W, session)).await;
        creating.end(stored_in(W, session));
    }
    // Stored, and not launched: nothing is attached, so it is not found.
    assert_eq!(label(admission.attached("s1")), None);

    // One step admits the launch and attaches both.
    let launched = admission.launch_new("s1", mine("session"), mine("backend"));
    let run = launched.expect("launched");
    assert_eq!(label(admission.attached("s1")), Some("session".into()));
    assert_eq!(label(admission.live("s1")), Some("backend".into()));

    // A refused launch attaches neither, and replaces neither.
    let (other, spare) = (mine("other"), mine("spare"));
    assert!(matches!(
        admission.launch_new("s1", other.clone(), spare.clone()),
        Err(Refusal::Running)
    ));
    assert_eq!(label(admission.attached("s1")), Some("session".into()));
    assert_eq!(label(admission.live("s1")), Some("backend".into()));
    assert_eq!(Arc::strong_count(&other), 1);
    assert_eq!(Arc::strong_count(&spare), 1);

    // The session's stays when the run ends.
    drop(run);
    assert_eq!(label(admission.attached("s1")), Some("session".into()));
    assert_eq!(label(admission.live("s1")), None);

    // One whose launch is refused, Core closing, is never found.
    admission.report(Report::Closing);
    assert!(matches!(
        admission.launch_new("s2", other.clone(), spare.clone()),
        Err(Refusal::Closing)
    ));
    assert_eq!(label(admission.attached("s2")), None);
    assert_eq!(Arc::strong_count(&other), 1);
}

// verifies: ARCH-CORE-R14
// verifies: ARCH-CORE-R16
#[tokio::test]
async fn what_core_attaches_to_a_run_is_there_from_its_launch_to_its_end() {
    let admission = Arc::new(Admission::default());
    let mut stored = existing();
    for session in ["s1", "s2", "s3"] {
        stored.sessions.push(row(session, W));
    }
    admission.restore(stored);
    assert_eq!(label(admission.live("s1")), None);

    // From the step that admits the launch.
    let backend = mine("backend one");
    let run = admission.launch("s1", backend.clone()).expect("launched");
    assert_eq!(label(admission.live("s1")), Some("backend one".into()));
    // A second launch of a running session is refused, and keeps nothing.
    let spare = mine("spare");
    assert!(admission.launch("s1", spare.clone()).is_err());
    assert_eq!(Arc::strong_count(&spare), 1);
    assert_eq!(label(admission.live("s1")), Some("backend one".into()));

    // Still there while the run is winding down; gone in the step that
    // ends it, however its task ends.
    admission.report(run_ending("s1"));
    assert_eq!(label(admission.live("s1")), Some("backend one".into()));
    drop(run);
    assert_eq!(label(admission.live("s1")), None);
    assert_eq!(Arc::strong_count(&backend), 1);

    // A session that goes takes its run's with it.
    let _gone_with_it = admission
        .launch("s2", mine("backend two"))
        .expect("launched");
    admission.report(Report::SessionGone {
        session: "s2".into(),
    });
    assert_eq!(label(admission.live("s2")), None);

    // Shutdown, told after, finds every run launched before it, and none
    // is launched after.
    let _first = admission.launch("s1", mine("again")).expect("launched");
    let _third = admission
        .launch("s3", mine("backend three"))
        .expect("launched");
    admission.report(Report::Closing);
    let mut running: Vec<_> = admission
        .all_live()
        .into_iter()
        .map(|live| label(Some(live)))
        .collect();
    running.sort();
    assert_eq!(
        running,
        [Some("again".into()), Some("backend three".into())]
    );
    let late = mine("late");
    assert!(matches!(
        admission.launch("s2", late.clone()),
        Err(Refusal::NoSession)
    ));
    drop(_third);
    assert!(matches!(
        admission.launch("s3", late.clone()),
        Err(Refusal::Closing)
    ));
    assert_eq!(Arc::strong_count(&late), 1);
    assert_eq!(admission.all_live().len(), 1);
}

// verifies: ARCH-CORE-R16
#[tokio::test]
async fn an_operation_with_several_holders_ends_when_the_last_lets_go() {
    let admission = Arc::new(Admission::default());
    let mut stored = existing();
    stored.sessions.push(row("s1", W));
    admission.restore(stored);
    let marked = |admission: &Admission| {
        let state = admission.snapshot();
        state.session("s1").is_some_and(|entry| entry.forking)
    };

    // A fork's reads, its registry check and its start share the
    // operation.
    let reads = Arc::new(admit(&admission, fork("s1")).await);
    let registry_check = Arc::clone(&reads);
    let start = Arc::clone(&reads);
    assert!(marked(&admission));
    // The reads end, in a task of their own: the check and the start still
    // hold it.
    tokio::spawn(async move { drop(reads) }).await.unwrap();
    assert!(marked(&admission));
    drop(registry_check);
    assert!(marked(&admission));
    assert!(matches!(
        admission.begin_send("s1", true),
        Err(Refusal::BeingForked)
    ));
    // The last lets go: the mark goes with it.
    drop(start);
    assert!(!marked(&admission));
    assert!(admission.begin_send("s1", true).is_ok());
}

// verifies: ARCH-CORE-R17
#[tokio::test]
async fn a_question_whose_asker_left_is_withdrawn_and_one_that_stays_is_answered() {
    let admission = Arc::new(Admission::default());
    let mut stored = existing();
    stored.sessions.push(row("s1", W));
    admission.restore(stored);
    let ask = |until: SendIs| {
        let admission = Arc::clone(&admission);
        tokio::spawn(async move { admission.ask(await_send("s1", until)).await })
    };

    // A reporter waiting for a send that never comes, and then gone: its
    // question does not stay behind.
    let waiting = ask(SendIs::Taken);
    until_held(&admission).await;
    waiting.abort();
    let _ = waiting.await;
    assert!(admission.snapshot().held().is_empty());

    // One that stays is answered when a send takes the slot, and a
    // question that is so already is answered at once.
    let waiting = ask(SendIs::Taken);
    until_held(&admission).await;
    let sending = admission.begin_send("s1", true).expect("the slot is free");
    let waited = tokio::time::timeout(std::time::Duration::from_secs(5), waiting);
    assert_eq!(
        waited.await.expect("answered in time").expect("joined"),
        Outcome::Done
    );
    assert!(admission.snapshot().held().is_empty());
    assert_eq!(
        admission.ask(await_send("s1", SendIs::Taken)).await,
        Outcome::Done
    );

    // A send hears it was cancelled; one that ends first hears there is
    // none.
    let cancelled = ask(SendIs::Cancelled);
    until_held(&admission).await;
    assert!(admission.interrupt_send("s1"));
    let waited = tokio::time::timeout(std::time::Duration::from_secs(5), cancelled);
    assert_eq!(
        waited.await.expect("answered in time").expect("joined"),
        Outcome::Done
    );
    drop(sending);
    assert_eq!(
        admission.ask(await_send("s1", SendIs::Cancelled)).await,
        Outcome::Refused(Refusal::NoSendToCancel)
    );
}

// verifies: ARCH-CORE-R16
#[tokio::test]
async fn a_held_command_admitted_after_its_caller_left_is_ended_at_once() {
    let admission = Arc::new(Admission::default());
    let first = admit(&admission, add_project("p1")).await;
    let second = tokio::spawn({
        let admission = Arc::clone(&admission);
        async move { admission.command(add_project("p2")).await.map(|_| ()) }
    });
    until_held(&admission).await;
    // The caller stops waiting; then the first add ends without a project.
    second.abort();
    let _ = second.await;
    drop(first);
    // The second add was admitted with nobody to take it, so it is
    // ended too: the folder is free again.
    let state = admission.snapshot();
    assert!(state.project("p1").is_none() && state.project("p2").is_none());
    assert!(state.held().is_empty());
}

// A change to a repository's worktrees waits its turn at most its limit,
// counted from when it began to wait, and then gives up, leaving the queue;
// one that waits in time begins when the change before it lets go.
// verifies: PROTO-CORE-API-R119
#[tokio::test]
async fn a_change_to_the_worktrees_waits_its_turn_or_gives_up_at_its_limit() {
    use std::time::Duration;
    let admission = Arc::new(Admission::default());
    admission.restore(existing());
    let long = Duration::from_secs(30);
    let first = admission
        .worktrees(P, long)
        .await
        .expect("its turn at once");

    let gave_up = admission.worktrees(P, Duration::from_millis(50)).await;
    assert_eq!(gave_up.err(), Some(Refusal::GaveUp));
    assert!(admission.snapshot().held().is_empty());

    let waiting = Arc::clone(&admission);
    let next = tokio::spawn(async move { waiting.worktrees(P, long).await });
    until_held(&admission).await;
    drop(first);
    let next = tokio::time::timeout(Duration::from_secs(5), next).await;
    let next = next.expect("answered in time").unwrap();
    assert!(next.is_ok(), "its turn once the first let go");
    assert!(admission.snapshot().project(P).unwrap().worktrees);
    drop(next);
    assert!(!admission.snapshot().project(P).unwrap().worktrees);
}

// -- Putting a workspace away (FLOW-CLEAN-UP-R02) ----------------------------

/// The world with session `s1`, Ersa's, stored and stopped in the isolated
/// workspace.
fn with_a_stopped_session() -> State {
    let mut existing = existing();
    existing.sessions.push(row("s1", W));
    State::restored(existing)
}

/// A put-away is never held: it is refused while the workspace is being
/// made, removed or put away, while a delete holds it, and while anything
/// is under way on a session there or may begin, a start among them; and
/// for the project's own folder.
#[test]
fn putting_away_is_refused_while_anything_is_under_way_there() {
    let refused = |mut state: State, workspace: &str| command(&mut state, put_away(workspace));

    assert_eq!(
        refused(with_a_stopped_session(), ROOT),
        Outcome::Refused(Refusal::RootWorkspace)
    );
    // Being made.
    let mut state = world();
    let create = Command::CreateWorkspace {
        project: P.into(),
        workspace: "w2".into(),
    };
    command(&mut state, create);
    assert_eq!(
        refused(state, "w2"),
        Outcome::Refused(Refusal::WorkspaceBusy)
    );
    // Being removed.
    let mut state = world();
    command(&mut state, remove_workspace(W));
    assert_eq!(refused(state, W), Outcome::Refused(Refusal::WorkspaceBusy));
    // Held by a delete.
    let mut state = with_a_stopped_session();
    command(&mut state, delete_session("s1"));
    assert_eq!(refused(state, W), Outcome::Refused(Refusal::WorkspaceHeld));
    // Started in: the start's turn, then its run.
    let mut state = with_a_stopped_session();
    command(&mut state, begin_start("s1"));
    assert_eq!(
        refused(state.clone(), W),
        Outcome::Refused(Refusal::SessionInUse)
    );
    report(&mut state, Report::Ended(Operation::Exclusive("s1".into())));
    command(&mut state, launch("s1"));
    assert_eq!(
        refused(state.clone(), W),
        Outcome::Refused(Refusal::SessionInUse)
    );
    // Its run winding down.
    report(&mut state, run_ending("s1"));
    assert_eq!(refused(state, W), Outcome::Refused(Refusal::SessionInUse));
    // A message on its way, a fork starting, a removal of the session, and
    // a session admitted whose row is not stored yet.
    for under_way in [send("s1"), fork("s1"), remove_session("s1")] {
        let mut state = with_a_stopped_session();
        command(&mut state, under_way.clone());
        assert_eq!(
            refused(state, W),
            Outcome::Refused(Refusal::SessionInUse),
            "{under_way:?}"
        );
    }
    let mut state = world();
    command(&mut state, create_session(W, "s1"));
    assert_eq!(refused(state, W), Outcome::Refused(Refusal::SessionInUse));

    // With nothing under way, it is admitted and holds the workspace.
    let mut state = with_a_stopped_session();
    assert_eq!(
        command(&mut state, put_away(W)),
        admitted(Operation::PutAway(W.into()))
    );
    assert_eq!(phase(&state, W), Some(WorkspacePhase::PuttingAway));
}

/// While a put-away holds the workspace, or a try at its folder it gave up
/// on, nothing else removes the folder or the workspace, nothing is made
/// or started there, and no second put-away begins.
// verifies: PROTO-CORE-API-R131
#[test]
fn a_put_away_holds_its_workspace_against_every_other_removal() {
    let mut state = with_a_stopped_session();
    command(&mut state, put_away(W));
    for (asked, answer) in [
        (remove_workspace(W), Refusal::WorkspaceBusy),
        (put_away(W), Refusal::WorkspaceBusy),
        (delete_session("s1"), Refusal::WorkspaceHeld),
        (remove_session("s1"), Refusal::WorkspaceHeld),
        (fork("s1"), Refusal::WorkspaceHeld),
        (create_session(W, "s2"), Refusal::WorkspaceNotReady),
        (bring_in(W), Refusal::WorkspaceHeld),
    ] {
        let mut asked_now = state.clone();
        assert_eq!(
            command(&mut asked_now, asked.clone()),
            Outcome::Refused(answer),
            "{asked:?}"
        );
    }
    let mut starting = state.clone();
    command(&mut starting, begin_start("s1"));
    assert_eq!(
        command(&mut starting, launch("s1")),
        Outcome::Refused(Refusal::WorkspaceHeld)
    );

    // Ended however it ends, but refused, it is put away: the store says so
    // from before anything was removed.
    let mut ended = state.clone();
    report(&mut ended, Report::Ended(Operation::PutAway(W.into())));
    assert_eq!(phase(&ended, W), Some(WorkspacePhase::PutAway));
    let workspace = || W.to_string();
    let mut done = state.clone();
    report(
        &mut done,
        Report::WorkspacePutAway {
            workspace: workspace(),
        },
    );
    assert_eq!(phase(&done, W), Some(WorkspacePhase::PutAway));
    let mut refused = state;
    report(
        &mut refused,
        Report::PutAwayRefused {
            workspace: workspace(),
        },
    );
    assert_eq!(phase(&refused, W), Some(WorkspacePhase::Ready));
}

/// `cleanup.remove` puts a `workspace` item away (`PutAway`, any session
/// there) and removes a `leftover` item as the sweep does (`RemoveWorkspace`,
/// no session there). Beside a resume's put-back, a delete or the sweep's
/// put-away or removal of the same workspace, in either order, one of the
/// two is refused or waits, and none runs beside the other.
// verifies: PROTO-CORE-API-R131
#[test]
fn a_clean_up_removal_never_runs_beside_a_resume_a_delete_or_the_sweep() {
    let admitted = |state: &mut State, asked: Command| {
        let outcome = command(state, asked.clone());
        assert!(
            matches!(outcome, Outcome::Admitted(_)),
            "{asked:?}: {outcome:?}"
        );
    };
    let put_away_done = |state: &mut State| {
        let workspace = W.to_string();
        report(state, Report::WorkspacePutAway { workspace });
    };

    // A put-away by cleanup.remove first.
    let mut first = with_a_stopped_session();
    admitted(&mut first, put_away(W));
    for (asked, answer) in [
        (
            delete_session("s1"),
            Outcome::Refused(Refusal::WorkspaceHeld),
        ),
        (
            put_away_archived(W),
            Outcome::Refused(Refusal::WorkspaceBusy),
        ),
        (remove_leftover(W), Outcome::Refused(Refusal::WorkspaceBusy)),
        // A resume's put-back waits for it to end (PROTO-CORE-API-R132).
        (put_back(W), Outcome::Held),
    ] {
        let mut now = first.clone();
        assert_eq!(command(&mut now, asked.clone()), answer, "{asked:?}");
    }

    // A resume's put-back, a delete or the sweep's put-away first.
    let mut putting_back = with_a_stopped_session();
    admitted(&mut putting_back, put_away(W));
    put_away_done(&mut putting_back);
    admitted(&mut putting_back, put_back(W));
    let mut deleting = with_a_stopped_session();
    admitted(&mut deleting, delete_session("s1"));
    let mut sweeping = {
        let mut archived = row("s1", W);
        archived.archived = true;
        let mut existing = existing();
        existing.sessions.push(archived);
        State::restored(existing)
    };
    admitted(&mut sweeping, put_away_archived(W));
    for (mut state, answer) in [
        (putting_back, Refusal::WorkspaceBusy),
        (deleting, Refusal::WorkspaceHeld),
        (sweeping, Refusal::WorkspaceBusy),
    ] {
        assert_eq!(command(&mut state, put_away(W)), Outcome::Refused(answer));
    }

    // A leftover's removal by cleanup.remove beside the sweep's removal of
    // it, either first; and a session arriving while it is removed.
    let mut removing = world();
    admitted(&mut removing, remove_leftover(W));
    for asked in [remove_leftover(W), put_away(W)] {
        let mut now = removing.clone();
        assert_eq!(
            command(&mut now, asked.clone()),
            Outcome::Refused(Refusal::WorkspaceBusy),
            "{asked:?}"
        );
    }
    let mut now = removing;
    assert_eq!(
        command(&mut now, create_session(W, "s2")),
        Outcome::Refused(Refusal::WorkspaceNotReady)
    );
}

/// A put-away for the sweep is admitted only while a session uses the
/// workspace and every one there is archived, as admission has their rows
/// now: an unarchive stored after the sweep looked refuses it, and so does a
/// workspace no session uses. Any other put-away asks neither.
// verifies: FLOW-CLEAN-UP-R22
#[test]
fn a_put_away_for_the_sweep_needs_every_session_there_archived() {
    let archived = |id: &str| {
        let mut row = row(id, W);
        row.archived = true;
        row
    };

    let state = State::restored(existing());
    let mut asked = state.clone();
    assert_eq!(
        command(&mut asked, put_away_archived(W)),
        Outcome::Refused(Refusal::NotAllArchived),
        "no session uses it"
    );

    let mut one_not = existing();
    one_not.sessions.push(archived("s1"));
    one_not.sessions.push(row("s2", W));
    let state = State::restored(one_not);
    let mut asked = state.clone();
    assert_eq!(
        command(&mut asked, put_away_archived(W)),
        Outcome::Refused(Refusal::NotAllArchived),
        "s2 is not archived"
    );
    let mut asked = state;
    assert_eq!(
        command(&mut asked, put_away(W)),
        admitted(Operation::PutAway(W.into()))
    );

    let mut both = existing();
    both.sessions.push(archived("s1"));
    both.sessions.push(archived("s2"));
    let mut state = State::restored(both);
    assert_eq!(
        command(&mut state, put_away_archived(W)),
        admitted(Operation::PutAway(W.into()))
    );
}

/// A put-away workspace takes no new session; a fork of a session there and
/// its delete go on; no backend starts there until its folder is back.
// verifies: PROTO-CORE-API-R123
#[test]
fn what_a_put_away_workspace_takes() {
    let mut existing = existing();
    existing.workspaces[1].phase = WorkspacePhase::PutAway;
    existing.sessions.push(row("s1", W));
    let state = State::restored(existing);

    let mut asked = state.clone();
    assert_eq!(
        command(&mut asked, create_session(W, "s2")),
        Outcome::Refused(Refusal::WorkspaceNotReady)
    );

    let mut asked = state.clone();
    assert_eq!(
        command(&mut asked, fork("s1")),
        admitted(Operation::Fork("s1".into()))
    );
    let mut asked = state.clone();
    assert_eq!(
        command(&mut asked, delete_session("s1")),
        admitted(Operation::DeleteSession("s1".into()))
    );
    let mut asked = state;
    command(&mut asked, begin_start("s1"));
    assert_eq!(
        command(&mut asked, launch("s1")),
        Outcome::Refused(Refusal::WorkspaceNotReady)
    );
}

/// A removal of a put-away workspace that is refused, or fails, or ends
/// without saying, leaves it put away.
// verifies: PROTO-CORE-API-R133
#[test]
fn a_removal_of_a_put_away_workspace_that_does_not_happen_leaves_it_put_away() {
    let mut existing = existing();
    existing.workspaces[1].phase = WorkspacePhase::PutAway;
    let mut state = State::restored(existing);
    assert_eq!(
        command(&mut state, remove_workspace(W)),
        admitted(Operation::RemoveWorkspace(W.into()))
    );
    let workspace = || W.to_string();
    for ending in [
        Report::WorkspaceRemovalRefused {
            workspace: workspace(),
        },
        Report::WorkspaceRemovalFailed {
            workspace: workspace(),
        },
        Report::Ended(Operation::RemoveWorkspace(workspace())),
    ] {
        let mut ended = state.clone();
        report(&mut ended, ending.clone());
        assert_eq!(
            phase(&ended, W),
            Some(WorkspacePhase::PutAway),
            "{ending:?}"
        );
    }
}

// -- Putting a workspace back (FLOW-CLEAN-UP-R03, PROTO-CORE-API-R132) -----

/// A world whose workspace `W` is put away, with a stopped session `s1`
/// of Ersa's in it.
fn put_away_with_a_session() -> State {
    let mut existing = existing();
    existing.workspaces[1].phase = WorkspacePhase::PutAway;
    existing.sessions.push(row("s1", W));
    State::restored(existing)
}

/// A put-back of a put-away workspace is admitted and holds it: nothing
/// removes, deletes, forks or puts it away meanwhile, no session joins it,
/// and no backend starts there until the folder is back.
// verifies: FLOW-CLEAN-UP-R03
// verifies: PROTO-CORE-API-R143
#[test]
fn a_put_back_holds_its_workspace_until_the_folder_is_back() {
    let mut state = put_away_with_a_session();
    command(&mut state, begin_start("s1"));
    assert_eq!(
        command(&mut state, put_back(W)),
        admitted(Operation::PutBack(W.into()))
    );
    assert_eq!(phase(&state, W), Some(WorkspacePhase::PuttingBack));
    for (asked, answer) in [
        (remove_workspace(W), Refusal::WorkspaceBusy),
        (put_away(W), Refusal::WorkspaceBusy),
        (delete_session("s1"), Refusal::WorkspaceHeld),
        (remove_session("s1"), Refusal::WorkspaceHeld),
        (fork("s1"), Refusal::WorkspaceHeld),
        (create_session(W, "s2"), Refusal::WorkspaceNotReady),
        (launch("s1"), Refusal::WorkspaceHeld),
    ] {
        let mut asked_now = state.clone();
        assert_eq!(
            command(&mut asked_now, asked.clone()),
            Outcome::Refused(answer),
            "{asked:?}"
        );
    }
    // Back: the workspace is ready, and the backend may start there.
    let mut back = state.clone();
    report(
        &mut back,
        Report::WorkspacePutBack {
            workspace: W.into(),
        },
    );
    assert_eq!(phase(&back, W), Some(WorkspacePhase::Ready));
    assert_eq!(
        command(&mut back, launch("s1")),
        admitted(Operation::Run("s1".into()))
    );
}

/// A put-back that is refused (the branch is gone or in use) or fails, or
/// ends without saying, leaves the workspace put away, as the store has it.
// verifies: FLOW-CLEAN-UP-R04
#[test]
fn a_put_back_that_does_not_make_the_folder_leaves_it_put_away() {
    let mut state = put_away_with_a_session();
    command(&mut state, put_back(W));
    for ending in [
        Report::PutBackRefused {
            workspace: W.into(),
        },
        Report::Ended(Operation::PutBack(W.into())),
    ] {
        let mut ended = state.clone();
        report(&mut ended, ending.clone());
        assert_eq!(
            phase(&ended, W),
            Some(WorkspacePhase::PutAway),
            "{ending:?}"
        );
        // And it can be put back again.
        assert_eq!(
            command(&mut ended, put_back(W)),
            admitted(Operation::PutBack(W.into())),
            "{ending:?}"
        );
    }
}

/// A put-back asked for while the workspace is being put away, or while a
/// try at its folder the put-away gave up on has not ended (the put-away's
/// operation has not ended), is held, and decided again when the put-away
/// ends, however it ends: so no folder is made that the put-away would
/// still delete.
// verifies: PROTO-CORE-API-R132
#[test]
fn a_put_back_waits_for_a_put_away_under_way() {
    let mut state = with_a_stopped_session();
    command(&mut state, put_away(W));
    assert_eq!(command(&mut state, put_back(W)), Outcome::Held);
    // A resume's start may have its session's turn meanwhile; the put-back
    // still waits.
    command(&mut state, begin_start("s1"));
    assert_eq!(state.held().len(), 1);

    let workspace = || W.to_string();
    for (ending, answer) in [
        (
            Report::WorkspacePutAway {
                workspace: workspace(),
            },
            admitted(Operation::PutBack(W.into())),
        ),
        (
            Report::Ended(Operation::PutAway(workspace())),
            admitted(Operation::PutBack(W.into())),
        ),
        // Refused before anything was removed: the folder is there, and
        // there is nothing to put back.
        (
            Report::PutAwayRefused {
                workspace: workspace(),
            },
            Outcome::Done,
        ),
    ] {
        let mut ended = state.clone();
        let step = step(&mut ended, Input::Report(ending.clone()));
        assert_eq!(step.released, vec![(0, answer.clone())], "{ending:?}");
        let expected = match answer {
            Outcome::Done => WorkspacePhase::Ready,
            _ => WorkspacePhase::PuttingBack,
        };
        assert_eq!(phase(&ended, W), Some(expected), "{ending:?}");
        assert!(ended.held().is_empty());
    }
}

/// Two sessions in one put-away workspace resumed at once put it back
/// once: the second waits for the first's put-back and then finds the
/// folder back, with nothing to do; or, the first refused, puts it back
/// itself.
// verifies: FLOW-CLEAN-UP-R03
#[test]
fn a_second_put_back_waits_for_the_first() {
    let mut state = put_away_with_a_session();
    command(&mut state, put_back(W));
    assert_eq!(command(&mut state, put_back(W)), Outcome::Held);

    let mut back = state.clone();
    let done = step(
        &mut back,
        Input::Report(Report::WorkspacePutBack {
            workspace: W.into(),
        }),
    );
    assert_eq!(done.released, vec![(0, Outcome::Done)]);
    let mut refused = state;
    let again = step(
        &mut refused,
        Input::Report(Report::PutBackRefused {
            workspace: W.into(),
        }),
    );
    assert_eq!(
        again.released,
        vec![(0, admitted(Operation::PutBack(W.into())))]
    );
}

/// A workspace that is not put away has nothing to put back, and the
/// command begins nothing; one that is gone is refused.
// verifies: FLOW-CLEAN-UP-R03
#[test]
fn a_put_back_of_a_workspace_that_has_its_folder_does_nothing() {
    let mut state = with_a_stopped_session();
    let before = state.clone();
    assert_eq!(command(&mut state, put_back(W)), Outcome::Done);
    assert_eq!(state, before);
    assert_eq!(
        command(&mut state, put_back("w-gone")),
        Outcome::Refused(Refusal::NoWorkspace)
    );
}

// verifies: PROTO-CORE-API-R156
// verifies: PROTO-CORE-API-R160
#[test]
fn every_input_in_every_reachable_state_of_two_sign_ins_keeps_what_admission_promises() {
    // Up to two requests waiting for a sign-in that is ending.
    let states = explored("signing in");
    let (a, b) = (sign_in_of("a"), sign_in_of("b"));
    for phase in [
        SignInPhase::Starting,
        SignInPhase::Started,
        SignInPhase::Ending,
    ] {
        // Each backend's sign-in in every phase, whatever the other's is.
        assert!(
            states.iter().any(
                |s| s.sign_in(&a) == Some(phase) && s.sign_in(&b) == Some(SignInPhase::Started)
            )
        );
        assert!(
            states
                .iter()
                .any(|s| s.sign_in(&a) == Some(phase) && s.closing())
        );
    }
    // One backend's sign-in under way starts the other's all the same.
    assert!(
        states
            .iter()
            .any(|s| s.sign_in(&a).is_some() && s.sign_in(&b).is_some())
    );
    // Two requests wait for an ending sign-in at once.
    assert!(states.iter().any(|s| s.held().len() == 2));
}

/// The sign-in of backend `a`, brought to `phase` from nothing, with Core
/// `closing` or not.
fn signing_in_at(phase: Option<SignInPhase>, closing: bool) -> State {
    let mut state = State::default();
    let of = sign_in_of("a");
    if let Some(phase) = phase {
        command(&mut state, Command::SignIn(of.clone()));
        match phase {
            SignInPhase::Starting => {}
            SignInPhase::Started => {
                report(&mut state, Report::SignInStarted(of.clone()));
            }
            SignInPhase::Ending => {
                report(&mut state, Report::SignInStarted(of.clone()));
                report(&mut state, Report::SignInEnding(of.clone()));
            }
        }
        assert_eq!(state.sign_in(&of), Some(phase));
    }
    if closing {
        report(&mut state, Report::Closing);
    }
    state
}

/// In every state of a sign-in: a second `backend.sign_in` joins the one
/// under way, a cancel stops it, its end (its time limit run out, or any
/// other) lets a new one begin, and shutdown starts no new one and leaves
/// the one under way to stop itself.
// verifies: PROTO-CORE-API-R156
// verifies: PROTO-CORE-API-R160
// verifies: PROTO-CORE-API-R161
// verifies: PROTO-CORE-API-R162
#[test]
fn a_second_sign_in_a_cancel_its_end_and_shutdown_in_every_state_of_a_sign_in() {
    let of = sign_in_of("a");
    let phases = [
        None,
        Some(SignInPhase::Starting),
        Some(SignInPhase::Started),
        Some(SignInPhase::Ending),
    ];
    for phase in phases {
        for closing in [false, true] {
            let at = || signing_in_at(phase, closing);
            let context = format!("{phase:?}, closing {closing}");

            let mut state = at();
            let second = command(&mut state, Command::SignIn(of.clone()));
            let expected = match (phase, closing) {
                (_, true) => Outcome::Refused(Refusal::Closing),
                (None, false) => admitted(Operation::SignIn(of.clone())),
                (Some(SignInPhase::Starting | SignInPhase::Started), false) => {
                    Outcome::Refused(Refusal::SigningIn)
                }
                (Some(SignInPhase::Ending), false) => Outcome::Held,
            };
            assert_eq!(second, expected, "{context}");
            // One waiting for an ending sign-in starts afresh once it ends,
            // or is refused if Core closes first.
            if second == Outcome::Held {
                let mut closed = state.clone();
                let ended = ended(&mut state, Operation::SignIn(of.clone()));
                let fresh = admitted(Operation::SignIn(of.clone()));
                assert_eq!(ended.released, vec![(0, fresh)], "{context}");
                assert_eq!(state.sign_in(&of), Some(SignInPhase::Starting), "{context}");
                let closing = step(&mut closed, Input::Report(Report::Closing));
                let refused = Outcome::Refused(Refusal::Closing);
                assert_eq!(closing.released, vec![(0, refused)], "{context}");
            }

            // Core stops waiting for one that started: it is ending.
            let mut state = at();
            let ending = report(&mut state, Report::SignInEnding(of.clone()));
            let started = phase == Some(SignInPhase::Started);
            let expected = if started {
                Outcome::Noted
            } else {
                Outcome::Stale
            };
            assert_eq!(ending, expected, "{context}");

            let mut state = at();
            let canceled = command(&mut state, Command::CancelSignIn(of.clone()));
            match phase {
                None => assert_eq!(canceled, Outcome::Refused(Refusal::NoSignIn), "{context}"),
                Some(_) => {
                    assert_eq!(canceled, Outcome::Done, "{context}");
                    assert_eq!(state.sign_in(&of), Some(SignInPhase::Ending), "{context}");
                    // A start that answers after the cancel never counts.
                    let started = report(&mut state, Report::SignInStarted(of.clone()));
                    assert_eq!(started, Outcome::Stale, "{context}");
                }
            }

            // However it ends, its time limit included, it is over, and
            // the next one begins unless Core is closing.
            let mut state = at();
            let ended = report(&mut state, Report::Ended(Operation::SignIn(of.clone())));
            let expected = if phase.is_some() {
                Outcome::Noted
            } else {
                Outcome::Stale
            };
            assert_eq!(ended, expected, "{context}");
            assert_eq!(state.sign_in(&of), None, "{context}");
            let next = command(&mut state, Command::SignIn(of.clone()));
            let expected = if closing {
                Outcome::Refused(Refusal::Closing)
            } else {
                admitted(Operation::SignIn(of.clone()))
            };
            assert_eq!(next, expected, "{context}");

            // Shutdown changes no sign-in under way: each stops itself.
            let mut state = signing_in_at(phase, false);
            report(&mut state, Report::Closing);
            assert_eq!(state.sign_in(&of), phase, "{context}");
        }
    }
}

// -- A started session's starting session -----------------------------------

/// The session admission holds as `session`'s starting session.
fn started_by(state: &State, session: &str) -> Option<String> {
    state.row(session).and_then(|row| row.started_by.clone())
}

/// A starting session that goes leaves the sessions it started with none,
/// in the step that says it is gone, and touches no other session's.
// verifies: PROTO-CORE-API-R190
#[test]
fn a_starting_session_that_goes_leaves_its_started_sessions_with_none() {
    let mut existing = existing();
    existing.sessions.push(row("lead", W));
    for (session, by) in [("a", "lead"), ("b", "lead"), ("c", "a")] {
        let mut started = row(session, W);
        started.started_by = Some(by.into());
        existing.sessions.push(started);
    }
    let mut state = State::restored(existing);

    let gone = Report::SessionGone {
        session: "lead".into(),
    };
    assert_eq!(report(&mut state, gone), Outcome::Noted);
    assert_eq!(started_by(&state, "a"), None);
    assert_eq!(started_by(&state, "b"), None);
    assert_eq!(started_by(&state, "c").as_deref(), Some("a"));
}

/// A started session's row stored after its starting session went (the
/// store cleared it) holds none; one whose starting session is there
/// holds it.
// verifies: PROTO-CORE-API-R190
// verifies: PROTO-HARNESS-TOOLS-R10
#[test]
fn a_started_session_stored_after_its_starting_session_went_has_none() {
    let mut state = world_with(&["lead"]);
    let stored = |session: &str| {
        let mut started = row(session, W);
        started.started_by = Some("lead".into());
        Report::SessionStored {
            row: Box::new(started),
        }
    };
    command(&mut state, create_session(W, "kept"));
    assert_eq!(report(&mut state, stored("kept")), Outcome::Noted);
    assert_eq!(started_by(&state, "kept").as_deref(), Some("lead"));

    command(&mut state, create_session(W, "late"));
    let gone = Report::SessionGone {
        session: "lead".into(),
    };
    report(&mut state, gone);
    assert_eq!(report(&mut state, stored("late")), Outcome::Noted);
    assert_eq!(started_by(&state, "late"), None);
}
