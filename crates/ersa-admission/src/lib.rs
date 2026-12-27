//! Admission (ARCH-CORE, Admission; ADR 0037): the one place that decides
//! every change to which projects, workspaces and sessions exist and to what
//! is under way on each.
//!
//! There are two layers. [`step`] is the transition function: plain data
//! in, plain data out, no waiting and no I/O, so a test can feed it any
//! ordering directly. [`Admission`] puts one lock around it and hands out
//! [`UnderWay`] handles, so the rest of Core can use it from many tasks.
//!
//! An input is a command (a request asking to do something) or a report (an
//! operation saying what happened). A command is admitted, refused, or held
//! until a report changes what it waits for. Slow work never happens here:
//! an operation is admitted, does its work outside, writes the store, and
//! then reports.
//!
//! Every `match` over a phase below names every case (ARCH-CORE-R15); the
//! lint below makes a catch-all arm a build failure.
//!
//! This is a crate of its own, which Core re-exports as
//! `ersa_core::admission`, so that it and its tests can be built optimized
//! while the rest of Core is not (`profile` in the workspace's Cargo.toml).
#![deny(clippy::wildcard_enum_match_arm)]

use std::any::Any;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use ersa_protocol::core_api::Deleting;
use tokio::sync::oneshot;

pub use row::SessionRow;

mod row;

/// The id of a project, workspace or session, as the store holds it.
pub type Id = String;

/// Where a project's folder is: its host, and its path as that host
/// compares paths. One folder is one project.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Folder {
    pub host: String,
    pub key: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProjectPhase {
    /// Admitted, its rows not yet stored.
    Adding,
    Present,
    /// A `project.remove` is under way; its root workspace is held.
    Removing,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ProjectEntry {
    pub folder: Folder,
    pub phase: ProjectPhase,
    /// Whether git is changing the worktrees of the project's repository:
    /// adding, removing or pruning one. git cannot do two of those in one
    /// repository at once (each reads the others' records while one is
    /// half written), so a second waits for this one.
    pub worktrees: bool,
}

/// The state a removal took its workspace from, and puts back when refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Replaced {
    Ready,
    Error,
    /// Put away: a removal of it that fails leaves it put away
    /// (PROTO-CORE-API-R133), since it removes no folder.
    PutAway,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum WorkspacePhase {
    Creating,
    Ready,
    Error,
    /// A removal holds it.
    Removing {
        replaced: Replaced,
    },
    /// Its folder was removed, the workspace and its branch kept
    /// (FLOW-CLEAN-UP-R02). No session joins it.
    PutAway,
    /// A put-away holds it, or a try at its folder that the put-away gave
    /// up on and that has not ended: nothing else removes the folder or the
    /// workspace meanwhile (PROTO-CORE-API-R131), and nothing starts there.
    PuttingAway,
    /// A put-back holds it (FLOW-CLEAN-UP-R03): its folder is being made
    /// again. Nothing removes, deletes or forks there meanwhile, and another
    /// session's put-back waits for this one.
    PuttingBack,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct WorkspaceEntry {
    pub project: Id,
    /// Whether it is the project's own folder.
    pub root: bool,
    pub phase: WorkspacePhase,
    /// The session whose `session.delete` holds the workspace.
    pub deleting: Option<Id>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct SessionEntry {
    pub workspace: Id,
    /// The backend's record it was brought in for, until its row is stored:
    /// no other bring-in of the record begins meanwhile.
    pub arriving_for: Option<RecordOf>,
    /// Its row as last stored: the one copy Core keeps in memory. `None`
    /// until the row is stored.
    pub row: Option<SessionRow>,
    /// Whether a `session.remove` of it is under way: asked for, and
    /// perhaps still waiting for a run that is winding down, before it
    /// takes the session's exclusive operation.
    pub removing: bool,
    /// Its one exclusive operation, if one is under way: a stop, a start,
    /// a view being opened, an archive, an arrangement, a write to its
    /// row, a delete's mark, or a removal once it goes on. A session has at
    /// most one, and another asked for meanwhile waits.
    pub exclusive: Option<Exclusive>,
    /// The message being sent to it, if one is: one at a time.
    pub send: Option<Sending>,
    /// Why its backend did not start, the last time Core started it: kept
    /// until a later start succeeds, so whoever sends it a message learns
    /// the backend's own reason (FLOW-NEW-SESSION-R08).
    pub start_failure: Option<String>,
    /// Whether a fork of it is starting: from its reads until the fork's
    /// backend has read the record it copies. No message is sent to it and
    /// it is not deleted meanwhile, and no second fork of it begins.
    pub forking: bool,
    /// Whether Core runs its backend.
    pub run: Run,
}

/// A message being sent to a session.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Sending {
    pub stage: SendStage,
    /// Whether `session.interrupt` cancelled it. Only before it is handed
    /// over: an interrupt cancels a send or finds it handed over, never
    /// both (PROTO-CORE-API-R25).
    pub canceled: bool,
}

/// How far a send has come. Copying its attachments is part of checking:
/// the copy job knows when it began, not admission.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SendStage {
    Checking,
    /// The session's backend is being started for it.
    Starting,
    /// Given to the backend, or about to be: past cancelling.
    HandingOver,
}

/// What someone waits for about a session's send slot
/// ([`Command::AwaitSend`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SendIs {
    /// A send has the slot.
    Taken,
    /// No send has the slot.
    Free,
    /// The send in the slot was cancelled.
    Cancelled,
}

/// Which exclusive operation is under way on a session.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Exclusive {
    /// An archive: no message is sent to the session meanwhile
    /// (PROTO-CORE-API-R85).
    Archive,
    /// An arrangement, into section `into` when it moves the session into
    /// one: that section is not removed meanwhile.
    Arrange { into: Option<Id> },
    /// A start again ([`Command::BeginStart`]): from its admission until it
    /// ends, the session's view stays, whoever leaves it
    /// (PROTO-AGENT-EVENTS-R27). Ended as any other, by
    /// `Report::Ended(Operation::Exclusive)`.
    Start,
    /// A move to record `to`, which carries the session's conversation on
    /// ([`Command::Move`]): a fork and a delete of it wait for it too, so
    /// that they act on the record it moved to (FLOW-RESUME-SESSION-R42),
    /// and the session holds `to` from the move's admission, before its
    /// write lands, so no other session moves onto it or brings it in
    /// meanwhile (R41).
    Move { to: RecordOf },
    /// Any other.
    Other,
}

/// Whether a section is there, or on its way out.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SectionPhase {
    Present,
    /// A `section.remove` of it is under way.
    Removing,
}

impl SessionEntry {
    /// Whether its row is stored yet.
    pub fn stored(&self) -> bool {
        self.row.is_some()
    }
}

/// Whether Core runs a session's backend.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Run {
    Stopped,
    /// Launched, starting or ready.
    Running,
    /// Its end was announced, and Core has not let go of the run yet: a
    /// start or a removal asked for now waits for that.
    Ending,
}

/// Everything admission decides from. Ordered maps and no counters, so two
/// states reached by different routes compare equal.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct State {
    projects: BTreeMap<Id, ProjectEntry>,
    workspaces: BTreeMap<Id, WorkspaceEntry>,
    sessions: BTreeMap<Id, SessionEntry>,
    /// The sections the user groups sessions in.
    sections: BTreeMap<Id, SectionPhase>,
    /// The backends with a sign-in under way, each on its host. A sign-in
    /// touches no project, workspace, session or section, so no other row
    /// reads it (PROTO-CORE-API, Signing in).
    sign_ins: BTreeMap<SignInOf, SignInPhase>,
    /// The backends' records a `session.bring_in` is under way for, from its
    /// admission until it ends: a second bring-in of one waits to learn
    /// whether the first made it a session (PROTO-CORE-API-R171). A record
    /// is no session in any workspace, so nothing else reads this.
    /// Each one's session, once the folder's listing held the record and
    /// the session was admitted ([`Command::StoreBroughtIn`]).
    bringing_in: BTreeMap<RecordOf, Option<Id>>,
    /// The workspaces whose sessions are following their conversation
    /// ([`Command::Follow`]): one run at a time reads a workspace's folder
    /// and moves its sessions, and nothing else reads this.
    following: std::collections::BTreeSet<Id>,
    /// Whether Core is shutting down: from then nothing starts.
    closing: bool,
    /// Commands waiting for a report, in the order they arrived.
    held: Vec<Command>,
}

/// Where a sign-in under way is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SignInPhase {
    /// The adapter is starting it.
    Starting,
    /// It started: the person signs in, and Core waits to learn how it
    /// ends.
    Started,
    /// It is ending: `backend.cancel_sign_in` stopped it, or Core stopped
    /// waiting for it, and is letting go of what it started and saying how
    /// it ended. One stopped before it started never starts. A sign-in asked
    /// for now waits for it to end, and then starts afresh.
    Ending,
}

/// The backend a sign-in is for, on its host: one sign-in runs at a time
/// for each (PROTO-CORE-API-R156).
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct SignInOf {
    pub host: Id,
    pub backend: Id,
}

/// A backend's record of a conversation, named as `session.list_outside`
/// names a backend-only session: by its backend and the backend's id for it.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct RecordOf {
    pub backend: Id,
    pub id: Id,
}

/// What the store holds when Core starts.
#[derive(Clone, Debug, Default)]
pub struct Existing {
    pub projects: Vec<(Id, Folder)>,
    pub workspaces: Vec<ExistingWorkspace>,
    /// Each session's row.
    pub sessions: Vec<SessionRow>,
    /// Each section's id.
    pub sections: Vec<Id>,
}

#[derive(Clone, Debug)]
pub struct ExistingWorkspace {
    pub id: Id,
    pub project: Id,
    pub root: bool,
    pub phase: WorkspacePhase,
}

impl State {
    /// The state for what the store holds: nothing is under way.
    pub fn restored(existing: Existing) -> State {
        let mut state = State::default();
        for (id, folder) in existing.projects {
            let phase = ProjectPhase::Present;
            let worktrees = false;
            let entry = ProjectEntry {
                folder,
                phase,
                worktrees,
            };
            state.projects.insert(id, entry);
        }
        for workspace in existing.workspaces {
            let entry = WorkspaceEntry {
                project: workspace.project,
                root: workspace.root,
                phase: workspace.phase,
                deleting: None,
            };
            state.workspaces.insert(workspace.id, entry);
        }
        for section in existing.sections {
            state.sections.insert(section, SectionPhase::Present);
        }
        // Every stored session is one Core holds, wherever it was started
        // (FLOW-RESUME-SESSION-R24): each holds its workspace alike.
        for row in existing.sessions {
            state.sessions.insert(
                row.id.clone(),
                SessionEntry {
                    workspace: row.workspace_id.clone(),
                    arriving_for: None,
                    row: Some(row),
                    removing: false,
                    exclusive: None,
                    send: None,
                    start_failure: None,
                    forking: false,
                    run: Run::Stopped,
                },
            );
        }
        state
    }

    pub fn project(&self, id: &str) -> Option<&ProjectEntry> {
        self.projects.get(id)
    }

    pub fn workspace(&self, id: &str) -> Option<&WorkspaceEntry> {
        self.workspaces.get(id)
    }

    /// Session `id`'s row as last stored; `None` for a session that is
    /// gone, or whose row is not stored yet.
    pub fn row(&self, id: &str) -> Option<&SessionRow> {
        self.sessions.get(id)?.row.as_ref()
    }

    pub fn session(&self, id: &str) -> Option<&SessionEntry> {
        self.sessions.get(id)
    }

    pub fn projects(&self) -> impl Iterator<Item = (&Id, &ProjectEntry)> {
        self.projects.iter()
    }

    pub fn workspaces(&self) -> impl Iterator<Item = (&Id, &WorkspaceEntry)> {
        self.workspaces.iter()
    }

    pub fn sessions(&self) -> impl Iterator<Item = (&Id, &SessionEntry)> {
        self.sessions.iter()
    }

    /// Section `id`'s phase; `None` when there is no such section.
    pub fn section(&self, id: &str) -> Option<SectionPhase> {
        self.sections.get(id).copied()
    }

    pub fn sections(&self) -> impl Iterator<Item = (&Id, &SectionPhase)> {
        self.sections.iter()
    }

    /// Every sign-in under way, and where it is.
    pub fn sign_ins(&self) -> impl Iterator<Item = (&SignInOf, &SignInPhase)> {
        self.sign_ins.iter()
    }

    /// The workspaces whose sessions are following their conversation.
    pub fn following(&self) -> impl Iterator<Item = &Id> {
        self.following.iter()
    }

    /// The records a `session.bring_in` is under way for, each with its
    /// session once that is admitted.
    pub fn bringing_in(&self) -> impl Iterator<Item = (&RecordOf, &Option<Id>)> {
        self.bringing_in.iter()
    }

    /// The session whose stored row is for `record`, dormant and deleting
    /// ones included, or whose move to it is under way: a record is one
    /// session at most.
    pub fn holder_of(&self, record: &RecordOf) -> Option<&Id> {
        self.sessions.iter().find_map(|(id, entry)| {
            let moving_to =
                matches!(&entry.exclusive, Some(Exclusive::Move { to }) if to == record);
            let row = entry.row.as_ref()?;
            let held = row.backend == record.backend
                && row.backend_session_id.as_deref() == Some(record.id.as_str());
            (held || moving_to).then_some(id)
        })
    }

    /// The session admitted for `record` whose row is not stored yet.
    pub fn arriving_for(&self, record: &RecordOf) -> Option<&Id> {
        self.sessions.iter().find_map(|(id, entry)| {
            (entry.row.is_none() && entry.arriving_for.as_ref() == Some(record)).then_some(id)
        })
    }

    /// Whether session `id` is being archived: an archive of it is under
    /// way, or is waiting its turn. No message is sent to it meanwhile, so
    /// none starts only to be stopped by the archive (PROTO-CORE-API-R85).
    pub fn being_archived(&self, id: &str) -> bool {
        let under_way = self
            .sessions
            .get(id)
            .is_some_and(|entry| entry.exclusive == Some(Exclusive::Archive));
        let waiting = self
            .held
            .iter()
            .any(|command| matches!(command, Command::Archive { session } if session == id));
        under_way || waiting
    }

    /// Whether an arrangement into section `id` is under way.
    fn arranging_into(&self, id: &str) -> bool {
        self.sessions.values().any(|entry| match &entry.exclusive {
            Some(Exclusive::Arrange { into }) => into.as_deref() == Some(id),
            Some(
                Exclusive::Archive | Exclusive::Start | Exclusive::Move { .. } | Exclusive::Other,
            )
            | None => false,
        })
    }

    /// The commands waiting for a report, in the order they arrived.
    pub fn held(&self) -> &[Command] {
        &self.held
    }

    /// Whether Core is shutting down.
    pub fn closing(&self) -> bool {
        self.closing
    }

    /// Where the sign-in under way for `of` is, if one is.
    pub fn sign_in(&self, of: &SignInOf) -> Option<SignInPhase> {
        self.sign_ins.get(of).copied()
    }

    /// Whether anything is under way on a session in `workspace`, or may
    /// begin there: one not stored yet, being removed, with an exclusive
    /// operation (a start among them), a message, a fork starting or a run,
    /// or one marked deleting. A put-away waits for none of them: it is
    /// refused, and tried again later.
    fn has_session_in_use(&self, workspace: &str) -> bool {
        self.sessions.values().any(|session| {
            let run = match session.run {
                Run::Running | Run::Ending => true,
                Run::Stopped => false,
            };
            session.workspace == workspace
                && (!session.stored()
                    || session.removing
                    || session.exclusive.is_some()
                    || session.send.is_some()
                    || session.forking
                    || run
                    || session
                        .row
                        .as_ref()
                        .is_some_and(|row| row.deleting.is_some()))
        })
    }

    /// Whether at least one session is in `workspace` and every one there
    /// is archived, as its row was last stored.
    fn all_archived(&self, workspace: &str) -> bool {
        let mut there = self
            .sessions
            .values()
            .filter(|session| session.workspace == workspace)
            .peekable();
        there.peek().is_some()
            && there.all(|session| session.row.as_ref().is_some_and(|row| row.archived))
    }

    /// Whether a session was admitted into `workspace` and its row is not
    /// stored yet. A removal or a delete waits for it: which rows there are
    /// to take, or to count, is not known until that reports.
    fn has_arriving_session(&self, workspace: &str) -> bool {
        self.sessions
            .values()
            .any(|session| session.workspace == workspace && !session.stored())
    }

    /// Whether a removal holds `workspace`: its own, or its project's when
    /// it is the project's own folder.
    fn held_for_removal(&self, workspace: &str) -> bool {
        let Some(entry) = self.workspaces.get(workspace) else {
            return true;
        };
        let removing = match entry.phase {
            WorkspacePhase::Removing { .. }
            | WorkspacePhase::PuttingAway
            | WorkspacePhase::PuttingBack => true,
            WorkspacePhase::Creating
            | WorkspacePhase::Ready
            | WorkspacePhase::Error
            | WorkspacePhase::PutAway => false,
        };
        let project_going = entry.root
            && match self.projects.get(&entry.project).map(|entry| entry.phase) {
                Some(ProjectPhase::Removing) => true,
                Some(ProjectPhase::Adding | ProjectPhase::Present) | None => false,
            };
        removing || project_going
    }

    /// Whether something holds `workspace`: its own removal, its project's
    /// removal when it is the project's own folder, or a session's delete.
    /// A held workspace takes no session, and no other removal or delete.
    /// One admission does not have counts as held: it went with a removal
    /// or a delete, and nothing may start in what is left of it.
    pub fn workspace_held(&self, workspace: &str) -> bool {
        self.held_for_removal(workspace)
            || self
                .workspaces
                .get(workspace)
                .is_some_and(|entry| entry.deleting.is_some())
    }

    fn has_session(&self, workspace: &str) -> bool {
        self.sessions
            .values()
            .any(|session| session.workspace == workspace)
    }

    /// The project's root workspace.
    fn root_of(&self, project: &str) -> Option<&Id> {
        self.workspaces
            .iter()
            .find(|(_, workspace)| workspace.project == project && workspace.root)
            .map(|(id, _)| id)
    }

    /// Forgets `project` and its workspaces. No session is in them: a
    /// removal is refused while one is (FLOW-RESUME-SESSION-R28), and no
    /// session joins a workspace a removal, a delete or a failed make has
    /// left nothing of.
    fn drop_project(&mut self, project: &str) {
        self.projects.remove(project);
        let workspaces: Vec<Id> = self
            .workspaces
            .iter()
            .filter(|(_, workspace)| workspace.project == project)
            .map(|(id, _)| id.clone())
            .collect();
        for workspace in workspaces {
            self.drop_workspace(&workspace);
        }
    }

    /// Forgets `workspace`, which holds no session ([`State::drop_project`]):
    /// no session is ever forgotten with its workspace.
    fn drop_workspace(&mut self, workspace: &str) {
        self.workspaces.remove(workspace);
    }
}

/// A request asking admission to let an operation begin.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Command {
    /// `root` is the id its root workspace will have, so that a request
    /// naming either waits for the add to report rather than be told there
    /// is no such thing.
    AddProject {
        project: Id,
        root: Id,
        folder: Folder,
    },
    RemoveProject {
        project: Id,
    },
    CreateWorkspace {
        project: Id,
        workspace: Id,
    },
    RemoveWorkspace {
        workspace: Id,
        /// The sweep removing a leftover (FLOW-CLEAN-UP-R23): refused, as
        /// any removal is, while any session is there, stored or arriving,
        /// and refused too while a delete holds the workspace, ahead of its
        /// sessions. Decided here, so a session made after the sweep read the
        /// rows keeps the workspace.
        leftover_only: bool,
    },
    /// Putting an isolated workspace away (FLOW-CLEAN-UP-R02): never held,
    /// since nothing waits for it; refused while anything is under way on
    /// the workspace or a session there.
    PutAway {
        workspace: Id,
        /// Refused too unless a session uses the workspace and every one
        /// there is archived, as the sweep puts one away
        /// (FLOW-CLEAN-UP-R22): decided here, so an unarchive that lands
        /// after the sweep looked is seen.
        archived_only: bool,
    },
    /// Putting a put-away workspace back, for a resume or a send
    /// (FLOW-CLEAN-UP-R03): admitted when it is put away; held while a
    /// put-away of it, or another put-back, is under way
    /// (PROTO-CORE-API-R132); done, beginning nothing, in any other state.
    PutBack {
        workspace: Id,
    },
    /// A new session Ersa starts in `workspace`: `session.create`, or a
    /// fork's session.
    CreateSession {
        workspace: Id,
        session: Id,
    },
    /// A `session.bring_in` of `record` into `workspace`, before Core lists
    /// the workspace's folder for it (PROTO-CORE-API-R171): refused, in this
    /// order, while Core is closing, for a workspace that is not there, for
    /// a record a session's row already holds, while a delete, a removal or
    /// a put-away holds the workspace, and for a workspace that is not
    /// `ready`; held while another bring-in of the record is under way. It
    /// admits no session: the record is reserved, and the session it
    /// becomes is a [`Command::StoreBroughtIn`] once the folder's listing
    /// holds it, so a bring-in whose listing fails counts nowhere as a
    /// session.
    BringIn {
        workspace: Id,
        record: RecordOf,
    },
    /// The session a bring-in of `record` makes in `workspace`, once the
    /// folder's listing held the record: decided again in R171's order,
    /// since the workspace may have changed while it was listed; refused
    /// with the session that holds or is arriving for one of `earlier`, the
    /// record's earlier records as the listing reported them, since that
    /// conversation is a session's already (PROTO-CORE-API-R186); and
    /// refused unless that bring-in is under way and has no session yet.
    /// Admitted as a new session's [`Operation::CreateSession`].
    StoreBroughtIn {
        workspace: Id,
        session: Id,
        record: RecordOf,
        earlier: Vec<RecordOf>,
    },
    /// A session's move to `to`, a record that carries on the conversation
    /// of `from`, the record Core read the folder's listing for
    /// (FLOW-RESUME-SESSION-R41, R42). Admitted, as the session's exclusive
    /// operation ([`Exclusive::Move`]), only while the session is still on
    /// `from`, is stopped, and has nothing else under way, and while no
    /// other session holds `to` or is being brought in on it; refused
    /// otherwise, never held, since the next listing asks again. It ends
    /// once the new backend id is stored.
    Move {
        session: Id,
        from: Id,
        to: RecordOf,
    },
    /// `session.delete`: holds the session's workspace until it ends.
    DeleteSession {
        session: Id,
    },
    /// `session.remove`. It takes the session's exclusive operation as a
    /// second step, once any run that is winding down has finished.
    RemoveSession {
        session: Id,
    },
    /// The session's exclusive operation: admitted when none is under way
    /// on it, held until then.
    BeginExclusive {
        session: Id,
    },
    /// A `session.set_archived` that archives: the session's exclusive
    /// operation, as [`Command::BeginExclusive`]. From when it is asked
    /// for, waiting or under way, no message is sent to the session.
    Archive {
        session: Id,
    },
    /// A `session.arrange`: the session's exclusive operation, as
    /// [`Command::BeginExclusive`]. `section` is the section it moves the
    /// session into, if it moves it into one: held while that section is
    /// being removed, refused when there is no such section.
    Arrange {
        session: Id,
        section: Option<Id>,
    },
    /// A `section.remove`: held while an arrangement into the section is
    /// under way, so the two land in one order in the store and here
    /// (PROTO-CORE-API-R39).
    RemoveSection {
        section: Id,
    },
    /// A `session.send`: takes the session's one send slot, or is refused.
    /// Never held: a second message is refused, not queued. `resumes` says
    /// whether the sender can start the session's backend again, so a
    /// stopped session takes the message.
    Send {
        session: Id,
        resumes: bool,
    },
    /// A `session.fork` of the session, or a fork of it made again: marks
    /// it as being forked, for as long as the fork's reads, its registry
    /// check or the fork's start hold the operation. Not the session's
    /// exclusive operation: a stop, a removal and an archive of it go on.
    Fork {
        session: Id,
    },
    /// Waits until the session's send slot is as `until` says, and begins
    /// nothing: the reporter of a send that waits its turn waits for a
    /// send to take the slot and then to free it, and a send waits to hear
    /// it was cancelled. Done at once when it is so already; refused when
    /// the session is gone, or for `Cancelled` when no send has the slot.
    AwaitSend {
        session: Id,
        until: SendIs,
    },
    /// A `session.interrupt`, asking to cancel the message being sent:
    /// done while the send is not yet handed over, refused when there is
    /// none or it is handed over.
    Interrupt {
        session: Id,
    },
    /// The exclusive operation of a start (a resume, or a send to a stopped
    /// session): as [`Command::BeginExclusive`], and held while a run of
    /// the session is winding down, refused while one runs or Core is
    /// closing.
    BeginStart {
        session: Id,
    },
    /// The exclusive operation of a `session.remove` under way: as
    /// [`Command::BeginExclusive`], and held while a run of the session is
    /// winding down, refused while one runs.
    BeginRemoval {
        session: Id,
    },
    /// The backend is about to be started: the last moment a start can be
    /// refused for shutdown. Admitted, the run is the operation.
    Launch {
        session: Id,
    },
    /// Asks whether Core runs the session, once a run that is winding down
    /// has been let go of: held until then, done when it is stopped,
    /// refused, as running, when it runs. It begins nothing.
    AwaitRunEnd {
        session: Id,
    },
    /// The project's repository's turn to have its worktrees changed (a
    /// `git worktree add`, `remove` or `prune`), asked by an operation
    /// admitted already: held while another change to them is under way,
    /// whatever operation it is part of.
    Worktrees {
        project: Id,
    },
    /// A workspace's turn to have its sessions follow their conversation
    /// (FLOW-RESUME-SESSION-R41, FLOW-CLEAN-UP-R34), from before its rows
    /// are read until its moves are done: held while another `session.list`
    /// or sweep has the turn, so two never choose for one conversation at
    /// once, and the second reads what the first moved. Never refused: it
    /// reads nothing but other turns, and the moves it makes are decided
    /// each on its own ([`Command::Move`]).
    Follow {
        workspace: Id,
    },
    /// A `backend.sign_in`: admitted when none is under way for that
    /// backend on that host; refused while one is starting or started, so
    /// the request joins it (PROTO-CORE-API-R156), and while Core is
    /// closing; held while one is ending, so it starts afresh once that one
    /// has ended, rather than join a sign-in on its way out.
    SignIn(SignInOf),
    /// A `backend.cancel_sign_in`: done, the sign-in ending, while one is
    /// under way; refused when none is (PROTO-CORE-API-R160).
    CancelSignIn(SignInOf),
}

/// An operation admission has let begin, named by what it is on.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Operation {
    AddProject(Id),
    RemoveProject(Id),
    CreateWorkspace(Id),
    RemoveWorkspace(Id),
    PutAway(Id),
    PutBack(Id),
    CreateSession(Id),
    /// A `session.bring_in` of the record, from its admission until the
    /// session is stored or the bring-in is refused.
    BringIn(RecordOf),
    DeleteSession(Id),
    RemoveSession(Id),
    Exclusive(Id),
    Archive(Id),
    Arrange(Id),
    /// A move of the session to a newer record ([`Command::Move`]).
    Move(Id),
    /// A message being sent, from the step that gives it the session's
    /// slot.
    Send(Id),
    /// A fork of the session starting.
    Fork(Id),
    RemoveSection(Id),
    /// A session's run, from its launch until Core has let go of it.
    Run(Id),
    /// A change to the worktrees of the project's repository.
    Worktrees(Id),
    /// A workspace's turn to have its sessions follow their conversation.
    Follow(Id),
    /// A backend's sign-in, from its admission until Core has let go of
    /// everything it started for it.
    SignIn(SignInOf),
}

/// What happened, said once it is stored. A report is never refused or
/// held (ARCH-CORE-R17); one that does not fit the state changes nothing.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Report {
    /// The project and its root workspace are stored.
    ProjectStored {
        project: Id,
    },
    /// The project's rows are gone, with its root workspace's.
    ProjectRemoved {
        project: Id,
    },
    /// The removal did not happen; the project is as it was.
    ProjectRemovalRefused {
        project: Id,
    },
    WorkspaceReady {
        workspace: Id,
    },
    /// Making it failed: its row is `kept` as `error`, or gone.
    WorkspaceCreateFailed {
        workspace: Id,
        kept: bool,
    },
    /// The workspace's row is gone.
    WorkspaceRemoved {
        workspace: Id,
    },
    /// The removal did not happen; the workspace is in the state it had.
    WorkspaceRemovalRefused {
        workspace: Id,
    },
    /// The removal failed part-way; the workspace is in `error`.
    WorkspaceRemovalFailed {
        workspace: Id,
    },
    /// The put-away ended with the workspace `put_away`: its folder gone,
    /// or what is left of it, which goes when the workspace is put back
    /// (FLOW-CLEAN-UP-R03).
    WorkspacePutAway {
        workspace: Id,
    },
    /// The put-away was refused before anything of the folder was removed;
    /// the workspace is `ready` again.
    PutAwayRefused {
        workspace: Id,
    },
    /// The put-back made the folder again: the workspace is `ready`.
    WorkspacePutBack {
        workspace: Id,
    },
    /// The put-back did not make the folder; the workspace is still put
    /// away (FLOW-CLEAN-UP-R04).
    PutBackRefused {
        workspace: Id,
    },
    /// A `session.delete` that takes the workspace's files marked it `error`.
    WorkspaceErrored {
        workspace: Id,
    },
    /// A finished `session.delete` removed the workspace's row.
    WorkspaceDeleted {
        workspace: Id,
    },
    /// The session's row is stored: this is it.
    SessionStored {
        row: Box<SessionRow>,
    },
    /// A change to the session's row is stored.
    RowWritten {
        session: Id,
        change: RowChange,
    },
    /// The send has come to `stage`. Handing over is not noted for a send
    /// that was cancelled.
    SendStage {
        session: Id,
        stage: SendStage,
    },
    /// A new section is stored.
    SectionStored {
        section: Id,
    },
    /// The section is gone from the store, and with it from every session's
    /// row there.
    SectionRemoved {
        section: Id,
    },
    /// The session's row is gone.
    SessionGone {
        session: Id,
    },
    /// The start of the session's backend is over: it started (`failure`
    /// is none), or did not, and this is why.
    StartEnded {
        session: Id,
        failure: Option<String>,
    },
    /// The end of the session's run was announced: it is winding down.
    RunEnding {
        session: Id,
    },
    /// The adapter started the sign-in. Stale for one stopped meanwhile,
    /// which then never counts as started.
    SignInStarted(SignInOf),
    /// Core stopped waiting for the sign-in, which started: it is ending.
    SignInEnding(SignInOf),
    /// Core is shutting down.
    Closing,
    /// Whoever waited for the held command at `place` in the queue has
    /// stopped waiting: its time limit passed.
    GaveUp {
        place: usize,
    },
    /// The operation's task ended without saying how (ARCH-CORE-R16).
    Ended(Operation),
}

/// One stored change to a session's row.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum RowChange {
    Archived(bool),
    /// Pinned or not, its section (`Some(None)`: no section), and unseen
    /// or not, each changed only when given.
    Arranged {
        pinned: Option<bool>,
        section: Option<Option<Id>>,
        unseen: Option<bool>,
        /// Detached to top level: the session has no starting session from
        /// now on (PROTO-CORE-API-R189).
        detach: bool,
    },
    /// Where the session's delete is.
    Deleting(Deleting),
    Mode(String),
    /// The backend's own id for the session.
    BackendId(String),
    /// A value Core gave the backend, and when.
    Requested {
        setting: Setting,
        value: String,
        at: String,
    },
    /// The fork has a record of its own: what it was copied from is
    /// forgotten.
    ForkLinkCleared,
}

/// Which of a session's values Core gave its backend.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Setting {
    Model,
    Effort,
    PermissionMode,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Input {
    Command(Command),
    Report(Report),
}

/// Why a command was refused. The API layer gives each its message.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Refusal {
    /// The folder is the project `existing`.
    AlreadyProject {
        existing: Id,
    },
    NoProject,
    /// Another removal of the project is under way; `root` is its root
    /// workspace, which that removal holds.
    ProjectBusy {
        root: Option<Id>,
    },
    /// A session is in its folder, stored or arriving, running or not
    /// (FLOW-RESUME-SESSION-R28).
    ProjectHasSessions,
    ProjectHasWorkspaces,
    NoWorkspace,
    /// The id is taken.
    WorkspaceExists,
    /// The project's own folder goes only with the project.
    RootWorkspace,
    /// It is being made or removed.
    WorkspaceBusy,
    /// The session is being archived: no message is sent to it.
    BeingArchived,
    /// The session is marked deleting.
    SessionDeleting,
    /// The session is archived.
    Archived,
    /// The session's backend is not running, and the sender cannot start
    /// it.
    NotRunning,
    /// A message is being sent to the session already.
    SendInProgress,
    /// No message is being sent, or it is handed over.
    NoSendToCancel,
    /// A fork of the session is starting: it takes no message and is not
    /// deleted until the fork has started.
    BeingForked,
    /// An earlier fork of the session has not finished starting.
    Forking,
    NoSection,
    WorkspaceHasSessions,
    WorkspaceNotReady,
    /// A removal or a delete holds the workspace.
    WorkspaceHeld,
    /// Something is under way on a session in the workspace, or may begin
    /// there.
    SessionInUse,
    /// A put-away for the sweep found no session in the workspace, or one
    /// that is not archived (FLOW-CLEAN-UP-R22).
    NotAllArchived,
    /// The id is taken.
    SessionExists,
    /// A session's row already holds the record: `session` is that one.
    RecordHeld {
        session: Id,
    },
    /// No bring-in of the record is under way, or it has its session.
    NotBringingIn,
    /// The session is no longer on the record a move was read for.
    RecordChanged,
    NoSession,
    /// Core is shutting down; nothing starts.
    Closing,
    /// Core runs the session's backend.
    Running,
    /// What the command waited for did not come within its time limit.
    GaveUp,
    /// A sign-in is under way for that backend on that host.
    SigningIn,
    /// No sign-in is under way for that backend on that host.
    NoSignIn,
}

/// Admission's answer to one input.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Outcome {
    /// A command: the operation may begin, and is recorded.
    Admitted(Operation),
    /// A command with nothing to end: a question answered, with nothing
    /// changed; or an interrupt that cancelled the send in the slot.
    Done,
    /// A command: nothing changed.
    Refused(Refusal),
    /// A command: kept, and decided again after each report.
    Held,
    /// A report: taken.
    Noted,
    /// A report that does not fit the state: nothing changed.
    Stale,
}

/// What one input did.
#[derive(Debug, PartialEq, Eq)]
pub struct Step {
    pub outcome: Outcome,
    /// The held commands this input answered: each one's place among
    /// [`State::held`] before this step, ascending, with its answer. They
    /// are held no longer.
    pub released: Vec<(usize, Outcome)>,
}

/// The transition function (ARCH-CORE-R14): applies `input` to `state` and
/// says what it did. It never waits and performs no I/O.
pub fn step(state: &mut State, input: Input) -> Step {
    match input {
        Input::Command(command) => {
            let outcome = decide(state, &command);
            // An admitted command changed the state, which may answer a
            // held one: a session admitted into a workspace refuses the
            // removal waiting there.
            let released = match outcome {
                Outcome::Admitted(_) => release(state),
                // An interrupt that is done cancelled a send, which may be
                // what a held command waits to hear.
                Outcome::Done if matches!(command, Command::Interrupt { .. }) => release(state),
                Outcome::Held => {
                    state.held.push(command);
                    Vec::new()
                }
                Outcome::Refused(_) | Outcome::Done | Outcome::Noted | Outcome::Stale => Vec::new(),
            };
            Step { outcome, released }
        }
        // A held command's time limit: it is answered and leaves the queue,
        // and nothing else changes.
        Input::Report(Report::GaveUp { place }) => {
            if place < state.held.len() {
                state.held.remove(place);
                Step {
                    outcome: Outcome::Noted,
                    released: vec![(place, Outcome::Refused(Refusal::GaveUp))],
                }
            } else {
                Step {
                    outcome: Outcome::Stale,
                    released: Vec::new(),
                }
            }
        }
        Input::Report(report) => {
            let outcome = note(state, report);
            // A report that changed something may be what a held command
            // waits for.
            let released = match outcome {
                Outcome::Noted => release(state),
                Outcome::Stale
                | Outcome::Admitted(_)
                | Outcome::Done
                | Outcome::Refused(_)
                | Outcome::Held => Vec::new(),
            };
            Step { outcome, released }
        }
    }
}

/// Decides every held command again, in the order they arrived, and again
/// until a pass answers none: admitting one may answer another that came
/// before it. Each answered command leaves `held`, so this ends.
fn release(state: &mut State) -> Vec<(usize, Outcome)> {
    let mut waiting: Vec<(usize, Command)> = std::mem::take(&mut state.held)
        .into_iter()
        .enumerate()
        .collect();
    let mut released = Vec::new();
    loop {
        let mut still = Vec::new();
        let before = released.len();
        for (place, command) in waiting {
            match decide(state, &command) {
                Outcome::Held => still.push((place, command)),
                answer @ (Outcome::Admitted(_)
                | Outcome::Refused(_)
                | Outcome::Done
                | Outcome::Noted
                | Outcome::Stale) => released.push((place, answer)),
            }
        }
        waiting = still;
        if released.len() == before {
            break;
        }
    }
    state.held = waiting.into_iter().map(|(_, command)| command).collect();
    released.sort_by_key(|(place, _)| *place);
    released
}

/// The table for commands. An admitted command is recorded in `state`; a
/// refused or held one leaves it as it was.
fn decide(state: &mut State, command: &Command) -> Outcome {
    match command {
        Command::AddProject {
            project,
            root,
            folder,
        } => {
            if state.projects.contains_key(project) {
                let existing = project.clone();
                return Outcome::Refused(Refusal::AlreadyProject { existing });
            }
            if state.workspaces.contains_key(root) {
                return Outcome::Refused(Refusal::WorkspaceExists);
            }
            let at_folder = state
                .projects
                .iter()
                .find(|(_, entry)| &entry.folder == folder)
                .map(|(id, entry)| (id.clone(), entry.phase));
            match at_folder {
                Some((existing, ProjectPhase::Present)) => {
                    Outcome::Refused(Refusal::AlreadyProject { existing })
                }
                // Whether the folder is a project is not known until that
                // add or removal reports.
                Some((_, ProjectPhase::Adding | ProjectPhase::Removing)) => Outcome::Held,
                None => {
                    let entry = ProjectEntry {
                        folder: folder.clone(),
                        phase: ProjectPhase::Adding,
                        worktrees: false,
                    };
                    state.projects.insert(project.clone(), entry);
                    let entry = WorkspaceEntry {
                        project: project.clone(),
                        root: true,
                        phase: WorkspacePhase::Ready,
                        deleting: None,
                    };
                    state.workspaces.insert(root.clone(), entry);
                    Outcome::Admitted(Operation::AddProject(project.clone()))
                }
            }
        }
        Command::RemoveProject { project } => {
            let root = state.root_of(project).cloned();
            match state.projects.get(project).map(|entry| entry.phase) {
                None => Outcome::Refused(Refusal::NoProject),
                // Stored, perhaps, and its add yet to report: whether there
                // is a project to remove is known once it does.
                Some(ProjectPhase::Adding) => Outcome::Held,
                Some(ProjectPhase::Removing) => Outcome::Refused(Refusal::ProjectBusy { root }),
                Some(ProjectPhase::Present) => {
                    // Any session in its own folder, stored or arriving,
                    // running or not: a removal forgets no session
                    // (FLOW-RESUME-SESSION-R28).
                    let sessions = root.as_ref().is_some_and(|root| state.has_session(root));
                    let isolated = state
                        .workspaces
                        .values()
                        .any(|workspace| &workspace.project == project && !workspace.root);
                    // A delete holds the folder until it ends, past the step
                    // that took its session's row.
                    let deleting = root
                        .as_ref()
                        .and_then(|root| state.workspaces.get(root))
                        .is_some_and(|root| root.deleting.is_some());
                    if sessions {
                        Outcome::Refused(Refusal::ProjectHasSessions)
                    } else if isolated {
                        Outcome::Refused(Refusal::ProjectHasWorkspaces)
                    } else if deleting {
                        Outcome::Refused(Refusal::ProjectBusy { root })
                    } else {
                        if let Some(entry) = state.projects.get_mut(project) {
                            entry.phase = ProjectPhase::Removing;
                        }
                        Outcome::Admitted(Operation::RemoveProject(project.clone()))
                    }
                }
            }
        }
        Command::CreateWorkspace { project, workspace } => {
            if state.workspaces.contains_key(workspace) {
                return Outcome::Refused(Refusal::WorkspaceExists);
            }
            match state.projects.get(project).map(|entry| entry.phase) {
                None => Outcome::Refused(Refusal::NoProject),
                // Whether there is a project to make it in is not known
                // until the add or the removal reports.
                Some(ProjectPhase::Adding | ProjectPhase::Removing) => Outcome::Held,
                Some(ProjectPhase::Present) => {
                    let entry = WorkspaceEntry {
                        project: project.clone(),
                        root: false,
                        phase: WorkspacePhase::Creating,
                        deleting: None,
                    };
                    state.workspaces.insert(workspace.clone(), entry);
                    Outcome::Admitted(Operation::CreateWorkspace(workspace.clone()))
                }
            }
        }
        Command::RemoveWorkspace {
            workspace,
            leftover_only,
        } => {
            let Some(entry) = state.workspaces.get(workspace) else {
                return Outcome::Refused(Refusal::NoWorkspace);
            };
            if entry.root {
                return Outcome::Refused(Refusal::RootWorkspace);
            }
            let replaced = match entry.phase {
                WorkspacePhase::Creating
                | WorkspacePhase::Removing { .. }
                | WorkspacePhase::PuttingAway
                | WorkspacePhase::PuttingBack => {
                    return Outcome::Refused(Refusal::WorkspaceBusy);
                }
                WorkspacePhase::Ready => Replaced::Ready,
                WorkspacePhase::Error => Replaced::Error,
                WorkspacePhase::PutAway => Replaced::PutAway,
            };
            // The sweep says a delete's hold first: a leftover is a
            // workspace no session refers to, and a delete's is on its way.
            if *leftover_only && entry.deleting.is_some() {
                return Outcome::Refused(Refusal::WorkspaceHeld);
            }
            // Any session there, stored or arriving, running or not, keeps
            // it: a removal forgets no session (FLOW-RESUME-SESSION-R28).
            if state.has_session(workspace) {
                return Outcome::Refused(Refusal::WorkspaceHasSessions);
            }
            // A delete holds it until it ends, past the step that took its
            // session's row.
            if entry.deleting.is_some() {
                return Outcome::Refused(Refusal::WorkspaceHeld);
            }
            if let Some(entry) = state.workspaces.get_mut(workspace) {
                entry.phase = WorkspacePhase::Removing { replaced };
            }
            Outcome::Admitted(Operation::RemoveWorkspace(workspace.clone()))
        }
        Command::PutAway {
            workspace,
            archived_only,
        } => {
            let Some(entry) = state.workspaces.get(workspace) else {
                return Outcome::Refused(Refusal::NoWorkspace);
            };
            // The user's own folder is never put away (FLOW-CLEAN-UP-R22).
            if entry.root {
                return Outcome::Refused(Refusal::RootWorkspace);
            }
            match entry.phase {
                WorkspacePhase::Ready => {}
                WorkspacePhase::Creating
                | WorkspacePhase::Removing { .. }
                | WorkspacePhase::PuttingAway
                | WorkspacePhase::PuttingBack => {
                    return Outcome::Refused(Refusal::WorkspaceBusy);
                }
                WorkspacePhase::Error | WorkspacePhase::PutAway => {
                    return Outcome::Refused(Refusal::WorkspaceNotReady);
                }
            }
            // A delete holds it: what the delete counted must not change.
            if entry.deleting.is_some() {
                return Outcome::Refused(Refusal::WorkspaceHeld);
            }
            if state.has_session_in_use(workspace) {
                return Outcome::Refused(Refusal::SessionInUse);
            }
            if *archived_only && !state.all_archived(workspace) {
                return Outcome::Refused(Refusal::NotAllArchived);
            }
            if let Some(entry) = state.workspaces.get_mut(workspace) {
                entry.phase = WorkspacePhase::PuttingAway;
            }
            Outcome::Admitted(Operation::PutAway(workspace.clone()))
        }
        Command::PutBack { workspace } => {
            let Some(entry) = state.workspaces.get_mut(workspace) else {
                return Outcome::Refused(Refusal::NoWorkspace);
            };
            match entry.phase {
                // A delete of a session there holds it: what the delete
                // counted must not change under it.
                WorkspacePhase::PutAway if entry.deleting.is_some() => {
                    Outcome::Refused(Refusal::WorkspaceHeld)
                }
                WorkspacePhase::PutAway => {
                    entry.phase = WorkspacePhase::PuttingBack;
                    Outcome::Admitted(Operation::PutBack(workspace.clone()))
                }
                // A put-away under way, or a try at the folder it gave up on,
                // ends first, so no folder is made that a try still running
                // would delete (PROTO-CORE-API-R132). Another session's
                // put-back ends first too; this one then finds it ready.
                WorkspacePhase::PuttingAway | WorkspacePhase::PuttingBack => Outcome::Held,
                // Nothing to put back: whether the folder is there is the
                // resume's own look, and whether a backend may start there is
                // its launch's.
                WorkspacePhase::Ready
                | WorkspacePhase::Creating
                | WorkspacePhase::Error
                | WorkspacePhase::Removing { .. } => Outcome::Done,
            }
        }
        Command::CreateSession { workspace, session } => {
            if state.closing {
                return Outcome::Refused(Refusal::Closing);
            }
            if state.sessions.contains_key(session) {
                return Outcome::Refused(Refusal::SessionExists);
            }
            let Some(entry) = state.workspaces.get(workspace) else {
                return Outcome::Refused(Refusal::NoWorkspace);
            };
            match entry.phase {
                // A put-away workspace has no folder to start a session in
                // (PROTO-CORE-API-R123).
                WorkspacePhase::Creating
                | WorkspacePhase::Error
                | WorkspacePhase::Removing { .. }
                | WorkspacePhase::PutAway
                | WorkspacePhase::PuttingAway
                | WorkspacePhase::PuttingBack => {
                    return Outcome::Refused(Refusal::WorkspaceNotReady);
                }
                WorkspacePhase::Ready => {}
            }
            // A delete holds it: what the delete counted must not change.
            if entry.deleting.is_some() {
                return Outcome::Refused(Refusal::WorkspaceHeld);
            }
            match state.projects.get(&entry.project).map(|entry| entry.phase) {
                Some(ProjectPhase::Present) => {}
                // The folder is on its way out: nothing joins it.
                Some(ProjectPhase::Removing) => {
                    return Outcome::Refused(Refusal::WorkspaceHeld);
                }
                // Its project's add is yet to report.
                Some(ProjectPhase::Adding) => return Outcome::Held,
                // A workspace always has a project.
                None => return Outcome::Refused(Refusal::NoWorkspace),
            }
            let entry = SessionEntry {
                workspace: workspace.clone(),
                arriving_for: None,
                row: None,
                removing: false,
                exclusive: None,
                send: None,
                start_failure: None,
                forking: false,
                run: Run::Stopped,
            };
            state.sessions.insert(session.clone(), entry);
            Outcome::Admitted(Operation::CreateSession(session.clone()))
        }
        // R171's order, the listing's own refusals coming after these.
        Command::BringIn { workspace, record } => {
            if let Some(refusal) = bring_in_refusal(state, workspace, record) {
                return refusal;
            }
            // Another bring-in of it, or the session one brought it in as and
            // not yet stored, may make it a session: this one waits to learn
            // whether it did.
            if state.bringing_in.contains_key(record) || state.arriving_for(record).is_some() {
                return Outcome::Held;
            }
            if let Some(waits) = held_for_its_project(state, workspace) {
                return waits;
            }
            state.bringing_in.insert(record.clone(), None);
            Outcome::Admitted(Operation::BringIn(record.clone()))
        }
        // The workspace may have changed while its folder was listed.
        Command::StoreBroughtIn {
            workspace,
            session,
            record,
            earlier,
        } => {
            if let Some(refusal) = bring_in_refusal(state, workspace, record) {
                return refusal;
            }
            if state.sessions.contains_key(session) {
                return Outcome::Refused(Refusal::SessionExists);
            }
            if let Some(arriving) = state.arriving_for(record) {
                let session = arriving.clone();
                return Outcome::Refused(Refusal::RecordHeld { session });
            }
            // The conversation is a session's already: one stored, dormant
            // and deleting ones included, or one admitted and not yet stored,
            // holds one of its earlier records. The first in the order the
            // listing gave them is named.
            let holder = earlier
                .iter()
                .find_map(|e| state.holder_of(e).or_else(|| state.arriving_for(e)));
            if let Some(session) = holder {
                let session = session.clone();
                return Outcome::Refused(Refusal::RecordHeld { session });
            }
            match state.bringing_in.get(record) {
                Some(None) => {}
                Some(Some(_)) | None => return Outcome::Refused(Refusal::NotBringingIn),
            }
            if let Some(waits) = held_for_its_project(state, workspace) {
                return waits;
            }
            state
                .bringing_in
                .insert(record.clone(), Some(session.clone()));
            // A session of Core's like any other: it holds its workspace
            // back as every session does (FLOW-RESUME-SESSION-R28).
            let entry = SessionEntry {
                workspace: workspace.clone(),
                arriving_for: Some(record.clone()),
                row: None,
                removing: false,
                exclusive: None,
                send: None,
                start_failure: None,
                forking: false,
                run: Run::Stopped,
            };
            state.sessions.insert(session.clone(), entry);
            Outcome::Admitted(Operation::CreateSession(session.clone()))
        }
        Command::Move { session, from, to } => move_refusal(state, session, from, to)
            .unwrap_or_else(|| {
                if let Some(entry) = state.sessions.get_mut(session) {
                    entry.exclusive = Some(Exclusive::Move { to: to.clone() });
                }
                Outcome::Admitted(Operation::Move(session.clone()))
            }),
        Command::DeleteSession { session } => {
            let Some(entry) = state.sessions.get(session) else {
                return Outcome::Refused(Refusal::NoSession);
            };
            // A move under way changes the record the delete deletes: the
            // delete waits for it (FLOW-RESUME-SESSION-R42).
            if matches!(entry.exclusive, Some(Exclusive::Move { .. })) {
                return Outcome::Held;
            }
            let workspace = entry.workspace.clone();
            if state.workspace_held(&workspace) {
                return Outcome::Refused(Refusal::WorkspaceHeld);
            }
            // Whether there is a session to delete is not known until its
            // removal reports; nor what the delete would count, until every
            // session admitted into the workspace is stored.
            if entry.removing || state.has_arriving_session(&workspace) {
                return Outcome::Held;
            }
            // The fork's backend has yet to read the record a delete would
            // take. Said last, with nothing held for it.
            if entry.forking {
                return Outcome::Refused(Refusal::BeingForked);
            }
            if let Some(entry) = state.workspaces.get_mut(&workspace) {
                entry.deleting = Some(session.clone());
            }
            Outcome::Admitted(Operation::DeleteSession(session.clone()))
        }
        Command::RemoveSession { session } => {
            let Some(entry) = state.sessions.get(session) else {
                return Outcome::Refused(Refusal::NoSession);
            };
            if state.workspace_held(&entry.workspace) {
                return Outcome::Refused(Refusal::WorkspaceHeld);
            }
            // Its row is still being stored, or another removal of it is
            // under way: whether there is a session to remove is known once
            // that reports.
            if !entry.stored() || entry.removing {
                return Outcome::Held;
            }
            if let Some(entry) = state.sessions.get_mut(session) {
                entry.removing = true;
            }
            Outcome::Admitted(Operation::RemoveSession(session.clone()))
        }
        Command::BeginExclusive { session } => {
            let Some(entry) = state.sessions.get_mut(session) else {
                return Outcome::Refused(Refusal::NoSession);
            };
            // One at a time: the next waits for the one under way to end.
            // So does one asked of a session whose row is being stored.
            if !entry.stored() || entry.exclusive.is_some() {
                return Outcome::Held;
            }
            entry.exclusive = Some(Exclusive::Other);
            Outcome::Admitted(Operation::Exclusive(session.clone()))
        }
        Command::Archive { session } => {
            let Some(entry) = state.sessions.get_mut(session) else {
                return Outcome::Refused(Refusal::NoSession);
            };
            // Its turn, as any exclusive operation's. A second archive
            // waits for the first, and then finds the session archived.
            if !entry.stored() || entry.exclusive.is_some() {
                return Outcome::Held;
            }
            entry.exclusive = Some(Exclusive::Archive);
            Outcome::Admitted(Operation::Archive(session.clone()))
        }
        Command::Arrange { session, section } => {
            let target = section.as_ref().map(|id| state.sections.get(id).copied());
            let Some(entry) = state.sessions.get_mut(session) else {
                return Outcome::Refused(Refusal::NoSession);
            };
            if !entry.stored() || entry.exclusive.is_some() {
                return Outcome::Held;
            }
            match target {
                // The section's removal lands first: this then finds none.
                Some(Some(SectionPhase::Removing)) => return Outcome::Held,
                Some(None) => return Outcome::Refused(Refusal::NoSection),
                Some(Some(SectionPhase::Present)) | None => {}
            }
            let into = section.clone();
            entry.exclusive = Some(Exclusive::Arrange { into });
            Outcome::Admitted(Operation::Arrange(session.clone()))
        }
        Command::RemoveSection { section } => {
            match state.sections.get(section) {
                None => return Outcome::Refused(Refusal::NoSection),
                // Another removal of it: this one then finds none.
                Some(SectionPhase::Removing) => return Outcome::Held,
                Some(SectionPhase::Present) => {}
            }
            // An arrangement into it lands first: this then takes the
            // session out of the section with the rest.
            if state.arranging_into(section) {
                return Outcome::Held;
            }
            state
                .sections
                .insert(section.clone(), SectionPhase::Removing);
            Outcome::Admitted(Operation::RemoveSection(section.clone()))
        }
        Command::Send { session, resumes } => {
            let being_archived = state.being_archived(session);
            let Some(entry) = state.sessions.get(session) else {
                return Outcome::Refused(Refusal::NoSession);
            };
            let Some(row) = &entry.row else {
                return Outcome::Refused(Refusal::NoSession);
            };
            let deleting = state
                .workspaces
                .get(&entry.workspace)
                .and_then(|workspace| workspace.deleting.as_ref());
            // Each refusal in the order a sender has always been told them.
            let refusal = if deleting == Some(session) {
                // Its own delete has its workspace.
                Some(Refusal::WorkspaceHeld)
            } else if row.deleting.is_some() {
                Some(Refusal::SessionDeleting)
            } else if being_archived {
                Some(Refusal::BeingArchived)
            } else if row.archived {
                Some(Refusal::Archived)
            } else {
                match (entry.run, *resumes) {
                    (Run::Stopped, false) => Some(Refusal::NotRunning),
                    // One that is ending is started again by the send,
                    // which waits for the run's end, or is refused then.
                    (Run::Stopped, true) | (Run::Running | Run::Ending, _) => None,
                }
            };
            if let Some(refusal) = refusal {
                return Outcome::Refused(refusal);
            }
            // A turn begun before the fork's backend has read the record
            // would be copied part way.
            if entry.forking {
                return Outcome::Refused(Refusal::BeingForked);
            }
            if entry.send.is_some() {
                return Outcome::Refused(Refusal::SendInProgress);
            }
            let sending = Sending {
                stage: SendStage::Checking,
                canceled: false,
            };
            if let Some(entry) = state.sessions.get_mut(session) {
                entry.send = Some(sending);
            }
            Outcome::Admitted(Operation::Send(session.clone()))
        }
        Command::Fork { session } => {
            let Some(entry) = state.sessions.get(session) else {
                return Outcome::Refused(Refusal::NoSession);
            };
            let Some(row) = &entry.row else {
                return Outcome::Refused(Refusal::NoSession);
            };
            // A move under way changes the record the fork copies: the fork
            // waits for it (FLOW-RESUME-SESSION-R42).
            if matches!(entry.exclusive, Some(Exclusive::Move { .. })) {
                return Outcome::Held;
            }
            // In the order a fork has always been told them: its own
            // delete has its workspace, it is marked deleting, something
            // else holds its workspace.
            let workspace = state.workspaces.get(&entry.workspace);
            let own_delete = workspace.and_then(|workspace| workspace.deleting.as_ref());
            if own_delete == Some(session) {
                return Outcome::Refused(Refusal::WorkspaceHeld);
            }
            if row.deleting.is_some() {
                return Outcome::Refused(Refusal::SessionDeleting);
            }
            if state.workspace_held(&entry.workspace) {
                return Outcome::Refused(Refusal::WorkspaceHeld);
            }
            // A message on its way starts a turn the fork would copy part
            // of.
            if entry.send.is_some() {
                return Outcome::Refused(Refusal::SendInProgress);
            }
            if entry.forking {
                return Outcome::Refused(Refusal::Forking);
            }
            if let Some(entry) = state.sessions.get_mut(session) {
                entry.forking = true;
            }
            Outcome::Admitted(Operation::Fork(session.clone()))
        }
        Command::AwaitSend { session, until } => {
            let Some(entry) = state.sessions.get(session) else {
                return Outcome::Refused(Refusal::NoSession);
            };
            match (until, entry.send) {
                (SendIs::Taken, Some(_)) | (SendIs::Free, None) => Outcome::Done,
                (SendIs::Taken, None) | (SendIs::Free, Some(_)) => Outcome::Held,
                (SendIs::Cancelled, Some(sending)) if sending.canceled => Outcome::Done,
                (SendIs::Cancelled, Some(_)) => Outcome::Held,
                // The send ended without being cancelled.
                (SendIs::Cancelled, None) => Outcome::Refused(Refusal::NoSendToCancel),
            }
        }
        Command::Interrupt { session } => {
            let Some(entry) = state.sessions.get_mut(session) else {
                return Outcome::Refused(Refusal::NoSession);
            };
            match &mut entry.send {
                Some(sending) => match sending.stage {
                    SendStage::Checking | SendStage::Starting => {
                        sending.canceled = true;
                        Outcome::Done
                    }
                    SendStage::HandingOver => Outcome::Refused(Refusal::NoSendToCancel),
                },
                None => Outcome::Refused(Refusal::NoSendToCancel),
            }
        }
        Command::BeginStart { session } => begin_after_run(state, session, true),
        Command::BeginRemoval { session } => begin_after_run(state, session, false),
        Command::AwaitRunEnd { session } => {
            match state.sessions.get(session).map(|entry| entry.run) {
                None => Outcome::Refused(Refusal::NoSession),
                Some(Run::Ending) => Outcome::Held,
                Some(Run::Running) => Outcome::Refused(Refusal::Running),
                Some(Run::Stopped) => Outcome::Done,
            }
        }
        // Not refused while Core is closing: it is a step of an operation
        // admitted before, which is let finish. Nor does the project's phase
        // matter: what can be under way while it is added or removed makes
        // no worktree.
        Command::Worktrees { project } => match state.projects.get_mut(project) {
            None => Outcome::Refused(Refusal::NoProject),
            Some(entry) if entry.worktrees => Outcome::Held,
            Some(entry) => {
                entry.worktrees = true;
                Outcome::Admitted(Operation::Worktrees(project.clone()))
            }
        },
        Command::Follow { workspace } => {
            if state.following.contains(workspace) {
                Outcome::Held
            } else {
                state.following.insert(workspace.clone());
                Outcome::Admitted(Operation::Follow(workspace.clone()))
            }
        }
        Command::SignIn(of) => {
            if state.closing {
                Outcome::Refused(Refusal::Closing)
            } else if let Some(phase) = state.sign_ins.get(of) {
                match phase {
                    SignInPhase::Starting | SignInPhase::Started => {
                        Outcome::Refused(Refusal::SigningIn)
                    }
                    SignInPhase::Ending => Outcome::Held,
                }
            } else {
                state.sign_ins.insert(of.clone(), SignInPhase::Starting);
                Outcome::Admitted(Operation::SignIn(of.clone()))
            }
        }
        // Not refused while Core is closing: shutdown stops it anyway.
        Command::CancelSignIn(of) => match state.sign_ins.get_mut(of) {
            None => Outcome::Refused(Refusal::NoSignIn),
            // However far it got, it stops, and a start that answers later
            // no longer counts.
            Some(phase) => {
                *phase = SignInPhase::Ending;
                Outcome::Done
            }
        },
        Command::Launch { session } => {
            let closing = state.closing;
            let going = state
                .sessions
                .get(session)
                .is_some_and(|entry| state.held_for_removal(&entry.workspace));
            // A put-away workspace has no folder until it is put back.
            let put_away = state
                .sessions
                .get(session)
                .and_then(|entry| state.workspaces.get(&entry.workspace))
                .is_some_and(|workspace| workspace.phase == WorkspacePhase::PutAway);
            let Some(entry) = state.sessions.get_mut(session) else {
                return Outcome::Refused(Refusal::NoSession);
            };
            if closing {
                return Outcome::Refused(Refusal::Closing);
            }
            // No backend starts in a folder on its way out. (A delete's
            // hold does not stop one: the delete counted the session.)
            if going {
                return Outcome::Refused(Refusal::WorkspaceHeld);
            }
            if put_away {
                return Outcome::Refused(Refusal::WorkspaceNotReady);
            }
            match entry.run {
                Run::Running | Run::Ending => return Outcome::Refused(Refusal::Running),
                Run::Stopped => {}
            }
            entry.run = Run::Running;
            Outcome::Admitted(Operation::Run(session.clone()))
        }
    }
}

/// The exclusive operation of a start (`starts`) or of a removal under way.
/// First its turn: what the operation under way leaves is what it is
/// decided against, so a stop under way on a running session leaves it
/// stopped, and the start then starts it, the removal removes it. Then the
/// run: held while it is ending (a client may have seen the session end
/// before Core has let go of the run), refused while it runs. A start is
/// refused once Core is closing.
fn begin_after_run(state: &mut State, session: &Id, starts: bool) -> Outcome {
    let closing = state.closing;
    let Some(entry) = state.sessions.get_mut(session) else {
        return Outcome::Refused(Refusal::NoSession);
    };
    if !entry.stored() || entry.exclusive.is_some() {
        return Outcome::Held;
    }
    match entry.run {
        Run::Ending => return Outcome::Held,
        Run::Running => return Outcome::Refused(Refusal::Running),
        Run::Stopped => {}
    }
    if starts && closing {
        return Outcome::Refused(Refusal::Closing);
    }
    // A start is told apart from a removal, so the session's view is kept
    // while it is under way (PROTO-AGENT-EVENTS-R27).
    entry.exclusive = Some(if starts {
        Exclusive::Start
    } else {
        Exclusive::Other
    });
    Outcome::Admitted(Operation::Exclusive(session.clone()))
}

/// The table for reports: `Noted` when the report changed `state`, `Stale`
/// when it does not fit it.
fn note(state: &mut State, report: Report) -> Outcome {
    match report {
        Report::ProjectStored { project } => {
            match state
                .projects
                .get_mut(&project)
                .map(|entry| &mut entry.phase)
            {
                Some(phase @ ProjectPhase::Adding) => *phase = ProjectPhase::Present,
                None | Some(ProjectPhase::Present | ProjectPhase::Removing) => {
                    return Outcome::Stale;
                }
            }
            Outcome::Noted
        }
        Report::ProjectRemoved { project } => {
            match state.projects.get(&project).map(|entry| entry.phase) {
                Some(ProjectPhase::Removing) => {}
                None | Some(ProjectPhase::Adding | ProjectPhase::Present) => {
                    return Outcome::Stale;
                }
            }
            state.drop_project(&project);
            Outcome::Noted
        }
        Report::ProjectRemovalRefused { project } => put_project_back(state, &project),
        Report::WorkspaceReady { workspace } => {
            set_workspace(state, &workspace, |phase| match phase {
                WorkspacePhase::Creating => Some(WorkspacePhase::Ready),
                WorkspacePhase::Ready
                | WorkspacePhase::Error
                | WorkspacePhase::Removing { .. }
                | WorkspacePhase::PutAway
                | WorkspacePhase::PuttingAway
                | WorkspacePhase::PuttingBack => None,
            })
        }
        Report::WorkspaceCreateFailed { workspace, kept } => {
            match state.workspaces.get(&workspace).map(|entry| entry.phase) {
                Some(WorkspacePhase::Creating) => {}
                None
                | Some(
                    WorkspacePhase::Ready
                    | WorkspacePhase::Error
                    | WorkspacePhase::Removing { .. }
                    | WorkspacePhase::PutAway
                    | WorkspacePhase::PuttingAway
                    | WorkspacePhase::PuttingBack,
                ) => return Outcome::Stale,
            }
            if kept {
                set_workspace(state, &workspace, |_| Some(WorkspacePhase::Error))
            } else {
                state.drop_workspace(&workspace);
                Outcome::Noted
            }
        }
        Report::WorkspaceRemoved { workspace } => {
            match state.workspaces.get(&workspace).map(|entry| entry.phase) {
                Some(WorkspacePhase::Removing { .. }) => {}
                None
                | Some(
                    WorkspacePhase::Creating
                    | WorkspacePhase::Ready
                    | WorkspacePhase::Error
                    | WorkspacePhase::PutAway
                    | WorkspacePhase::PuttingAway
                    | WorkspacePhase::PuttingBack,
                ) => {
                    return Outcome::Stale;
                }
            }
            state.drop_workspace(&workspace);
            Outcome::Noted
        }
        Report::WorkspaceRemovalRefused { workspace } => {
            set_workspace(state, &workspace, |phase| match phase {
                WorkspacePhase::Removing {
                    replaced: Replaced::Ready,
                } => Some(WorkspacePhase::Ready),
                WorkspacePhase::Removing {
                    replaced: Replaced::Error,
                } => Some(WorkspacePhase::Error),
                WorkspacePhase::Removing {
                    replaced: Replaced::PutAway,
                } => Some(WorkspacePhase::PutAway),
                WorkspacePhase::Creating
                | WorkspacePhase::Ready
                | WorkspacePhase::Error
                | WorkspacePhase::PutAway
                | WorkspacePhase::PuttingAway
                | WorkspacePhase::PuttingBack => None,
            })
        }
        Report::WorkspaceRemovalFailed { workspace } => fail_removal(state, &workspace),
        Report::WorkspacePutAway { workspace } => put_away_ended(state, &workspace),
        Report::WorkspacePutBack { workspace } => {
            set_workspace(state, &workspace, |phase| match phase {
                WorkspacePhase::PuttingBack => Some(WorkspacePhase::Ready),
                WorkspacePhase::Creating
                | WorkspacePhase::Ready
                | WorkspacePhase::Error
                | WorkspacePhase::Removing { .. }
                | WorkspacePhase::PutAway
                | WorkspacePhase::PuttingAway => None,
            })
        }
        Report::PutBackRefused { workspace } => put_back_ended(state, &workspace),
        Report::PutAwayRefused { workspace } => {
            set_workspace(state, &workspace, |phase| match phase {
                WorkspacePhase::PuttingAway => Some(WorkspacePhase::Ready),
                WorkspacePhase::Creating
                | WorkspacePhase::Ready
                | WorkspacePhase::Error
                | WorkspacePhase::Removing { .. }
                | WorkspacePhase::PutAway
                | WorkspacePhase::PuttingBack => None,
            })
        }
        Report::WorkspaceErrored { workspace } => {
            set_workspace(state, &workspace, |phase| match phase {
                WorkspacePhase::Creating | WorkspacePhase::Ready | WorkspacePhase::PutAway => {
                    Some(WorkspacePhase::Error)
                }
                // The removal keeps its hold; what it puts back when
                // refused is now `error` (PROTO-CORE-API-R94).
                WorkspacePhase::Removing {
                    replaced: Replaced::Ready | Replaced::PutAway,
                } => Some(WorkspacePhase::Removing {
                    replaced: Replaced::Error,
                }),
                // A delete is not admitted while a put-away holds it.
                WorkspacePhase::Error
                | WorkspacePhase::PuttingAway
                | WorkspacePhase::PuttingBack
                | WorkspacePhase::Removing {
                    replaced: Replaced::Error,
                } => None,
            })
        }
        Report::WorkspaceDeleted { workspace } => {
            let Some(entry) = state.workspaces.get(&workspace) else {
                return Outcome::Stale;
            };
            // The store removes the row only when no session refers to it,
            // and never a project's own folder's.
            if entry.root || state.has_session(&workspace) {
                return Outcome::Stale;
            }
            match entry.phase {
                // A workspace still being made has had no session to delete,
                // and a delete is not admitted while a put-away holds one.
                WorkspacePhase::Creating
                | WorkspacePhase::PuttingAway
                | WorkspacePhase::PuttingBack => return Outcome::Stale,
                WorkspacePhase::Ready
                | WorkspacePhase::Error
                | WorkspacePhase::Removing { .. }
                | WorkspacePhase::PutAway => {}
            }
            state.drop_workspace(&workspace);
            Outcome::Noted
        }
        // The row enters the state in the step that says it is stored: the
        // row of the session that was admitted, in its workspace. A second
        // report for one session never replaces its row.
        Report::SessionStored { mut row } => {
            // A starting session that went while the row was being stored
            // cleared it in the store: a started session never names a
            // session Core no longer holds (PROTO-CORE-API-R190).
            if let Some(starter) = &row.started_by
                && !state.sessions.contains_key(starter)
            {
                row.started_by = None;
            }
            match state.sessions.get_mut(&row.id) {
                Some(entry) if !entry.stored() && entry.workspace == row.workspace_id => {
                    let mut row = *row;
                    // Stored, it holds its record by its row from now on.
                    entry.arriving_for = None;
                    // A section removed while the row was being stored took the
                    // row out of it in the store: a fork is stored in its
                    // original's section.
                    if let Some(section) = &row.section_id
                        && !state.sections.contains_key(section)
                    {
                        row.section_id = None;
                    }
                    entry.row = Some(row);
                    Outcome::Noted
                }
                Some(_) | None => Outcome::Stale,
            }
        }
        // A write for a session that is gone keeps nothing.
        Report::RowWritten { session, change } => {
            match state
                .sessions
                .get_mut(&session)
                .and_then(|entry| entry.row.as_mut())
            {
                Some(row) => {
                    write(row, change);
                    Outcome::Noted
                }
                None => Outcome::Stale,
            }
        }
        Report::SendStage { session, stage } => {
            let sending = state
                .sessions
                .get_mut(&session)
                .and_then(|entry| entry.send.as_mut());
            match (sending, stage) {
                (Some(sending), SendStage::Starting) => match sending.stage {
                    SendStage::Checking => {
                        sending.stage = SendStage::Starting;
                        Outcome::Noted
                    }
                    SendStage::Starting | SendStage::HandingOver => Outcome::Stale,
                },
                // The one step that decides a send against an interrupt:
                // cancelled before it, the send is not handed over.
                (Some(sending), SendStage::HandingOver) => {
                    match (sending.stage, sending.canceled) {
                        (SendStage::Checking | SendStage::Starting, false) => {
                            sending.stage = SendStage::HandingOver;
                            Outcome::Noted
                        }
                        (SendStage::Checking | SendStage::Starting, true)
                        | (SendStage::HandingOver, _) => Outcome::Stale,
                    }
                }
                // A send begins there, and never goes back to it.
                (Some(_), SendStage::Checking) | (None, _) => Outcome::Stale,
            }
        }
        Report::SectionStored { section } => match state.sections.entry(section) {
            std::collections::btree_map::Entry::Vacant(vacant) => {
                vacant.insert(SectionPhase::Present);
                Outcome::Noted
            }
            std::collections::btree_map::Entry::Occupied(_) => Outcome::Stale,
        },
        // Said by the section's removal, and by nothing else. One step, so
        // no row is left naming a section that is gone.
        Report::SectionRemoved { section } => {
            match state.sections.get(&section) {
                Some(SectionPhase::Removing) => {}
                Some(SectionPhase::Present) | None => return Outcome::Stale,
            }
            state.sections.remove(&section);
            for row in state
                .sessions
                .values_mut()
                .filter_map(|entry| entry.row.as_mut())
            {
                if row.section_id.as_deref() == Some(section.as_str()) {
                    row.section_id = None;
                }
            }
            Outcome::Noted
        }
        // One step, as the store's delete is one statement: the sessions the
        // gone one started have no starting session from now on, so none
        // names a session Core no longer holds (PROTO-CORE-API-R190).
        Report::SessionGone { session } => match state.sessions.remove(&session) {
            Some(_) => {
                for row in state
                    .sessions
                    .values_mut()
                    .filter_map(|entry| entry.row.as_mut())
                {
                    if row.started_by.as_deref() == Some(session.as_str()) {
                        row.started_by = None;
                    }
                }
                Outcome::Noted
            }
            None => Outcome::Stale,
        },
        // How the operation ended is unknown, so what it was on goes to the
        // state that claims nothing: a reservation is dropped, a workspace
        // is in `error`, a project is still there.
        Report::Ended(operation) => match operation {
            Operation::AddProject(project) => {
                match state.projects.get(&project).map(|entry| entry.phase) {
                    Some(ProjectPhase::Adding) => {
                        state.drop_project(&project);
                        Outcome::Noted
                    }
                    None | Some(ProjectPhase::Present | ProjectPhase::Removing) => Outcome::Stale,
                }
            }
            Operation::RemoveProject(project) => put_project_back(state, &project),
            Operation::CreateWorkspace(workspace) => {
                set_workspace(state, &workspace, |phase| match phase {
                    WorkspacePhase::Creating => Some(WorkspacePhase::Error),
                    WorkspacePhase::Ready
                    | WorkspacePhase::Error
                    | WorkspacePhase::Removing { .. }
                    | WorkspacePhase::PutAway
                    | WorkspacePhase::PuttingAway
                    | WorkspacePhase::PuttingBack => None,
                })
            }
            Operation::RemoveWorkspace(workspace) => fail_removal(state, &workspace),
            // The store says `put_away` from before anything was removed, so
            // however the put-away ended, put away is what it is.
            Operation::PutAway(workspace) => put_away_ended(state, &workspace),
            // The store says `put_away` until the folder is made and `ready`
            // is stored, which the put-back then reports.
            Operation::PutBack(workspace) => put_back_ended(state, &workspace),
            Operation::CreateSession(session) => {
                match state.sessions.get(&session).map(SessionEntry::stored) {
                    Some(false) => {
                        state.sessions.remove(&session);
                        Outcome::Noted
                    }
                    Some(true) | None => Outcome::Stale,
                }
            }
            // A delete ends by letting go: what it did, it reported.
            Operation::DeleteSession(session) => {
                let held = state
                    .workspaces
                    .values_mut()
                    .find(|workspace| workspace.deleting.as_ref() == Some(&session));
                match held {
                    Some(workspace) => {
                        workspace.deleting = None;
                        Outcome::Noted
                    }
                    None => Outcome::Stale,
                }
            }
            Operation::RemoveSession(session) => match state.sessions.get_mut(&session) {
                Some(entry) if entry.removing => {
                    entry.removing = false;
                    Outcome::Noted
                }
                Some(_) | None => Outcome::Stale,
            },
            // A start's exclusive operation is admitted as any other's, so it
            // ends the same way.
            Operation::Exclusive(session) => end_exclusive(state, &session, |exclusive| {
                matches!(exclusive, Exclusive::Other | Exclusive::Start)
            }),
            Operation::Archive(session) => end_exclusive(state, &session, |exclusive| {
                matches!(exclusive, Exclusive::Archive)
            }),
            Operation::Arrange(session) => end_exclusive(state, &session, |exclusive| {
                matches!(exclusive, Exclusive::Arrange { .. })
            }),
            Operation::Move(session) => end_exclusive(state, &session, |exclusive| {
                matches!(exclusive, Exclusive::Move { .. })
            }),
            // Its last holder let go: the fork has started, or never will.
            Operation::Fork(session) => match state.sessions.get_mut(&session) {
                Some(entry) if entry.forking => {
                    entry.forking = false;
                    Outcome::Noted
                }
                Some(_) | None => Outcome::Stale,
            },
            // However the send ended, the slot is free.
            Operation::Send(session) => {
                match state
                    .sessions
                    .get_mut(&session)
                    .map(|entry| entry.send.take())
                {
                    Some(Some(_)) => Outcome::Noted,
                    Some(None) | None => Outcome::Stale,
                }
            }
            // Not removed, as far as anyone said: the section is still
            // there.
            Operation::RemoveSection(section) => match state.sections.get_mut(&section) {
                Some(phase @ SectionPhase::Removing) => {
                    *phase = SectionPhase::Present;
                    Outcome::Noted
                }
                Some(SectionPhase::Present) | None => Outcome::Stale,
            },
            // Core has let go of the run, however its task ended.
            Operation::Run(session) => match state.sessions.get_mut(&session) {
                Some(entry) => match entry.run {
                    Run::Running | Run::Ending => {
                        entry.run = Run::Stopped;
                        Outcome::Noted
                    }
                    Run::Stopped => Outcome::Stale,
                },
                None => Outcome::Stale,
            },
            // The bring-in is over: its session is stored, or it never
            // will be, and a bring-in of the record waiting may go on.
            Operation::BringIn(record) => match state.bringing_in.remove(&record) {
                Some(_) => Outcome::Noted,
                None => Outcome::Stale,
            },
            // Core has let go of everything the sign-in started.
            Operation::SignIn(of) => match state.sign_ins.remove(&of) {
                Some(_) => Outcome::Noted,
                None => Outcome::Stale,
            },
            // git is done with the repository's worktrees: the next change
            // waiting for them may begin.
            Operation::Worktrees(project) => match state.projects.get_mut(&project) {
                Some(entry) if entry.worktrees => {
                    entry.worktrees = false;
                    Outcome::Noted
                }
                Some(_) | None => Outcome::Stale,
            },
            Operation::Follow(workspace) => {
                if state.following.remove(&workspace) {
                    Outcome::Noted
                } else {
                    Outcome::Stale
                }
            }
        },
        // A start that succeeds forgets why an earlier one failed; one that
        // was stopped reports nothing, and the reason stays.
        Report::StartEnded { session, failure } => match state.sessions.get_mut(&session) {
            Some(entry) => {
                entry.start_failure = failure;
                Outcome::Noted
            }
            None => Outcome::Stale,
        },
        Report::RunEnding { session } => match state.sessions.get_mut(&session) {
            Some(entry) => match entry.run {
                Run::Running => {
                    entry.run = Run::Ending;
                    Outcome::Noted
                }
                Run::Stopped | Run::Ending => Outcome::Stale,
            },
            None => Outcome::Stale,
        },
        // A start that a cancel overtook does not count: the sign-in is
        // stopping, and never started for anyone.
        Report::SignInStarted(of) => match state.sign_ins.get_mut(&of) {
            Some(phase @ SignInPhase::Starting) => {
                *phase = SignInPhase::Started;
                Outcome::Noted
            }
            Some(SignInPhase::Started | SignInPhase::Ending) | None => Outcome::Stale,
        },
        Report::SignInEnding(of) => match state.sign_ins.get_mut(&of) {
            Some(phase @ SignInPhase::Started) => {
                *phase = SignInPhase::Ending;
                Outcome::Noted
            }
            Some(SignInPhase::Starting | SignInPhase::Ending) | None => Outcome::Stale,
        },
        Report::Closing => {
            if state.closing {
                Outcome::Stale
            } else {
                state.closing = true;
                Outcome::Noted
            }
        }
        // Answered in `step`, which has the queue.
        Report::GaveUp { .. } => Outcome::Stale,
    }
}

/// Ends `session`'s exclusive operation, when the one under way is `ours`.
fn end_exclusive(state: &mut State, session: &str, ours: impl Fn(&Exclusive) -> bool) -> Outcome {
    match state.sessions.get_mut(session) {
        Some(entry) if entry.exclusive.as_ref().is_some_and(ours) => {
            entry.exclusive = None;
            Outcome::Noted
        }
        Some(_) | None => Outcome::Stale,
    }
}

/// Applies one stored change to `row`.
fn write(row: &mut SessionRow, change: RowChange) {
    match change {
        RowChange::Archived(archived) => row.archived = archived,
        RowChange::Arranged {
            pinned,
            section,
            unseen,
            detach,
        } => {
            if detach {
                row.started_by = None;
            }
            if let Some(pinned) = pinned {
                row.pinned = pinned;
            }
            if let Some(section) = section {
                row.section_id = section;
            }
            if let Some(unseen) = unseen {
                row.unseen = unseen;
            }
        }
        RowChange::Deleting(deleting) => row.deleting = Some(deleting),
        RowChange::Mode(mode) => row.mode = Some(mode),
        RowChange::BackendId(id) => row.backend_session_id = Some(id),
        RowChange::Requested { setting, value, at } => {
            let (stored, stored_at) = match setting {
                Setting::Model => (&mut row.model, &mut row.model_at),
                Setting::Effort => (&mut row.effort, &mut row.effort_at),
                Setting::PermissionMode => (&mut row.permission_mode, &mut row.permission_mode_at),
            };
            *stored = Some(value);
            *stored_at = Some(at);
        }
        RowChange::ForkLinkCleared => {
            row.forked_from = None;
            row.forked_through = None;
        }
    }
}

/// Why a move of `session` from record `from` to record `to` may not begin
/// (FLOW-RESUME-SESSION-R41, R42), the first that applies: Core closing; no
/// such session, or one whose row is not stored yet; a session no longer on
/// `from`, as when an earlier move took it on or its backend renamed it; a
/// run under way or winding down; any other operation under way on it (an
/// exclusive one, a start included, a message, a fork, a removal, a delete
/// marked in its row or holding its workspace); and `to` being another
/// session's, stored, arriving, or being brought in. `None` when none does.
/// Nothing here is held: the listing the move was read from may be stale by
/// then, and the next listing reads afresh.
fn move_refusal(state: &State, session: &str, from: &str, to: &RecordOf) -> Option<Outcome> {
    if state.closing {
        return Some(Outcome::Refused(Refusal::Closing));
    }
    let Some(entry) = state.sessions.get(session) else {
        return Some(Outcome::Refused(Refusal::NoSession));
    };
    let Some(row) = &entry.row else {
        return Some(Outcome::Refused(Refusal::NoSession));
    };
    if row.backend != to.backend || row.backend_session_id.as_deref() != Some(from) {
        return Some(Outcome::Refused(Refusal::RecordChanged));
    }
    match entry.run {
        Run::Running | Run::Ending => return Some(Outcome::Refused(Refusal::Running)),
        Run::Stopped => {}
    }
    let own_delete = state
        .workspaces
        .get(&entry.workspace)
        .and_then(|workspace| workspace.deleting.as_deref());
    if entry.exclusive.is_some()
        || entry.send.is_some()
        || entry.forking
        || entry.removing
        || row.deleting.is_some()
        || own_delete == Some(session)
    {
        return Some(Outcome::Refused(Refusal::SessionInUse));
    }
    if let Some(holder) = state.holder_of(to).or_else(|| state.arriving_for(to)) {
        let session = holder.clone();
        return Some(Outcome::Refused(Refusal::RecordHeld { session }));
    }
    // A bring-in of `to` that has no session yet may make it one.
    if state.bringing_in.contains_key(to) {
        return Some(Outcome::Refused(Refusal::SessionInUse));
    }
    None
}

/// The first of R171's refusals that admission decides which applies to a
/// bring-in of `record` into `workspace` (PROTO-CORE-API-R171): Core
/// closing, no such workspace, a session's row holding the record (a
/// dormant one and one marked deleting included), a delete, a removal or a
/// put-away holding the workspace, and a workspace that is not `ready`,
/// one being put back included. `None` when none does.
fn bring_in_refusal(state: &State, workspace: &str, record: &RecordOf) -> Option<Outcome> {
    let refused = |refusal| Some(Outcome::Refused(refusal));
    if state.closing {
        return refused(Refusal::Closing);
    }
    let Some(entry) = state.workspaces.get(workspace) else {
        return refused(Refusal::NoWorkspace);
    };
    if let Some(session) = state.holder_of(record) {
        return refused(Refusal::RecordHeld {
            session: session.clone(),
        });
    }
    let project_going = matches!(
        state.projects.get(&entry.project).map(|p| p.phase),
        Some(ProjectPhase::Removing)
    );
    let (held, ready) = match entry.phase {
        WorkspacePhase::Removing { .. } | WorkspacePhase::PuttingAway => (true, false),
        WorkspacePhase::Ready => (false, true),
        WorkspacePhase::Creating
        | WorkspacePhase::Error
        | WorkspacePhase::PutAway
        | WorkspacePhase::PuttingBack => (false, false),
    };
    if held || project_going || entry.deleting.is_some() {
        return refused(Refusal::WorkspaceHeld);
    }
    if !ready {
        return refused(Refusal::WorkspaceNotReady);
    }
    None
}

/// `Held` while the project of `workspace` is still being added, as a new
/// session waits for it; `None` once it is there.
fn held_for_its_project(state: &State, workspace: &str) -> Option<Outcome> {
    let project = state
        .workspaces
        .get(workspace)
        .and_then(|entry| state.projects.get(&entry.project))
        .map(|entry| entry.phase);
    match project {
        Some(ProjectPhase::Adding) => Some(Outcome::Held),
        // A removal was refused above; a workspace always has a project.
        Some(ProjectPhase::Present | ProjectPhase::Removing) | None => None,
    }
}

/// Moves `workspace` to the phase `next` gives for the one it is in;
/// `Stale` when there is no such workspace or `next` gives none.
fn set_workspace(
    state: &mut State,
    workspace: &str,
    next: impl FnOnce(WorkspacePhase) -> Option<WorkspacePhase>,
) -> Outcome {
    let Some(entry) = state.workspaces.get_mut(workspace) else {
        return Outcome::Stale;
    };
    match next(entry.phase) {
        Some(phase) => {
            entry.phase = phase;
            Outcome::Noted
        }
        None => Outcome::Stale,
    }
}

/// A removal that did not end in a refusal leaves its workspace in `error`,
/// except a put-away one, which had no folder to lose and stays put away
/// (PROTO-CORE-API-R133).
fn fail_removal(state: &mut State, workspace: &str) -> Outcome {
    set_workspace(state, workspace, |phase| match phase {
        WorkspacePhase::Removing {
            replaced: Replaced::PutAway,
        } => Some(WorkspacePhase::PutAway),
        WorkspacePhase::Removing {
            replaced: Replaced::Ready | Replaced::Error,
        } => Some(WorkspacePhase::Error),
        WorkspacePhase::Creating
        | WorkspacePhase::Ready
        | WorkspacePhase::Error
        | WorkspacePhase::PutAway
        | WorkspacePhase::PuttingAway
        | WorkspacePhase::PuttingBack => None,
    })
}

/// A put-away that did not end in a refusal leaves its workspace put away,
/// as the store has had it since before anything was removed: its folder
/// gone, or what is left of it, which goes when the workspace is put back
/// (PROTO-CORE-API-R141).
fn put_away_ended(state: &mut State, workspace: &str) -> Outcome {
    set_workspace(state, workspace, |phase| match phase {
        WorkspacePhase::PuttingAway => Some(WorkspacePhase::PutAway),
        WorkspacePhase::Creating
        | WorkspacePhase::Ready
        | WorkspacePhase::Error
        | WorkspacePhase::Removing { .. }
        | WorkspacePhase::PutAway
        | WorkspacePhase::PuttingBack => None,
    })
}

/// A put-back that did not make the folder leaves its workspace put away,
/// as the store still has it (FLOW-CLEAN-UP-R04).
fn put_back_ended(state: &mut State, workspace: &str) -> Outcome {
    set_workspace(state, workspace, |phase| match phase {
        WorkspacePhase::PuttingBack => Some(WorkspacePhase::PutAway),
        WorkspacePhase::Creating
        | WorkspacePhase::Ready
        | WorkspacePhase::Error
        | WorkspacePhase::Removing { .. }
        | WorkspacePhase::PutAway
        | WorkspacePhase::PuttingAway => None,
    })
}

/// A project whose removal did not happen is there as before.
fn put_project_back(state: &mut State, project: &str) -> Outcome {
    match state
        .projects
        .get_mut(project)
        .map(|entry| &mut entry.phase)
    {
        Some(phase @ ProjectPhase::Removing) => {
            *phase = ProjectPhase::Present;
            Outcome::Noted
        }
        None | Some(ProjectPhase::Adding | ProjectPhase::Present) => Outcome::Stale,
    }
}

// -- The lock around the function, and operations under way ----------------

/// Admission for a running Core: [`step`] behind one lock. The lock is a
/// leaf: it is held only for one step, never across an await and never
/// while taking another lock.
#[derive(Default)]
pub struct Admission {
    inner: Mutex<Inner>,
}

/// Something Core keeps for a session or for a run, attached to it in
/// admission so that admission is the one index of sessions: it is found
/// through admission, and goes in the step in which its session, or its run,
/// does. Admission never looks inside.
pub type Attached = Arc<dyn Any + Send + Sync>;

#[derive(Default)]
struct Inner {
    state: State,
    /// Who waits for each held command, in the order of [`State::held`],
    /// each with a number of its own, so a waiter that gives up withdraws
    /// its own command and no other like it.
    waiting: Vec<(u64, oneshot::Sender<Outcome>)>,
    /// The next waiter's number.
    next_waiter: u64,
    /// What Core attached to each session the state has.
    sessions: HashMap<Id, Attached>,
    /// What Core attached to each run that is not stopped.
    runs: HashMap<Id, Attached>,
    /// What Core attached to each sign-in under way.
    sign_ins: HashMap<SignInOf, Attached>,
    /// What to attach to a held `backend.sign_in`, by its waiter's number,
    /// in the step that admits it.
    sign_ins_held: HashMap<u64, Attached>,
}

impl Admission {
    /// Replaces the state with what the store holds, at startup, before any
    /// request.
    pub fn restore(&self, existing: Existing) {
        let mut inner = self.lock();
        inner.state = State::restored(existing);
        inner.waiting.clear();
        drop(inner);
        self.detach_all();
    }

    /// Lets go of everything attached, for a Core that is going: what is
    /// attached holds admission, so neither would go while it is kept.
    pub fn detach_all(&self) {
        let mut inner = self.lock();
        let attached = (
            std::mem::take(&mut inner.sessions),
            std::mem::take(&mut inner.runs),
            std::mem::take(&mut inner.sign_ins),
            std::mem::take(&mut inner.sign_ins_held),
        );
        // Let go of once the lock is: what is attached is Core's, and its
        // destructor may ask admission.
        drop(inner);
        drop(attached);
    }

    /// Attaches `value` to `session`: found again with
    /// [`Admission::attached`] for as long as admission has the session,
    /// and gone in the step that reports it gone. False, with nothing kept,
    /// for a session admission does not have.
    pub fn attach(&self, session: &str, value: Attached) -> bool {
        let mut inner = self.lock();
        if inner.state.session(session).is_none() {
            return false;
        }
        let replaced = inner.sessions.insert(session.to_string(), value);
        drop(inner);
        drop(replaced);
        true
    }

    /// What is attached to `session`, if it is there and something is.
    pub fn attached(&self, session: &str) -> Option<Attached> {
        self.lock().sessions.get(session).cloned()
    }

    /// What is attached to every session.
    pub fn all_attached(&self) -> Vec<Attached> {
        self.lock().sessions.values().cloned().collect()
    }

    /// What was attached to `session`'s run when it was launched, while
    /// the run is not stopped.
    pub fn live(&self, session: &str) -> Option<Attached> {
        self.lock().runs.get(session).cloned()
    }

    /// Why `session`'s backend did not start, the last time Core started
    /// it, unless a later start succeeded.
    pub fn start_failure(&self, session: &str) -> Option<String> {
        self.lock().state.session(session)?.start_failure.clone()
    }

    /// Whether `session` is being started again: a start's exclusive
    /// operation is under way on it. Its view is not let go meanwhile,
    /// whoever leaves it (PROTO-AGENT-EVENTS-R27).
    pub fn starting(&self, session: &str) -> bool {
        self.lock()
            .state
            .session(session)
            .is_some_and(|entry| entry.exclusive == Some(Exclusive::Start))
    }

    /// What is attached to every run that is not stopped.
    pub fn all_live(&self) -> Vec<Attached> {
        self.lock().runs.values().cloned().collect()
    }

    /// Asks to begin an operation. Answers at once unless the command is
    /// held, and then when a report lets it be decided. The [`UnderWay`] of an
    /// admitted operation reports its end, however its task ends.
    pub async fn command(self: &Arc<Self>, command: Command) -> Result<UnderWay, Refusal> {
        let (outcome, waiter) = self.apply(Input::Command(command));
        let outcome = match waiter {
            // Waited for outside the lock. The sender lives in `self`,
            // which this call keeps alive, so it is never dropped unsent.
            Some((_, waiter)) => waiter.await.expect("a held command is always answered"),
            None => outcome,
        };
        self.answered(outcome)
    }

    /// Asks a question that may wait ([`Command::AwaitSend`]). It is asked
    /// in this call, so what happens from here on is heard of; what this
    /// returns waits for admission's answer. Dropped before then, the
    /// question is withdrawn: its held command leaves the queue, so
    /// nothing waits on behalf of someone who has gone.
    pub fn ask(
        self: &Arc<Self>,
        command: Command,
    ) -> impl Future<Output = Outcome> + Send + 'static {
        let (outcome, waiter) = self.apply(Input::Command(command));
        let admission = Arc::clone(self);
        let waiter = waiter.map(|(number, answer)| (Withdraw { admission, number }, answer));
        async move {
            match waiter {
                Some((_withdrawn_unless_answered, answer)) => {
                    answer.await.expect("a held command is always answered")
                }
                None => outcome,
            }
        }
    }

    /// Asks for the exclusive operation of a start of `session`
    /// ([`Command::BeginStart`]), with `limit` on its wait for a run that is
    /// winding down.
    pub async fn begin_start(
        self: &Arc<Self>,
        session: &str,
        limit: Duration,
    ) -> Result<UnderWay, Refusal> {
        let command = Command::BeginStart {
            session: session.to_string(),
        };
        let outcome = self.within(session, command, limit).await;
        self.answered(outcome)
    }

    /// Asks for the exclusive operation of a removal of `session` that is
    /// under way ([`Command::BeginRemoval`]), with `limit` on its wait for a
    /// run that is winding down.
    pub async fn begin_removal(
        self: &Arc<Self>,
        session: &str,
        limit: Duration,
    ) -> Result<UnderWay, Refusal> {
        let command = Command::BeginRemoval {
            session: session.to_string(),
        };
        let outcome = self.within(session, command, limit).await;
        self.answered(outcome)
    }

    /// Asks for `session`'s send slot ([`Command::Send`]), without waiting:
    /// admitted or refused in the step, so its caller may hold a lock.
    pub fn begin_send(self: &Arc<Self>, session: &str, resumes: bool) -> Result<UnderWay, Refusal> {
        let command = Command::Send {
            session: session.to_string(),
            resumes,
        };
        let (outcome, _) = self.apply(Input::Command(command));
        self.answered(outcome)
    }

    /// Says the send to `session` has come to `stage`. False when it has
    /// not: there is no such send, or it was cancelled before a hand-over.
    pub fn send_reached(&self, session: &str, stage: SendStage) -> bool {
        let report = Report::SendStage {
            session: session.to_string(),
            stage,
        };
        matches!(self.apply(Input::Report(report)).0, Outcome::Noted)
    }

    /// Cancels the message being sent to `session`
    /// ([`Command::Interrupt`]). False when none is, or it is handed over.
    pub fn interrupt_send(&self, session: &str) -> bool {
        let command = Command::Interrupt {
            session: session.to_string(),
        };
        matches!(self.apply(Input::Command(command)).0, Outcome::Done)
    }

    /// The stage of the message being sent to `session`, if one is.
    pub fn send_stage(&self, session: &str) -> Option<SendStage> {
        let inner = self.lock();
        let sending = inner.state.session(session)?.send?;
        Some(sending.stage)
    }

    /// Asks whether Core runs `session` ([`Command::AwaitRunEnd`]), waiting
    /// up to `limit` for a run that is winding down: `Ok` when it is
    /// stopped, [`Refusal::Running`] when it runs.
    pub async fn run_settled(&self, session: &str, limit: Duration) -> Result<(), Refusal> {
        let command = Command::AwaitRunEnd {
            session: session.to_string(),
        };
        match self.within(session, command, limit).await {
            Outcome::Done => Ok(()),
            Outcome::Refused(refusal) => Err(refusal),
            Outcome::Admitted(_) | Outcome::Held | Outcome::Noted | Outcome::Stale => {
                unreachable!("a question no longer held is answered or refused")
            }
        }
    }

    /// Applies `command`, which may be held behind a run of `session` that
    /// is winding down, and waits for its answer with `limit` on that wait:
    /// when the run has been ending for a whole `limit`, the command gives
    /// up ([`Report::GaveUp`]) and is refused so. A wait for anything else,
    /// another operation under way on the session, has no limit.
    async fn within(&self, session: &str, command: Command, limit: Duration) -> Outcome {
        let (outcome, waiter) = self.apply(Input::Command(command));
        let Some((number, mut waiter)) = waiter else {
            return outcome;
        };
        let ending =
            || self.lock().state.session(session).map(|entry| entry.run) == Some(Run::Ending);
        // Ending at two looks a `limit` apart: at least that long.
        let mut was_ending = ending();
        loop {
            match tokio::time::timeout(limit, &mut waiter).await {
                Ok(answer) => return answer.expect("a held command is always answered"),
                Err(_) => {
                    let still = ending();
                    if still && was_ending {
                        self.give_up(number);
                        // Answered now: "gave up", or what a step just
                        // before decided.
                        return waiter.await.expect("a held command is always answered");
                    }
                    was_ending = still;
                }
            }
        }
    }

    /// Asks for the project's repository's turn to have its worktrees
    /// changed ([`Command::Worktrees`]), waiting at most `limit` while
    /// another change to them is under way: then it gives up
    /// ([`Report::GaveUp`]) and is refused so. Keep the [`UnderWay`] while
    /// git changes them, and only then.
    pub async fn worktrees(
        self: &Arc<Self>,
        project: &str,
        limit: Duration,
    ) -> Result<UnderWay, Refusal> {
        let command = Command::Worktrees {
            project: project.to_string(),
        };
        self.turn(command, limit).await
    }

    /// Asks for `workspace`'s turn to have its sessions follow their
    /// conversation ([`Command::Follow`]), waiting at most `limit` while
    /// another run has it: then it gives up ([`Report::GaveUp`]) and is
    /// refused so. Keep the [`UnderWay`] until the workspace's moves are
    /// done.
    pub async fn follow(
        self: &Arc<Self>,
        workspace: &str,
        limit: Duration,
    ) -> Result<UnderWay, Refusal> {
        let command = Command::Follow {
            workspace: workspace.to_string(),
        };
        self.turn(command, limit).await
    }

    /// Asks for a turn `command` names, one held while another holds it,
    /// waiting at most `limit`: then it gives up ([`Report::GaveUp`]) and is
    /// refused so.
    async fn turn(
        self: &Arc<Self>,
        command: Command,
        limit: Duration,
    ) -> Result<UnderWay, Refusal> {
        let (outcome, waiter) = self.apply(Input::Command(command));
        let outcome = self.answer_within(limit, outcome, waiter).await;
        self.answered(outcome)
    }

    /// The answer to a command `apply` decided as `outcome`: that, or, when
    /// it was held (`waiter`), the answer it gets within `limit`, else "gave
    /// up" ([`Report::GaveUp`]).
    async fn answer_within(
        &self,
        limit: Duration,
        outcome: Outcome,
        waiter: Option<(u64, oneshot::Receiver<Outcome>)>,
    ) -> Outcome {
        let Some((number, mut waiter)) = waiter else {
            return outcome;
        };
        match tokio::time::timeout(limit, &mut waiter).await {
            Ok(answer) => answer.expect("a held command is always answered"),
            Err(_) => {
                self.give_up(number);
                // Answered now: "gave up", or what a step just before
                // decided.
                waiter.await.expect("a held command is always answered")
            }
        }
    }

    /// Asks to put `workspace` back ([`Command::PutBack`]), waiting at most
    /// `limit` while a put-away of it, or another put-back, is under way:
    /// then it gives up ([`Report::GaveUp`]) and is refused so
    /// (PROTO-CORE-API-R132). `Ok(None)` when there is nothing to put back.
    /// `there_is` runs once, at once, when there is: the workspace is put
    /// away, or being put away or back, so a send can say so while it waits.
    pub async fn put_back(
        self: &Arc<Self>,
        workspace: &str,
        limit: Duration,
        there_is: impl FnOnce(),
    ) -> Result<Option<UnderWay>, Refusal> {
        let command = Command::PutBack {
            workspace: workspace.to_string(),
        };
        let (outcome, waiter) = self.apply(Input::Command(command));
        if matches!(outcome, Outcome::Admitted(_) | Outcome::Held) {
            there_is();
        }
        let outcome = self.answer_within(limit, outcome, waiter).await;
        match outcome {
            Outcome::Done => Ok(None),
            outcome @ (Outcome::Admitted(_)
            | Outcome::Refused(_)
            | Outcome::Held
            | Outcome::Noted
            | Outcome::Stale) => self.answered(outcome).map(Some),
        }
    }

    /// The waiter numbered `number` stops waiting: its held command is
    /// answered "gave up" and leaves the queue, and no other command does.
    /// Nothing happens when it was answered already.
    fn give_up(&self, number: u64) {
        let mut inner = self.lock();
        let place = inner
            .waiting
            .iter()
            .position(|(waiter, _)| *waiter == number);
        if let Some(place) = place {
            let gave_up = step(&mut inner.state, Input::Report(Report::GaveUp { place }));
            answer_released(&mut inner, gave_up.released);
        }
    }

    /// Asks to launch `session`'s backend, without waiting: a launch is
    /// admitted or refused in the step. Admitted, `live` is attached to the
    /// run in that step, and goes in the step that ends the run: whoever
    /// finds the run finds it, and shutdown, told after, finds every run
    /// launched before. Refused, nothing is kept.
    pub fn launch(self: &Arc<Self>, session: &str, live: Attached) -> Result<UnderWay, Refusal> {
        self.launch_with(session, None, live)
    }

    /// [`Admission::launch`] for a new session, to which nothing is
    /// attached yet: admitted, `first` is attached to the session in that
    /// step too. A new session is so found from the step that admits its
    /// launch and not before, and nobody else can start it first. Refused,
    /// nothing is kept.
    pub fn launch_new(
        self: &Arc<Self>,
        session: &str,
        first: Attached,
        live: Attached,
    ) -> Result<UnderWay, Refusal> {
        self.launch_with(session, Some(first), live)
    }

    fn launch_with(
        self: &Arc<Self>,
        session: &str,
        first: Option<Attached>,
        live: Attached,
    ) -> Result<UnderWay, Refusal> {
        let command = Command::Launch {
            session: session.to_string(),
        };
        let (outcome, _) = self.apply_then(Input::Command(command), |inner, outcome, _| {
            if let Outcome::Admitted(_) = outcome {
                inner.runs.insert(session.to_string(), live);
                if let Some(first) = first {
                    inner.sessions.insert(session.to_string(), first);
                }
            }
        });
        self.answered(outcome)
    }

    /// Asks to begin a sign-in for `of` ([`Command::SignIn`]), waiting
    /// while one is ending, until `deadline`: then it gives up
    /// ([`Report::GaveUp`]) and is refused so. Admitted, what `attach` makes is attached to
    /// the sign-in in the step that admits it, and goes in the step that
    /// ends it. Refused because one is under way, the refusal comes with
    /// what is attached to that one, read in the same step, so a second
    /// request joins the first (PROTO-CORE-API-R156).
    pub async fn begin_sign_in(
        self: &Arc<Self>,
        of: &SignInOf,
        deadline: tokio::time::Instant,
        attach: impl Fn() -> Attached,
    ) -> Result<UnderWay, (Refusal, Option<Attached>)> {
        loop {
            let mut under_way = None;
            let command = Input::Command(Command::SignIn(of.clone()));
            let (outcome, waiter) =
                self.apply_then(command, |inner, outcome, held| match outcome {
                    Outcome::Admitted(_) => {
                        inner.sign_ins.insert(of.clone(), attach());
                    }
                    Outcome::Refused(Refusal::SigningIn) => {
                        under_way = inner.sign_ins.get(of).cloned();
                    }
                    Outcome::Held => {
                        if let Some(number) = held {
                            inner.sign_ins_held.insert(number, attach());
                        }
                    }
                    Outcome::Refused(_) | Outcome::Done | Outcome::Noted | Outcome::Stale => {}
                });
            let limit = deadline.saturating_duration_since(tokio::time::Instant::now());
            let outcome = self.answer_within(limit, outcome, waiter).await;
            match outcome {
                Outcome::Refused(Refusal::SigningIn) => {
                    // Released as refused: another request held beside this
                    // one was admitted first, and this one joins it, unless
                    // that one ended already, when this one asks again.
                    if under_way.is_none() {
                        under_way = self.sign_in(of);
                    }
                    if under_way.is_some() {
                        return Err((Refusal::SigningIn, under_way));
                    }
                }
                outcome @ (Outcome::Admitted(_)
                | Outcome::Refused(_)
                | Outcome::Done
                | Outcome::Held
                | Outcome::Noted
                | Outcome::Stale) => return self.answered(outcome).map_err(|r| (r, None)),
            }
        }
    }

    /// Says the adapter started the sign-in for `of`
    /// ([`Report::SignInStarted`]). False when a cancel came first: then it
    /// never started for anyone.
    pub fn sign_in_started(&self, of: &SignInOf) -> bool {
        let report = Report::SignInStarted(of.clone());
        matches!(self.apply(Input::Report(report)).0, Outcome::Noted)
    }

    /// Says Core stopped waiting for the sign-in for `of`, which started
    /// ([`Report::SignInEnding`]): a sign-in asked for from now on waits for
    /// it to end.
    pub fn sign_in_ending(&self, of: &SignInOf) {
        self.report(Report::SignInEnding(of.clone()));
    }

    /// Stops the sign-in under way for `of` ([`Command::CancelSignIn`]):
    /// what is attached to it, read in the same step, or `None` when none
    /// is under way.
    pub fn cancel_sign_in(&self, of: &SignInOf) -> Option<Attached> {
        let mut attached = None;
        let command = Input::Command(Command::CancelSignIn(of.clone()));
        self.apply_then(command, |inner, outcome, _| {
            if let Outcome::Done = outcome {
                attached = inner.sign_ins.get(of).cloned();
            }
        });
        attached
    }

    /// What is attached to the sign-in under way for `of`, if one is.
    pub fn sign_in(&self, of: &SignInOf) -> Option<Attached> {
        self.lock().sign_ins.get(of).cloned()
    }

    /// What is attached to every sign-in under way.
    pub fn all_sign_ins(&self) -> Vec<Attached> {
        self.lock().sign_ins.values().cloned().collect()
    }

    /// The handle of an admitted operation, or the refusal.
    fn answered(self: &Arc<Self>, outcome: Outcome) -> Result<UnderWay, Refusal> {
        match outcome {
            Outcome::Admitted(operation) => Ok(UnderWay {
                admission: Arc::clone(self),
                operation: Some(operation),
            }),
            Outcome::Refused(refusal) => Err(refusal),
            Outcome::Done | Outcome::Held | Outcome::Noted | Outcome::Stale => {
                unreachable!("a command no longer held is admitted or refused")
            }
        }
    }

    /// Says what happened, once it is stored.
    pub fn report(&self, report: Report) {
        self.apply(Input::Report(report));
    }

    /// The state a removal holding `workspace` replaced: what it puts back
    /// when refused. `None` when no removal holds it.
    pub fn replaced(&self, workspace: &str) -> Option<Replaced> {
        match self.lock().state.workspace(workspace)?.phase {
            WorkspacePhase::Removing { replaced } => Some(replaced),
            WorkspacePhase::Creating
            | WorkspacePhase::Ready
            | WorkspacePhase::Error
            | WorkspacePhase::PutAway
            | WorkspacePhase::PuttingAway
            | WorkspacePhase::PuttingBack => None,
        }
    }

    /// Whether a removal or a delete holds `workspace`
    /// ([`State::workspace_held`]).
    pub fn workspace_held(&self, workspace: &str) -> bool {
        self.lock().state.workspace_held(workspace)
    }

    /// Whether anything is under way on a session in `workspace`, or may
    /// begin there ([`State::has_session_in_use`]): one arriving, being
    /// removed, starting, sent to, forking, running or marked deleting.
    pub fn session_in_use(&self, workspace: &str) -> bool {
        self.lock().state.has_session_in_use(workspace)
    }

    /// Whether a delete of `session` holds `workspace`, or the workspace
    /// went already, with that delete or with a removal.
    pub fn deleting(&self, workspace: &str, session: &str) -> bool {
        match self.lock().state.workspace(workspace) {
            Some(entry) => entry.deleting.as_deref() == Some(session),
            None => true,
        }
    }

    /// Session `id`'s row as last stored; `None` once the session is gone.
    pub fn row(&self, id: &str) -> Option<SessionRow> {
        self.lock().state.row(id).cloned()
    }

    /// Says a change to session `session`'s row is stored. False when the
    /// session is gone: nothing is kept.
    pub fn wrote(&self, session: &str, change: RowChange) -> bool {
        let report = Report::RowWritten {
            session: session.to_string(),
            change,
        };
        match self.apply(Input::Report(report)).0 {
            Outcome::Noted => true,
            Outcome::Stale => false,
            // A report is noted or stale, never the answer to a command.
            Outcome::Admitted(_) | Outcome::Done | Outcome::Refused(_) | Outcome::Held => false,
        }
    }

    /// Whether admission has session `id`: admitted, and its row not gone.
    pub fn has_session(&self, id: &str) -> bool {
        self.lock().state.session(id).is_some()
    }

    /// A copy of the state, for tests and diagnostics.
    pub fn snapshot(&self) -> State {
        self.lock().state.clone()
    }

    /// One step under the lock. For a command that is held, also its
    /// waiter's number and the channel its answer arrives on.
    fn apply(&self, input: Input) -> (Outcome, Option<(u64, oneshot::Receiver<Outcome>)>) {
        self.apply_then(input, |_, _, _| {})
    }

    /// [`Admission::apply`], with `then` run under the same lock right
    /// after the step, with its outcome and, for a held command, its
    /// waiter's number.
    fn apply_then(
        &self,
        input: Input,
        then: impl FnOnce(&mut Inner, &Outcome, Option<u64>),
    ) -> (Outcome, Option<(u64, oneshot::Receiver<Outcome>)>) {
        let mut inner = self.lock();
        let Step { outcome, released } = step(&mut inner.state, input);
        let waiter = match outcome {
            Outcome::Held => {
                let (answer, waiter) = oneshot::channel();
                let number = inner.next_waiter;
                inner.next_waiter += 1;
                inner.waiting.push((number, answer));
                Some((number, waiter))
            }
            Outcome::Admitted(_)
            | Outcome::Done
            | Outcome::Refused(_)
            | Outcome::Noted
            | Outcome::Stale => None,
        };
        then(
            &mut inner,
            &outcome,
            waiter.as_ref().map(|(number, _)| *number),
        );
        answer_released(&mut inner, released);
        // What was attached to a session or a run that this step, or one it
        // set off, took away goes with it. Dropped once the lock is let
        // go: what Core attached may do anything when it is dropped.
        let gone = sweep(&mut inner);
        drop(inner);
        drop(gone);
        (outcome, waiter)
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        // A panic while the lock is held cannot leave the state half
        // changed in a way a later step would trip on: each step is its own
        // whole change, so the state is used as it is.
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

/// Takes out what is attached to a session the state no longer has, to a
/// run that is stopped or whose session is gone, and to a sign-in that has
/// ended.
fn sweep(inner: &mut Inner) -> Vec<Attached> {
    let Inner {
        state,
        sessions,
        runs,
        sign_ins,
        ..
    } = inner;
    let mut gone = Vec::new();
    let there = |id: &Id| state.session(id).is_some();
    let stale: Vec<Id> = sessions.keys().filter(|id| !there(id)).cloned().collect();
    gone.extend(stale.iter().filter_map(|id| sessions.remove(id)));
    let running = |id: &Id| {
        state.session(id).is_some_and(|entry| match entry.run {
            Run::Running | Run::Ending => true,
            Run::Stopped => false,
        })
    };
    let ended: Vec<Id> = runs.keys().filter(|id| !running(id)).cloned().collect();
    gone.extend(ended.iter().filter_map(|id| runs.remove(id)));
    let over: Vec<SignInOf> = sign_ins
        .keys()
        .filter(|of| state.sign_in(of).is_none())
        .cloned()
        .collect();
    gone.extend(over.iter().filter_map(|of| sign_ins.remove(of)));
    gone
}

/// Withdraws a held command whose asker stopped waiting
/// ([`Admission::ask`]). Does nothing once it was answered.
struct Withdraw {
    admission: Arc<Admission>,
    number: u64,
}

impl Drop for Withdraw {
    fn drop(&mut self) {
        self.admission.give_up(self.number);
    }
}

/// Gives each released command's answer to whoever waits for it. A command
/// admitted with nobody left to take it is ended at once, as a dropped
/// [`UnderWay`] ends its operation (ARCH-CORE-R16).
fn answer_released(inner: &mut Inner, released: Vec<(usize, Outcome)>) {
    let mut abandoned = Vec::new();
    // From the last place down, so the places before it stay where they are.
    // A held sign-in admitted now has what Core keeps for it attached
    // before anyone is answered, so a request this step refuses, to join
    // it, finds it.
    for (place, answer) in &released {
        if let Outcome::Admitted(Operation::SignIn(of)) = answer {
            let number = inner.waiting[*place].0;
            if let Some(attached) = inner.sign_ins_held.remove(&number) {
                inner.sign_ins.insert(of.clone(), attached);
            }
        }
    }
    for (place, answer) in released.into_iter().rev() {
        let (number, waiter) = inner.waiting.remove(place);
        inner.sign_ins_held.remove(&number);
        if let Err(Outcome::Admitted(operation)) = waiter.send(answer) {
            abandoned.push(operation);
        }
    }
    for operation in abandoned {
        let ended = step(&mut inner.state, Input::Report(Report::Ended(operation)));
        answer_released(inner, ended.released);
    }
}

/// An admitted operation. Ending it with [`UnderWay::end`] says how it
/// ended; dropping it any other way says only that it ended
/// ([`Report::Ended`]), so nothing it holds is held for ever
/// (ARCH-CORE-R16).
#[must_use = "dropping it ends the operation"]
pub struct UnderWay {
    admission: Arc<Admission>,
    /// `None` once the operation's end was reported.
    operation: Option<Operation>,
}

impl UnderWay {
    /// Reports how the operation ended, once that is stored.
    pub fn end(mut self, report: Report) {
        self.operation = None;
        self.admission.report(report);
    }

    /// Ends the creation of a session Core loads as it records it, its
    /// `row` stored: `mine` is attached to the session in the step that
    /// reports it stored, before any command that step lets go is
    /// answered. A removal that waited for the row so finds the session
    /// with what Core keeps for it.
    pub fn end_stored(mut self, row: SessionRow, mine: Attached) {
        self.operation = None;
        let session = row.id.clone();
        let stored = Input::Report(Report::SessionStored { row: Box::new(row) });
        let mut replaced = None;
        // Admission takes its own hold on it under the lock; the caller's,
        // and what it replaced, are let go of once the lock is. For a
        // session that went meanwhile, the step's sweep takes it out again.
        self.admission.apply_then(stored, |inner, _, _| {
            replaced = inner.sessions.insert(session, Arc::clone(&mine));
        });
        drop((replaced, mine));
    }
}

/// Ends an operation whose tries at a folder shared it, with `report`. A
/// try given up on whose thread has not returned still holds it: then the
/// operation ends when that thread lets go, which admission takes as its
/// [`Report::Ended`], what `report` then is too (a try that ran out fails
/// it), so the workspace stays held until then (PROTO-CORE-API-R107, R131).
pub fn end_held(under_way: Arc<UnderWay>, report: Report) {
    match Arc::try_unwrap(under_way) {
        Ok(under_way) => under_way.end(report),
        Err(still_held) => drop(still_held),
    }
}

impl Drop for UnderWay {
    fn drop(&mut self) {
        if let Some(operation) = self.operation.take() {
            self.admission.report(Report::Ended(operation));
        }
    }
}
