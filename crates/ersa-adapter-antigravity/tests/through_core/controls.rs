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

/// What the stand-in was asked to set since it had been asked `before`.
fn since(asking: &Asking, before: &mut usize) -> Vec<Value> {
    let all = asking.set();
    let new = all[*before..].to_vec();
    *before = all.len();
    new
}

/// The stand-in's `gemini-carbon` has no `xhigh`, and it names its level
/// setting `thinking`.
// verifies: PROTO-ANTIGRAVITY-ACP-R24
#[tokio::test(flavor = "multi_thread")]
async fn a_change_of_model_sets_the_named_level_again_when_the_model_has_it() {
    let named = json!({});
    let mut asking = Asking::with("FAKE_AGY_EXTRA", "1", named, "Run `echo ersa`").await;
    let id = asking.id.clone();
    // Core named no model: the session reports the server's own.
    assert_eq!(asking.row().await["model"], "gemini-pro");
    let mut before = asking.set().len();
    let model = |model: &str| json!({ "id": id, "model": model });

    // No level named yet, so none is sent.
    let change = model("gemini-flash");
    asking.client.result("session.set_model", change).await;
    assert_eq!(
        since(&asking, &mut before),
        [json!(["model", "gemini-flash"])]
    );

    let change = json!({ "id": id, "effort": "xhigh" });
    asking.client.result("session.set_effort", change).await;
    assert_eq!(since(&asking, &mut before), [json!(["thinking", "xhigh"])]);

    for (next, again) in [
        ("gemini-pro", true),
        ("gemini-carbon", false),
        ("gemini-flash", true),
    ] {
        let row = asking.client.result("session.set_model", model(next)).await;

        let mut sent = vec![json!(["model", next])];
        sent.extend(again.then(|| json!(["thinking", "xhigh"])));
        assert_eq!(since(&asking, &mut before), sent, "{next}");
        assert_eq!(row["model"], next);
    }
}

// verifies: PROTO-ANTIGRAVITY-ACP-R24
#[tokio::test(flavor = "multi_thread")]
async fn the_level_named_at_the_start_is_set_again_after_a_change_of_model() {
    let named = json!({ "effort": "low" });
    let mut asking = Asking::with("FAKE_AGY_EXTRA", "1", named, "Run `echo ersa`").await;
    let mut before = asking.set().len();
    let change = json!({ "id": asking.id, "model": "gemini-flash" });

    asking.client.result("session.set_model", change).await;

    assert_eq!(
        since(&asking, &mut before),
        [json!(["model", "gemini-flash"]), json!(["thinking", "low"])]
    );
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

/// The next tile of the session that `wanted` picks.
async fn tile_where(asking: &mut Asking, wanted: impl Fn(&Value) -> bool) -> Value {
    let id = asking.id.clone();
    let told = asking.client.notification_where(|n| {
        n["method"] == "session.tile"
            && n["params"]["session_id"] == id
            && wanted(&n["params"]["tile"])
    });
    told.await["params"]["tile"].clone()
}

/// A change of mode waits for the running turn's end: the tile says which
/// mode the turn follows until then, in what Core sends and in the list.
// verifies: PROTO-CORE-API-R205
// verifies: PROTO-ANTIGRAVITY-ACP-R47
#[tokio::test(flavor = "multi_thread")]
async fn the_tile_says_which_mode_the_running_turn_follows_until_it_ends() {
    for end in ["interrupt", "stop"] {
        let mut asking = Asking::after("Run `echo ersa`", 1).await;
        let id = asking.id.clone();
        assert_eq!(
            asking.row().await["tile"].get("turn_permission_mode"),
            None,
            "nothing changed yet"
        );

        let change = json!({ "id": id, "permission_mode": "auto" });
        asking
            .client
            .result("session.set_permission_mode", change)
            .await;
        let tile = tile_where(&mut asking, |t| t.get("turn_permission_mode").is_some()).await;
        assert_eq!(tile["turn_permission_mode"], "default");
        let row = asking.row().await;
        assert_eq!(row["tile"]["turn_permission_mode"], "default");
        assert_eq!(row["permission_mode"], "auto");

        let ended = json!({ "id": id });
        asking.client.result(&format!("session.{end}"), ended).await;
        let state = if end == "stop" { "ended" } else { "idle" };
        let tile = tile_where(&mut asking, |t| t["state"] == state).await;
        assert_eq!(tile.get("turn_permission_mode"), None, "{end}: {tile:#}");
        let row = asking.row().await;
        assert_eq!(row["tile"].get("turn_permission_mode"), None, "{end}");
    }
}

// verifies: PROTO-ANTIGRAVITY-ACP-R24
#[tokio::test(flavor = "multi_thread")]
async fn a_refused_mode_fails_with_the_servers_reason() {
    let named = json!({});
    let mut asking = Asking::with("FAKE_AGY_REFUSE_MODE", "auto", named, "Run `echo ersa`").await;
    let change = json!({ "id": asking.id, "permission_mode": "auto" });

    let error = asking
        .client
        .error("session.set_permission_mode", change)
        .await;

    let message = error["message"].as_str().unwrap();
    assert!(message.contains("Mode not available: auto"), "{error}");
    assert_eq!(asking.row().await["permission_mode"], "default");
}
