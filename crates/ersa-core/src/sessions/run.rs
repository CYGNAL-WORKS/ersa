//! One run of a session's backend: what the run shares ([`Live`]), the
//! sink the adapter records into, the session task, and the pipeline (see
//! the session manager's notes).

use super::*;

/// The most raw lines the pipeline projects in one go, before it hands the
/// events on.
const BATCH: usize = 256;

/// What a running session shares between its tasks and the requests that
/// drive it.
pub(super) struct Live {
    pub(super) sink: Arc<CoreSink>,
    pub(super) started: watch::Receiver<Started>,
    /// Raised by a stop that arrives while the backend is still starting.
    pub(super) cancel: watch::Sender<bool>,
    /// The pipeline's progress, for `session.send` to wait on.
    pub(super) progress: watch::Receiver<Progress>,
    /// Becomes true once the session has ended and its last line is projected.
    pub(super) finished: watch::Receiver<bool>,
}

/// Where the adapter's start is.
#[derive(Clone)]
pub(super) enum Started {
    Pending,
    Ready(Arc<dyn AdapterSession>),
    /// It failed, or the session has ended since.
    Gone,
}

#[derive(Debug, Clone, Copy, Default)]
pub(super) struct Progress {
    /// Raw lines projected so far, which is also the index of the next one.
    pub(super) lines: u64,
    pub(super) turn: u32,
    /// The backend holds messages behind its running turn, which are not
    /// projected until it takes them in (PROTO-CORE-API-R81).
    pub(super) holding: bool,
}

impl Live {
    /// The adapter's session, once it is ready.
    pub(super) fn ready(&self) -> Option<Arc<dyn AdapterSession>> {
        match &*self.started.borrow() {
            Started::Ready(session) => Some(Arc::clone(session)),
            _ => None,
        }
    }

    /// Waits until the backend is ready, for a request that needs it.
    pub(super) async fn wait_ready(&self) -> Result<Arc<dyn AdapterSession>, SessionError> {
        let mut started = self.started.clone();
        let ready = tokio::time::timeout(
            START_WAIT,
            started.wait_for(|s| !matches!(s, Started::Pending)),
        )
        .await;
        match ready {
            Ok(Ok(started)) => match &*started {
                Started::Ready(session) => Ok(Arc::clone(session)),
                _ => Err(not_running()),
            },
            Ok(Err(_)) => Err(not_running()),
            Err(_) => Err(SessionError::InvalidState(
                "the session is still starting; try again shortly".into(),
            )),
        }
    }
}

impl SessionManager {
    /// Starts the session's tasks; its view must be open. The handle is live
    /// when this returns.
    pub(super) fn launch(
        &self,
        handle: Arc<Handle>,
        adapter: Arc<dyn Adapter>,
        transport: Arc<dyn Transport>,
        config: SessionConfig,
        backend_version: String,
        launched: Launched,
    ) -> Result<(), Refusal> {
        let (fed_tx, fed_rx) = mpsc::unbounded_channel();
        let sink = Arc::new(CoreSink::new(
            &handle.id,
            Arc::clone(&self.app_log),
            Arc::clone(&self.admission),
            Arc::clone(&handle.raw_next),
            fed_tx,
            harness_tools::Server::new(
                &handle.id,
                adapter.harness_needs(),
                adapter.title_rules().is_some(),
                self.harness_reach.clone(),
            ),
        ));
        let (started_tx, started_rx) = watch::channel(Started::Pending);
        // Counted from the run's first line, so a run that has written no
        // line yet has projected every one it wrote.
        let (progress_tx, progress_rx) = watch::channel(Progress {
            lines: handle.raw_next.load(Ordering::SeqCst),
            ..Progress::default()
        });
        let (finished_tx, finished_rx) = watch::channel(false);
        let live = Arc::new(Live {
            sink: Arc::clone(&sink),
            started: started_rx,
            cancel: watch::Sender::new(false),
            progress: progress_rx,
            finished: finished_rx,
        });
        // Admission's last word on the start: refused once Core is closing,
        // and in a folder a removal holds. Admitted, the run is recorded
        // there, with `live` attached to it in that step, until
        // `run_session` lets go of it: from that step whoever looks for the
        // session's backend finds it, shutdown included. A new session's
        // handle is attached in that step too.
        let run_s: Arc<Live> = Arc::clone(&live);
        let attached: Attached = run_s;
        let run = match &launched {
            Launched::New { .. } => {
                let first: Arc<Handle> = Arc::clone(&handle);
                self.admission.launch_new(&handle.id, first, attached)?
            }
            Launched::Resumed { .. } => self.admission.launch(&handle.id, attached)?,
        };

        let pipeline = tokio::spawn(run_pipeline(Pipeline {
            store: self.store.clone(),
            handle: Arc::clone(&handle),
            fed: fed_rx,
            progress: progress_tx,
            tiles: self.tiles.clone(),
            adapter: Arc::clone(&adapter),
            transport: Arc::clone(&transport),
            holds: self.holds.clone(),
            addresses: Arc::clone(&self.addresses),
        }));
        tokio::spawn(run_session(SessionTask {
            store: self.store.clone(),
            handle,
            live,
            adapter,
            transport,
            config,
            backend_version,
            launched,
            started: started_tx,
            finished: finished_tx,
            pipeline,
            holds: self.holds.clone(),
            tiles: self.tiles.clone(),
            run,
        }));
        Ok(())
    }
}

/// Asks a live session to stop without waiting: marks the stop as the
/// user's, interrupts a start in progress, and stops a ready backend.
pub(super) fn begin_stop(live: &Arc<Live>) {
    live.sink.stop_requested.store(true, Ordering::SeqCst);
    live.cancel.send_replace(true);
    if let Some(session) = live.ready() {
        let id = live.sink.session_id.clone();
        tokio::spawn(async move {
            if let Err(e) = session.stop().await {
                tracing::warn!(session = %id, error = %e, "stopping the backend failed");
            }
        });
    }
}

pub(super) async fn wait_finished(live: &Live, timeout: Duration) -> Result<(), SessionError> {
    let mut finished = live.finished.clone();
    match tokio::time::timeout(timeout, finished.wait_for(|done| *done)).await {
        // `Err` inside: the session task is gone, which means it finished.
        Ok(_) => Ok(()),
        Err(_) => Err(SessionError::Internal(format!(
            "the backend did not stop within {timeout:?}"
        ))),
    }
}

// -- The sink ------------------------------------------------------------------

/// What the sink queues for the pipeline, in the order it happened.
pub(super) enum Fed {
    /// A line that crossed the backend's stdio.
    Line(RawLine),
    /// One of Core's lifecycle facts, learnt at `ts`.
    Fact { fact: LifecycleFact, ts: String },
}

/// Core's side of `AdapterSink` for one live session.
pub(super) struct CoreSink {
    pub(super) session_id: String,
    /// Where each lifecycle fact is written as the sink takes it in, before
    /// anything it describes can happen.
    app_log: Arc<AppLog>,
    /// Told that the run is ending, before the fact that says so is queued.
    admission: Arc<Admission>,
    inner: Mutex<SinkInner>,
    /// Set by `session.stop`: the exit that follows is the user's doing.
    stop_requested: AtomicBool,
    /// Becomes true when the adapter reports the process exit, even one held
    /// back because the start had not finished.
    exit_seen: watch::Sender<bool>,
    /// Becomes true when the fact that ends the session is queued.
    ended: watch::Sender<bool>,
    /// The harness tools server this run's backend reaches, answering as
    /// this session (PROTO-HARNESS-TOOLS-R16). Every run gets one: a new
    /// session's, a resumed one's and a fork's all start through
    /// [`SessionManager::launch`], which makes this sink.
    harness_tools: Arc<harness_tools::Server>,
}

tokio::task_local! {
    /// How many host lines the adapter recorded within one call that counts
    /// them ([`counting_host_lines`]). An adapter records each line before
    /// writing it, from within the call that writes it, so the count tells
    /// that call's refusal before writing from a write that may have reached
    /// the backend, whatever other requests write meanwhile.
    static HOST_LINES_WRITTEN: Arc<AtomicU64>;
}

/// Runs `call`, counting the host lines recorded within it in `written`.
pub(super) fn counting_host_lines<F: std::future::Future>(
    written: Arc<AtomicU64>,
    call: F,
) -> tokio::task::futures::TaskLocalFuture<Arc<AtomicU64>, F> {
    HOST_LINES_WRITTEN.scope(written, call)
}

struct SinkInner {
    /// The session's count of raw lines ([`Handle::raw_next`]), shared with
    /// the runs before and after this one. Only taken from under the sink's
    /// lock, so lines get their indices in the order they are recorded.
    next_index: Arc<AtomicU64>,
    /// `None` once Core has closed the sink, which ends the pipeline.
    fed: Option<mpsc::UnboundedSender<Fed>>,
    start_done: bool,
    /// An exit reported before the start finished, recorded when it does:
    /// the fact that ends the session must come last.
    deferred_exit: Option<io::Result<ProcessExit>>,
    /// The ending fact is in; nothing more from the adapter is recorded.
    ended: bool,
}

/// Why a start did not produce a running session.
pub(super) struct StartFailure {
    pub(super) message: String,
    pub(super) stopped_by_user: bool,
}

impl CoreSink {
    pub(super) fn new(
        session_id: &str,
        app_log: Arc<AppLog>,
        admission: Arc<Admission>,
        next_index: Arc<AtomicU64>,
        fed: mpsc::UnboundedSender<Fed>,
        harness_tools: harness_tools::Server,
    ) -> Self {
        CoreSink {
            session_id: session_id.to_string(),
            app_log,
            admission,
            inner: Mutex::new(SinkInner {
                next_index,
                fed: Some(fed),
                start_done: false,
                deferred_exit: None,
                ended: false,
            }),
            stop_requested: AtomicBool::new(false),
            exit_seen: watch::Sender::new(false),
            ended: watch::Sender::new(false),
            harness_tools: Arc::new(harness_tools),
        }
    }

    /// Queues `item`. Called with the lock held, so items follow the order
    /// of the calls. Unbounded, so this never blocks the adapter's read
    /// loop; the pipeline only projects, which keeps up with any backend.
    fn queue(inner: &mut SinkInner, item: Fed) {
        if let Some(fed) = &inner.fed {
            let _ = fed.send(item);
        }
    }

    /// Stamps and queues one line.
    fn push_line(inner: &mut SinkInner, dir: Direction, line: String) {
        let raw = RawLine {
            index: inner.next_index.fetch_add(1, Ordering::SeqCst),
            ts: now_rfc3339(),
            dir,
            line,
        };
        if dir == Direction::Host {
            // Counted for the adapter call recording it, when one counts.
            let _ = HOST_LINES_WRITTEN.try_with(|written| written.fetch_add(1, Ordering::SeqCst));
        }
        Self::queue(inner, Fed::Line(raw));
    }

    /// Writes a fact to the app log, then queues it. Written here rather
    /// than by the pipeline, so `process_started` is on disk before the
    /// process starts, and a crash just after still leaves the fact that
    /// startup repairs from.
    fn push_fact(&self, inner: &mut SinkInner, fact: LifecycleFact) {
        let ts = now_rfc3339();
        self.app_log.write(&self.session_id, &ts, &fact);
        Self::queue(inner, Fed::Fact { fact, ts });
    }

    fn record_fact(&self, fact: LifecycleFact) {
        self.push_fact(&mut lock(&self.inner), fact);
    }

    /// The session's task is letting go of the run: nothing ends it from
    /// here. Admission is told the run is ending if nothing said so yet (a
    /// pipeline that died with no exit), and an exit reported after this is
    /// ignored, so it is never taken for the end of a later run.
    pub(super) fn let_go(&self) {
        self.harness_tools.close();
        let mut inner = lock(&self.inner);
        if !inner.ended {
            inner.ended = true;
            self.admission.report(Report::RunEnding {
                session: self.session_id.clone(),
            });
        }
    }

    /// The index the next line will get.
    pub(super) fn next_index(&self) -> u64 {
        lock(&self.inner).next_index.load(Ordering::SeqCst)
    }

    fn exit_fact(&self, exit: io::Result<ProcessExit>) -> LifecycleFact {
        let (code, error) = match exit {
            Ok(exit) => (exit.code, None),
            Err(e) => (None, Some(e.to_string())),
        };
        LifecycleFact::ProcessExited {
            code,
            stopped_by_user: self.stop_requested.load(Ordering::SeqCst),
            error,
        }
    }

    /// The session task's report of how the start went. Records the fact
    /// that ends the session when the start failed, or when the process
    /// already exited while it was starting.
    pub(super) fn start_finished(&self, outcome: Result<(), StartFailure>) {
        let mut inner = lock(&self.inner);
        inner.start_done = true;
        let fact = match outcome {
            Ok(()) => match inner.deferred_exit.take() {
                Some(exit) => self.exit_fact(exit),
                None => return,
            },
            Err(failure) => LifecycleFact::StartFailed {
                message: failure.message,
                code: inner
                    .deferred_exit
                    .take()
                    .and_then(|exit| exit.ok())
                    .and_then(|exit| exit.code),
                stopped_by_user: failure.stopped_by_user,
            },
        };
        if inner.ended {
            return;
        }
        self.end_with(&mut inner, fact);
        drop(inner);
        self.ended.send_replace(true);
    }

    /// Queues `fact`, which ends the session. Admission is told the run is
    /// ending before the fact is queued: the pipeline may publish it at
    /// once, and a client that has seen `session.ended` must find the run
    /// ending, not running.
    fn end_with(&self, inner: &mut SinkInner, fact: LifecycleFact) {
        self.admission.report(Report::RunEnding {
            session: self.session_id.clone(),
        });
        self.push_fact(inner, fact);
        inner.ended = true;
    }

    /// Stops queueing, which ends the pipeline once it has projected what is
    /// already queued.
    fn close(&self) {
        lock(&self.inner).fed = None;
    }
}

impl AdapterSink for CoreSink {
    fn record(&self, dir: Direction, line: String) {
        let mut inner = lock(&self.inner);
        if inner.ended {
            // The adapter promised the exit comes after its last line.
            tracing::warn!(session = %self.session_id, "line recorded after the session ended; ignored");
            return;
        }
        Self::push_line(&mut inner, dir, line);
    }

    fn stderr_line(&self, line: String) {
        // Diagnostics, not protocol; trimmed so one huge line cannot flood
        // the log.
        let shown: String = line.chars().take(2000).collect();
        tracing::debug!(session = %self.session_id, stderr = %shown, "backend stderr");
    }

    fn harness_tools(&self) -> Option<Arc<dyn HarnessTools>> {
        let server: Arc<dyn HarnessTools> = self.harness_tools.clone();
        Some(server)
    }

    fn process_exited(&self, exit: io::Result<ProcessExit>) {
        let mut inner = lock(&self.inner);
        if inner.ended {
            return;
        }
        if inner.start_done {
            let fact = self.exit_fact(exit);
            self.end_with(&mut inner, fact);
            drop(inner);
            self.ended.send_replace(true);
        } else {
            inner.deferred_exit = Some(exit);
            drop(inner);
        }
        self.exit_seen.send_replace(true);
    }
}

// -- The session task ----------------------------------------------------------

/// Why Core starts a session's backend.
pub(super) enum Launched {
    /// A new session, or a fork with the operation that marks its original
    /// as being forked, let go once the start is over.
    New { forking: Option<Arc<UnderWay>> },
    /// A stopped session started again (FLOW-RESUME-SESSION), and when it
    /// is a fork made again, that operation, let go likewise.
    Resumed { forking: Option<Arc<UnderWay>> },
}

struct SessionTask {
    store: Store,
    handle: Arc<Handle>,
    live: Arc<Live>,
    adapter: Arc<dyn Adapter>,
    transport: Arc<dyn Transport>,
    config: SessionConfig,
    backend_version: String,
    launched: Launched,
    started: watch::Sender<Started>,
    finished: watch::Sender<bool>,
    pipeline: tokio::task::JoinHandle<()>,
    /// Where a test holds the run as it winds down.
    holds: Holds,
    /// Where `session.tile` goes when the record read at the end retitles
    /// the session (PROTO-CORE-API-R167).
    tiles: Arc<TileHub>,
    /// The run as admission has it, from the launch until this task lets go
    /// of it, however the task ends.
    run: UnderWay,
}

async fn run_session(task: SessionTask) {
    let SessionTask {
        store,
        handle,
        live,
        adapter,
        transport,
        config,
        backend_version,
        launched,
        started,
        finished,
        pipeline,
        holds,
        tiles,
        run,
    } = task;
    // Ready with no turn to report one: a fork, and a session started again,
    // whose backend reports nothing until its next message.
    let (forking, ready_fact) = match launched {
        Launched::New { forking } => {
            let fact = forking.is_some().then_some(LifecycleFact::ForkReady);
            (forking, fact)
        }
        Launched::Resumed { forking } => (forking, Some(LifecycleFact::Resumed)),
    };
    let sink = Arc::clone(&live.sink);
    sink.record_fact(LifecycleFact::ProcessStarted {
        backend: handle.backend.clone(),
        backend_version,
    });
    // On disk before the process exists, so a crash just after starting it
    // still leaves the fact startup repairs from.
    sink.app_log.flushed().await;

    let mut cancel = live.cancel.subscribe();
    let as_sink: Arc<dyn AdapterSink> = sink.clone();
    // The start runs in a task of its own, so an adapter that panics fails
    // the start instead of leaving the session live forever.
    let (starter, start_transport) = (Arc::clone(&adapter), Arc::clone(&transport));
    // Set once the task runs. A stop can abort it before it ever does, and
    // then no adapter code ran and no process exists to report an exit.
    let began = Arc::new(AtomicBool::new(false));
    let start_began = Arc::clone(&began);
    let start_holds = holds.clone();
    let mut start = tokio::spawn(async move {
        // In tests, a start that has not yet begun; a stop drops it here.
        start_holds.stop(Point::BackendStart).await;
        start_began.store(true, Ordering::SeqCst);
        starter.start(start_transport, config, as_sink).await
    });
    let outcome = tokio::select! {
        result = &mut start => Some(result.unwrap_or_else(|e| {
            Err(AdapterError::Protocol(format!("the adapter failed while starting: {e}")))
        })),
        // A stop during the start drops the start: an adapter's half-made
        // session kills its process when dropped.
        () = raised(&mut cancel) => {
            start.abort();
            None
        }
    };
    // The start is over: the fork's backend has read the record it
    // copies, or never will. The original's mark goes with its last holder.
    drop(forking);
    let mut pipeline = pipeline;
    let mut pipeline_done = false;
    match outcome {
        Some(Ok(session)) => {
            let session: Arc<dyn AdapterSession> = Arc::from(session);
            let failure = None;
            sink.admission.report(Report::StartEnded {
                session: handle.id.clone(),
                failure,
            });
            // Before the session can be sent anything, so a first message's
            // lines come after this.
            if let Some(fact) = ready_fact {
                sink.record_fact(fact);
            }
            started.send_replace(Started::Ready(Arc::clone(&session)));
            sink.start_finished(Ok(()));
            // A stop that arrived as the start completed saw nothing to stop.
            if *cancel.borrow() {
                begin_stop(&live);
            }
            // Until the process exits, by itself or because of a stop. A
            // pipeline that died (a bug) can no longer show anything, so the
            // backend is stopped rather than left running unseen.
            let mut ended = sink.ended.subscribe();
            let pipeline_result = tokio::select! {
                _ = ended.wait_for(|ended| *ended) => None,
                result = &mut pipeline => Some(result),
            };
            if let Some(result) = pipeline_result {
                pipeline_done = true;
                tracing::error!(session = %handle.id, error = ?result.err(), "the session's pipeline ended early; stopping the backend");
                begin_stop(&live);
                let _ =
                    tokio::time::timeout(handle.limits.stop, ended.wait_for(|ended| *ended)).await;
            }
        }
        Some(Err(e)) => {
            tracing::warn!(session = %handle.id, error = %e, "the backend did not start");
            let failure = Some(e.to_string());
            sink.admission.report(Report::StartEnded {
                session: handle.id.clone(),
                failure,
            });
            sink.start_finished(Err(StartFailure {
                message: e.to_string(),
                stopped_by_user: false,
            }));
        }
        None => {
            // The aborted start ends at its next await, dropping its
            // half-made session, which ends its process. A start that had
            // already finished hands its session back here instead, and
            // dropping it ends the process now rather than when this task
            // ends.
            drop((&mut start).await);
            // Wait for the process's exit only if the adapter ever ran.
            if began.load(Ordering::SeqCst) {
                let mut exit_seen = sink.exit_seen.subscribe();
                let grace = handle.limits.cancelled_start_grace;
                let _ = tokio::time::timeout(grace, exit_seen.wait_for(|seen| *seen)).await;
            }
            sink.start_finished(Err(StartFailure {
                message: "stopped before the backend was ready".into(),
                stopped_by_user: true,
            }));
        }
    }

    // Our handle on the adapter's session goes; a session still held by a
    // request in flight goes when that request ends.
    started.send_replace(Started::Gone);
    sink.close();
    if !pipeline_done && let Err(e) = pipeline.await {
        tracing::error!(session = %handle.id, error = %e, "the session's pipeline failed");
    }
    if let Some(view) = lock(&handle.hub).view.as_mut() {
        view.finish_live();
    }
    // In tests, a run still winding down.
    holds.stop(Point::WindDown).await;
    // Ending, if nothing said so yet: a start or a removal asked for from
    // here waits for the run's end below rather than finding the session
    // running.
    sink.let_go();
    // Core has let go of the run. Admission is told, and what was attached
    // to the run goes in that step, so what waited for the run's end finds
    // none.
    drop(run);
    // Nobody reading it: nothing more will be added, so it goes.
    handle.close_if_idle();
    finished.send_replace(true);
    // The record now holds the session's turns, and with them its title.
    // Read after the stop has its answer, never on its way.
    // A removal that waited for the run's end may have gone ahead since:
    // then there is no record of Ersa's to read.
    if let Some(row) = handle.stored_row() {
        tokio::spawn(async move {
            read_summary(&store, &handle, &tiles, adapter, transport, row).await;
        });
    }
}

/// Returns once the flag is raised; never if its sender is gone.
async fn raised(flag: &mut watch::Receiver<bool>) {
    if flag.wait_for(|raised| *raised).await.is_err() {
        std::future::pending::<()>().await;
    }
}

// -- The pipeline --------------------------------------------------------------

pub(super) struct Pipeline {
    pub(super) store: Store,
    pub(super) handle: Arc<Handle>,
    pub(super) fed: mpsc::UnboundedReceiver<Fed>,
    pub(super) progress: watch::Sender<Progress>,
    pub(super) tiles: Arc<TileHub>,
    /// What looks for the session's record when a turn ends
    /// (FLOW-RESUME-SESSION-R19).
    pub(super) adapter: Arc<dyn Adapter>,
    pub(super) transport: Arc<dyn Transport>,
    /// Where a test holds the pipeline before it stores the backend's id.
    pub(super) holds: Holds,
    /// Where the session's address goes, and which session sent it a message
    /// comes from.
    pub(super) addresses: Arc<Addresses>,
}

pub(super) async fn run_pipeline(pipeline: Pipeline) {
    let Pipeline {
        store,
        handle,
        mut fed,
        progress,
        tiles,
        adapter,
        transport,
        holds,
        addresses,
    } = pipeline;
    let mut last_tile = handle.state_and_tile().1;
    let mut lines_done = progress.borrow().lines;
    // Ends once the sink is closed and everything queued has been taken.
    while let Some(first) = fed.recv().await {
        let mut batch = vec![first];
        while batch.len() < BATCH {
            match fed.try_recv() {
                Ok(item) => batch.push(item),
                Err(_) => break,
            }
        }
        // How the backend ended, to show again when the session is reopened.
        for item in &batch {
            if let Fed::Fact { fact, ts } = item
                && fact.ends()
            {
                *lock(&handle.ending) = Some((fact.clone(), ts.clone()));
            }
        }
        // The batch's raw lines, kept back until its events are published.
        let mut lines = Vec::new();
        let (events, tile, turn, announced, title_changed, reported) = {
            let mut hub = lock(&handle.hub);
            let Some(view) = hub.view.as_mut() else {
                // Never: a live session's view is open from its start.
                tracing::error!(session = %handle.id, "a live session has no view; its events are lost");
                continue;
            };
            let title_before = view.announced_title().map(|(count, _)| count);
            let mut events = Vec::new();
            for item in batch {
                match item {
                    Fed::Line(line) => {
                        events.extend(view.live(&line));
                        lines_done = line.index + 1;
                        lines.push(line);
                    }
                    Fed::Fact { fact, ts } => events.extend(view.lifecycle(&fact, &ts)),
                }
            }
            // Noted before the batch is published, so a message this session
            // sends finds it wherever it arrives.
            if let Some(address) = view.messaging_address() {
                addresses.note(address, &handle.id);
            }
            addresses.name_senders(&mut events);
            let announced = view.backend_session_id().map(String::from);
            let reported = settings::Reported {
                model: view.reported_model().map(String::from),
                permission_mode: view.reported_permission_mode().map(String::from),
            };
            // Any announcement in this batch, the same title again included:
            // the latest is the session's.
            let retitled = view
                .announced_title()
                .filter(|(count, _)| title_before != Some(*count))
                .map(|(_, title)| title.to_string());
            // A title the backend announced is the session's from now on,
            // until a newer one or its record says otherwise
            // (PROTO-CLAUDE-CODE-STREAM-R36). Written before the hub's lock
            // goes: `session.set_title` takes that lock to see whether an
            // announcement came while its rename was out, and leaves the
            // title to one that did, so one it sees is already the title.
            let title_changed = retitled.is_some();
            if let Some(title) = retitled {
                lock(&handle.presented).took_title(&title);
            }
            let (tile, turn) = (view.tile().clone(), view.turn());
            (events, tile, turn, announced, title_changed, reported)
        };

        // What the stream reports of the model and permission mode is the
        // session's from now on, over Core's request and the record
        // (PROTO-CORE-API-R71).
        let settings_changed = {
            let mut presented = lock(&handle.presented);
            let before = presented.reported.clone();
            if reported.model.is_some() {
                presented.reported.model = reported.model;
            }
            if reported.permission_mode.is_some() {
                presented.reported.permission_mode = reported.permission_mode;
            }
            presented.reported != before
        };

        // The backend's own id finds the session's record later; it is the
        // one thing about the session's history Ersa keeps. Stored before
        // anyone hears of the session's events, so a crash after a client
        // saw them cannot leave a session whose record is lost.
        let mut id_changed = false;
        if let Some(backend_id) = announced {
            let known = handle.stored_row().and_then(|row| row.backend_session_id);
            if known.as_deref() != Some(backend_id.as_str()) {
                // In tests, a session listed as its backend said it is,
                // and the id that backend named it by not yet stored.
                holds.stop(Point::StoreBackendId).await;
                match store
                    .set_backend_session_id(handle.id.clone(), backend_id.clone())
                    .await
                {
                    Ok(()) => {
                        let change = RowChange::BackendId(backend_id);
                        handle.admission.wrote(&handle.id, change);
                        id_changed = true;
                    }
                    Err(e) => {
                        tracing::error!(session = %handle.id, error = %e, "could not record the backend's session id");
                    }
                }
            }
        }
        // A live session's last activity is the `ts` of its latest
        // `turn.completed`, whatever the outcome; of several in one batch,
        // the last (PROTO-CORE-API-R75). Held in memory only, and set before
        // the turn's end is published, so a client that saw it end finds
        // the time in `session.list`.
        let mut activity_changed = false;
        for envelope in &events {
            if let Event::TurnCompleted(_) = envelope.event {
                lock(&handle.presented).last_activity_at = Some(envelope.ts.clone());
                activity_changed = true;
            }
        }
        // The batch's lines become readable with its events, under one hold
        // of the hub's lock, which a read of the raw log takes too: a client
        // that finds a line finds every event the lines up to it made listed
        // in `session.list`, so it knows when it has heard them all (issue
        // #808), and one that has an event finds its line. The raw log is
        // held in memory only, so a Core that stops here keeps neither.
        {
            let mut hub = lock(&handle.hub);
            publish(&mut hub, &handle.id, &events);
            let mut raw = lock(&handle.raw);
            for line in lines {
                raw.push(line);
            }
        }
        // A turn has ended, so the backend has had the session's first
        // message: look for its record under the id Core chose, and carry
        // the id while the look finds it (FLOW-RESUME-SESSION-R33, R19).
        // Apart from the stream, which never waits on a read.
        if activity_changed
            && handle.id_chosen
            && let Some(row) = handle.stored_row()
        {
            let (store, handle, tiles) = (store.clone(), Arc::clone(&handle), Arc::clone(&tiles));
            let (adapter, transport) = (Arc::clone(&adapter), Arc::clone(&transport));
            tokio::spawn(async move {
                read_summary(&store, &handle, &tiles, adapter, transport, row).await;
            });
        }
        // A tile carries the last activity, so a turn's end sends one even
        // when the tile itself ends as it began, as a turn that starts and
        // ends in one batch does.
        // A new title, the backend's announced or generated name, sends one
        // too (PROTO-CORE-API-R83), as does a backend id it named
        // (FLOW-RESUME-SESSION-R20), and a model or permission mode it
        // reports anew, which a window that read the list before then would
        // never hear of (PROTO-CORE-API-R203).
        if tile != last_tile || activity_changed || title_changed || id_changed || settings_changed
        {
            send_tile(&tiles, &handle, &tile);
            last_tile = tile;
        }
        progress.send_replace(Progress {
            lines: lines_done,
            turn,
            holding: last_tile.waiting.is_some(),
        });
    }
    addresses.forget(&handle.id);
}
