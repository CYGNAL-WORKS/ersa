//! The adapter as Core sees it, and how it starts the CLI.

use std::io;
use std::sync::Arc;
use std::time::Duration;

use ersa_adapter::{
    Adapter, AdapterError, AdapterSession, AdapterSink, BackendChoices, ListedRecord, ModelReport,
    Process, ProcessSpec, Projector, RecordEvent, RecordSummary, SessionConfig, TitleRules,
    Transport, async_trait,
};
use serde_json::{Value, json};

use crate::connection::{Connection, RequestError};
use crate::projector::AntigravityProjector;
use crate::{controls, list, probe};

/// The Antigravity adapter (backend `antigravity`).
#[derive(Debug, Clone)]
pub struct AntigravityAdapter {
    program: String,
    /// The listing of the CLI's sessions on its way, shared by clones.
    pub(crate) listing: list::OnItsWay,
}

impl AntigravityAdapter {
    /// Runs `agy`, found as Core finds any backend's command
    /// (PROTO-CORE-API-R148), or the program the `ERSA_AGY` environment
    /// variable names, which is how a stand-in takes its place.
    pub fn new() -> Self {
        let named = std::env::var("ERSA_AGY").ok().filter(|p| !p.is_empty());
        Self::with_program(named.unwrap_or_else(|| "agy".into()))
    }

    /// Runs `program` as the CLI.
    pub fn with_program(program: impl Into<String>) -> Self {
        AntigravityAdapter {
            program: program.into(),
            listing: list::OnItsWay::default(),
        }
    }

    /// Starts the CLI with `args` in the folder `cwd`.
    pub(crate) async fn spawn(
        &self,
        transport: &dyn Transport,
        args: &[&str],
        cwd: &str,
    ) -> Result<Box<dyn Process>, AdapterError> {
        let spec = ProcessSpec {
            program: self.program.clone(),
            args: args.iter().map(|arg| arg.to_string()).collect(),
            cwd: Some(cwd.into()),
            ..ProcessSpec::default()
        };
        transport.spawn(spec).await.map_err(|e| {
            // The kind is kept: Core reads `NotFound` as a missing backend.
            let message = format!("could not start Antigravity as `{}`: {e}", self.program);
            AdapterError::Io(io::Error::new(e.kind(), message))
        })
    }
}

impl Default for AntigravityAdapter {
    fn default() -> Self {
        AntigravityAdapter::new()
    }
}

/// Sends `initialize`, the first request on every connection, and returns
/// its answer. Without the `elicitation.form` capability the agent's
/// questions have no form to arrive in (PROTO-ANTIGRAVITY-ACP, Opening).
pub(crate) async fn initialize(
    connection: &Connection,
    limit: Duration,
) -> Result<Value, RequestError> {
    let params = json!({
        "protocolVersion": 1,
        "clientCapabilities": { "elicitation": { "form": {} } },
        "clientInfo": { "name": "ersa", "version": env!("CARGO_PKG_VERSION") },
    });
    connection.request("initialize", params, limit).await
}

#[async_trait]
impl Adapter for AntigravityAdapter {
    fn backend(&self) -> &str {
        crate::BACKEND
    }

    fn label(&self) -> &str {
        "Antigravity"
    }

    fn tested_versions(&self) -> Option<(&'static str, &'static str)> {
        Some((crate::MIN_TESTED_VERSION, crate::MAX_TESTED_VERSION))
    }

    /// `agy --version`, which prints the version alone (fixture 00).
    fn version_command(&self) -> ProcessSpec {
        ProcessSpec {
            program: self.program.clone(),
            args: vec!["--version".into()],
            ..ProcessSpec::default()
        }
    }

    /// The server takes no title, so no rule is the backend's: one line of
    /// at most 200 characters, as Claude Code's are.
    fn title_rules(&self) -> TitleRules {
        TitleRules {
            max_chars: 200,
            one_line: true,
        }
    }

    fn choices(&self) -> BackendChoices {
        controls::choices()
    }

    fn asks_less(&self, mode: &str, than: &str) -> bool {
        controls::asks_less(mode, than)
    }

    async fn models(&self, transport: Arc<dyn Transport>) -> Result<ModelReport, AdapterError> {
        probe::models(self, transport.as_ref()).await
    }

    async fn start(
        &self,
        _transport: Arc<dyn Transport>,
        _config: SessionConfig,
        _sink: Arc<dyn AdapterSink>,
    ) -> Result<Box<dyn AdapterSession>, AdapterError> {
        Err(AdapterError::Protocol(
            "Ersa can't start an Antigravity session yet".into(),
        ))
    }

    fn projector(&self) -> Box<dyn Projector> {
        Box::new(AntigravityProjector)
    }

    async fn list_records(
        &self,
        transport: Arc<dyn Transport>,
        cwd: &str,
    ) -> Result<Vec<ListedRecord>, AdapterError> {
        list::in_folder(self, transport, cwd).await
    }

    async fn summarize_record(
        &self,
        transport: Arc<dyn Transport>,
        _cwd: &str,
        backend_session_id: &str,
    ) -> Result<Option<RecordSummary>, AdapterError> {
        list::summary(self, transport, backend_session_id).await
    }

    async fn record_version(
        &self,
        transport: Arc<dyn Transport>,
        _cwd: &str,
        backend_session_id: &str,
    ) -> Result<Option<String>, AdapterError> {
        list::version(self, transport, backend_session_id).await
    }

    /// A session the list does not hold has no history
    /// (PROTO-ANTIGRAVITY-ACP-R30). One it holds has a history Ersa can't
    /// read yet, which is said rather than shown as an empty one.
    async fn read_record(
        &self,
        transport: Arc<dyn Transport>,
        _cwd: &str,
        backend_session_id: &str,
    ) -> Result<Arc<Vec<RecordEvent>>, AdapterError> {
        if list::holds(self, transport, backend_session_id).await? {
            return Err(AdapterError::Protocol(
                "Ersa can't read an Antigravity session's history yet".into(),
            ));
        }
        Ok(Arc::default())
    }
}
