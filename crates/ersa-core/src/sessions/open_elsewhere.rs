//! Asking a backend's registry whether a process other than Core's has a
//! session open, before Core renames, resumes or deletes it.

use super::*;

/// How long asking an adapter whether another process has a session open
/// may take. A registry that hangs makes the answer unknown rather than
/// holding up what was asked for.
const OPEN_ELSEWHERE_CHECK: Duration = Duration::from_secs(5);

impl SessionManager {
    /// Whether a process other than Core's own has the session open, as
    /// its backend's registry says, on the host `transport` reaches. Asked
    /// once Core's own process for it has stopped, so any process the
    /// registry names is another one. A session its backend never named has
    /// no record anyone could have open.
    pub async fn open_elsewhere(
        &self,
        id: &str,
        transport: Arc<dyn Transport>,
    ) -> Result<OpenElsewhere, SessionError> {
        let row = self.row(id)?;
        let Some(backend_id) = row.backend_session_id else {
            return Ok(OpenElsewhere::No);
        };
        let adapter = self.adapter_of(&row.backend)?;
        Ok(ask_open_elsewhere(id, adapter, transport, &backend_id, ()).await)
    }

    /// [`SessionManager::open_elsewhere`] for a delete, asked through the
    /// session's one open-elsewhere check as a rename asks: a check still
    /// running is waited on, never started beside, so a delete tried again
    /// while the registry hangs leaves one check, not one per try. Only an
    /// answer from a check that began at or after `since`, when the delete's
    /// stop ended, is taken: one begun before could have seen Core's own
    /// process, and the delete refuses on the answer (PROTO-CORE-API-R56).
    pub async fn open_elsewhere_since(
        &self,
        id: &str,
        transport: Arc<dyn Transport>,
        since: tokio::time::Instant,
    ) -> Result<OpenElsewhere, SessionError> {
        let handle = self.handle(id)?;
        let row = handle.row()?;
        let Some(backend_id) = row.backend_session_id else {
            return Ok(OpenElsewhere::No);
        };
        let adapter = self.adapter_of(&row.backend)?;
        // Where a test holds a delete that joined a check still running.
        let joined = self.holds.stop(Point::OpenElsewhereJoined);
        let asked = ask_open_elsewhere_once(
            &handle,
            adapter,
            transport,
            &backend_id,
            Some(since),
            joined,
        );
        Ok(asked.await)
    }
}

/// The processes a registry named, as a message says them: `pid 7`, or
/// `pids 7, 9`.
pub(crate) fn pids_named(pids: &[u32]) -> String {
    match pids.len() {
        1 => format!("pid {}", pid_list(pids)),
        _ => format!("pids {}", pid_list(pids)),
    }
}

/// The pids alone, as `7, 9`: `open_elsewhere`'s `detail`, and what
/// [`pids_named`] says.
pub(super) fn pid_list(pids: &[u32]) -> String {
    let list: Vec<String> = pids.iter().map(u32::to_string).collect();
    list.join(", ")
}

/// Asks `adapter` whether another process has session `backend_id` open,
/// for at most [`OPEN_ELSEWHERE_CHECK`]: a check that panics or hangs could
/// not tell, so its answer is unknown. `held` is kept until the check itself
/// ends, however long that is after the answer. `session` is Core's id for
/// it, which the diagnostic log names when the answer is unknown.
pub(super) async fn ask_open_elsewhere(
    session: &str,
    adapter: Arc<dyn Adapter>,
    transport: Arc<dyn Transport>,
    backend_id: &str,
    held: impl Send + 'static,
) -> OpenElsewhere {
    let id = backend_id.to_string();
    let check = tokio::spawn(async move {
        let _held = held;
        adapter.open_elsewhere(transport, &id).await
    });
    match tokio::time::timeout(OPEN_ELSEWHERE_CHECK, check).await {
        Ok(Ok(answer)) => answered(session, answer),
        Ok(Err(e)) => could_not_tell(session, &format!("the check failed: {e}")),
        Err(_) => could_not_tell(session, &timed_out()),
    }
}

/// Asks `adapter` whether another process has the session `handle` holds
/// open, as [`ask_open_elsewhere`] does, through the session's one
/// open-elsewhere check: a check still running from an earlier caller that
/// gave up on it is joined, never started beside, so on a disk that hangs
/// the checks hold one blocking thread per session, not one per rename.
///
/// Without `since`, a caller that joins takes the joined check's answer as
/// it is: the registry is read as the check ends, which is during this
/// call, and for a rename the answer only decides a notice. With it, a
/// joined check that began before `since` is waited for and then asked
/// again, never beside it. One that ended after its caller gave up is never
/// handed on.
async fn ask_open_elsewhere_once(
    handle: &Handle,
    adapter: Arc<dyn Adapter>,
    transport: Arc<dyn Transport>,
    backend_id: &str,
    since: Option<tokio::time::Instant>,
    joined: impl Future<Output = ()>,
) -> OpenElsewhere {
    let id = backend_id.to_string();
    let start = move || {
        let began = tokio::time::Instant::now();
        tokio::spawn(async move { (began, adapter.open_elsewhere(transport, &id).await) })
    };
    let slot = &handle.open_elsewhere_check;
    let fresh = async |(began, _): &(tokio::time::Instant, OpenElsewhere)| {
        since.is_none_or(|since| *began >= since)
    };
    match read_once_joined(slot, OPEN_ELSEWHERE_CHECK, start, fresh, joined).await {
        Some((_, answer)) => answered(&handle.id, answer),
        // Still running, kept for the next caller to join; or it failed,
        // and `wait` logged how beside this.
        None if slot.lock().await.is_some() => could_not_tell(&handle.id, &timed_out()),
        None => could_not_tell(&handle.id, "the check failed"),
    }
}

/// The open-elsewhere `answer` for `session`, logged when the adapter could
/// not tell: it logs why itself (for Claude Code, the registry files it
/// could not read, or that it found no Claude home).
fn answered(session: &str, answer: OpenElsewhere) -> OpenElsewhere {
    if answer == OpenElsewhere::Unknown {
        return could_not_tell(session, "the adapter could not tell, and logs why");
    }
    answer
}

/// Why an open-elsewhere check left running gave no answer.
fn timed_out() -> String {
    format!("the check did not answer within {OPEN_ELSEWHERE_CHECK:?}")
}

/// Writes to the diagnostic log why Core could not tell whether another
/// process has `session` open, so a user told so on every rename has a
/// trail to follow, and answers that it is unknown.
fn could_not_tell(session: &str, cause: &str) -> OpenElsewhere {
    tracing::warn!(
        session = %session,
        "could not tell whether another process has the session open: {cause}"
    );
    OpenElsewhere::Unknown
}

/// Asks the adapter whether a process other than this Core's has the
/// session open, before Core resumes it or writes to its record, and when
/// one has, or the adapter cannot tell, adds a `session.notice` saying so to
/// the session's open view (PROTO-AGENT-EVENTS-R14). It never stops what
/// follows. `consequence` says what the other process does meanwhile.
///
/// Notices are not part of the record, so one reaches the clients reading
/// the session now; with none reading, there is nobody to tell.
pub(super) async fn notice_if_open_elsewhere(
    handle: &Handle,
    adapter: Arc<dyn Adapter>,
    transport: Arc<dyn Transport>,
    backend_id: &str,
    consequence: &str,
) {
    let notice =
        match ask_open_elsewhere_once(handle, adapter, transport, backend_id, None, async {}).await
        {
            OpenElsewhere::No => return,
            OpenElsewhere::Yes { pids } => SessionNotice {
                level: NoticeLevel::Warning,
                code: NoticeCode::SessionOpenElsewhere,
                message: format!(
                    "Another process ({}) has this session open, and {consequence}.",
                    pids_named(&pids)
                ),
                pid: pids.first().copied(),
            },
            OpenElsewhere::Unknown => SessionNotice {
                level: NoticeLevel::Info,
                code: NoticeCode::SessionOpenCheckFailed,
                message: "Ersa could not tell whether another process has this session open."
                    .into(),
                pid: None,
            },
        };
    let mut hub = lock(&handle.hub);
    let Some(view) = hub.view.as_mut() else {
        tracing::info!(session = %handle.id, code = ?notice.code, "no one is reading the session to tell");
        return;
    };
    let event = view.notice(notice, &now_rfc3339());
    publish(&mut hub, &handle.id, &[event]);
}
