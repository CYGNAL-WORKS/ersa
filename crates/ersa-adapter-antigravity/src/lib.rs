//! The Antigravity adapter. It drives the person's own Antigravity CLI
//! through its Agent Client Protocol server, `agy acp` (ADR 0055).
//!
//! The protocol is described in `docs/briefs/PROTO-ANTIGRAVITY-ACP.md`, with
//! recordings under `docs/briefs/protocol/fixtures/antigravity/` that the
//! tests play. It starts the CLI through Core's transport interface, never a
//! concrete transport.
//!
//! - [`AntigravityAdapter`] is what Core registers.
//! - `attachments` puts a message's images, files and folders in its prompt.
//! - `command` runs the CLI's commands that answer and exit.
//! - [`connection`] speaks JSON-RPC with one server process.
//! - `controls` holds the modes and levels, and reads the server's settings.
//! - `delete` has the CLI delete a session's conversation.
//! - `history` reads a stopped session's conversation from the CLI.
//! - `hub` renames a session through the CLI's web service.
//! - `list` asks the CLI for its sessions, with their titles.
//! - `probe` asks the CLI whether it is signed in and which models it has.
//! - `projector` turns a session's raw lines into Ersa events.
//! - `questions` translates the agent's questions and their answers.

mod attachments;
mod command;
pub mod connection;
mod controls;
mod delete;
mod driver;
mod history;
mod hub;
mod list;
mod platform;
mod probe;
mod projector;
mod questions;

pub use driver::AntigravityAdapter;

/// The backend's name in `source.backend` and the Core API.
pub const BACKEND: &str = "antigravity";

/// The oldest and the newest CLI version the recordings were made on
/// (PROTO-ANTIGRAVITY-ACP, Versioning).
pub const MIN_TESTED_VERSION: &str = "1.5.31";
pub const MAX_TESTED_VERSION: &str = "1.5.31";
