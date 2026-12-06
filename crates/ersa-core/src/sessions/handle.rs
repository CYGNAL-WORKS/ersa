//! One session as Core holds it, live or not, and what its record presents
//! of it.

use super::*;

/// Whether the session is starting, a turn is running in it (one waiting
/// on the user included), or a message is being sent to it: what Delete and
/// Archive wait for (PROTO-CORE-API, `session_busy`).
pub(super) fn in_turn(handle: &Handle) -> bool {
    // One that is gone has no turn.
    let Some(session) = handle.describe() else {
        return false;
    };
    let working = matches!(
        session.state,
        LifecycleState::Starting | LifecycleState::Running | LifecycleState::WaitingUser
    );
    // A pending permission or question is a turn waiting on the user,
    // whatever state the backend last reported.
    let waiting = !session.tile.pending.is_empty();
    (handle.live().is_some() && (working || waiting)) || session.sending.is_some()
}

/// One session, live or not.
pub(super) struct Handle {
    pub(super) id: String,
    pub(super) backend: String,
    /// The workspace the session is in, which never changes.
    pub(super) workspace_id: String,
    /// Keeps the session's row ([`Handle::row`]).
    pub(super) admission: Arc<Admission>,
    /// How long Core waits on the session's backend and record.
    pub(super) limits: Limits,
    /// The backend's default permission mode, for a session whose row has
    /// none: one from before Core recorded it, or one an earlier Core stored
    /// from the backend's records, was started stating that default.
    permission_default: Option<String>,
    /// Whether the backend started the session under an id Core chose
    /// (Claude Code: every session Core holds of it), rather than one
    /// the backend named. Such an id leads nowhere in the backend's own
    /// tools until the backend writes a record under it, so Core carries it
    /// only while the adapter's latest look found that record
    /// (FLOW-RESUME-SESSION-R33), which [`Presented::record_found`] holds.
    pub(super) id_chosen: bool,
    /// What the session's record says of it, as last read.
    pub(super) presented: Mutex<Presented>,
    pub(super) hub: Mutex<Hub>,
    /// The lines exchanged with the backend while Core holds the session
    /// open, across every run of its backend, for the developer pane
    /// (PROTO-CORE-API-R137).
    pub(super) raw: Mutex<RawLog>,
    /// The index the session's next raw line gets. Kept here rather than in
    /// a run's sink or in the raw log, since the handle lasts as long as
    /// Core holds the session: a backend started again, or a raw log let go
    /// and held again, goes on from here and never uses an index twice
    /// (PROTO-CORE-API-R136).
    pub(super) raw_next: Arc<AtomicU64>,
    /// The fact that ended the backend the last time Core ran it, and when
    /// Core learnt it: shown again at the end of a view opened afresh, since
    /// it is Core's knowledge and never in the record.
    pub(super) ending: Mutex<Option<(LifecycleFact, String)>>,
    /// A read of the session's record still running after its caller gave
    /// up waiting; the next open waits on it rather than start another, so
    /// a file system that hangs gathers one stuck read per session, not one
    /// per attempt.
    pub(super) record_read: ReadSlot<RecordReadResult>,
    /// The same for taking the record's version, to check whether a read an
    /// open joined still holds: every open that needs the check joins the
    /// one running, so on a disk that hangs for stats these checks hold one
    /// thread per session, as each slot here does.
    pub(super) version_check: ReadSlot<Result<Option<String>, String>>,
    /// The same for reading the record's title and creation time, with how
    /// many titles the session had taken other than its record's when the
    /// read began.
    pub(super) summary_read: ReadSlot<(u64, Result<Option<RecordSummary>, String>)>,
    /// The same for looking whether a fork has a record of its own yet,
    /// which each list does for a fork whose record no look has found
    /// (FLOW-RESUME-SESSION-R19).
    pub(super) own_record_look: ReadSlot<Result<Option<String>, String>>,
    /// The same for looking at the session's folder before a resume: on a
    /// network drive that stops answering, one stuck look per session.
    pub(super) folder_check: ReadSlot<resume::FolderLook>,
    /// The same for asking the backend's registry, before a rename writes
    /// the record or after a delete's stop, whether another process has the
    /// session open: on a disk that hangs, one stuck scan per session, not
    /// one per rename or per try at a delete. With when the check began,
    /// which a delete needs to know.
    pub(super) open_elsewhere_check: ReadSlot<(tokio::time::Instant, OpenElsewhere)>,
    /// What the send under way reports its progress from, while it
    /// reports. Its lock is the one progress lines are published under, so
    /// none follows a send's answer. Which send has the session's slot,
    /// and how far it is, is admission's.
    pub(super) reporting: Mutex<Option<send::Reporting>>,
    /// Held by whatever works in the session's scratch folder: a send's
    /// copying, and removing the folder with the session.
    pub(super) scratch: Arc<tokio::sync::Mutex<()>>,
}

/// A session's title and when it began, which are its record's to say
/// (ADR 0017), not Ersa's to store.
#[derive(Debug, Clone)]
pub(super) struct Presented {
    /// The record's title, a rename Core sent, or the latest title the
    /// backend announced on its live stream, whichever came last: until
    /// the record holds a title, the announced one is the session's
    /// (PROTO-CLAUDE-CODE-STREAM-R36), kept in memory only.
    pub(super) title: Option<String>,
    /// RFC 3339: from the record when it has said, else when Core first
    /// started the session's backend, else [`UNKNOWN_TIME`]. What Core sends
    /// is [`Presented::date_created`], which weighs it against
    /// `earlier_began`.
    pub(super) created_at: String,
    /// What the record last said of the session's model, effort and
    /// permission mode, and what its live stream last reported of them
    /// (PROTO-CORE-API-R71).
    pub(super) recorded: ersa_adapter::RecordedSettings,
    pub(super) reported: settings::Reported,
    /// RFC 3339: for a session that is not live, the time of the latest
    /// conversation entry in its record; for a live one, the `ts` of its
    /// latest `turn.completed` since it went live, else what its record gave
    /// when it went live. Held in memory only: Core stores no last activity
    /// (PROTO-CORE-API-R75).
    pub(super) last_activity_at: Option<String>,
    /// Whether the adapter's latest look found the backend's record of the
    /// session under its own id: a look that failed or took too long leaves
    /// it as it was. Held in memory only, since whether the record exists is
    /// the backend's to say (ADR 0033); every start looks again
    /// (FLOW-RESUME-SESSION-R33, R19).
    pub(super) record_found: bool,
    /// The earlier records the adapter reported with the session's record
    /// in Core's latest listing of its folder, sorted, which stay the
    /// backend's when the session is deleted (FLOW-ARCHIVE-DELETE-SESSION-R16).
    /// `None` while Core does not know: before it has listed the folder,
    /// after a listing that failed or did not answer in time, and while the
    /// listing holds no record of the session's own. Held in memory only, as
    /// the adapter's to say (ADR 0042).
    pub(super) earlier_records: Option<Vec<String>>,
    /// RFC 3339: the earliest first entry among the earlier records the
    /// adapter last reported with the session's record, for when its
    /// conversation began before that record (FLOW-RESUME-SESSION-R44).
    /// `None` while they hold none, a record the backend no longer has not
    /// counting. While one of them can't be read, the date the session was
    /// last given; while they are not known, as it was. Held in memory
    /// only: Core stores no date for a session (ADR 0042).
    pub(super) earlier_began: Option<String>,
    /// How many titles the session has taken other than its record's: a
    /// rename Core made, or one the backend announced. A read of the record
    /// begun before one holds the title from before it, so does not put
    /// that back.
    pub(super) titles_taken: u64,
}

impl Presented {
    /// The session's date created, as every session and tile Core sends
    /// carries it: the earliest of its record's own first entry and the
    /// first entries of its conversation's earlier records, so a session
    /// that followed its conversation keeps the date it began
    /// (FLOW-RESUME-SESSION-R44). Of two equal times, the record's own.
    pub(super) fn date_created(&self) -> String {
        let Some(began) = &self.earlier_began else {
            return self.created_at.clone();
        };
        // A session nothing dated has no time to weigh against.
        if self.created_at == UNKNOWN_TIME {
            return began.clone();
        }
        // Compared as times: the same time can be written with fractions of
        // different lengths, which as text sort apart.
        let parse = |at: &str| OffsetDateTime::parse(at, &Rfc3339).ok();
        match (parse(&self.created_at), parse(began)) {
            (Some(own), Some(earlier)) if earlier < own => began.clone(),
            _ => self.created_at.clone(),
        }
    }

    /// Takes a title from a rename Core made, or from the backend's
    /// announcement on its live stream.
    pub(super) fn took_title(&mut self, title: &str) {
        self.title = Some(title.to_string());
        self.titles_taken += 1;
    }

    /// Takes what the session's record says, and answers whether the title,
    /// the date created or the last activity changed. Every tile carries
    /// them as presented, so the ones presented until now are the ones the
    /// last tile carried, and a change is sent to every window
    /// (PROTO-CORE-API-R59, R167, R106). The record's title is taken only
    /// when the read began after the latest title taken otherwise
    /// (`titles_taken`, the count when it began): the title is whichever
    /// came last (PROTO-CORE-API-R168).
    pub(super) fn take_summary(
        &mut self,
        summary: RecordSummary,
        live: bool,
        session: &str,
        titles_taken: u64,
    ) -> bool {
        let title = summary.title.filter(|_| titles_taken == self.titles_taken);
        let retitled = title.is_some() && title != self.title;
        if title.is_some() {
            self.title = title;
        }
        self.recorded = summary.settings;
        // A session not running has no stream: the record holds what it
        // last reported (PROTO-CORE-API-R71).
        if !live {
            self.reported = settings::Reported::default();
        }
        // A live session's last activity is its turns' ends from when it went
        // live; the record's is what it was until then (PROTO-CORE-API-R75).
        // A time not in Core's own form would not sort with the rest.
        let mut reactive = false;
        if !live {
            let at = summary.last_activity_at.filter(|at| {
                let usable = is_rfc3339(at);
                if !usable {
                    tracing::warn!(session, last_activity_at = %at, "the session record's latest time is not RFC 3339; not used");
                }
                usable
            });
            reactive = at != self.last_activity_at;
            self.last_activity_at = at;
        }
        // The record's wrapper is the backend's and changes between
        // versions: a time that is not RFC 3339 is not used. What changes is
        // the date Core sends, which an earlier record may hold
        // (FLOW-RESUME-SESSION-R44).
        let dated = self.date_created();
        match summary.created_at {
            Some(at) if is_rfc3339(&at) => {
                self.created_at = at;
            }
            Some(at) => {
                tracing::warn!(session, created_at = %at, "the session record's first time is not RFC 3339; not used");
            }
            None => {}
        }
        let redated = self.date_created() != dated;
        retitled || redated || reactive
    }
}

/// The creation time of a session nothing remembers starting: one from
/// before the app log, whose backend never wrote a record. It sorts first.
pub(crate) const UNKNOWN_TIME: &str = "1970-01-01T00:00:00.000Z";

impl Handle {
    /// The session with row `row`, which `admission` keeps, first known to
    /// have begun at `created_at`, until its record says.
    pub(super) fn new(
        row: &SessionRow,
        created_at: String,
        admission: Arc<Admission>,
        permission_default: Option<String>,
        adapter: &dyn Adapter,
        limits: Limits,
    ) -> Self {
        Handle {
            id: row.id.clone(),
            backend: row.backend.clone(),
            workspace_id: row.workspace_id.clone(),
            admission,
            limits,
            permission_default,
            // One rule per backend, whoever started the session: for a
            // backend whose host chooses its sessions' ids, Core carries the
            // id only while the backend's record is found under it
            // (FLOW-RESUME-SESSION-R33), so a session whose record is gone,
            // which stays listed (R27), offers no id that leads nowhere.
            id_chosen: adapter.new_session_id().is_some(),
            presented: Mutex::new(Presented {
                title: None,
                created_at,
                recorded: Default::default(),
                reported: Default::default(),
                last_activity_at: None,
                record_found: false,
                earlier_records: None,
                earlier_began: None,
                titles_taken: 0,
            }),
            hub: Mutex::default(),
            raw: Mutex::default(),
            raw_next: Arc::default(),
            ending: Mutex::new(None),
            record_read: tokio::sync::Mutex::new(None),
            version_check: tokio::sync::Mutex::new(None),
            summary_read: tokio::sync::Mutex::new(None),
            own_record_look: tokio::sync::Mutex::new(None),
            folder_check: tokio::sync::Mutex::new(None),
            open_elsewhere_check: tokio::sync::Mutex::new(None),
            reporting: Mutex::default(),
            scratch: Arc::default(),
        }
    }

    /// The session's backend as Core runs it, attached to its run in
    /// admission: there from the step that admitted the launch until the
    /// step that ends the run.
    pub(super) fn live(&self) -> Option<Arc<Live>> {
        let live = self.admission.live(&self.id);
        live.and_then(|live| live.downcast::<Live>().ok())
    }

    /// The error for a request that needs the backend running when it is
    /// not: the reason it failed to start, when it did. That one carries no
    /// `reason`, so the Interface shows the backend's own words (not being
    /// signed in, say) rather than its words for a stopped session
    /// (FLOW-NEW-SESSION-R08).
    pub(super) fn not_running(&self) -> SessionError {
        match &self.admission.start_failure(&self.id) {
            Some(message) => {
                SessionError::InvalidState(format!("the backend could not be started: {message}"))
            }
            None => not_running(),
        }
    }

    /// Lets the view and the raw log go when Core is neither running the
    /// session nor starting it again, and nobody reads it: a session opened
    /// again is projected afresh. A start again keeps the view whoever
    /// leaves it, until the start fails or its run ends
    /// (PROTO-AGENT-EVENTS-R27): leaving a session while it starts never
    /// leaves the run with nothing to show it in.
    pub(super) fn close_if_idle(&self) {
        // Read under the hub's lock, as `close_unread` reads the run: a start
        // admitted meanwhile is seen (admission is only ever taken after the
        // hub, never before it).
        let hub = lock(&self.hub);
        if self.admission.starting(&self.id) {
            return;
        }
        self.close_unread(hub);
    }

    /// Lets the view and the raw log go when Core is not running the session
    /// and nobody reads it, whether or not it is being started: for the
    /// start itself, which holds the session's exclusive operation.
    pub(super) fn close_unread(&self, mut hub: MutexGuard<'_, Hub>) {
        // Checked under the hub's lock, so a session that starts meanwhile is
        // seen as live rather than losing its view (live is only ever taken
        // after the hub, never before it).
        if self.live().is_some() || !hub.subscribers.is_empty() || hub.view.is_none() {
            return;
        }
        hub.close();
        drop(hub);
        *lock(&self.raw) = RawLog::default();
    }

    /// The session's row as last stored, which admission keeps
    /// (ARCH-CORE-R14); `None` once the session is gone.
    pub(super) fn stored_row(&self) -> Option<SessionRow> {
        let mut row = self.admission.row(&self.id)?;
        if row.permission_mode.is_none() {
            row.permission_mode = self.permission_default.clone();
        }
        Some(row)
    }

    /// The session's row; `not_found` once the session is gone.
    pub(super) fn row(&self) -> Result<SessionRow, SessionError> {
        self.stored_row()
            .ok_or_else(|| SessionError::NotFound(self.id.clone()))
    }

    /// Asks, when called, whether the session is gone by then: admission
    /// no longer has it. For a read of its record that may outlive it.
    pub(super) fn when_gone(&self) -> impl FnOnce() -> bool + Send + 'static {
        let (admission, id) = (Arc::clone(&self.admission), self.id.clone());
        move || !admission.has_session(&id)
    }

    /// The session's state and tile, as its view has them. A session no
    /// view has been opened for is not running in this Core, so it has
    /// ended: as its ending left it, which a view would end with too (an
    /// exit with an error is `error`).
    pub(super) fn state_and_tile(&self) -> (LifecycleState, Tile) {
        let ending = lock(&self.ending).clone();
        let hub = lock(&self.hub);
        self.state_and_tile_in(&hub, &ending)
    }

    fn state_and_tile_in(
        &self,
        hub: &Hub,
        ending: &Option<(LifecycleFact, String)>,
    ) -> (LifecycleState, Tile) {
        match &hub.view {
            Some(view) => (view.state(), view.tile().clone()),
            None => {
                let (mut view, _) = View::open(&self.id, &self.backend, None, &[]);
                if let Some((fact, ts)) = ending {
                    view.lifecycle(fact, ts);
                }
                (view.state(), view.tile().clone())
            }
        }
    }

    /// The session as `session.list` reports it; `None` once it is gone.
    pub(super) fn describe(&self) -> Option<Session> {
        self.stored_row().map(|row| self.describe_from(row))
    }

    /// The session as it is; `not_found` once it is gone.
    pub(super) fn session(&self) -> Result<Session, SessionError> {
        self.row().map(|row| self.describe_from(row))
    }

    /// The backend's id Core carries for the session, in `session.list` and
    /// every `session.tile`. The row holds the id once it is the backend's:
    /// one the backend announced, one its record lists, or one Core chose
    /// and handed to a backend that starts under it
    /// (PROTO-CLAUDE-CODE-STREAM-R35). One the backend named is carried from
    /// then (FLOW-RESUME-SESSION-R32); one Core chose only while the
    /// adapter's latest look found the backend's record under it, since
    /// until the backend writes that record the id finds nothing in its own
    /// tools (R33).
    pub(super) fn carried_backend_id(
        &self,
        row: &SessionRow,
        presented: &Presented,
    ) -> Option<String> {
        let leads_somewhere = !self.id_chosen || presented.record_found;
        row.backend_session_id.clone().filter(|_| leads_somewhere)
    }

    /// The session with row `row`, as `session.list` reports it.
    pub(super) fn describe_from(&self, row: SessionRow) -> Session {
        let presented = lock(&self.presented).clone();
        let ending = lock(&self.ending).clone();
        let hub = lock(&self.hub);
        let (state, tile) = self.state_and_tile_in(&hub, &ending);
        let listed = settings::listed(&row, &presented.recorded, &presented.reported);
        let backend_session_id = self.carried_backend_id(&row, &presented);
        let created_at = presented.date_created();
        Session {
            id: row.id,
            // The backend's id, so the user can resume the session in the
            // backend's own tools (FLOW-RESUME-SESSION-R16), while it finds
            // the session there (R32, R33).
            backend_session_id,
            workspace_id: row.workspace_id,
            host_id: row.host_id,
            backend: row.backend,
            model: listed.model,
            // Core's own request beside the backend's report (PROTO-CORE-API-R102).
            model_request: row.model.clone(),
            effort: listed.effort,
            permission_mode: listed.permission_mode.unwrap_or_default(),
            mode: row.mode,
            title: presented.title,
            state,
            created_at,
            last_event_seq: hub.last_seq(),
            sending: self.send_phase(),
            archived: row.archived,
            pinned: row.pinned,
            section_id: row.section_id,
            started_by: row.started_by,
            unseen: row.unseen,
            last_activity_at: presented.last_activity_at,
            deleting: row.deleting,
            // Whether anything of the conversation stays once the session's
            // record is deleted, as the delete question says (R16).
            has_earlier_records: presented.earlier_records.map(|e| !e.is_empty()),
            tile,
        }
    }
}
