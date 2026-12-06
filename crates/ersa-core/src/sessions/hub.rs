//! The subscriber hub: a session's open view, the events it holds, and the
//! subscriptions that replay them and forward live ones to a connection.

use super::*;

/// How many events may wait for one subscriber before it counts as unable
/// to keep up. Streaming text produces many small events, so this is
/// generous; a client further behind than this is disconnected.
const SUBSCRIBER_QUEUE: usize = 4096;

/// How many events a replay sends before it looks again for whether the
/// subscription is still wanted.
const REPLAY_PAGE: usize = 500;

/// The most bytes of event lines one open view holds. A long live session
/// with streaming replies emits a great many events; a client that asks for
/// ones older than these starts from the oldest held, as `first_seq` in the
/// subscribe answer says.
const MAX_VIEW_BYTES: usize = 64 * 1024 * 1024;

/// The session's open view, and who receives its events.
#[derive(Default)]
pub(super) struct Hub {
    /// `None` until the session is opened in this Core, and again once
    /// nobody reads a session Core is not running.
    pub(super) view: Option<View>,
    /// The open view's identity, which `session.subscribe` answers with: a
    /// client that sees it change knows the events it holds belong to
    /// another view, and starts over.
    view_id: String,
    /// The view's events still held, as notification lines:
    /// `events[seq - first_seq]`. Only the latest [`MAX_VIEW_BYTES`] are held.
    events: VecDeque<Arc<Published>>,
    /// The `seq` of the first event held.
    pub(super) first_seq: u64,
    /// Bytes of notification lines held.
    held_bytes: usize,
    pub(super) subscribers: HashMap<u64, Subscriber>,
    next_subscriber: u64,
}

impl Hub {
    /// The `seq` of the last event handed to subscribers; `None` before the
    /// first.
    pub(super) fn last_seq(&self) -> Option<u64> {
        (self.first_seq + self.events.len() as u64).checked_sub(1)
    }

    /// Holds a published event, letting the oldest go past
    /// [`MAX_VIEW_BYTES`] (the latest is always held).
    fn hold(&mut self, event: Arc<Published>) {
        self.hold_within(event, MAX_VIEW_BYTES);
    }

    pub(super) fn hold_within(&mut self, event: Arc<Published>, max_bytes: usize) {
        self.held_bytes += event.line.len();
        self.events.push_back(event);
        while self.held_bytes > max_bytes && self.events.len() > 1 {
            if let Some(old) = self.events.pop_front() {
                self.held_bytes -= old.line.len();
                self.first_seq += 1;
            }
        }
    }

    /// Makes `view`, whose events so far are `events`, the open view, under a
    /// new identity.
    pub(super) fn install(&mut self, session_id: &str, view: View, events: &[Envelope]) {
        self.view = Some(view);
        self.view_id = persistence::new_id("v");
        self.events.clear();
        self.first_seq = 0;
        self.held_bytes = 0;
        for event in events {
            self.hold(Arc::new(published(session_id, event)));
        }
    }

    /// Lets the view and its events go.
    pub(super) fn close(&mut self) {
        self.view = None;
        self.view_id.clear();
        self.events = VecDeque::new();
        self.first_seq = 0;
        self.held_bytes = 0;
    }
}

/// What `session.subscribe` answers with.
#[derive(Debug, Clone)]
pub struct Subscribed {
    /// The seq of the last event so far; `None` before the first.
    pub last_seq: Option<u64>,
    /// The identity of the view the subscription reads.
    pub view: String,
    /// The first event the view still holds, when it no longer holds them
    /// all from 0.
    pub first_seq: Option<u64>,
}

pub(super) struct Subscriber {
    pub(super) events: mpsc::Sender<Arc<Published>>,
    /// Set when the hub dropped this subscriber for falling behind.
    pub(super) overflowed: Arc<AtomicBool>,
    /// Closes the subscriber's connection. Raised by the hub itself when it
    /// drops the subscriber: the forwarding task may be parked waiting on a
    /// client that stopped reading, and would never notice.
    pub(super) kick: Kick,
}

/// One event as subscribers receive it: already a notification line.
pub(super) struct Published {
    pub(super) seq: u64,
    pub(super) line: String,
}

impl SessionManager {
    /// Subscribes a connection to a session's events from `from_seq` on
    /// (PROTO-CORE-API-R14), opening the session's view first when it needs
    /// one (see the module's notes). `transport_for` reaches a host, to read
    /// the session record there. Returns the subscription, which stops when
    /// dropped, and what the subscribe answer says.
    ///
    /// A request from before the first event the view holds starts there
    /// instead, and the answer says so (`first_seq`).
    ///
    /// Nothing is sent until [`Subscription::start`], so the caller can put
    /// its response on the connection first.
    pub async fn subscribe(
        &self,
        id: &str,
        from_seq: u64,
        transport_for: impl Fn(&str) -> Option<Arc<dyn Transport>>,
        outbound: mpsc::Sender<String>,
        kick: Kick,
    ) -> Result<(Subscription, Subscribed), SessionError> {
        let handle = self.handle(id)?;
        // A session Core is not running gets a fresh view when it has none,
        // or when a client starts from the beginning with nobody else
        // reading (so turns taken elsewhere show). A live view is never
        // replaced.
        let wants_view = |hub: &Hub, live: bool| {
            !live && (hub.view.is_none() || (from_seq == 0 && hub.subscribers.is_empty()))
        };
        let (events_tx, events_rx) = mpsc::channel(SUBSCRIBER_QUEUE);
        let overflowed = Arc::new(AtomicBool::new(false));
        let subscriber = Subscriber {
            events: events_tx,
            overflowed: Arc::clone(&overflowed),
            kick: Arc::clone(&kick),
        };
        let mut opened: Option<(View, Vec<Envelope>)> = None;
        let mut installed = false;
        let mut subscriber = Some(subscriber);
        let (subscriber, subscribed, backlog) = loop {
            {
                let mut hub = lock(&handle.hub);
                let live = handle.live().is_some();
                // A run with no view has nothing to register on, and no view
                // comes until the run ends: answered at once rather than
                // waiting for that (PROTO-CORE-API-R173). Nothing leaves a
                // run without one (PROTO-AGENT-EVENTS-R27).
                if live && hub.view.is_none() {
                    return Err(SessionError::Internal(format!(
                        "session {} is running with no view of it",
                        handle.id
                    )));
                }
                // A view just opened goes in only if it is still wanted: a
                // client that subscribed to the open one meanwhile keeps it.
                if let Some((view, events)) = opened.take()
                    && wants_view(&hub, live)
                {
                    hub.install(&handle.id, view, &events);
                    installed = true;
                }
                // Registered and the backlog taken under one lock, the lock
                // the pipeline publishes under: every event up to `last_seq`
                // is in the backlog, and every later one will arrive on the
                // queue. That split is what makes the stream gap-free and
                // duplicate-free.
                if hub.view.is_some() && (installed || !wants_view(&hub, live)) {
                    let subscriber = subscriber.take().expect("registered once");
                    break register(&mut hub, subscriber, from_seq);
                }
            }
            // Opened outside the hub's lock, one opening at a time: it is
            // the session's exclusive operation.
            let _exclusive = self.exclusive(&handle.id).await?;
            if handle.live().is_some() || !wants_view(&lock(&handle.hub), false) {
                continue;
            }
            opened = Some(self.open_view(&handle, &transport_for).await?);
        };
        if installed {
            send_current_tile(&self.tiles, &handle);
        }
        let first_seq = subscribed.first_seq.unwrap_or(0).max(from_seq);
        let (go_tx, go_rx) = oneshot::channel();
        let task = tokio::spawn(forward(Forward {
            from_seq: first_seq,
            backlog,
            live: events_rx,
            outbound,
            overflowed,
            go: go_rx,
        }));
        let subscription = Subscription {
            handle: Arc::downgrade(&handle),
            subscriber,
            task: task.abort_handle(),
            go: Some(go_tx),
        };
        Ok((subscription, subscribed))
    }
}

/// How many titles the session's live stream has announced so far, as its
/// projector counts them; `None` before any.
pub(super) fn announcements(handle: &Handle) -> Option<u64> {
    announced(&lock(&handle.hub))
}

pub(super) fn announced(hub: &Hub) -> Option<u64> {
    hub.view
        .as_ref()
        .and_then(|view| view.announced_title())
        .map(|(count, _)| count)
}

/// Registers `subscriber` on the hub's open view and takes its backlog from
/// `from_seq` (or the first event held, if later).
pub(super) fn register(
    hub: &mut Hub,
    subscriber: Subscriber,
    from_seq: u64,
) -> (u64, Subscribed, Vec<Arc<Published>>) {
    let id = hub.next_subscriber;
    hub.next_subscriber += 1;
    hub.subscribers.insert(id, subscriber);
    let skip = usize::try_from(from_seq.saturating_sub(hub.first_seq)).unwrap_or(usize::MAX);
    let backlog = hub.events.iter().skip(skip).cloned().collect();
    let subscribed = Subscribed {
        last_seq: hub.last_seq(),
        view: hub.view_id.clone(),
        first_seq: (hub.first_seq > 0).then_some(hub.first_seq),
    };
    (id, subscribed, backlog)
}

/// Adds new events to the view's list and offers them to every subscriber.
/// A subscriber whose queue is full is dropped, never waited for: one slow
/// client must not stall the session for everyone else.
pub(super) fn publish(hub: &mut Hub, session_id: &str, events: &[Envelope]) {
    if events.is_empty() {
        return;
    }
    let published: Vec<Arc<Published>> = events
        .iter()
        .map(|event| Arc::new(published(session_id, event)))
        .collect();
    for event in &published {
        hub.hold(Arc::clone(event));
    }
    hub.subscribers.retain(|_, subscriber| {
        for event in &published {
            match subscriber.events.try_send(Arc::clone(event)) {
                Ok(()) => {}
                Err(mpsc::error::TrySendError::Full(_)) => {
                    subscriber.overflowed.store(true, Ordering::SeqCst);
                    subscriber.kick.send_replace(true);
                    return false;
                }
                Err(mpsc::error::TrySendError::Closed(_)) => return false,
            }
        }
        true
    });
}

/// An event as a `session.event` notification line.
fn published(session_id: &str, event: &Envelope) -> Published {
    let params = SessionEventParams {
        session_id: session_id.to_string(),
        event: event.clone(),
    };
    Published {
        seq: event.seq,
        line: notification_line("session.event", &params),
    }
}

// -- Subscriptions -------------------------------------------------------------

/// One connection's subscription to one session. Dropping it stops it.
pub struct Subscription {
    handle: Weak<Handle>,
    subscriber: u64,
    task: AbortHandle,
    go: Option<oneshot::Sender<()>>,
}

impl Subscription {
    /// Lets events flow, once the subscribe response is on the connection.
    pub fn start(&mut self) {
        if let Some(go) = self.go.take() {
            let _ = go.send(());
        }
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        self.task.abort();
        if let Some(handle) = self.handle.upgrade() {
            lock(&handle.hub).subscribers.remove(&self.subscriber);
            // The last reader of a session Core is not running: its view
            // goes, and is projected afresh when it is opened again.
            handle.close_if_idle();
        }
    }
}

struct Forward {
    from_seq: u64,
    /// The events from `from_seq` already in the view when the subscription
    /// began; later ones arrive on `live`.
    backlog: Vec<Arc<Published>>,
    live: mpsc::Receiver<Arc<Published>>,
    outbound: mpsc::Sender<String>,
    overflowed: Arc<AtomicBool>,
    go: oneshot::Receiver<()>,
}

/// Replays, then forwards live events, to one connection. This task, not
/// the pipeline, waits for the client: `outbound.send` waits for room in
/// the connection's write queue.
async fn forward(task: Forward) {
    let Forward {
        from_seq,
        backlog,
        mut live,
        outbound,
        overflowed,
        go,
    } = task;
    // Dropped unsent: the subscribe response never went out.
    if go.await.is_err() {
        return;
    }

    let mut next = from_seq;
    for page in backlog.chunks(REPLAY_PAGE) {
        if overflowed.load(Ordering::SeqCst) {
            // Dropped meanwhile for falling behind; the hub closed the
            // connection.
            return;
        }
        for event in page {
            if outbound.send(event.line.clone()).await.is_err() {
                return;
            }
            next = event.seq + 1;
        }
    }

    loop {
        tokio::select! {
            event = live.recv() => match event {
                Some(event) if event.seq < next => {}
                Some(event) => {
                    if outbound.send(event.line.clone()).await.is_err() {
                        return;
                    }
                }
                None => break,
            },
            // The connection is gone; nothing to forward to.
            () = outbound.closed() => return,
        }
    }
    // Ended because the hub dropped this subscriber: when the client fell
    // behind, the hub has already closed its connection.
}
