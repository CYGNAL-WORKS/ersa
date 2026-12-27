//! A session's row, as Core's store holds it and admission keeps it.

use ersa_protocol::core_api::Deleting;

/// One session's row.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SessionRow {
    pub id: String,
    pub workspace_id: String,
    pub host_id: String,
    pub backend: String,
    /// The backend's own id for the session, which finds its record; `None`
    /// until the backend has announced it.
    pub backend_session_id: Option<String>,
    /// Ersa's mode for the session (milestone M3).
    pub mode: Option<String>,
    /// Core's latest request for the session's model, effort and permission
    /// mode, ids from `backend.list`: what it last gave the backend at
    /// `session.create`, `session.fork` or through `session.set_model`,
    /// `session.set_effort` or `session.set_permission_mode`. `None` for a model or effort left
    /// to its backend, and for every session created before Core recorded
    /// them (PROTO-CORE-API-R71).
    pub model: Option<String>,
    pub effort: Option<String>,
    pub permission_mode: Option<String>,
    /// When Core gave the backend each of those, RFC 3339 on the host's
    /// clock (PROTO-CORE-API-R71); for a model or effort left out, when Core
    /// asked for the backend's default (R98). `None` for a session from
    /// before Core kept the time, and for one Core made no request for.
    pub model_at: Option<String>,
    pub effort_at: Option<String>,
    pub permission_mode_at: Option<String>,
    /// The workspace's path on the session's host, where the backend runs:
    /// the directory its record is filed under. Read from the workspace.
    pub cwd: String,
    /// Whether the user archived the session (ADR 0026). A new session is
    /// not archived, so `insert_session` leaves it to the column's default.
    pub archived: bool,
    /// Where the user's delete of the session is, when it is marked
    /// deleting (FLOW-ARCHIVE-DELETE-SESSION). A new session is not, so
    /// `insert_session` leaves it to the column's default.
    pub deleting: Option<Deleting>,
    /// Whether the user pinned the session, and the section they put it in
    /// (ADR 0026). A new session is not pinned, so `insert_session` leaves that
    /// to the column's default; a fork starts in its original's section.
    pub pinned: bool,
    pub section_id: Option<String>,
    /// For a fork: the backend's id for the session it copies, whose record
    /// holds the fork's conversation until the backend writes one of its own,
    /// and the last message of that conversation.
    pub forked_from: Option<String>,
    pub forked_through: Option<String>,
    /// Whether the session is unseen, the user's arrangement (ADR 0033,
    /// PROTO-CORE-API-R78). No session starts unseen, so the inserts leave
    /// it to the column's default.
    pub unseen: bool,
    /// The session that started this one through the harness tools
    /// server's `start_session`, its starting session
    /// (PROTO-HARNESS-TOOLS-R10); `None` for every other session, a fork and
    /// one brought in included (PROTO-CORE-API-R188). The store clears it
    /// when the starting session's row is deleted (R190).
    pub started_by: Option<String>,
}
