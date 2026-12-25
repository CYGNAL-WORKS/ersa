//! The JSON-RPC 2.0 connection to one `agy acp` process: one message a line
//! over its stdio, requests in both directions
//! (PROTO-ANTIGRAVITY-ACP, Transport and framing).
//!
//! One task owns the process: it reads stdout, hands each line to the sink,
//! gives each answer to the request it belongs to, and reports the exit.
//! Requests are written from whatever task makes them, through one lock.
//!
//! Nothing here waits forever on the server: a request has a time limit, a
//! write gives up when the process is killed, and the exit is watched on the
//! process itself, since a process the agent started can hold stdout open
//! after the server has gone.

use std::collections::HashMap;
use std::fmt;
use std::io;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use ersa_adapter::{
    AdapterError, AdapterSink, Direction, LineReader, LineWriter, Process, ProcessExit,
};
use serde_json::{Value, json};
use tokio::sync::{oneshot, watch};
use tokio::time::Instant;

/// The code of the server's "Authentication required"
/// (PROTO-ANTIGRAVITY-ACP, Signed out).
pub const AUTHENTICATION_REQUIRED: i64 = -32000;

/// JSON-RPC's own code for a method the receiver does not have.
const METHOD_NOT_FOUND: i64 = -32601;

/// After the process has exited, how long stdout may stay quiet before the
/// rest of it is given up, and the longest it is read however busy it stays.
/// What the server wrote before exiting arrives at once; whoever holds the
/// pipe longer is not the server.
const DRAIN_IDLE: Duration = Duration::from_millis(500);
const DRAIN_MAX: Duration = Duration::from_secs(5);

/// Why a request got no usable answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RequestError {
    /// The server answered with an error.
    Refused {
        method: &'static str,
        code: i64,
        message: String,
    },
    /// The server did not answer within the request's limit.
    NoAnswer { method: &'static str },
    /// The process ended, or was ended, before it answered.
    Ended { method: &'static str },
    /// The answer lacks what the adapter needs from it.
    Unreadable {
        method: &'static str,
        missing: &'static str,
    },
}

impl fmt::Display for RequestError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RequestError::Refused {
                method,
                code,
                message,
            } => write!(f, "agy refused {method}: {message} ({code})"),
            RequestError::NoAnswer { method } => write!(f, "agy did not answer {method} in time"),
            RequestError::Ended { method } => write!(f, "agy ended before answering {method}"),
            RequestError::Unreadable { method, missing } => {
                write!(f, "agy answered {method} without {missing}")
            }
        }
    }
}

impl std::error::Error for RequestError {}

impl From<RequestError> for AdapterError {
    fn from(error: RequestError) -> Self {
        AdapterError::Protocol(error.to_string())
    }
}

/// The result to answer a request of the server's with at once, from its
/// method and params; `None` leaves it to [`Connection::answer`].
pub type AtOnce = fn(&str, &Value) -> Option<Value>;

/// A request of the server's that waits for an answer.
#[derive(Debug, Clone, PartialEq)]
pub struct Asked {
    pub method: String,
    pub params: Value,
}

/// A connection to a running server. Dropping it kills the process, so none
/// is left running with nobody to answer it.
pub struct Connection {
    shared: Arc<Shared>,
    /// Flips to true once the exit has been reported to the sink.
    exited: watch::Receiver<bool>,
}

struct Shared {
    sink: Arc<dyn AdapterSink>,
    /// `None` once stdin is closed, by [`Connection::close`] or the exit.
    stdin: tokio::sync::Mutex<Option<Box<dyn LineWriter>>>,
    /// Raised to kill the process. A write under way gives up.
    kill: watch::Sender<bool>,
    next_id: AtomicU64,
    /// Our requests the server has not answered, by id.
    waiting: Mutex<HashMap<u64, oneshot::Sender<Value>>>,
    /// The server's methods this connection's owner answers.
    serves: &'static [&'static str],
    at_once: AtOnce,
    /// The server's requests waiting for [`Connection::answer`], by id.
    pending: Mutex<HashMap<String, Asked>>,
}

impl Connection {
    /// Takes over `process`. Every line in either direction goes to `sink`,
    /// a host line just before it is written.
    ///
    /// `serves` names the methods the owner answers when the server asks,
    /// with [`Connection::answer`]; it learns of a request from the sink. Any
    /// other request is refused here, so the server never waits on one
    /// (PROTO-ANTIGRAVITY-ACP-R33). `at_once` says which of those served
    /// the connection answers by itself, as soon as they are recorded.
    pub fn open(
        mut process: Box<dyn Process>,
        sink: Arc<dyn AdapterSink>,
        serves: &'static [&'static str],
        at_once: AtOnce,
    ) -> Result<Connection, AdapterError> {
        let stdin = process.take_stdin().ok_or(AdapterError::NotRunning)?;
        let stdout = process.take_stdout().ok_or(AdapterError::NotRunning)?;
        let shared = Arc::new(Shared {
            sink,
            stdin: tokio::sync::Mutex::new(Some(stdin)),
            kill: watch::channel(false).0,
            next_id: AtomicU64::new(1),
            waiting: Mutex::default(),
            serves,
            at_once,
            pending: Mutex::default(),
        });
        if let Some(mut stderr) = process.take_stderr() {
            let sink = Arc::clone(&shared.sink);
            tokio::spawn(async move {
                while let Ok(Some(line)) = stderr.next_line().await {
                    sink.stderr_line(line);
                }
            });
        }
        let (exited_tx, exited) = watch::channel(false);
        tokio::spawn(read_loop(Arc::clone(&shared), stdout, process, exited_tx));
        Ok(Connection { shared, exited })
    }

    /// Sends a request and returns the answer's `result`. `limit` covers the
    /// write and the wait. The answer is in the sink before this returns.
    pub async fn request(
        &self,
        method: &'static str,
        params: Value,
        limit: Duration,
    ) -> Result<Value, RequestError> {
        let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
        // Registered before the write, so the answer finds it however soon
        // it comes, and forgotten however this function is left.
        let (answer_tx, answer_rx) = oneshot::channel();
        lock(&self.shared.waiting).insert(id, answer_tx);
        let _forget = Forget {
            shared: &self.shared,
            id,
        };
        let message = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let asked = async {
            // A write fails only when the process is going away, and the
            // sender is dropped only when it has gone.
            self.shared.write(message).await.ok()?;
            answer_rx.await.ok()
        };
        let answer = tokio::time::timeout(limit, asked)
            .await
            .map_err(|_| RequestError::NoAnswer { method })?
            .ok_or(RequestError::Ended { method })?;
        match answer.get("error") {
            Some(error) => Err(RequestError::Refused {
                method,
                code: error["code"].as_i64().unwrap_or_default(),
                message: error["message"]
                    .as_str()
                    .unwrap_or("no reason given")
                    .to_string(),
            }),
            None => Ok(answer["result"].clone()),
        }
    }

    /// Sends a request whose answer nobody here waits for: it reaches the
    /// sink, as every line does, and the projector reads it. Returns once the
    /// request is written.
    pub async fn post(&self, method: &str, params: Value) -> Result<(), AdapterError> {
        let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
        self.shared
            .write(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
            .await
    }

    /// Sends a notification, which the server does not answer.
    pub async fn notify(&self, method: &str, params: Value) -> Result<(), AdapterError> {
        self.shared
            .write(json!({ "jsonrpc": "2.0", "method": method, "params": params }))
            .await
    }

    /// The server's request `id`, while it waits for an answer.
    pub fn asked(&self, id: &str) -> Option<Asked> {
        lock(&self.shared.pending).get(id).cloned()
    }

    /// Every request of the server's that waits for an answer: its id and
    /// method.
    pub fn waiting_requests(&self) -> Vec<(String, String)> {
        let pending = lock(&self.shared.pending);
        let waiting = pending.iter();
        waiting
            .map(|(id, asked)| (id.clone(), asked.method.clone()))
            .collect()
    }

    /// Answers the server's request `id` with `result`. One that is not
    /// waiting for an answer, or was given one, is
    /// [`AdapterError::UnknownRequest`].
    pub async fn answer(&self, id: &str, result: Value) -> Result<(), AdapterError> {
        if lock(&self.shared.pending).remove(id).is_none() {
            return Err(AdapterError::UnknownRequest(id.to_string()));
        }
        self.shared
            .write(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
            .await
    }

    /// Closes stdin, which ends the server, and returns once the process has
    /// exited; kills it when it has not within `grace`.
    pub async fn close(&self, grace: Duration) {
        let mut exited = self.exited.clone();
        let graceful = tokio::time::timeout(grace, async {
            // Inside the limit: a write stuck on a server that stopped
            // reading holds the lock.
            self.shared.stdin.lock().await.take();
            raised(&mut exited).await;
        });
        if graceful.await.is_err() {
            self.shared.kill.send_replace(true);
            raised(&mut self.exited.clone()).await;
        }
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.shared.kill.send_replace(true);
    }
}

/// Forgets a request when dropped: answered, timed out, or let go of.
struct Forget<'a> {
    shared: &'a Shared,
    id: u64,
}

impl Drop for Forget<'_> {
    fn drop(&mut self) {
        lock(&self.shared.waiting).remove(&self.id);
    }
}

impl Shared {
    /// Records `message` and writes it, both under the stdin lock, so lines
    /// are recorded in the order they are written.
    async fn write(&self, message: Value) -> Result<(), AdapterError> {
        let line = message.to_string();
        let mut kill = self.kill.subscribe();
        let mut stdin = tokio::select! {
            stdin = self.stdin.lock() => stdin,
            () = raised(&mut kill) => return Err(AdapterError::NotRunning),
        };
        let writer = stdin.as_mut().ok_or(AdapterError::NotRunning)?;
        self.sink.record(Direction::Host, line.clone());
        tokio::select! {
            written = writer.write_line(&line) => Ok(written?),
            () = raised(&mut kill) => Err(AdapterError::NotRunning),
        }
    }

    /// Records one stdout line and does what it asks for. A line that is not
    /// JSON is only recorded; the projector passes it through.
    async fn on_line(&self, line: String) {
        let message: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
        let method = message.get("method").and_then(Value::as_str);
        let id = message.get("id");
        match (method, id) {
            // A request from the server.
            (Some(method), Some(id)) => {
                let served = id.as_str().filter(|_| self.serves.contains(&method));
                let params = &message["params"];
                let at_once = served.and_then(|_| (self.at_once)(method, params));
                // Pending before the line is recorded, so an answer given as
                // soon as the owner sees the line finds the request.
                if let Some(id) = served.filter(|_| at_once.is_none()) {
                    let asked = Asked {
                        method: method.to_string(),
                        params: params.clone(),
                    };
                    lock(&self.pending).insert(id.to_string(), asked);
                }
                self.sink.record(Direction::Backend, line);
                let answer = match served {
                    Some(_) => at_once.map(|result| ("result", result)),
                    None => Some((
                        "error",
                        json!({ "code": METHOD_NOT_FOUND, "message": "Method not found" }),
                    )),
                };
                if let Some((key, value)) = answer {
                    let mut response = json!({ "jsonrpc": "2.0", "id": id });
                    response[key] = value;
                    // A failed write means the process is going away.
                    let _ = self.write(response).await;
                }
            }
            // An answer. Ours have number ids and the server's requests
            // string ids, and the two count over the same numbers, so "2" is
            // never read as 2.
            (None, Some(id)) => {
                let waiting = id.as_u64().and_then(|id| lock(&self.waiting).remove(&id));
                self.sink.record(Direction::Backend, line);
                if let Some(waiting) = waiting {
                    let _ = waiting.send(message);
                }
            }
            _ => self.sink.record(Direction::Backend, line),
        }
    }
}

/// Reads stdout until the process exits or stdout ends, then reports the
/// exit, once and after the last line.
async fn read_loop(
    shared: Arc<Shared>,
    mut stdout: Box<dyn LineReader>,
    mut process: Box<dyn Process>,
    exited: watch::Sender<bool>,
) {
    enum Next {
        Line(io::Result<Option<String>>),
        Exited(io::Result<ProcessExit>),
        Kill,
    }

    let mut kill = shared.kill.subscribe();
    let mut killed = false;
    let mut reading = true;
    let exit = loop {
        // `select!` only picks; the work follows once the other branches'
        // borrows are gone.
        let next = tokio::select! {
            line = stdout.next_line(), if reading => Next::Line(line),
            exit = process.wait() => Next::Exited(exit),
            () = raised(&mut kill), if !killed => Next::Kill,
        };
        match next {
            Next::Line(Ok(Some(line))) => shared.on_line(line).await,
            Next::Line(Ok(None) | Err(_)) => reading = false,
            Next::Exited(exit) => break exit,
            Next::Kill => {
                let _ = process.kill().await;
                killed = true;
            }
        }
    };
    let deadline = Instant::now() + DRAIN_MAX;
    while reading {
        let quiet = deadline.min(Instant::now() + DRAIN_IDLE);
        match tokio::time::timeout_at(quiet, stdout.next_line()).await {
            Ok(Ok(Some(line))) => shared.on_line(line).await,
            _ => reading = false,
        }
    }

    // No write can succeed now. Stdin goes before the waiting requests are
    // let go of, so a request made meanwhile fails at its write.
    shared.kill.send_replace(true);
    shared.stdin.lock().await.take();
    lock(&shared.waiting).clear();
    lock(&shared.pending).clear();
    shared.sink.process_exited(exit);
    let _ = exited.send(true);
}

/// Returns once the flag is raised; never, when nothing is left to raise it.
async fn raised(flag: &mut watch::Receiver<bool>) {
    if flag.wait_for(|raised| *raised).await.is_err() {
        std::future::pending::<()>().await;
    }
}

/// Locks a mutex, carrying on if a panic poisoned it: the maps behind these
/// change in whole steps.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
