//! Which of Ersa's sessions a backend's address for one belongs to, so a
//! message another session sent can say which session that is
//! (PROTO-AGENT-EVENTS-R29).
//!
//! A backend whose sessions message each other names a sender by an address
//! of its own, which says nothing to a client. The adapter reports each live
//! session's address, Core notes it here, and a message whose sender's
//! address is noted gains that session's id as Core publishes it. The address
//! is the backend's, and its process's alone, so it is noted only while the
//! session is live and stored nowhere.

use std::collections::HashMap;
use std::sync::Mutex;

use ersa_protocol::events::{Envelope, Event};

use crate::lock;

#[derive(Debug, Default)]
pub(super) struct Addresses {
    /// Ersa's session ids by the backend's address for the session.
    sessions: Mutex<HashMap<String, String>>,
}

impl Addresses {
    /// Notes `address` as live session `id`'s, in place of any it had.
    pub(super) fn note(&self, address: &str, id: &str) {
        let mut sessions = lock(&self.sessions);
        if sessions.get(address).is_none_or(|noted| noted != id) {
            sessions.retain(|_, noted| noted != id);
            sessions.insert(address.to_string(), id.to_string());
        }
    }

    /// Lets go of session `id`'s address, once its live run is over.
    pub(super) fn forget(&self, id: &str) {
        lock(&self.sessions).retain(|_, noted| noted != id);
    }

    /// Gives each message from another session among `events` the id of the
    /// session that sent it, when its address is one Core noted.
    pub(super) fn name_senders(&self, events: &mut [Envelope]) {
        for envelope in events {
            let Event::UserMessage(message) = &mut envelope.event else {
                continue;
            };
            let Some(peer) = &mut message.peer else {
                continue;
            };
            peer.session_id = lock(&self.sessions).get(&peer.address).cloned();
        }
    }
}
