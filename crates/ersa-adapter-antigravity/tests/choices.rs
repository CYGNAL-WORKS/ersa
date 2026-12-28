//! What the adapter states without asking the CLI: its modes, its levels'
//! names, and how the CLI is named and checked.

mod common;

use common::recorded_session;
use ersa_adapter::Adapter;
use ersa_adapter_antigravity::{AntigravityAdapter, BACKEND};

fn adapter() -> AntigravityAdapter {
    AntigravityAdapter::with_program("stand-in")
}

/// The modes and the levels are the server's own, in its order and words
/// (fixture 00).
// verifies: PROTO-ANTIGRAVITY-ACP-R21
#[test]
fn the_modes_and_levels_are_the_ones_the_server_gives() {
    let choices = adapter().choices();
    let recorded = recorded_session();

    let modes: Vec<_> = choices
        .permission_modes
        .iter()
        .map(|m| (m.id.as_str(), m.label.as_str(), m.description.as_deref()))
        .collect();
    let recorded_modes: Vec<_> = recorded["modes"]["availableModes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| {
            let text = |key: &str| m[key].as_str();
            (
                text("id").unwrap(),
                text("name").unwrap(),
                text("description"),
            )
        })
        .collect();
    assert_eq!(modes, recorded_modes);
    let ids: Vec<_> = modes.iter().map(|(id, _, _)| *id).collect();
    assert_eq!(ids, ["default", "accept-edits", "auto", "plan"]);

    let marked: Vec<_> = choices
        .permission_modes
        .iter()
        .filter(|m| m.default)
        .map(|m| m.id.as_str())
        .collect();
    assert_eq!(marked, ["default"]);

    let levels: Vec<_> = choices
        .efforts
        .iter()
        .map(|e| (e.id.as_str(), e.label.as_str()))
        .collect();
    let recorded_levels: Vec<_> = recorded["configOptions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["category"] == "thought_level")
        .unwrap()["options"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| (o["value"].as_str().unwrap(), o["name"].as_str().unwrap()))
        .collect();
    assert_eq!(levels, recorded_levels);
    let ids: Vec<_> = levels.iter().map(|(id, _)| *id).collect();
    assert_eq!(ids, ["low", "medium", "high", "xhigh"]);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R21
#[test]
fn the_modes_are_ranked_by_how_much_they_ask() {
    let adapter = adapter();
    let most_to_least = ["plan", "default", "accept-edits", "auto"];
    for (i, mode) in most_to_least.iter().enumerate() {
        for (j, than) in most_to_least.iter().enumerate() {
            assert_eq!(adapter.asks_less(mode, than), i > j, "{mode} than {than}");
        }
        // Nothing is known of a mode that is not ranked, so it is never taken
        // to ask as much.
        assert!(adapter.asks_less("new-mode", mode));
    }
}

#[test]
fn the_cli_is_named_and_its_version_checked() {
    let adapter = adapter();
    assert_eq!((adapter.backend(), BACKEND), ("antigravity", "antigravity"));
    assert_eq!(adapter.label(), "Antigravity");
    assert_eq!(adapter.tested_versions(), Some(("1.5.31", "1.5.31")));
    let command = adapter.version_command();
    assert_eq!(command.program, "stand-in");
    assert_eq!(command.args, ["--version"]);
}
