//! An Antigravity session renamed through Core's API, with the stand-in CLI
//! and its hub, each a process of its own.

use serde_json::{Value, json};

use crate::delete::{Started, sessions, started};
use crate::session::noted;
use crate::support::listed;

/// Renames the session and checks that Ersa and the CLI both have the title.
async fn rename(session: &mut Started, title: &str) {
    let params = json!({ "id": session.id, "title": title });
    let renamed = session.client.result("session.set_title", params).await;
    assert_eq!(renamed["title"], title);
    shows(session, title).await;
}

async fn shows(session: &mut Started, title: &str) {
    let row = listed(&mut session.client, &session.id).await.unwrap();
    assert_eq!(row["title"], title);
    assert_eq!(sessions(session.cli.path())[0]["title"], title);
}

/// Live before its first message, live after one, and stopped: the name the
/// person gives is the CLI's own, and a turn after it leaves it.
// verifies: PROTO-ANTIGRAVITY-ACP-R50
#[tokio::test(flavor = "multi_thread")]
async fn a_session_is_renamed_before_its_first_message_after_it_and_stopped() {
    let mut session = started(&[]).await;
    rename(&mut session, "Before a word").await;

    let send = json!({ "id": session.id, "text": "Say hello" });
    session.client.result("session.send", send).await;
    session.client.events_until("turn.completed").await;
    shows(&mut session, "Before a word").await;
    rename(&mut session, "While it runs").await;

    let stop = json!({ "id": session.id });
    session.client.result("session.stop", stop).await;
    rename(&mut session, "Once stopped").await;

    // Each hub was asked for the title alone.
    let noted = noted(session.cli.path());
    let asked: Vec<&Value> = noted.iter().filter_map(|n| n.get("hub")).collect();
    assert_eq!(asked, ["UpdateConversation"; 3]);
}
