//! The projection of a session's raw lines (PROTO-ANTIGRAVITY-ACP, A turn).

use ersa_adapter::{Projected, Projector, RawLine};
use ersa_protocol::events::{BackendPassthrough, Event};
use serde_json::Value;

/// Passes every line through: no session starts yet, so no line has a
/// meaning to project.
pub(crate) struct AntigravityProjector;

impl Projector for AntigravityProjector {
    fn version(&self) -> u32 {
        1
    }

    fn project(&mut self, line: &RawLine) -> Vec<Projected> {
        // A line that is not JSON is carried as it is.
        let payload =
            serde_json::from_str(&line.line).unwrap_or_else(|_| Value::String(line.line.clone()));
        let event = Event::BackendPassthrough(BackendPassthrough {
            backend: crate::BACKEND.into(),
            kind: kind_of(&payload),
            payload,
        });
        vec![Projected::from_line(line, event)]
    }
}

/// The message's method, joined with the kind of update it carries, such as
/// `session/update/usage_update`; `response` for an answer.
fn kind_of(message: &Value) -> String {
    let update = message.pointer("/params/update/sessionUpdate");
    match (message["method"].as_str(), update.and_then(Value::as_str)) {
        (Some(method), Some(update)) => format!("{method}/{update}"),
        (Some(method), None) => method.to_string(),
        (None, _) if message.get("id").is_some() => "response".into(),
        (None, _) => "unknown".into(),
    }
}
