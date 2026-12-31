//! The tile feed: `session.tile` and `session.send_progress` notifications,
//! the latest per session for each attached connection, and the
//! notifications sent to all (PROTO-CORE-API, Transport and framing).

use super::*;

/// Sends the session's tile as it now is.
pub(super) fn send_current_tile(tiles: &TileHub, handle: &Handle) {
    send_tile(tiles, handle, &handle.state_and_tile().1);
}

/// Sends a session's tile with its last activity, title, date created, model
/// and permission mode, which every tile carries as `session.list` has them. None is sent for a
/// session that is gone.
pub(super) fn send_tile(tiles: &TileHub, handle: &Handle, tile: &Tile) {
    let Some(row) = handle.stored_row() else {
        return;
    };
    let presented = lock(&handle.presented).clone();
    // As `session.list` has it, so a window that already has the session
    // learns an id Core comes to carry, or stops carrying (FLOW-RESUME-SESSION-R20).
    let backend_session_id = handle.carried_backend_id(&row, &presented);
    let created_at = presented.date_created();
    let listed = settings::listed(&row, &presented.recorded, &presented.reported);
    // Every tile carries the title, the date created, the model and the
    // permission mode, so a coalesced tile never loses a change to one
    // (PROTO-CORE-API-R83, R105, R203).
    let params = SessionTileParams {
        session_id: handle.id.clone(),
        tile: tile.clone(),
        last_activity_at: presented.last_activity_at,
        title: presented.title,
        created_at,
        backend_session_id,
        model: listed.model,
        permission_mode: listed.permission_mode,
    };
    tiles.publish(
        &handle.id,
        Latest::Tile,
        notification_line("session.tile", &params),
    );
}

/// Hands `session.tile` and `session.send_progress` notifications to every
/// attached connection, keeping only the latest per session (and kind) for
/// each: a tile is the whole state,
/// so a connection busy with a long replay gets the newest one when it is
/// ready, never a backlog, and is never closed for it.
///
/// It also hands every attached connection each notification sent to all,
/// such as `backend.sign_in_ended`, once and in order, never coalesced. A
/// connection that has [`TO_ALL_WAITING`] of them not yet taken cannot
/// keep up, and is closed (PROTO-CORE-API, Transport and framing).
#[derive(Default)]
pub(super) struct TileHub {
    inboxes: Mutex<Vec<Weak<TileInbox>>>,
}

/// How many notifications sent to all may wait for one connection before
/// Core closes it as one that cannot keep up. They come at the pace of a
/// person signing in, so a connection this far behind is not reading at all.
const TO_ALL_WAITING: usize = 64;

struct TileInbox {
    /// The newest line of each kind per session not yet taken.
    latest: Mutex<HashMap<(String, Latest), Arc<String>>>,
    /// The notifications sent to all not yet taken, in the order sent.
    to_all: Mutex<VecDeque<Arc<String>>>,
    ready: Notify,
    /// Closes the connection, when it cannot keep up with them.
    kick: Kick,
}

impl TileHub {
    pub(super) fn feed(&self, kick: Kick) -> TileFeed {
        let inbox = Arc::new(TileInbox {
            latest: Mutex::default(),
            to_all: Mutex::default(),
            ready: Notify::new(),
            kick,
        });
        lock(&self.inboxes).push(Arc::downgrade(&inbox));
        TileFeed { inbox }
    }

    /// Hands `line` once to every connection attached now, after any
    /// notification sent to all it has not taken yet. A connection with
    /// [`TO_ALL_WAITING`] waiting already is closed instead and
    /// forgotten.
    pub(super) fn send_to_all(&self, line: String) {
        let line = Arc::new(line);
        lock(&self.inboxes).retain(|inbox| {
            let Some(inbox) = inbox.upgrade() else {
                return false;
            };
            let mut to_all = lock(&inbox.to_all);
            if to_all.len() >= TO_ALL_WAITING {
                drop(to_all);
                tracing::warn!("closing a connection that is not reading what Core sends it");
                inbox.kick.send_replace(true);
                return false;
            }
            to_all.push_back(Arc::clone(&line));
            drop(to_all);
            // Stores a permit when nobody waits, so a wake is never lost.
            inbox.ready.notify_one();
            true
        });
    }

    /// Drops any tile or send progress for `session_id` not yet taken, for a
    /// removed session.
    pub(super) fn forget(&self, session_id: &str) {
        self.forget_one(session_id, Latest::Tile);
        self.forget_one(session_id, Latest::SendProgress);
    }

    /// Drops the session's line of one kind not yet taken.
    pub(super) fn forget_one(&self, session_id: &str, kind: Latest) {
        let key = (session_id.to_string(), kind);
        for inbox in lock(&self.inboxes).iter().filter_map(Weak::upgrade) {
            lock(&inbox.latest).remove(&key);
        }
    }

    /// Drops `line`, which [`TileHub::publish`] returned, from every
    /// connection that has not taken it yet; a newer line of the session
    /// that took its place stays.
    pub(super) fn withdraw(&self, session_id: &str, kind: Latest, line: &Arc<String>) {
        let key = (session_id.to_string(), kind);
        for inbox in lock(&self.inboxes).iter().filter_map(Weak::upgrade) {
            let mut latest = lock(&inbox.latest);
            if latest.get(&key).is_some_and(|kept| Arc::ptr_eq(kept, line)) {
                latest.remove(&key);
            }
        }
    }

    /// Hands `line` to every connection, in place of any line of the same
    /// session and kind not yet taken; returns it, for [`TileHub::withdraw`].
    pub(super) fn publish(&self, session_id: &str, kind: Latest, line: String) -> Arc<String> {
        let line = Arc::new(line);
        let mut inboxes = lock(&self.inboxes);
        // A connection that has gone dropped its feed; forget its inbox.
        inboxes.retain(|inbox| {
            let Some(inbox) = inbox.upgrade() else {
                return false;
            };
            lock(&inbox.latest).insert((session_id.to_string(), kind), Arc::clone(&line));
            // Stores a permit when nobody waits, so a wake is never lost.
            inbox.ready.notify_one();
            true
        });
        line
    }
}

/// The kinds of notification the hub keeps only the newest of, per session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum Latest {
    Tile,
    SendProgress,
}

/// One connection's view of tile changes.
pub struct TileFeed {
    inbox: Arc<TileInbox>,
}

impl TileFeed {
    /// Waits until at least one line is waiting to be taken.
    pub async fn ready(&self) {
        loop {
            if !lock(&self.inbox.to_all).is_empty() || !lock(&self.inbox.latest).is_empty() {
                return;
            }
            // A publish stores a permit when nobody waits, so a line put in
            // between the look and this wait still wakes it.
            self.inbox.ready.notified().await;
        }
    }

    /// Takes one waiting line, if there is one, and hands it to `queue`,
    /// which must queue it on the connection without waiting: the oldest
    /// notification sent to all first, else the newest line of some
    /// session. `queue` runs under the lock [`TileHub::withdraw`] takes, so a line is either
    /// still here, where a withdrawal reaches it, or already queued on the
    /// connection ahead of anything queued after the withdrawal. Says
    /// whether there was a line.
    pub fn take(&mut self, queue: impl FnOnce(Arc<String>)) -> bool {
        if let Some(line) = lock(&self.inbox.to_all).pop_front() {
            queue(line);
            return true;
        }
        let mut latest = lock(&self.inbox.latest);
        let Some(key) = latest.keys().next().cloned() else {
            return false;
        };
        let line = latest.remove(&key).expect("the key was just found");
        queue(line);
        true
    }
}

pub(super) fn notification_line(method: &str, params: &impl serde::Serialize) -> String {
    let notification = Notification::new(method, params).expect("notification params serialize");
    serde_json::to_string(&notification).expect("notifications serialize")
}
