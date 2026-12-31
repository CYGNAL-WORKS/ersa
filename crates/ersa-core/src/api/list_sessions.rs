//! What the harness tools server's `list_sessions` answers
//! (PROTO-HARNESS-TOOLS, list_sessions).

use std::collections::HashMap;

use serde_json::{Value, json};

use crate::persistence;
use crate::state::Core;

/// The person's sessions as session `caller` is told of them: words for the
/// agent, a line for each, and the same as data. In the order `session.list`
/// gives them, less `caller`, the archived ones and those being deleted.
///
/// Read as Core has them, without looking at any backend's records again, so
/// a call never waits on a backend.
pub async fn list_sessions(core: &Core, caller: &str) -> persistence::Result<(String, Vec<Value>)> {
    let mut projects: HashMap<String, String> = HashMap::new();
    for project in core.store.projects().await? {
        for workspace in core.store.workspaces(project.id).await? {
            projects.insert(workspace.id, project.name.clone());
        }
    }
    let mut lines = Vec::new();
    let mut sessions = Vec::new();
    for session in core.sessions.list() {
        if session.id == caller || session.archived || session.deleting.is_some() {
            continue;
        }
        let project = projects.get(&session.workspace_id);
        let status = json!(session.tile.state);
        lines.push(format!(
            "{} (project {}, {}, {}, id {})",
            session.title.as_deref().unwrap_or("Untitled session"),
            project.map_or("unknown", String::as_str),
            session.backend,
            status.as_str().unwrap_or_default(),
            session.id,
        ));
        let mut listed = json!({
            "session_id": session.id,
            "backend": session.backend,
            "status": status,
        });
        // Left out rather than null, as `session.list` leaves out a title.
        if let Some(title) = session.title {
            listed["title"] = json!(title);
        }
        if let Some(project) = project {
            listed["project"] = json!(project);
        }
        sessions.push(listed);
    }
    let text = if lines.is_empty() {
        "The person has no other sessions.".to_string()
    } else {
        lines.join("\n")
    };
    Ok((text, sessions))
}
