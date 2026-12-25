//! What `backend.list` asks the CLI: whether it is signed in, and its models
//! with their levels (PROTO-ANTIGRAVITY-ACP, Controls and Signed out).

use std::io;
use std::sync::Arc;
use std::time::Duration;

use ersa_adapter::{
    AdapterError, AdapterSink, Direction, LineReader, ModelReport, ProcessExit, Transport,
};
use ersa_protocol::core_api::ModelChoice;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::time::Instant;

use crate::connection::{AUTHENTICATION_REQUIRED, Connection, RequestError};
use crate::controls::{LEVEL, MODEL, setting};
use crate::driver::{AntigravityAdapter, initialize};

/// How long the whole probe may take before its process is ended and the
/// probe fails (PROTO-ANTIGRAVITY-ACP, Requirements, The session record).
const PROBE_LIMIT: Duration = Duration::from_secs(60);

/// How long the server gets to exit once its stdin is closed.
pub(crate) const STOP_GRACE: Duration = Duration::from_secs(3);

/// The backend's report: signed out with no models
/// (PROTO-ANTIGRAVITY-ACP-R23), or its models with their levels and the
/// model and level a new session begins with (R22).
pub(crate) async fn models(
    adapter: &AntigravityAdapter,
    transport: &dyn Transport,
) -> Result<ModelReport, AdapterError> {
    let deadline = Instant::now() + PROBE_LIMIT;
    let signed_out = ModelReport {
        signed_out: true,
        ..ModelReport::default()
    };
    let folder = empty_folder()?;
    let cwd = folder.path().to_string_lossy().into_owned();
    if login_status(adapter, transport, &cwd, deadline).await?.code == Some(1) {
        return Ok(signed_out);
    }

    let process = adapter.spawn(transport, &["acp"], &cwd).await?;
    let connection = Connection::open(process, Arc::new(NoSession), &[], |_, _| None)?;
    let report = ask(&connection, &cwd, deadline).await;
    // Before `folder` is dropped, which removes it: Windows keeps a folder
    // that a process runs in.
    connection.close(STOP_GRACE).await;
    match report {
        Err(RequestError::Refused {
            code: AUTHENTICATION_REQUIRED,
            ..
        }) => Ok(signed_out),
        report => Ok(report?),
    }
}

/// A new empty folder for a server that holds no session of Ersa's, removed
/// when dropped: the CLI runs the hooks of the folder it works in, and the
/// one Core runs in may be a project the person does not trust (ADR 0028).
pub(crate) fn empty_folder() -> io::Result<TempDir> {
    tempfile::Builder::new()
        .prefix("ersa-antigravity-")
        .tempdir()
        // Never `NotFound`, which would say that the CLI is missing.
        .map_err(|e| io::Error::other(format!("could not make a folder to run agy in: {e}")))
}

/// How `agy login --status` exits. What it prints names the person's
/// account, so it is read and thrown away.
async fn login_status(
    adapter: &AntigravityAdapter,
    transport: &dyn Transport,
    cwd: &str,
    deadline: Instant,
) -> Result<ProcessExit, AdapterError> {
    let mut process = adapter
        .spawn(transport, &["login", "--status"], cwd)
        .await?;
    drop(process.take_stdin());
    let (stdout, stderr) = (process.take_stdout(), process.take_stderr());
    let exit = async {
        tokio::select! {
            exit = process.wait() => exit,
            // Read so that a full pipe never holds the command up. The exit
            // decides, so this branch never ends.
            exit = async {
                tokio::join!(discard(stdout), discard(stderr));
                std::future::pending().await
            } => exit,
        }
    };
    match tokio::time::timeout_at(deadline, exit).await {
        Ok(exit) => Ok(exit?),
        Err(_) => {
            process.kill().await?;
            Err(AdapterError::Protocol(
                "agy login --status did not end in time".into(),
            ))
        }
    }
}

async fn discard(reader: Option<Box<dyn LineReader>>) {
    if let Some(mut reader) = reader {
        while let Ok(Some(_)) = reader.next_line().await {}
    }
}

/// Opens a session in `cwd`, reads the models, and closes the session,
/// whether or not they could be read.
async fn ask(
    connection: &Connection,
    cwd: &str,
    deadline: Instant,
) -> Result<ModelReport, RequestError> {
    let left = || deadline.saturating_duration_since(Instant::now());
    initialize(connection, left()).await?;
    let new = "session/new";
    let opened = connection
        .request(new, json!({ "cwd": cwd, "mcpServers": [] }), left())
        .await?;
    let session = opened["sessionId"]
        .as_str()
        .ok_or(RequestError::Unreadable {
            method: new,
            missing: "a session id",
        })?;
    let report = read_models(connection, session, &opened, left).await;
    let closed = connection
        .request("session/close", json!({ "sessionId": session }), left())
        .await;
    let report = report?;
    closed?;
    Ok(report)
}

/// The models in `opened`, the answer that opened `session`, each with the
/// levels the server gives once that model is set.
async fn read_models(
    connection: &Connection,
    session: &str,
    opened: &Value,
    left: impl Fn() -> Duration,
) -> Result<ModelReport, RequestError> {
    let listed = setting(opened, MODEL)
        .filter(|models| !models.values.is_empty())
        .ok_or(RequestError::Unreadable {
            method: "session/new",
            missing: "a list of models",
        })?;
    let mut models = Vec::new();
    for &(id, name) in &listed.values {
        let params = json!({ "sessionId": session, "configId": listed.id, "value": id });
        let answer = connection
            .request("session/set_config_option", params, left())
            .await?;
        let levels = setting(&answer, LEVEL).map(|levels| {
            let ids = levels.values.iter().map(|(level, _)| level.to_string());
            ids.collect()
        });
        models.push(ModelChoice {
            id: id.to_string(),
            label: name.to_string(),
            default: listed.current == Some(id),
            // A session reports the same id.
            resolved: None,
            efforts: levels,
        });
    }
    Ok(ModelReport {
        models,
        default_effort: setting(opened, LEVEL)
            .and_then(|level| level.current)
            .map(String::from),
        signed_out: false,
    })
}

/// For a server that holds no session of Ersa's: its lines go nowhere, its
/// stderr to the log.
pub(crate) struct NoSession;

impl AdapterSink for NoSession {
    fn record(&self, _dir: Direction, _line: String) {}

    fn stderr_line(&self, line: String) {
        tracing::debug!(%line, "agy stderr, outside a session");
    }

    fn process_exited(&self, _exit: io::Result<ProcessExit>) {}
}
