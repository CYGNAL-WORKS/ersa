//! A session's controls: the modes and levels the adapter states, and the
//! settings the server reports (PROTO-ANTIGRAVITY-ACP, Controls).

use ersa_adapter::{BackendChoices, Effort};
use ersa_protocol::core_api::Choice;
use serde_json::Value;

/// The categories the server files its settings under.
pub(crate) const MODEL: &str = "model";
pub(crate) const LEVEL: &str = "thought_level";
pub(crate) const MODE: &str = "mode";

/// The modes and levels of the tested versions, in the server's order and
/// words (fixture 00, PROTO-ANTIGRAVITY-ACP-R21).
pub(crate) fn choices() -> BackendChoices {
    BackendChoices {
        efforts: [
            ("low", "Low"),
            ("medium", "Medium"),
            ("high", "High"),
            ("xhigh", "Extra"),
        ]
        .map(|(id, label)| Effort {
            id: id.into(),
            label: label.into(),
        })
        .into(),
        permission_modes: [
            (
                "default",
                "Default",
                "Ask before edits and commands, per your permission settings.",
            ),
            (
                "accept-edits",
                "Accept edits",
                "Approve file edits in the workspace without asking.",
            ),
            (
                "auto",
                "Auto",
                "Approve edits and safe commands; ask before irreversible actions.",
            ),
            ("plan", "Plan", "Plan carefully before executing a task."),
        ]
        .map(|(id, label, description)| Choice {
            id: id.into(),
            label: label.into(),
            default: id == "default",
            description: Some(description.into()),
        })
        .into(),
    }
}

/// Whether `mode` asks the person less than `than`. A mode not ranked here
/// asks least of all, so nothing is taken to ask more than it does.
pub(crate) fn asks_less(mode: &str, than: &str) -> bool {
    const MOST_TO_LEAST: [&str; 4] = ["plan", "default", "accept-edits", "auto"];
    let rank = |mode: &str| {
        MOST_TO_LEAST
            .iter()
            .position(|ranked| *ranked == mode)
            .unwrap_or(MOST_TO_LEAST.len())
    };
    rank(mode) > rank(than)
}

/// One setting as an answer's `configOptions` holds it.
pub(crate) struct Setting<'a> {
    /// What `session/set_config_option` names it by.
    pub id: &'a str,
    pub current: Option<&'a str>,
    /// Each value it can take, with the server's name for it.
    pub values: Vec<(&'a str, &'a str)>,
}

/// The setting filed under `category` in an answer; `None` when the answer
/// has none, as a model without levels has no [`LEVEL`].
pub(crate) fn setting<'a>(answer: &'a Value, category: &str) -> Option<Setting<'a>> {
    let option = answer["configOptions"]
        .as_array()?
        .iter()
        .find(|option| option["category"] == category)?;
    let values = option["options"].as_array()?.iter().filter_map(|value| {
        let id = value["value"].as_str()?;
        Some((id, value["name"].as_str().unwrap_or(id)))
    });
    Some(Setting {
        id: option["id"].as_str()?,
        current: option["currentValue"].as_str(),
        values: values.collect(),
    })
}
