//! The fake backend's records of conversations had in its own tools, and
//! what the tests of backend-only sessions (`session.list_outside`,
//! `session.bring_in`) read of Core around them.

use std::sync::Arc;
use std::time::Duration;

use ersa_adapter::RecordEvent;
use ersa_core::Adapter;
use serde_json::{Value, json};

use super::fake::{
    self, Earlier, FakeAdapter, Filed, FiledRecord, FolderListing, FolderListings, Records,
};
use super::{Client, TestCore};

/// The fake backend's records and where it files them, shared by every Core
/// of a test.
#[derive(Default, Clone)]
pub struct Backend {
    pub records: Records,
    pub filed: Filed,
    pub earlier: Earlier,
    pub folders: FolderListings,
    pub list_gate: Arc<tokio::sync::Mutex<()>>,
    pub summary_gate: Arc<tokio::sync::Mutex<()>>,
    pub unreadable: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
    pub delete_gate: Arc<tokio::sync::Mutex<()>>,
    pub stats: Arc<fake::Stats>,
    pub names_new: Arc<std::sync::Mutex<Option<String>>>,
}

impl Backend {
    /// The fake adapter for backend `name`, keeping this backend's records.
    pub fn adapter(&self, name: &'static str) -> Arc<dyn Adapter> {
        let mut adapter = FakeAdapter::named(name);
        adapter.records = Arc::clone(&self.records);
        adapter.filed = Arc::clone(&self.filed);
        adapter.earlier = Arc::clone(&self.earlier);
        adapter.folder_listings = Arc::clone(&self.folders);
        adapter.list_gate = Arc::clone(&self.list_gate);
        adapter.summary_gate = Arc::clone(&self.summary_gate);
        adapter.unreadable = Arc::clone(&self.unreadable);
        adapter.delete_gate = Arc::clone(&self.delete_gate);
        adapter.stats = Arc::clone(&self.stats);
        adapter.names_new = Arc::clone(&self.names_new);
        Arc::new(adapter)
    }

    /// A record of a conversation had in the backend's own tools, whose
    /// first prompt is `prompt`, filed under folder `under` and naming `cwd`
    /// as its own.
    pub fn record(&self, id: &str, prompt: &str, under: &str, cwd: &str) {
        let events = vec![
            fake::recorded_user("m-1", prompt),
            fake::recorded_reply("m-1", "done"),
        ];
        self.record_of(id, events, under, cwd);
    }

    pub fn record_of(&self, id: &str, events: Vec<RecordEvent>, under: &str, cwd: &str) {
        self.records.lock().unwrap().insert(id.into(), events);
        self.file(id, under, cwd);
    }

    pub fn file(&self, id: &str, under: &str, cwd: &str) {
        self.filed.lock().unwrap().insert(
            id.into(),
            FiledRecord {
                under: under.into(),
                cwd: cwd.into(),
            },
        );
    }

    /// Record `id` carries on the conversation of each of `earlier`: the
    /// backend reports them as its earlier records, and lists none of them
    /// in a folder where it lists `id` (ADR 0042).
    pub fn carry_on(&self, id: &str, earlier: &[&str]) {
        self.earlier
            .lock()
            .unwrap()
            .insert(id.into(), earlier.iter().map(|e| e.to_string()).collect());
    }

    /// The listing of `folder` is held until the gate it returns is dropped.
    pub fn hold(&self, folder: &str) -> tokio::sync::OwnedMutexGuard<()> {
        let gate = Arc::new(tokio::sync::Mutex::new(()));
        let held = Arc::clone(&gate).try_lock_owned().unwrap();
        self.folders
            .lock()
            .unwrap()
            .insert(folder.into(), FolderListing::Held(gate));
        held
    }

    /// How many times Core asked for `folder`'s records, and when.
    pub fn listings_of(&self, folder: &str) -> Vec<tokio::time::Instant> {
        let listed = self.stats.folders_listed.lock().unwrap();
        listed
            .iter()
            .filter(|(path, _)| path == folder)
            .map(|(_, at)| *at)
            .collect()
    }
}

/// A project's workspaces, root first.
pub async fn workspaces(client: &mut Client, project_id: &Value) -> Vec<Value> {
    let listed = client
        .result("workspace.list", json!({ "project_id": project_id }))
        .await;
    listed.as_array().unwrap().clone()
}

pub fn path(workspace: &Value) -> String {
    workspace["path"].as_str().unwrap().to_string()
}

/// A session Ersa started in `workspace` with `backend`, sent one message so
/// its record exists, and stopped. Returns Core's id and the backend's.
pub async fn ersa_session(
    core: &TestCore,
    client: &mut Client,
    workspace: &Value,
    backend: &str,
) -> (Value, String) {
    let session = client
        .result(
            "session.create",
            json!({ "workspace_id": workspace["id"], "backend": backend }),
        )
        .await;
    client
        .result(
            "session.send",
            json!({ "id": session["id"], "text": "from ersa" }),
        )
        .await;
    client
        .result("session.stop", json!({ "id": session["id"] }))
        .await;
    // What the record says of the session (its title, first and last times)
    // comes from a read Core begins only after the stop has its answer, and
    // lands all at once. Wait for it, in process, so a test reads what Core
    // keeps rather than racing that read (#876). The fake's summary always
    // has a title: the session's first message.
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while !core
        .core()
        .sessions
        .list()
        .iter()
        .any(|s| s.id == session["id"] && s.title.is_some())
    {
        assert!(
            std::time::Instant::now() < deadline,
            "Core never held what the record says of {}: its one read after the stop \
             failed or took longer than Core gives it, and nothing reads it again",
            session["id"]
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // The id Core holds for it in the backend, as stored.
    let rows = core.core().store.sessions().await.unwrap();
    let row = rows.iter().find(|row| row.id == session["id"]).unwrap();
    let backend_id = row.backend_session_id.clone().expect("its backend id");
    (session["id"].clone(), backend_id)
}

/// What Core holds, read in process: every stored row, and the sessions as
/// `session.list` would answer them before it looks at any record.
pub async fn held(core: &TestCore) -> (Vec<ersa_core::persistence::SessionRow>, Value) {
    let core = core.core();
    let mut rows = core.store.sessions().await.unwrap();
    rows.sort_by(|a, b| a.id.cmp(&b.id));
    let mut listed = serde_json::to_value(core.sessions.list()).unwrap();
    listed
        .as_array_mut()
        .unwrap()
        .sort_by_key(|s| s["id"].as_str().unwrap().to_string());
    (rows, listed)
}

/// Waits until Core has asked for `folder`'s records `n` times in all.
pub async fn listed_times(backend: &Backend, folder: &str, n: usize) {
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while backend.listings_of(folder).len() < n {
        assert!(std::time::Instant::now() < deadline, "never listed");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// Makes the store `conn` holds what a Core from before the change for
/// existing installs wrote (FLOW-RESUME-SESSION-R31): at schema 15, with
/// the mark of a session stored from the backend's records, which `listed`
/// carry, as `session.list` once stored every record it found, and without
/// what later migrations add (migration 17's starting session).
pub fn as_written_before_the_change(conn: &rusqlite::Connection, listed: &[&Value]) {
    conn.execute_batch(
        "ALTER TABLE sessions ADD COLUMN started_elsewhere INTEGER NOT NULL DEFAULT 0
             CHECK (started_elsewhere IN (0, 1));
         DROP TRIGGER sessions_started_by_cleared;
         ALTER TABLE sessions DROP COLUMN started_by;
         PRAGMA user_version = 15;",
    )
    .unwrap();
    for id in listed {
        let marked = conn
            .execute(
                "UPDATE sessions SET started_elsewhere = 1 WHERE id = ?1",
                [id.as_str().unwrap()],
            )
            .unwrap();
        assert_eq!(marked, 1, "{id}");
    }
}
