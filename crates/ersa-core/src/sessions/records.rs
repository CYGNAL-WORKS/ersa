//! Reading a session's record: one read at a time per session, the
//! summary (title, dates, settings, last activity) it presents, whose record
//! holds a fork's conversation, and a fresh view of a session not running.

use super::*;

/// How long reading a record's summary may take, and how long startup or a
/// list waits for all of them together ([`wait_for_summaries`]).
pub(super) const SUMMARY_READ: Duration = Duration::from_secs(5);
const SUMMARIES: Duration = Duration::from_secs(10);

/// Waits for the record reads in `summaries`, never past [`SUMMARIES`]: a
/// file system that hangs leaves those sessions as they were rather than
/// keeping Core from answering. `what` names the reads in the warning.
pub(super) async fn wait_for_summaries(mut summaries: tokio::task::JoinSet<()>, what: &str) {
    let all = async { while summaries.join_next().await.is_some() {} };
    if tokio::time::timeout(SUMMARIES, all).await.is_err() {
        tracing::warn!("reading {what} took too long; some are left to later");
    }
}

/// A read of a session's record: the record's version when the read began,
/// and its events.
pub(super) type RecordReadResult = Result<(Option<String>, Arc<Vec<RecordEvent>>), String>;

/// Whether `read` still describes its record, whose version is `now`: the
/// version it was read at is the same. A read from before the record existed
/// (no version) does not hold once it does. A read that failed is reported
/// as it is.
pub(super) fn still_holds(read: &RecordReadResult, now: Option<&str>) -> bool {
    match read {
        Ok((version, _)) => version.as_deref() == now,
        Err(_) => true,
    }
}

/// What `read`, a read of a session's record, returns; when the session was
/// removed while it ran, `forget` then lets go of what the adapter kept of
/// the record. A read that outlived its caller can end after `remove` had
/// the adapter forget the record, and would otherwise keep it again.
/// `remove` tells admission the session is gone before it forgets, so
/// either its forget comes after anything this read kept, or this finds the
/// session gone (`gone` says whether it is).
pub(super) async fn read_unless_removed<T>(
    read: impl Future<Output = T>,
    gone: impl FnOnce() -> bool,
    forget: impl FnOnce(),
) -> T {
    let value = read.await;
    if gone() {
        forget();
    }
    value
}

/// One look at a session's files (its record, or its folder) that may
/// still be running.
pub(super) type ReadSlot<T> = tokio::sync::Mutex<Option<tokio::task::JoinHandle<T>>>;

/// The result of a read of the session's record, started with `start`
/// unless one is still running in `slot`, which is waited on instead: a
/// read is never started beside one that has not finished (a thread stuck on
/// a hung disk stays one thread). `None` when it takes longer than
/// `timeout`; it is kept for the next caller.
///
/// What a read returns is what the record held when that read began. A
/// caller that joined a read already running takes its result only when
/// `still_current` says the record has not changed since that read began,
/// and reads again otherwise. A read that finished after its caller gave up
/// is not handed on: nothing says when it was taken.
///
/// `still_current` looks at the record too, so it is bounded by `timeout` as
/// a read is, and runs without `slot` locked: a disk that stops answering
/// fails this open, and holds no other behind it.
pub(super) async fn read_once<T: Send + 'static>(
    slot: &ReadSlot<T>,
    timeout: Duration,
    start: impl FnOnce() -> tokio::task::JoinHandle<T>,
    still_current: impl AsyncFnOnce(&T) -> bool,
) -> Option<T> {
    read_once_joined(slot, timeout, start, still_current, async {}).await
}

/// [`read_once`], running `joined` when it joins a read already running,
/// before it waits on it: where a test holds a caller that has joined.
pub(super) async fn read_once_joined<T: Send + 'static>(
    slot: &ReadSlot<T>,
    timeout: Duration,
    start: impl FnOnce() -> tokio::task::JoinHandle<T>,
    still_current: impl AsyncFnOnce(&T) -> bool,
    joined: impl Future<Output = ()>,
) -> Option<T> {
    let mut start = Some(start);
    let first = {
        let mut slot = slot.lock().await;
        join_or_start(&mut slot, &mut start);
        if start.is_some() {
            joined.await;
        }
        wait(&mut slot, timeout).await?
    };
    // Started here: what it read is current.
    if start.is_none() {
        return Some(first);
    }
    // Joined a read already running: the record may have grown since that
    // read began.
    match tokio::time::timeout(timeout, still_current(&first)).await {
        Ok(true) => return Some(first),
        Ok(false) => {}
        Err(_) => return None,
    }
    let mut slot = slot.lock().await;
    // A read there now was started after this open began, so is current
    // for it.
    join_or_start(&mut slot, &mut start);
    wait(&mut slot, timeout).await
}

/// Leaves a read still running in `slot` to be joined, or puts one started
/// with `start` there. One that finished after its caller gave up is
/// dropped.
fn join_or_start<T>(
    slot: &mut Option<tokio::task::JoinHandle<T>>,
    start: &mut Option<impl FnOnce() -> tokio::task::JoinHandle<T>>,
) {
    if slot.as_ref().is_some_and(|task| task.is_finished()) {
        *slot = None;
    }
    if slot.is_none() {
        *slot = start.take().map(|start| start());
    }
}

/// Waits up to `timeout` for the read in `slot`, awaited where it lies, so a
/// caller that goes away (its connection closed) leaves it for the next one,
/// never a second read beside it. `None` (the read kept) when it is still
/// running, or (the read gone) when it failed.
async fn wait<T>(slot: &mut Option<tokio::task::JoinHandle<T>>, timeout: Duration) -> Option<T> {
    let task = slot.as_mut()?;
    match tokio::time::timeout(timeout, task).await {
        Ok(result) => {
            *slot = None;
            match result {
                Ok(value) => Some(value),
                Err(e) => {
                    tracing::error!(error = %e, "a look at a session's files failed");
                    None
                }
            }
        }
        // Still running: kept for the next caller to wait on.
        Err(_) => None,
    }
}

impl SessionManager {
    /// Reads again the record of every session that is not live, for
    /// `session.list`: work done outside Ersa shows the next time the rail
    /// lists sessions, its last activity among it (PROTO-CORE-API-R75,
    /// FLOW-ORGANIZE-SESSIONS). The adapter keeps each summary by the
    /// record's state, so a record that has not changed is not read again.
    /// Read side by side and never waited on past a bound, as at startup: a
    /// file system that stopped answering leaves those sessions as they were.
    pub async fn reread_records(&self, transport_for: impl Fn(&str) -> Option<Arc<dyn Transport>>) {
        let mut summaries = tokio::task::JoinSet::new();
        for handle in self.handles() {
            // A live session's last activity follows its turns, and its
            // record is read again when it ends. One whose id Core chose is
            // looked at all the same, so the list carries the id while the
            // backend has the record, and not once it is gone
            // (FLOW-RESUME-SESSION-R33, R19).
            if handle.live().is_some() && !handle.id_chosen {
                continue;
            }
            let Some(row) = handle.stored_row() else {
                continue;
            };
            if row.backend_session_id.is_none() || row.deleting.is_some() {
                continue;
            }
            let (Some(adapter), Some(transport)) =
                (self.adapter(&row.backend), transport_for(&row.host_id))
            else {
                continue;
            };
            let (store, tiles) = (self.store.clone(), self.tiles.clone());
            summaries.spawn(async move {
                read_summary(&store, &handle, &tiles, adapter, transport, row).await;
            });
        }
        wait_for_summaries(summaries, "the sessions' records for the list").await;
    }

    /// Whether the user trusts the project of workspace `workspace_id`
    /// (ADR 0018); not, when Core holds no such workspace or project.
    pub(super) async fn project_trusted(&self, workspace_id: &str) -> Result<bool, SessionError> {
        let Some(workspace) = self.store.workspace(workspace_id.to_string()).await? else {
            return Ok(false);
        };
        let project = self.store.project(workspace.project_id).await?;
        Ok(project.is_some_and(|project| project.trusted))
    }

    /// A fresh view of a session this Core is not running: the events of its
    /// record, then how Core last saw its backend end, if it did.
    pub(super) async fn open_view(
        &self,
        handle: &Arc<Handle>,
        transport_for: &impl Fn(&str) -> Option<Arc<dyn Transport>>,
    ) -> Result<(View, Vec<Envelope>), SessionError> {
        let row = handle.row()?;
        let adapter = self.adapter_of(&row.backend)?;
        let source = match transport_for(&row.host_id) {
            Some(transport) => {
                record_id(&self.store, handle, Arc::clone(&adapter), transport, &row).await
            }
            None => row.backend_session_id.clone(),
        };
        // As it is now: the person can answer the trust question again.
        let trusted = self.project_trusted(&row.workspace_id).await?;
        let record = match &source {
            // The backend never announced the session, so it has no record.
            None => Arc::default(),
            Some(backend_id) => {
                let read = match transport_for(&row.host_id) {
                    Some(transport) => {
                        let (reader, cwd, id) =
                            (Arc::clone(&adapter), row.cwd.clone(), backend_id.clone());
                        let at = Arc::clone(&transport);
                        let gone = handle.when_gone();
                        // The record's version is taken before it is read, so
                        // events read are never newer than the version they
                        // are kept under.
                        let start = move || {
                            tokio::spawn(async move {
                                let read = async {
                                    let version = reader
                                        .record_version(Arc::clone(&at), &cwd, &id)
                                        .await
                                        .ok()
                                        .flatten();
                                    reader
                                        .read_record(at, &cwd, &id, trusted)
                                        .await
                                        .map(|events| (version, events))
                                        .map_err(|e| e.to_string())
                                };
                                read_unless_removed(read, gone, || reader.forget_record(&cwd, &id))
                                    .await
                            })
                        };
                        // A read this open joined still holds if the record's
                        // version is the one it was read at. One that failed
                        // is reported as it is, without looking again; a
                        // version that cannot be taken now is a change.
                        let still_current = async |read: &RecordReadResult| {
                            if read.is_err() {
                                return true;
                            }
                            let (adapter, cwd, id) =
                                (Arc::clone(&adapter), row.cwd.clone(), backend_id.clone());
                            let check = move || {
                                tokio::spawn(async move {
                                    adapter
                                        .record_version(transport, &cwd, &id)
                                        .await
                                        .map_err(|e| e.to_string())
                                })
                            };
                            // A check that began before this open may predate a
                            // change, so a joiner takes the next one (`false`).
                            // The open's own timeout around this check bounds it
                            // and leaves the check running for the next open; one
                            // here too could run out first and read again, to
                            // stall on the same disk.
                            let unbounded = Duration::MAX;
                            match read_once(&handle.version_check, unbounded, check, async |_| {
                                false
                            })
                            .await
                            {
                                Some(Ok(now)) => still_holds(read, now.as_deref()),
                                Some(Err(_)) | None => false,
                            }
                        };
                        read_once(
                            &handle.record_read,
                            handle.limits.record_read,
                            start,
                            still_current,
                        )
                        .await
                        .map(|read| read.map(|(_, events)| events))
                        .unwrap_or_else(|| {
                            Err(format!(
                                "it is still being read after {:?}, or the read failed",
                                handle.limits.record_read
                            ))
                        })
                    }
                    None => Err(format!("host {} cannot be reached", row.host_id)),
                };
                // A record that cannot be read is something the user should
                // see, in the session, rather than a refused subscription.
                read.unwrap_or_else(|e| {
                    tracing::warn!(session = %row.id, error = %e, "could not read the session record");
                    Arc::new(vec![RecordEvent {
                        message_id: None,
                        ts: Some(now_rfc3339()),
                        backend_version: None,
                        event: Event::Error(ErrorEvent {
                            code: ErrorCode::Transport,
                            message: format!("the session's history could not be read: {e}"),
                            recoverable: true,
                            action: None,
                        }),
                    }])
                })
            }
        };
        // Read from its original, a fork's conversation stops where it did,
        // and is gone with that record.
        let record = match &row.forked_through {
            Some(last) if source != row.backend_session_id && record.is_empty() => {
                Arc::new(vec![RecordEvent {
                    message_id: Some(last.clone()),
                    ts: Some(now_rfc3339()),
                    backend_version: None,
                    event: Event::Error(ErrorEvent {
                        code: ErrorCode::Transport,
                        message: "this fork's conversation was in the session it was forked \
                                  from, and that session's record is gone"
                            .into(),
                        recoverable: false,
                        action: None,
                    }),
                }])
            }
            Some(last) if source != row.backend_session_id => up_to(record, last),
            _ => record,
        };
        // Turns taken elsewhere may have changed its title too.
        if let (Some(backend_id), Some(transport)) = (source, transport_for(&row.host_id)) {
            apply_summary(
                handle,
                &self.tiles,
                adapter,
                transport,
                row.cwd.clone(),
                backend_id,
            )
            .await;
        }
        let (mut view, mut events) = View::open(&row.id, &row.backend, None, &record);
        if let Some((fact, ts)) = lock(&handle.ending).clone() {
            events.extend(view.lifecycle(&fact, &ts));
        }
        self.addresses.name_senders(&mut events);
        Ok((view, events))
    }
}

/// Reads the session's title, creation time, settings and last activity
/// from its record, keeping
/// what was known when the record has none or cannot be read. One read at
/// a time per session ([`read_once`]).
async fn apply_summary(
    handle: &Handle,
    tiles: &TileHub,
    adapter: Arc<dyn Adapter>,
    transport: Arc<dyn Transport>,
    cwd: String,
    backend_id: String,
) {
    let gone = handle.when_gone();
    // Nothing is read for a session that is gone.
    let Some(row) = handle.stored_row() else {
        return;
    };
    // A fork with no record of its own was given its original's to read for
    // the conversation. What that record says of its title and first time is
    // the original's, and changes with it. The look found no record under
    // the fork's own id (FLOW-RESUME-SESSION-R33).
    if row.forked_from.as_deref() == Some(backend_id.as_str()) {
        if take_record_look(&mut lock(&handle.presented), false) {
            send_current_tile(tiles, handle);
        }
        return;
    }
    // The titles taken so far are noted as the read begins, under the lock
    // every other title is taken under: one taken after this is newer than
    // what the read finds.
    let start = || {
        let titles_taken = lock(&handle.presented).titles_taken;
        tokio::spawn(async move {
            let read = adapter.summarize_record(transport, &cwd, &backend_id);
            let summary =
                read_unless_removed(read, gone, || adapter.forget_record(&cwd, &backend_id))
                    .await
                    .map_err(|e| e.to_string());
            (titles_taken, summary)
        })
    };
    // A summary is small and the adapter keeps them by the record's state,
    // so a joiner simply reads again.
    match read_once(&handle.summary_read, SUMMARY_READ, start, async |_| false).await {
        Some((titles_taken, Ok(Some(summary)))) => {
            // Whether the session is live is asked as the summary is taken,
            // not before the read: a read can outlast its going live and a
            // turn's end, whose time must stand (PROTO-CORE-API-R75). A turn
            // cannot both start and end between this and the next line.
            let live = handle.live().is_some();
            let changed = {
                let mut presented = lock(&handle.presented);
                let found = take_record_look(&mut presented, true);
                presented.take_summary(summary, live, &handle.id, titles_taken) || found
            };
            if changed {
                send_current_tile(tiles, handle);
            }
        }
        // No record under the session's own id: the backend's own tools
        // find nothing under it yet, or any more (FLOW-RESUME-SESSION-R33).
        Some((_, Ok(None))) => {
            if take_record_look(&mut lock(&handle.presented), false) {
                send_current_tile(tiles, handle);
            }
        }
        Some((_, Err(e))) => {
            tracing::warn!(session = %handle.id, error = %e, "could not read the session record's summary");
        }
        None => {
            tracing::warn!(session = %handle.id, "reading the session record's summary took too long");
        }
    }
}

/// Whether `text` has the shape of an RFC 3339 UTC time:
/// `YYYY-MM-DDTHH:MM:SS`, an optional fraction, then `Z`. That is the form
/// Core issues, so session times sort as text the way they sort as times.
pub(super) fn is_rfc3339(text: &str) -> bool {
    let bytes = text.as_bytes();
    let digits = |range: std::ops::Range<usize>| {
        bytes
            .get(range)
            .is_some_and(|d| d.iter().all(u8::is_ascii_digit))
    };
    let at = |i: usize, c: u8| bytes.get(i) == Some(&c);
    if !(digits(0..4)
        && at(4, b'-')
        && digits(5..7)
        && at(7, b'-')
        && digits(8..10)
        && at(10, b'T')
        && digits(11..13)
        && at(13, b':')
        && digits(14..16)
        && at(16, b':')
        && digits(17..19))
    {
        return false;
    }
    let mut rest = &text[19..];
    if let Some(fraction) = rest.strip_prefix('.') {
        let end = fraction
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(fraction.len());
        if end == 0 {
            return false;
        }
        rest = &fraction[end..];
    }
    rest == "Z"
}

/// Takes what a look at the session's own record found, and answers whether
/// that changes the backend id Core carries, which every tile carries
/// (FLOW-RESUME-SESSION-R33, R20). For an id the backend named it never
/// does, so the tile it would send says nothing new; sending it anyway is
/// harmless, and keeps this from needing the row.
fn take_record_look(presented: &mut Presented, found: bool) -> bool {
    let changed = presented.record_found != found;
    presented.record_found = found;
    changed
}

/// Reads session `row`'s summary (title, creation time, settings, last
/// activity) from the record that
/// holds its conversation ([`record_id`]), and with it looks for the
/// session's own record (FLOW-RESUME-SESSION-R19).
pub(super) async fn read_summary(
    store: &Store,
    handle: &Handle,
    tiles: &TileHub,
    adapter: Arc<dyn Adapter>,
    transport: Arc<dyn Transport>,
    row: SessionRow,
) {
    let read = Arc::clone(&transport);
    if let Some(id) = record_id(store, handle, Arc::clone(&adapter), read, &row).await {
        apply_summary(handle, tiles, adapter, transport, row.cwd, id).await;
    }
}

/// The version of the record under `own`, session `handle`'s own id, in
/// folder `cwd`: `Ok(None)` when there is none. `None` when the look took
/// longer than the record read's limit, or failed. One look at a time per
/// session: on a disk that stops answering, each list and each resume joins
/// the look still running rather than leave another behind, then looks
/// again, since the record may have changed since that look began.
pub(super) async fn look_at_own_record(
    handle: &Handle,
    adapter: Arc<dyn Adapter>,
    transport: Arc<dyn Transport>,
    cwd: &str,
    own: &str,
) -> Option<Result<Option<String>, String>> {
    let (cwd, id) = (cwd.to_string(), own.to_string());
    let look = move || {
        tokio::spawn(async move {
            adapter
                .record_version(transport, &cwd, &id)
                .await
                .map_err(|e| e.to_string())
        })
    };
    read_once(
        &handle.own_record_look,
        handle.limits.record_read,
        look,
        async |_| false,
    )
    .await
}

/// Whose record holds session `row`'s conversation: its own, or for a fork
/// the backend has not written a record for yet (it does with the first
/// message), its original's. A record that can't be looked at counts as its
/// own, which then says what is wrong with it. A fork found to have a record
/// has no more use for its original's, so the link goes (FLOW-FORK-SESSION-R09).
async fn record_id(
    store: &Store,
    handle: &Handle,
    adapter: Arc<dyn Adapter>,
    transport: Arc<dyn Transport>,
    row: &SessionRow,
) -> Option<String> {
    let own = row.backend_session_id.clone()?;
    let Some(original) = &row.forked_from else {
        return Some(own);
    };
    match look_at_own_record(handle, adapter, transport, &row.cwd, &own).await {
        Some(Ok(None)) => Some(original.clone()),
        Some(Ok(Some(_))) => {
            match store.clear_fork_link(handle.id.clone()).await {
                Ok(()) => {
                    let change = RowChange::ForkLinkCleared;
                    handle.admission.wrote(&handle.id, change);
                }
                Err(e) => {
                    tracing::warn!(session = %handle.id, error = %e, "could not forget the session a fork was copied from");
                }
            }
            Some(own)
        }
        _ => Some(own),
    }
}

/// The events of `record` up to and including those of message `last`, all
/// of them when it holds no such message.
fn up_to(record: Arc<Vec<RecordEvent>>, last: &str) -> Arc<Vec<RecordEvent>> {
    match record
        .iter()
        .rposition(|event| event.message_id.as_deref() == Some(last))
    {
        Some(at) => Arc::new(record[..=at].to_vec()),
        None => record,
    }
}
