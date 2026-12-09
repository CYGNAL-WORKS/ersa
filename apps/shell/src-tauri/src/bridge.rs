//! The connection to Core that the Shell owns on the Interface's behalf.
//!
//! The Interface never opens the pipe itself (ARCH-CORE: it touches no
//! process, file or network). It hands the Shell a Core API method and params;
//! the Shell sends them as a JSON-RPC request and hands back the result or the
//! error object unchanged, so the Interface still speaks `PROTO-CORE-API` and
//! nothing else (ARCH-CORE-R02). Notifications travel the other way the same.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ersa_core::platform::BoxStream;
use ersa_protocol::core_api::rpc::{ErrorObject, Request, RequestId, code};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot};
use tokio::task::AbortHandle;

/// How long most requests may wait for Core's answer.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

/// How long requests that run git, start a backend or probe a host may
/// wait: those can legitimately take minutes on a large repository.
pub const LONG_REQUEST_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// How long a `cleanup.inspect` may wait (PROTO-CORE-API-R125): Core measures
/// a folder for up to 30 seconds and counts its changes for up to 60.
pub const INSPECT_TIMEOUT: Duration = Duration::from_secs(2 * 60);

/// How long a `session.send` waits with neither its answer nor a
/// `session.send_progress` for its session (PROTO-CORE-API-R89). Core
/// reports at least every 5 seconds, so this is six reports missed; while
/// they keep arriving the send waits however long it runs.
pub const SEND_SILENCE: Duration = Duration::from_secs(30);

/// How long the liveness probe may take to connect and complete a handshake.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

/// The Core API versions this Shell's Interface speaks.
pub const API_VERSIONS: &[u32] = &[9];

/// The longest line we read from Core: the same cap Core puts on the lines it reads.
const MAX_LINE_BYTES: usize = ersa_core::state::MAX_LINE_BYTES;

/// The most bytes of notifications the reader holds before handing them to
/// the window even though more are ready: a resend of a long session is tens
/// of megabytes, and one message of all of it would keep the window from
/// showing anything until every byte had crossed.
const BATCH_BYTES: usize = 256 * 1024;

/// How long `method` may wait for its answer.
pub fn timeout_for(method: &str) -> Duration {
    match method {
        "workspace.create" | "workspace.remove" | "session.create" | "session.start"
        | "session.resume" | "session.stop" | "session.remove" | "host.probe" | "core.shutdown"
        | "attachment.inspect" | "session.delete" | "session.fork"
        // A removal waits its turn at the project's worktrees, then removes a folder (PROTO-CORE-API-R125).
        | "cleanup.remove" => LONG_REQUEST_TIMEOUT,
        "cleanup.inspect" => INSPECT_TIMEOUT,
        // A silence, not a limit: see [`SEND_SILENCE`].
        "session.send" => SEND_SILENCE,
        _ => REQUEST_TIMEOUT,
    }
}

/// Why a request got no result. Sent to the Interface as
/// `{ "kind": "rpc", "error": <JSON-RPC error object> }` or
/// `{ "kind": "unavailable", "message": "...", "sent": true }`, `sent` present only when the
/// request was queued for Core before it failed, so Core may have acted on it (a line queued and then lost to a close still counts: unknown errs safe).
#[derive(Debug, Clone, PartialEq, Serialize, thiserror::Error)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BridgeError {
    /// Core answered with an error.
    #[error("The request failed: {}", error.message)]
    Rpc { error: ErrorObject },
    /// No answer: not attached, the connection closed, or Core timed out.
    #[error("{message}")]
    Unavailable {
        message: String,
        /// The request was queued for Core before it failed: Core may have acted on it, as a
        /// message whose send got no answer may have reached the agent (FLOW-SEND-MESSAGE-R15).
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        sent: bool,
    },
}

impl BridgeError {
    pub fn unavailable(message: impl Into<String>) -> Self {
        BridgeError::Unavailable {
            message: message.into(),
            sent: false,
        }
    }

    /// No answer to a request already queued for Core.
    pub fn unanswered(message: impl Into<String>) -> Self {
        BridgeError::Unavailable {
            message: message.into(),
            sent: true,
        }
    }
}

/// What a request that timed out tells the window, and what the link's close
/// tells it when a new connection got no answer either.
const NO_ANSWER: &str = "Ersa got no answer in time.";
const NO_ANSWER_ANYWHERE: &str =
    "Ersa got no answer in time, and a new connection got no answer either.";

/// Something Core sent that nobody asked for.
#[derive(Debug, Clone, PartialEq)]
pub enum LinkEvent {
    /// A JSON-RPC notification, such as `session.event`.
    Notification { method: String, params: Value },
    /// The connection is gone; every later request fails.
    Closed { reason: String },
}

/// How a link decides that Core is wedged, and its timeouts.
#[derive(Debug, Clone, Default)]
pub struct LinkOptions {
    /// When a request times out, the link opens a second connection here and
    /// completes a handshake. Core answers each connection on its own task, so
    /// a slow request on this one does not delay the probe; a Core that
    /// cannot answer the probe either is wedged, and the link closes. `None`
    /// never probes: a timeout fails only its own request.
    pub probe_endpoint: Option<String>,
    /// Replaces every method's timeout, and a send's silence. For tests.
    pub timeout: Option<Duration>,
}

/// The method whose wait each `session.send_progress` for its session
/// extends (PROTO-CORE-API-R89), named as the protocol crate names them.
fn is_send(method: &str) -> bool {
    method == ersa_protocol::core_api::Method::SessionSend.name()
}
const SEND_PROGRESS: &str = ersa_protocol::core_api::notification::SESSION_SEND_PROGRESS;

type Pending = Mutex<HashMap<i64, oneshot::Sender<Result<Value, ErrorObject>>>>;

type OnEvent = Box<dyn Fn(Vec<LinkEvent>) + Send + Sync>;

struct Shared {
    outbound: mpsc::Sender<String>,
    pending: Pending,
    next_id: AtomicI64,
    closed: AtomicBool,
    on_event: OnEvent,
    /// Notifications read but not yet handed to `on_event`. The reader hands
    /// them over together once nothing more is ready to read, so a resend of
    /// thousands of events crosses to the window in a few messages, not one
    /// each, and an event that arrives alone goes at once. Delivering under
    /// this lock keeps a close's `Closed` after every batch handed over.
    batch: Mutex<Vec<LinkEvent>>,
    options: LinkOptions,
    /// When the latest `session.send_progress` arrived, by session id. A
    /// send waiting for its answer reads it when its silence runs out.
    progress: Mutex<HashMap<String, tokio::time::Instant>>,
    /// The reader and writer, stopped when the link closes so a link that
    /// was given up delivers nothing more.
    tasks: Mutex<Vec<AbortHandle>>,
}

/// Locks one of the link's mutexes, carrying on if a thread that held it
/// panicked, as Core does. A panic poisons a std mutex, and `expect` on it
/// would then panic every later request and close, leaving a bridge that
/// never answers again. Each lock here guards a map or list that every
/// change leaves whole (an insert, a remove, a drain), so what a panicking
/// holder left is still right to use.
fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// One open, handshaken connection to Core. Dropping it closes the
/// connection; Core keeps running (ADR 0011).
pub struct CoreLink {
    shared: Arc<Shared>,
    hello: Value,
}

impl CoreLink {
    /// Starts reading and writing on `stream` and sends `core.hello`.
    /// `on_event` runs with the notifications read together, in order, as
    /// soon as nothing more is ready to read; the batch that ends the
    /// connection, for any reason but the link being dropped, ends with
    /// `Closed`. It must not block.
    pub async fn open(
        stream: BoxStream,
        options: LinkOptions,
        on_event: impl Fn(Vec<LinkEvent>) + Send + Sync + 'static,
    ) -> Result<CoreLink, BridgeError> {
        let (read, mut write) = tokio::io::split(stream);
        // The queue only smooths bursts; requests wait when it is full.
        let (outbound, mut lines) = mpsc::channel::<String>(64);
        let shared = Arc::new(Shared {
            outbound,
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicI64::new(1),
            closed: AtomicBool::new(false),
            on_event: Box::new(on_event),
            batch: Mutex::new(Vec::new()),
            options,
            progress: Mutex::new(HashMap::new()),
            tasks: Mutex::new(Vec::new()),
        });

        let writer_shared = Arc::clone(&shared);
        let writer = tokio::spawn(async move {
            while let Some(mut line) = lines.recv().await {
                line.push('\n');
                if let Err(e) = write_line(&mut write, &line).await {
                    close(
                        &writer_shared,
                        Some(format!("Ersa can't write to the connection. {e}")),
                    );
                    break;
                }
            }
        });

        let reader_shared = Arc::clone(&shared);
        let reader = tokio::spawn(async move {
            let mut read = BufReader::new(read);
            // Bytes of notifications read since the last hand-over.
            let mut held = 0;
            let reason = loop {
                match next_line(&mut read, MAX_LINE_BYTES).await {
                    Ok(Some(line)) => {
                        held += line.len();
                        dispatch(&reader_shared, &line);
                        // Hand over what came together once nothing more is
                        // ready to read, so an event that arrives alone goes
                        // at once and a resend goes in large batches.
                        if held >= BATCH_BYTES || !more_ready(&mut read) {
                            flush(&reader_shared);
                            held = 0;
                        }
                    }
                    Ok(None) => break "The connection closed.".to_string(),
                    Err(e) => break format!("Ersa can't read from the connection. {e}"),
                }
            };
            close(&reader_shared, Some(reason));
        });
        lock(&shared.tasks).extend([writer.abort_handle(), reader.abort_handle()]);

        let mut link = CoreLink {
            shared,
            hello: Value::Null,
        };
        let params = json!({
            "client": "ersa-shell",
            "client_version": env!("CARGO_PKG_VERSION"),
            "api_versions": API_VERSIONS,
        });
        link.hello = link.request("core.hello", Some(params)).await?;
        Ok(link)
    }

    /// Core's answer to `core.hello` on this connection.
    pub fn hello(&self) -> &Value {
        &self.hello
    }

    pub fn is_closed(&self) -> bool {
        self.shared.closed.load(Ordering::SeqCst)
    }

    /// Sends one request and waits for its result.
    pub async fn request(&self, method: &str, params: Option<Value>) -> Result<Value, BridgeError> {
        let id = self.shared.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        lock(&self.shared.pending).insert(id, tx);
        // Checked after registering, so a close that races this request
        // either sees the entry and fails it, or is seen here.
        if self.is_closed() {
            self.forget(id);
            return Err(BridgeError::unavailable("The connection is closed."));
        }
        // A send waits while its session's progress arrives: which session.
        let reports_progress = is_send(method)
            .then(|| params.as_ref()?.get("id")?.as_str().map(str::to_owned))
            .flatten();
        let mut request = Request::new(RequestId::Number(id), method, Value::Null);
        request.params = params;
        let line = serde_json::to_string(&request).expect("requests always serialize");
        // Core closes the connection on a line past its cap, which would fail
        // every other request too; refuse this one alone instead.
        if line.len() > MAX_LINE_BYTES {
            self.forget(id);
            return Err(BridgeError::unavailable(format!(
                "The request is too large to send. {method} is {} bytes, more than one line may hold.",
                line.len()
            )));
        }
        let timeout = self
            .shared
            .options
            .timeout
            .unwrap_or_else(|| timeout_for(method));
        // The timeout covers queueing the line as well as the answer: a Core
        // that stops reading fills the queue, and the send would wait forever.
        // Whether the line was queued, so a failure after it says Core may have it, even if a close then drops it.
        let written = std::sync::atomic::AtomicBool::new(false);
        let answer = self
            .within(timeout, reports_progress.as_deref(), async {
                if self.shared.outbound.send(line).await.is_err() {
                    return None;
                }
                written.store(true, Ordering::SeqCst);
                rx.await.ok()
            })
            .await;
        let failed = |message: &str| {
            if written.load(Ordering::SeqCst) {
                BridgeError::unanswered(message)
            } else {
                BridgeError::unavailable(message)
            }
        };
        match answer {
            Ok(Some(Ok(result))) => Ok(result),
            Ok(Some(Err(error))) => Err(BridgeError::Rpc { error }),
            // The writer stopped, or the waiter was dropped: the connection closed.
            Ok(None) => {
                self.forget(id);
                Err(failed("The connection closed."))
            }
            Err(_) => {
                // Only this request fails, unless the probe finds Core wedged.
                // Which request and how long are for the log: the reason
                // reaches the window, which speaks in the user's terms.
                self.forget(id);
                eprintln!("ersa: {method} got no answer in {timeout:?}");
                if let Some(endpoint) = &self.shared.options.probe_endpoint
                    && !Box::pin(alive(endpoint)).await
                {
                    close(&self.shared, Some(NO_ANSWER_ANYWHERE.to_owned()));
                }
                Err(failed(NO_ANSWER))
            }
        }
    }

    /// Runs `work` until it finishes or `limit` passes, `Err` then. With a
    /// `session`, `limit` is a silence: each `session.send_progress` for that
    /// session restarts it, so the work waits as long as they keep arriving
    /// (PROTO-CORE-API-R89).
    async fn within<T>(
        &self,
        limit: Duration,
        session: Option<&str>,
        work: impl Future<Output = T>,
    ) -> Result<T, ()> {
        let mut work = std::pin::pin!(work);
        let mut deadline = tokio::time::Instant::now() + limit;
        loop {
            if let Ok(done) = tokio::time::timeout_at(deadline, &mut work).await {
                return Ok(done);
            }
            // Looked at only when the silence runs out, so a report costs
            // the waiting send nothing.
            let heard = session.and_then(|session| {
                let progress = lock(&self.shared.progress);
                progress.get(session).copied()
            });
            match heard {
                Some(heard) if heard + limit > deadline => deadline = heard + limit,
                _ => return Err(()),
            }
        }
    }

    fn forget(&self, id: i64) {
        lock(&self.shared.pending).remove(&id);
    }
}

impl Drop for CoreLink {
    fn drop(&mut self) {
        close(&self.shared, None);
    }
}

/// Whether the Core at `endpoint` completes a handshake on a new connection
/// within [`PROBE_TIMEOUT`].
pub async fn alive(endpoint: &str) -> bool {
    let probe = async {
        let stream = ersa_core::connect(endpoint).await.ok()?;
        CoreLink::open(stream, LinkOptions::default(), |_| {})
            .await
            .ok()
    };
    matches!(
        tokio::time::timeout(PROBE_TIMEOUT, probe).await,
        Ok(Some(_))
    )
}

/// Marks the link closed, stops its reader and writer, and fails every
/// request still waiting. The first close with a reason tells `on_event`,
/// after the notifications read before it; a drop (no reason) tells nobody
/// and hands nothing more over, since the Shell itself let go.
fn close(shared: &Shared, reason: Option<String>) {
    // Marked closed under the batch's lock, so a flush running now finishes
    // first and a later flush or push finds the link closed: nothing read
    // before is lost, and `Closed` is the last thing delivered.
    let mut batch = lock(&shared.batch);
    let was_closed = shared.closed.swap(true, Ordering::SeqCst);
    for task in lock(&shared.tasks).drain(..) {
        task.abort();
    }
    // Dropping the senders wakes each waiter with "connection closed".
    lock(&shared.pending).clear();
    let mut events = std::mem::take(&mut *batch);
    if let (false, Some(reason)) = (was_closed, reason) {
        events.push(LinkEvent::Closed { reason });
        (shared.on_event)(events);
    }
}

/// Hands the notifications read so far to `on_event`, unless the link has
/// closed, whose close delivered or dropped them.
fn flush(shared: &Shared) {
    let mut batch = lock(&shared.batch);
    if batch.is_empty() || shared.closed.load(Ordering::SeqCst) {
        return;
    }
    (shared.on_event)(std::mem::take(&mut *batch));
}

async fn write_line(
    write: &mut (impl tokio::io::AsyncWrite + Unpin),
    line: &str,
) -> std::io::Result<()> {
    write.write_all(line.as_bytes()).await?;
    write.flush().await
}

/// Routes one line from Core: a response to its waiting request, a
/// notification to the batch the reader hands to `on_event`. Anything else is not something Core sends and
/// is dropped, as is everything once the link has closed.
fn dispatch(shared: &Shared, line: &str) {
    if shared.closed.load(Ordering::SeqCst) {
        return;
    }
    let Ok(Value::Object(mut message)) = serde_json::from_str::<Value>(line) else {
        return;
    };
    match (message.remove("id"), message.remove("method")) {
        (Some(id), None) => {
            // What Core sent before this answer reaches the window first, as
            // it did when each notification went on its own.
            flush(shared);
            let Some(id) = id.as_i64() else { return };
            let Some(waiter) = lock(&shared.pending).remove(&id) else {
                return;
            };
            let outcome = match (message.remove("result"), message.remove("error")) {
                (Some(result), None) => Ok(result),
                (None, Some(error)) => Err(serde_json::from_value::<ErrorObject>(error)
                    .unwrap_or_else(|e| {
                        ErrorObject::protocol(
                            code::INTERNAL_ERROR,
                            format!("Ersa got an error it can't read. {e}"),
                        )
                    })),
                _ => Err(ErrorObject::protocol(
                    code::INTERNAL_ERROR,
                    "Ersa got an answer with neither a result nor an error.",
                )),
            };
            // The waiter may have timed out and gone; nothing to do then.
            let _ = waiter.send(outcome);
        }
        (None, Some(Value::String(method))) => {
            let params = message.remove("params").unwrap_or(Value::Null);
            if method == SEND_PROGRESS
                && let Some(session) = params.get("session_id").and_then(Value::as_str)
            {
                lock(&shared.progress).insert(session.to_owned(), tokio::time::Instant::now());
            }
            let mut batch = lock(&shared.batch);
            // Checked under the lock: a close that took the batch has marked
            // the link closed first.
            if !shared.closed.load(Ordering::SeqCst) {
                batch.push(LinkEvent::Notification { method, params });
            }
        }
        _ => {}
    }
}

/// Whether more of Core's output is ready to read without waiting: what is
/// left in hand, or the pipe having data now. A line only partly in hand
/// counts, since Core writes each line whole and the rest is on its way.
/// The pipe is polled once, not waited on; the next read registers to be
/// woken as usual.
fn more_ready<R: AsyncBufRead + Unpin>(read: &mut R) -> bool {
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    match std::pin::Pin::new(read).poll_fill_buf(&mut cx) {
        std::task::Poll::Ready(Ok(ready)) => !ready.is_empty(),
        // Pending, or an error the next read reports.
        _ => false,
    }
}

/// The next line from Core without its terminator, or `None` at end of
/// input. A line longer than `max` bytes, or one that is not UTF-8, is an
/// error, so a misbehaving peer cannot make the Shell buffer without limit.
///
/// Core's own capped reader is private to it, hence this small one.
async fn next_line<R: AsyncBufRead + Unpin>(
    read: &mut R,
    max: usize,
) -> std::io::Result<Option<String>> {
    let invalid = |why: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, why.to_string());
    let mut line = Vec::new();
    // `take` stops one byte past the cap, which is enough to tell a line of
    // exactly `max` bytes from a longer one.
    let read_bytes = (&mut *read)
        .take(max as u64 + 1)
        .read_until(b'\n', &mut line)
        .await?;
    if read_bytes == 0 {
        return Ok(None);
    }
    if line.last() == Some(&b'\n') {
        line.pop();
        if line.last() == Some(&b'\r') {
            line.pop();
        }
    } else if line.len() > max {
        return Err(invalid("A line is longer than the cap."));
    }
    String::from_utf8(line)
        .map(Some)
        .map_err(|_| invalid("A line is not UTF-8."))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The window speaks the Core API version this build's Core speaks, and
    /// no other: 9, from when `session.list` held only Core's own sessions
    /// (PROTO-CORE-API, Versioning).
    #[test]
    fn the_window_speaks_the_version_core_speaks() {
        assert_eq!(API_VERSIONS, [9]);
        assert_eq!(
            API_VERSIONS,
            ersa_protocol::core_api::SUPPORTED_API_VERSIONS
        );
    }

    async fn lines_of(input: &[u8], max: usize) -> Vec<std::io::Result<Option<String>>> {
        let mut read = BufReader::new(input);
        let mut out = Vec::new();
        loop {
            let next = next_line(&mut read, max).await;
            let done = !matches!(next, Ok(Some(_)));
            out.push(next);
            if done {
                return out;
            }
        }
    }

    #[tokio::test]
    async fn reads_lines_up_to_the_cap() {
        // The cap counts a `\r` before the newline, as Core's reader does.
        let got = lines_of(b"abc\r\nefgh\nlast", 4).await;
        let got: Vec<_> = got.into_iter().map(|r| r.unwrap()).collect();
        assert_eq!(
            got,
            vec![
                Some("abc".to_string()),
                Some("efgh".to_string()),
                Some("last".to_string()),
                None
            ]
        );
    }

    #[tokio::test]
    async fn a_line_past_the_cap_is_an_error() {
        let got = lines_of(b"abcde\n", 4).await;
        assert_eq!(got.len(), 1);
        assert!(got[0].is_err());
    }

    #[tokio::test]
    async fn a_line_that_is_not_utf8_is_an_error() {
        let got = lines_of(b"\xff\n", 4).await;
        assert!(got[0].is_err());
    }
}

/// The link against a fake Core on an in-memory pipe, for what a real Core
/// will not do on demand: answer slowly, stop answering, or send a
/// notification.
#[cfg(test)]
mod link_tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, DuplexStream};

    const SHORT: Duration = Duration::from_millis(300);

    /// An endpoint nothing serves, for a probe that must fail.
    fn nobody() -> String {
        if cfg!(windows) {
            format!(r"\\.\pipe\ersa-shell-test-nobody-{}", std::process::id())
        } else {
            std::env::temp_dir()
                .join(format!(
                    "ersa-shell-test-nobody-{}.sock",
                    std::process::id()
                ))
                .to_string_lossy()
                .into_owned()
        }
    }

    /// Opens a link to a fake Core that answers `core.hello` and nothing
    /// else, and returns the Core's end with the batches the link reported.
    async fn open_fake(
        options: LinkOptions,
    ) -> (
        CoreLink,
        BufReader<DuplexStream>,
        mpsc::UnboundedReceiver<Vec<LinkEvent>>,
    ) {
        open_fake_piped(options, 1024).await
    }

    /// As [`open_fake`], with a pipe that holds `pipe_bytes` unread.
    async fn open_fake_piped(
        options: LinkOptions,
        pipe_bytes: usize,
    ) -> (
        CoreLink,
        BufReader<DuplexStream>,
        mpsc::UnboundedReceiver<Vec<LinkEvent>>,
    ) {
        let (shell_end, core_end) = tokio::io::duplex(pipe_bytes);
        let (events, received) = mpsc::unbounded_channel();
        let open = CoreLink::open(Box::new(shell_end), options, move |e| {
            let _ = events.send(e);
        });
        let mut core = BufReader::new(core_end);
        let answer = async {
            let mut hello = String::new();
            core.read_line(&mut hello).await.expect("hello arrives");
            reply_to(&mut core, &hello, json!({ "api_version": 1 })).await;
        };
        let (link, ()) = tokio::join!(open, answer);
        (link.expect("handshake"), core, received)
    }

    async fn reply_to(core: &mut BufReader<DuplexStream>, request: &str, result: Value) {
        let id = serde_json::from_str::<Value>(request).expect("json")["id"].clone();
        let reply = json!({ "jsonrpc": "2.0", "id": id, "result": result });
        core.get_mut()
            .write_all(format!("{reply}\n").as_bytes())
            .await
            .expect("reply");
    }

    fn short() -> LinkOptions {
        LinkOptions {
            probe_endpoint: None,
            timeout: Some(SHORT),
        }
    }

    #[test]
    fn long_methods_get_long_timeouts() {
        assert_eq!(timeout_for("workspace.create"), LONG_REQUEST_TIMEOUT);
        assert_eq!(timeout_for("session.create"), LONG_REQUEST_TIMEOUT);
        // A fork can make a workspace, which waits for any other change to
        // the repository's worktrees before git makes it.
        assert_eq!(timeout_for("session.fork"), LONG_REQUEST_TIMEOUT);
        // A send's limit is a silence that its progress restarts.
        assert_eq!(timeout_for("session.send"), SEND_SILENCE);
        assert_eq!(timeout_for("host.probe"), LONG_REQUEST_TIMEOUT);
        // Longer than Core's own limit on an inspect, so Core's reason reaches the window.
        assert_eq!(timeout_for("attachment.inspect"), LONG_REQUEST_TIMEOUT);
        assert_eq!(timeout_for("project.list"), REQUEST_TIMEOUT);
    }

    /// A sign-in's start and its cancel each answer within Core's own
    /// limits, which the Shell waits longer than, so Core's answer, a
    /// refusal for a start that took too long included, reaches the window.
    #[test]
    fn a_sign_in_and_its_cancel_wait_longer_than_core_takes() {
        assert!(timeout_for("backend.sign_in") > ersa_core::sign_in::SIGN_IN_START_LIMIT);
        assert!(timeout_for("backend.cancel_sign_in") > ersa_core::sign_in::SIGN_IN_STOP_LIMIT);
    }

    #[tokio::test]
    async fn a_slow_request_fails_alone() {
        let (link, mut core, _events) = open_fake(short()).await;
        let slow = link.request("core.status", None).await;
        // The whole reason: it names no method and no duration.
        assert_eq!(
            slow,
            Err(BridgeError::unanswered("Ersa got no answer in time."))
        );
        assert!(!link.is_closed(), "one slow request must not drop the link");

        // Core gets to it late, then answers the next request on time; the
        // late answer goes nowhere and the next one reaches its caller.
        let mut first = String::new();
        core.read_line(&mut first).await.expect("first request");
        reply_to(&mut core, &first, json!("late")).await;
        let next = async {
            let mut second = String::new();
            core.read_line(&mut second).await.expect("second request");
            reply_to(&mut core, &second, json!([])).await;
        };
        let (answer, ()) = tokio::join!(link.request("project.list", None), next);
        assert_eq!(answer, Ok(json!([])));
    }

    #[tokio::test]
    async fn a_core_that_fails_the_probe_closes_the_link() {
        let options = LinkOptions {
            probe_endpoint: Some(nobody()),
            ..short()
        };
        let (link, _core, mut events) = open_fake(options).await;
        let result = link.request("core.status", None).await;
        assert_eq!(
            result,
            Err(BridgeError::unanswered("Ersa got no answer in time."))
        );
        assert!(link.is_closed(), "the next attach must connect anew");
        assert_eq!(
            events.recv().await,
            Some(vec![LinkEvent::Closed {
                reason: "Ersa got no answer in time, and a new connection got no answer either."
                    .to_owned()
            }])
        );
    }

    #[tokio::test]
    async fn a_closed_link_delivers_nothing_more() {
        let options = LinkOptions {
            probe_endpoint: Some(nobody()),
            ..short()
        };
        let (link, mut core, mut events) = open_fake(options).await;
        let _ = link.request("core.status", None).await;
        assert!(matches!(
            events.recv().await.as_deref(),
            Some([LinkEvent::Closed { .. }])
        ));
        // The old connection's Core end may still write; nothing reaches the sink.
        let notice = json!({ "jsonrpc": "2.0", "method": "core.notice", "params": {} });
        let _ = core
            .get_mut()
            .write_all(format!("{notice}\n").as_bytes())
            .await;
        tokio::time::sleep(SHORT).await;
        assert!(events.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_request_past_the_line_cap_is_refused_alone() {
        let (link, _core, _events) = open_fake(short()).await;
        let huge = "x".repeat(MAX_LINE_BYTES);
        let result = link
            .request("settings.set", Some(json!({ "patch": { "k": huge } })))
            .await;
        assert!(
            matches!(result, Err(BridgeError::Unavailable { sent: false, .. })),
            "{result:?}"
        );
        assert!(!link.is_closed());
    }

    /// A panic on a thread that held one of the link's locks poisons it; the
    /// bridge carries on past that, as Core does, and keeps answering.
    #[tokio::test]
    async fn a_poisoned_lock_leaves_the_link_answering() {
        let (link, mut core, mut events) = open_fake(short()).await;
        let shared = Arc::clone(&link.shared);
        let poisoned = std::thread::spawn(move || {
            let _pending = shared.pending.lock();
            let _progress = shared.progress.lock();
            let _tasks = shared.tasks.lock();
            panic!("a holder of the link's locks panics");
        })
        .join();
        assert!(poisoned.is_err(), "the holder panicked");
        assert!(link.shared.pending.is_poisoned());
        assert!(link.shared.progress.is_poisoned());
        assert!(link.shared.tasks.is_poisoned());

        // A request still reaches Core and gets its answer.
        let answer = async {
            let mut request = String::new();
            core.read_line(&mut request).await.expect("the request");
            reply_to(&mut core, &request, json!([])).await;
        };
        let (got, ()) = tokio::join!(link.request("project.list", None), answer);
        assert_eq!(got, Ok(json!([])));

        // A send's silence reads the progress lock when it runs out.
        let send = link
            .request("session.send", Some(json!({ "id": "s1" })))
            .await;
        assert_eq!(send, Err(BridgeError::unanswered(NO_ANSWER)));

        // A notification of progress takes the progress lock as it arrives,
        // and reaches the callback.
        let progress =
            json!({ "jsonrpc": "2.0", "method": SEND_PROGRESS, "params": { "session_id": "s1" } });
        core.get_mut()
            .write_all(format!("{progress}\n").as_bytes())
            .await
            .expect("progress");
        assert_eq!(
            events.recv().await,
            Some(vec![LinkEvent::Notification {
                method: SEND_PROGRESS.into(),
                params: json!({ "session_id": "s1" }),
            }])
        );

        // Closing takes the tasks and pending locks.
        drop(link);
    }

    #[tokio::test]
    async fn notifications_reach_the_event_callback() {
        let (_link, mut core, mut events) = open_fake(short()).await;
        let notice = json!({ "jsonrpc": "2.0", "method": "core.notice", "params": { "level": "info", "message": "hi" } });
        core.get_mut()
            .write_all(format!("{notice}\n").as_bytes())
            .await
            .expect("notice");
        assert_eq!(
            events.recv().await,
            Some(vec![LinkEvent::Notification {
                method: "core.notice".into(),
                params: json!({ "level": "info", "message": "hi" }),
            }])
        );
    }

    /// A notification line, and the event the link reports for it.
    fn notice(n: u32) -> (String, LinkEvent) {
        let params = json!({ "n": n });
        let line = json!({ "jsonrpc": "2.0", "method": "core.notice", "params": params });
        let event = LinkEvent::Notification {
            method: "core.notice".into(),
            params,
        };
        (format!("{line}\n"), event)
    }

    /// Notifications Core wrote together reach the window as one batch, in
    /// the order Core sent them (#933).
    #[tokio::test]
    async fn notifications_that_arrive_together_go_as_one_batch_in_order() {
        let (_link, mut core, mut events) = open_fake(short()).await;
        let (lines, expected): (Vec<_>, Vec<_>) = (1..=3).map(notice).unzip();
        core.get_mut()
            .write_all(lines.concat().as_bytes())
            .await
            .expect("notices");
        assert_eq!(events.recv().await, Some(expected));
    }

    /// One notification with nothing after it is handed over as soon as it
    /// is read, without waiting for more (#933): nothing more is written
    /// here, so a batch that waited would never arrive.
    #[tokio::test]
    async fn a_notification_alone_goes_at_once() {
        let (_link, mut core, mut events) = open_fake(short()).await;
        let (line, event) = notice(1);
        core.get_mut()
            .write_all(line.as_bytes())
            .await
            .expect("notice");
        let got = tokio::time::timeout(SHORT, events.recv()).await;
        assert_eq!(got, Ok(Some(vec![event])));
    }

    /// More than a batch's worth ready at once still goes in batches of at
    /// most [`BATCH_BYTES`], in order (#933): the window shows the first
    /// events of a long resend before the last have crossed.
    #[tokio::test]
    async fn a_long_run_of_notifications_goes_in_bounded_batches() {
        let (_link, mut core, mut events) = open_fake_piped(short(), 2 * 1024 * 1024).await;
        let line_bytes = notice(0).0.len();
        let count = (2 * BATCH_BYTES / line_bytes) as u32 + 10;
        let (lines, expected): (Vec<_>, Vec<_>) = (0..count).map(notice).unzip();
        // The whole run is in the pipe before the link reads any of it: the
        // test's runtime runs the reader only when the test waits.
        core.get_mut()
            .write_all(lines.concat().as_bytes())
            .await
            .expect("notices");
        let mut got = Vec::new();
        let mut batches = Vec::new();
        while got.len() < expected.len() {
            let batch = events.recv().await.expect("a batch");
            batches.push(batch.len());
            got.extend(batch);
        }
        assert_eq!(got, expected);
        // No line is shorter than the first, so a batch holds at most the
        // cap's worth of them and the one that crossed it.
        let most = BATCH_BYTES / (line_bytes - 1) + 1;
        assert!(batches.len() >= 3, "{batches:?}");
        assert!(batches.iter().all(|&n| n <= most), "{batches:?}");
    }

    /// An answer Core sent after notifications reaches its caller only once
    /// those notifications are handed over, as when each went on its own.
    #[tokio::test]
    async fn an_answer_does_not_overtake_the_notifications_before_it() {
        let (link, mut core, mut events) = open_fake(short()).await;
        let (line, event) = notice(1);
        let answer = async {
            let mut request = String::new();
            core.read_line(&mut request).await.expect("the request");
            let id = serde_json::from_str::<Value>(&request).expect("json")["id"].clone();
            let reply = json!({ "jsonrpc": "2.0", "id": id, "result": [] });
            // One write, ending in the start of a line whose rest has not
            // come: the reader waits for more after the answer, so only a
            // hand-over before the answer gets the notification out.
            core.get_mut()
                .write_all(format!("{line}{reply}\n{{\"jsonrpc\"").as_bytes())
                .await
                .expect("notice and answer");
        };
        let (got, ()) = tokio::join!(link.request("project.list", None), answer);
        assert_eq!(got, Ok(json!([])));
        assert_eq!(events.try_recv(), Ok(vec![event]));
    }

    /// When Core closes the connection, the window hears it is lost after
    /// every notification Core sent before (#933).
    #[tokio::test]
    async fn lost_comes_after_what_core_sent_before_it() {
        let (_link, core, mut events) = open_fake(short()).await;
        let (lines, mut expected): (Vec<_>, Vec<_>) = (1..=3).map(notice).unzip();
        let mut core = core.into_inner();
        core.write_all(lines.concat().as_bytes())
            .await
            .expect("notices");
        drop(core);
        let mut got = Vec::new();
        while let Some(batch) = events.recv().await {
            got.extend(batch);
            if matches!(got.last(), Some(LinkEvent::Closed { .. })) {
                break;
            }
        }
        expected.push(LinkEvent::Closed {
            reason: "The connection closed.".into(),
        });
        assert_eq!(got, expected);
    }

    /// A link a request closes, when Core fails the probe, still hands over
    /// the notifications read before it, then says it is lost (#933).
    #[tokio::test]
    async fn lost_from_a_request_comes_after_notifications_not_yet_handed_over() {
        let options = LinkOptions {
            probe_endpoint: Some(nobody()),
            ..short()
        };
        let (link, _core, mut events) = open_fake(options).await;
        // Read, not yet handed over: as the reader holds it while the rest of
        // a resend is on its way.
        let (_, event) = notice(1);
        lock(&link.shared.batch).push(event.clone());
        let _ = link.request("core.status", None).await;
        assert_eq!(
            events.recv().await,
            Some(vec![
                event,
                LinkEvent::Closed {
                    reason: NO_ANSWER_ANYWHERE.to_owned()
                }
            ])
        );
    }
}
