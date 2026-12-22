//! The adapter as Core sees it, and how it starts the CLI.

use std::io;
use std::sync::Arc;
use std::time::Duration;

use ersa_adapter::{
    Adapter, AdapterError, AdapterSession, AdapterSink, BackendChoices, ModelReport, Process,
    ProcessSpec, Projector, SessionConfig, TitleRules, Transport, async_trait,
};
use serde_json::{Value, json};

use crate::connection::{Connection, RequestError};
use crate::projector::AntigravityProjector;
use crate::{controls, probe};

/// The Antigravity adapter (backend `antigravity`).
#[derive(Debug, Clone)]
pub struct AntigravityAdapter {
    program: String,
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
        }
    }

    /// Starts the CLI with `args`, in `cwd` or else Core's working folder.
    pub(crate) async fn spawn(
        &self,
        transport: &dyn Transport,
        args: &[&str],
        cwd: Option<String>,
    ) -> Result<Box<dyn Process>, AdapterError> {
        let spec = ProcessSpec {
            program: self.program.clone(),
            args: args.iter().map(|arg| arg.to_string()).collect(),
            cwd,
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
}
