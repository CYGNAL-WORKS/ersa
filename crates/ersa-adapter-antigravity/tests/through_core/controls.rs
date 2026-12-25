//! Changing a running Antigravity session's controls through Core's API,
//! against the stand-in CLI.

use serde_json::{Value, json};

use crate::permissions::Asking;

impl Asking {
    /// The session as `session.list` gives it.
    async fn row(&mut self) -> Value {
        self.client.result("session.list", json!({})).await[0].clone()
    }
}

/// Sent while the turn waits on a permission request, so it is a running
/// turn's change.
// verifies: PROTO-ANTIGRAVITY-ACP-R24
#[tokio::test(flavor = "multi_thread")]
async fn a_change_of_mode_during_a_turn_is_sent_at_once() {
    let mut asking = Asking::after("Run `echo ersa`", 1).await;
    let change = json!({ "id": asking.id, "permission_mode": "plan" });

    let row = asking
        .client
        .result("session.set_permission_mode", change)
        .await;

    assert_eq!(row["permission_mode"], "plan");
    assert_eq!(row["state"], "waiting_user");
    let last = asking.set().pop().unwrap();
    assert_eq!(last, json!(["session/set_mode", "plan"]));
}

// verifies: PROTO-ANTIGRAVITY-ACP-R24
#[tokio::test(flavor = "multi_thread")]
async fn a_refused_mode_fails_with_the_servers_reason() {
    let mut asking = Asking::with("FAKE_AGY_REFUSE_MODE", "auto", "Run `echo ersa`").await;
    let change = json!({ "id": asking.id, "permission_mode": "auto" });

    let error = asking
        .client
        .error("session.set_permission_mode", change)
        .await;

    let message = error["message"].as_str().unwrap();
    assert!(message.contains("Mode not available: auto"), "{error}");
    assert_eq!(asking.row().await["permission_mode"], "default");
}
