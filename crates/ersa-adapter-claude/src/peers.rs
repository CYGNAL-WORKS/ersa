//! A message another session sent this one with the CLI's own `SendMessage`
//! (PROTO-CLAUDE-CODE-STREAM, `user`: 2.1.330 fixtures 06 and 07). It arrives
//! as a `user` line, or a record entry, whose `origin` is
//! `{kind: "peer", from, name, body, ...}`: `from` is the sending session's
//! address, `name` its session's name and `body` the words it sent. The
//! line's own text wraps the body in the CLI's `<cross-session-message>`
//! element, after a lead line and before guidance the CLI writes for its
//! model, so the body is what the transcript shows (FLOW-CO-WORK-R02).

use ersa_protocol::events::{MessageOrigin, Peer, UserMessage};
use serde_json::Value;

/// Whether an `origin` is that of a background subagent's report, handed back
/// to the session that started it. The CLI delivers it as it does another
/// session's message, `kind` `peer` included, and marks it `handback: true`;
/// no session sent it, so callers ask this before [`peer_message`] and show
/// no message (PROTO-CLAUDE-CODE-STREAM-R102).
pub(crate) fn is_hand_back(origin: Option<&Value>) -> bool {
    origin.is_some_and(|origin| {
        origin.get("kind").and_then(Value::as_str) == Some("peer")
            && origin.get("handback").and_then(Value::as_bool) == Some(true)
    })
}

/// The `user.message` of a message from another session, from its `origin`
/// and, should the origin carry no `body`, the message's own text, which
/// `text` gives; `None` when the origin is not a peer's, so the message is
/// read as any other.
pub(crate) fn peer_message(
    origin: Option<&Value>,
    text: impl FnOnce() -> String,
) -> Option<UserMessage> {
    let origin = origin?;
    if origin.get("kind").and_then(Value::as_str) != Some("peer") {
        return None;
    }
    let field = |key: &str| origin.get(key).and_then(Value::as_str).map(String::from);
    let text = field("body").unwrap_or_else(|| inside_element(&text()));
    // Both or neither: the protocol's `peer` needs the two. Which of Ersa's
    // sessions has the address is Core's to say.
    let peer = match (field("from"), field("name")) {
        (Some(address), Some(name)) => Some(Peer {
            address,
            name,
            session_id: None,
        }),
        _ => None,
    };
    Some(UserMessage {
        text,
        origin: MessageOrigin::PeerSession,
        peer,
        attachments: Vec::new(),
    })
}

/// The words inside the CLI's `<cross-session-message ...>` element, without
/// the lead line and guidance around it; the text as it is when it holds no
/// such element.
fn inside_element(text: &str) -> String {
    const OPEN: &str = "<cross-session-message";
    const CLOSE: &str = "</cross-session-message>";
    let Some(start) = text.find(OPEN) else {
        return text.to_string();
    };
    let after_open = &text[start..];
    let (Some(head_end), Some(end)) = (after_open.find('>'), after_open.find(CLOSE)) else {
        return text.to_string();
    };
    if head_end >= end {
        return text.to_string();
    }
    after_open[head_end + 1..end].trim_matches('\n').to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // verifies: FLOW-CO-WORK-R02
    // verifies: PROTO-CLAUDE-CODE-STREAM-R100
    #[test]
    fn without_a_body_the_words_inside_the_element_are_the_message() {
        let origin = json!({ "kind": "peer", "from": "uds:x", "name": "scratch-a" });
        let text = || {
            "Another Claude session sent a message:
<cross-session-message from=\"uds:x\" from-name=\"scratch-a\">
Hello
</cross-session-message>

This came from another Claude session."
                .to_string()
        };
        let message = peer_message(Some(&origin), text).unwrap();
        assert_eq!(message.text, "Hello");
        assert_eq!(message.origin, MessageOrigin::PeerSession);
        assert_eq!(
            message.peer,
            Some(Peer {
                address: "uds:x".into(),
                name: "scratch-a".into(),
                session_id: None,
            })
        );
    }

    // verifies: PROTO-CLAUDE-CODE-STREAM-R100
    #[test]
    fn without_both_the_address_and_the_name_there_is_no_peer() {
        for origin in [
            json!({ "kind": "peer", "name": "a", "body": "Hi" }),
            json!({ "kind": "peer", "from": "uds:x", "body": "Hi" }),
            json!({ "kind": "peer", "from": 7, "name": "a", "body": "Hi" }),
        ] {
            let message = peer_message(Some(&origin), String::new).unwrap();
            assert_eq!(message.origin, MessageOrigin::PeerSession);
            assert_eq!(message.peer, None, "{origin}");
            assert_eq!(message.text, "Hi");
        }
    }

    // verifies: PROTO-CLAUDE-CODE-STREAM-R102
    #[test]
    fn only_a_peer_origin_marked_true_is_a_hand_back() {
        let marked = |kind: &str, handback: Value| {
            is_hand_back(Some(&json!({ "kind": kind, "handback": handback })))
        };
        assert!(marked("peer", json!(true)));
        assert!(!marked("peer", json!(false)));
        assert!(!marked("peer", json!("true")));
        assert!(!marked("human", json!(true)));
        assert!(!is_hand_back(Some(&json!({ "kind": "peer" }))));
        assert!(!is_hand_back(None));
    }

    #[test]
    fn an_origin_that_is_not_a_peer_is_read_as_any_other_message() {
        assert!(peer_message(Some(&json!({ "kind": "human" })), String::new).is_none());
        assert!(peer_message(None, String::new).is_none());
    }
}
