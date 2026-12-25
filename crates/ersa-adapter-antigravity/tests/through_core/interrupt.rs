//! Stopping an Antigravity turn through Core's API, against the stand-in CLI.

use serde_json::{Value, json};

use crate::permissions::{Asking, of_type};
use crate::session::noted;

impl Asking {
    async fn interrupt(&mut self) {
        let id = json!({ "id": self.id });
        self.client.result("session.interrupt", id).await;
    }
}

/// What the stand-in was sent from the cancel on: each notification's method
/// and each answer.
fn from_the_cancel(asking: &Asking) -> Vec<Value> {
    let noted = noted(asking.cli());
    let lines = noted.iter().skip_while(|n| n["method"] != "session/cancel");
    lines
        .map(|n| n.get("result").unwrap_or(&n["method"]).clone())
        .collect()
}

// verifies: PROTO-ANTIGRAVITY-ACP-R16
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_cancels_the_turn_and_every_pending_permission_request() {
    let mut asking = Asking::after("Run `echo one` and `echo two` at once", 2).await;

    asking.interrupt().await;
    let events = asking.finish().await;

    let cancelled = json!({ "outcome": { "outcome": "cancelled" } });
    assert_eq!(
        from_the_cancel(&asking),
        [json!("session/cancel"), cancelled.clone(), cancelled]
    );
    let decided = of_type(&events, "permission.decided");
    assert_eq!(decided.len(), 2);
    for one in decided {
        assert_eq!(one["behavior"], "deny");
        assert_eq!(one["decided_by"], "backend");
    }
    assert_eq!(
        of_type(&events, "turn.completed")[0]["outcome"],
        "interrupted"
    );
    assert_eq!(asking.waiting().await, (json!("idle"), vec![]));
}

// verifies: PROTO-ANTIGRAVITY-ACP-R16
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_cancels_a_pending_question() {
    let mut asking = Asking::until("Ask me which fruit", "question.asked", 1).await;

    asking.interrupt().await;
    let events = asking.finish().await;

    assert_eq!(
        from_the_cancel(&asking),
        [json!("session/cancel"), json!({ "action": "cancel" })]
    );
    let answered = of_type(&events, "question.answered")[0];
    assert_eq!(answered["answered_by"], "backend");
    assert_eq!(answered["declined"], false);
    assert_eq!(
        of_type(&events, "turn.completed")[0]["outcome"],
        "interrupted"
    );
    assert_eq!(asking.waiting().await, (json!("idle"), vec![]));
}

/// The message steers the turn, so the first prompt has ended by the time of
/// the stop and the answer to the second ends the one turn.
// verifies: PROTO-ANTIGRAVITY-ACP-R16
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_after_a_message_during_the_turn_ends_that_one_turn() {
    let mut asking = Asking::until("Count to forty", "assistant.text", 1).await;
    let more = json!({ "id": asking.id, "text": "Count again" });
    asking.client.result("session.send", more).await;

    asking.interrupt().await;
    let events = asking.finish().await;

    assert_eq!(of_type(&events, "turn.started").len(), 0);
    let ended = of_type(&events, "turn.completed");
    assert_eq!(ended.len(), 1);
    assert_eq!(ended[0]["outcome"], "interrupted");
    assert_eq!(asking.waiting().await, (json!("idle"), vec![]));
}
