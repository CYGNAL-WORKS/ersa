//! Attachments on `session.send`, the session's scratch folder, and
//! `attachment.inspect`, driven through the Core API over the real socket
//! with the fake adapter (`support/fake.rs`) standing in for a backend: it
//! records every message as Core handed it over. Each test works in
//! temporary folders: the session's workspace, and a folder outside it.

mod support;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use ersa_adapter::OutgoingAttachment;
use ersa_core::{Adapter, CoreConfig};
use serde_json::{Value, json};
use support::fake::{self, FakeAdapter, Stats};
use support::{
    Client, TestCore, assert_valid, assert_valid_notification, git_repo, kind, start_with_adapters,
    tempdir,
};

/// The first bytes of a PNG, and of a GIF: enough to tell each by.
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
const GIF: &[u8] = b"GIF89a\x01\0\x01\0\0\0\0;";

struct Setup {
    core: TestCore,
    stats: Arc<Stats>,
    client: Client,
    workspace_id: String,
    /// The session's workspace.
    workspace: PathBuf,
    /// A folder outside the workspace.
    outside: PathBuf,
}

async fn setup(adapter: FakeAdapter) -> Setup {
    setup_with(adapter, |_| {}).await
}

/// [`setup`], with `configure` applied to Core's configuration.
async fn setup_with(adapter: FakeAdapter, configure: impl FnOnce(&mut CoreConfig)) -> Setup {
    let stats = Arc::clone(&adapter.stats);
    let adapters: Vec<Arc<dyn Adapter>> = vec![Arc::new(adapter)];
    let core = start_with_adapters(tempdir(), configure, adapters).await;
    let mut client = core.client().await;
    let repo = core.dir.path().join("repo");
    git_repo(&repo);
    let project = client
        .result(
            "project.add",
            json!({ "host_id": "local", "path": repo.display().to_string(), "trusted": false }),
        )
        .await;
    // The root workspace: the project's own folder.
    let workspaces = client
        .result("workspace.list", json!({ "project_id": project["id"] }))
        .await;
    let root = &workspaces[0];
    let outside = core.dir.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    Setup {
        workspace_id: root["id"].as_str().unwrap().to_string(),
        workspace: PathBuf::from(root["path"].as_str().unwrap()),
        outside,
        core,
        stats,
        client,
    }
}

impl Setup {
    async fn session(&mut self) -> String {
        let session = self
            .client
            .result(
                "session.create",
                json!({ "workspace_id": self.workspace_id, "backend": fake::BACKEND }),
            )
            .await;
        session["id"].as_str().unwrap().to_string()
    }

    async fn send(&mut self, id: &str, text: &str, attachments: Value) -> Value {
        self.client
            .call(
                "session.send",
                json!({ "id": id, "text": text, "attachments": attachments }),
            )
            .await
    }

    fn messages(&self) -> Vec<ersa_adapter::OutgoingMessage> {
        self.stats.messages.lock().unwrap().clone()
    }

    fn scratch(&self, id: &str) -> PathBuf {
        self.workspace.join(".ersa").join("attachments").join(id)
    }
}

fn path(p: &Path) -> String {
    p.display().to_string()
}

fn file(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
    let path = dir.join(name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, bytes).unwrap();
    path
}

/// Whether `holds` comes to hold within ten seconds, checked every 50 ms:
/// for what Core does just after an answer, such as removing a copy.
async fn eventually(mut holds: impl FnMut() -> bool) -> bool {
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        if holds() {
            return true;
        }
        if std::time::Instant::now() > deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// The numbered copies in a session's scratch folder, `.partial` aside.
fn copies(scratch: &Path) -> Vec<String> {
    let mut names: Vec<String> = match std::fs::read_dir(scratch) {
        Ok(entries) => entries
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| n != ".partial")
            .collect(),
        Err(_) => Vec::new(),
    };
    names.sort();
    names
}

fn refused_at(response: &Value, index: u64) -> String {
    let error = &response["error"];
    assert_eq!(kind(error), "attachment_refused", "{response:#}");
    assert_eq!(error["data"]["index"], index, "{response:#}");
    error["message"].as_str().unwrap().to_string()
}

// verifies: PROTO-CORE-API-R21
#[tokio::test]
async fn images_go_inline_and_paths_inside_the_workspace_go_relative() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let id = s.session().await;
    let png = file(&s.outside, "shot.png", PNG);
    let inside = file(&s.workspace, "src/a.txt", b"hello\n");
    std::fs::create_dir_all(s.workspace.join("docs")).unwrap();
    let response = s
        .send(
            &id,
            "look",
            json!([
                { "kind": "image", "path": path(&png) },
                { "kind": "image", "media_type": "image/gif", "data": BASE64.encode(GIF) },
                { "kind": "file", "path": path(&inside) },
                { "kind": "folder", "path": path(&s.workspace.join("docs")) },
            ]),
        )
        .await;
    assert!(
        response["result"]["turn"].as_u64().unwrap() >= 1,
        "{response:#}"
    );
    let messages = s.messages();
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].text, "look");
    assert_eq!(
        messages[0].attachments,
        vec![
            OutgoingAttachment::Image {
                media_type: "image/png".into(),
                data: BASE64.encode(PNG),
            },
            OutgoingAttachment::Image {
                media_type: "image/gif".into(),
                data: BASE64.encode(GIF),
            },
            OutgoingAttachment::File {
                path: "src/a.txt".into()
            },
            OutgoingAttachment::Folder {
                path: "docs".into()
            },
        ]
    );
    // Nothing was copied: no scratch folder at all.
    assert!(!s.workspace.join(".ersa").exists());
}

// verifies: PROTO-CORE-API-R110
// verifies: PROTO-CORE-API-R111
#[tokio::test]
async fn attachments_from_outside_are_copied_into_the_sessions_own_scratch_folder() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let first = s.session().await;
    let second = s.session().await;
    let notes = file(&s.outside, "notes.md", b"# notes\n");
    file(&s.outside, "dir/a.txt", b"a");
    file(&s.outside, "dir/sub/b.txt", b"bb");

    let response = s
        .send(
            &first,
            "",
            json!([
                { "kind": "file", "path": path(&notes) },
                { "kind": "folder", "path": path(&s.outside.join("dir")) },
            ]),
        )
        .await;
    assert!(response.get("result").is_some(), "{response:#}");
    let sent = &s.messages()[0].attachments;
    assert_eq!(
        sent,
        &vec![
            OutgoingAttachment::File {
                path: format!(".ersa/attachments/{first}/1/notes.md")
            },
            OutgoingAttachment::Folder {
                path: format!(".ersa/attachments/{first}/2/dir")
            },
        ]
    );
    let scratch = s.scratch(&first);
    assert_eq!(
        std::fs::read(scratch.join("1").join("notes.md")).unwrap(),
        b"# notes\n"
    );
    assert_eq!(
        std::fs::read(scratch.join("2").join("dir").join("sub").join("b.txt")).unwrap(),
        b"bb"
    );
    // `.ersa/` is ignored by version control.
    assert_eq!(
        std::fs::read_to_string(s.workspace.join(".ersa").join(".gitignore")).unwrap(),
        "*\n"
    );

    // The next send numbers on, and the first message's copies stay.
    s.send(
        &first,
        "",
        json!([{ "kind": "file", "path": path(&notes) }]),
    )
    .await;
    assert_eq!(copies(&scratch), vec!["1", "2", "3"]);

    // Another session in the same workspace has its own folder and numbers.
    s.send(
        &second,
        "",
        json!([{ "kind": "file", "path": path(&notes) }]),
    )
    .await;
    assert_eq!(
        s.messages()[2].attachments,
        vec![OutgoingAttachment::File {
            path: format!(".ersa/attachments/{second}/1/notes.md")
        }]
    );
    assert_eq!(copies(&scratch), vec!["1", "2", "3"]);
}

// verifies: PROTO-CORE-API-R110
#[tokio::test]
async fn numbering_continues_past_the_highest_copy_already_there() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let id = s.session().await;
    // As a Core before a restart would have left it.
    std::fs::create_dir_all(s.scratch(&id).join("7")).unwrap();
    let notes = file(&s.outside, "notes.md", b"x");
    s.send(&id, "", json!([{ "kind": "file", "path": path(&notes) }]))
        .await;
    assert_eq!(
        s.messages()[0].attachments,
        vec![OutgoingAttachment::File {
            path: format!(".ersa/attachments/{id}/8/notes.md")
        }]
    );
}

// verifies: PROTO-CORE-API-R110
#[cfg(unix)]
#[tokio::test]
async fn a_copied_folder_leaves_its_links_out() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let id = s.session().await;
    let dir = s.outside.join("dir");
    file(&dir, "kept.txt", b"k");
    let secret = file(&s.outside, "secret.txt", b"s");
    std::os::unix::fs::symlink(&secret, dir.join("link.txt")).unwrap();
    s.send(&id, "", json!([{ "kind": "folder", "path": path(&dir) }]))
        .await;
    let copied = s.scratch(&id).join("1").join("dir");
    assert!(copied.join("kept.txt").exists());
    assert!(std::fs::symlink_metadata(copied.join("link.txt")).is_err());
}

// verifies: PROTO-CORE-API-R23
#[tokio::test]
async fn an_attachment_that_cant_be_sent_refuses_the_whole_message() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let id = s.session().await;
    let notes = path(&file(&s.outside, "notes.md", b"x"));
    let text = path(&file(&s.outside, "a.txt", b"not an image"));
    let big = path(&file(&s.outside, "big.png", &[PNG, &[0u8; 2048]].concat()));
    let gone = path(&s.outside.join("gone.txt"));
    // The workspace's parent holds the workspace.
    let parent = path(s.workspace.parent().unwrap());
    let cases = [
        (json!({ "kind": "file", "path": gone }), "nothing is at"),
        (
            json!({ "kind": "file", "path": format!("{notes}\u{7}") }),
            "control character",
        ),
        (json!({ "kind": "image", "path": text }), "not an image"),
        (json!({ "kind": "image", "path": big }), "larger"),
        (
            json!({ "kind": "image", "media_type": "image/png", "data": BASE64.encode(GIF) }),
            "image/png",
        ),
        (
            json!({ "kind": "folder", "path": parent }),
            "holds the session's workspace",
        ),
    ];
    for (bad, why) in cases {
        // The good one first: the bad one's place is named.
        let response = s
            .send(&id, "hi", json!([{ "kind": "file", "path": notes }, bad]))
            .await;
        let message = refused_at(&response, 1);
        assert!(message.contains(why), "{why}: {message}");
    }
    // Nothing was sent, and nothing copied stays.
    assert!(s.messages().is_empty());
    assert_eq!(copies(&s.scratch(&id)), Vec::<String>::new());
}

// verifies: PROTO-CORE-API-R23
#[tokio::test]
async fn a_scratch_folder_that_is_not_a_real_folder_refuses_the_copy() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let id = s.session().await;
    let notes = path(&file(&s.outside, "notes.md", b"x"));
    // `.ersa/.gitignore` must be a plain file.
    std::fs::create_dir_all(s.workspace.join(".ersa").join(".gitignore")).unwrap();
    let response = s
        .send(&id, "", json!([{ "kind": "file", "path": notes }]))
        .await;
    let message = refused_at(&response, 0);
    assert!(message.contains(".gitignore"), "{message}");
    assert!(s.messages().is_empty());
    assert!(!s.workspace.join(".ersa").join("attachments").exists());
}

// verifies: PROTO-CORE-API-R23
#[cfg(unix)]
#[tokio::test]
async fn a_linked_ersa_folder_is_never_written_through() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let id = s.session().await;
    let notes = path(&file(&s.outside, "notes.md", b"x"));
    let elsewhere = s.core.dir.path().join("elsewhere");
    std::fs::create_dir_all(&elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, s.workspace.join(".ersa")).unwrap();
    let response = s
        .send(&id, "", json!([{ "kind": "file", "path": notes }]))
        .await;
    refused_at(&response, 0);
    assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);
}

// verifies: PROTO-CORE-API-R25
// verifies: PROTO-CORE-API-R79
#[tokio::test]
async fn interrupt_cancels_a_send_still_waiting_for_its_backend() {
    // The backend's start is held until the test lets it go: the send
    // waits for it for as long as the test needs.
    let fake = FakeAdapter::new(1);
    let start_gate = Arc::clone(&fake.start_gate);
    let held = start_gate.lock().await;
    let mut s = setup(fake).await;
    let id = s.session().await;
    let notes = path(&file(&s.outside, "notes.md", b"x"));
    let send = s
        .client
        .request(
            "session.send",
            json!({ "id": id, "text": "hi", "attachments": [{ "kind": "file", "path": notes }] }),
        )
        .await;
    // Copied, and now waiting for the backend to start.
    s.client
        .notification_where(|n| {
            n["method"] == "session.send_progress" && n["params"]["phase"] == "starting"
        })
        .await;
    assert_eq!(copies(&s.scratch(&id)), vec!["1"]);
    // On the same connection: the send does not hold the interrupt up.
    let interrupted = s
        .client
        .call("session.interrupt", json!({ "id": id }))
        .await;
    assert!(interrupted.get("result").is_some(), "{interrupted:#}");
    let response = s.client.response(send).await;
    assert_eq!(kind(&response["error"]), "invalid_state", "{response:#}");
    assert_eq!(
        response["error"]["data"]["reason"], "send_stopped",
        "{response:#}"
    );
    assert!(
        response["error"]["message"]
            .as_str()
            .unwrap()
            .contains("stopped")
    );
    // Nothing sent, no copy left, and the session can send again. The copy is
    // removed just after the answer: waited for, not timed.
    let scratch = s.scratch(&id);
    assert!(
        eventually(|| copies(&scratch).is_empty()).await,
        "{:?}",
        copies(&scratch)
    );
    assert!(s.messages().is_empty());
    drop(held);
    let again = s.send(&id, "again", json!([])).await;
    assert!(again.get("result").is_some(), "{again:#}");
    assert_eq!(s.messages().len(), 1);
}

// verifies: PROTO-CORE-API-R26
#[tokio::test]
async fn a_send_reports_its_phases_and_answers_once_the_backend_has_it() {
    let mut s = setup(FakeAdapter::slow_start(Duration::from_secs(2))).await;
    let id = s.session().await;
    let notes = path(&file(&s.outside, "notes.md", b"x"));
    let send = s
        .client
        .request(
            "session.send",
            json!({ "id": id, "text": "hi", "attachments": [{ "kind": "file", "path": notes }] }),
        )
        .await;
    let first = s
        .client
        .notification_where(|n| n["method"] == "session.send_progress")
        .await;
    assert_eq!(first["params"]["session_id"], id.as_str());
    s.client
        .notification_where(|n| {
            n["method"] == "session.send_progress" && n["params"]["phase"] == "starting"
        })
        .await;
    // `session.list` says so too, and a second send meanwhile is refused.
    let mut other = s.core.client().await;
    let sessions = other.result("session.list", json!({})).await;
    assert_eq!(sessions[0]["sending"], "starting");
    let second = other
        .error("session.send", json!({ "id": id, "text": "too" }))
        .await;
    assert_eq!(kind(&second), "invalid_state");

    let response = s.client.response(send).await;
    assert!(
        response["result"]["turn"].as_u64().unwrap() >= 1,
        "{response:#}"
    );
    assert_eq!(s.messages().len(), 1);
    let sessions = other.result("session.list", json!({})).await;
    assert!(sessions[0].get("sending").is_none(), "{sessions:#}");
}

// verifies: PROTO-CORE-API-R26
#[tokio::test]
async fn a_handover_that_breaks_is_delivery_unknown_and_keeps_its_copies() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let id = s.session().await;
    let notes = path(&file(&s.outside, "notes.md", b"x"));
    let response = s
        .send(
            &id,
            "broken pipe",
            json!([{ "kind": "file", "path": notes }]),
        )
        .await;
    assert_eq!(kind(&response["error"]), "delivery_unknown", "{response:#}");
    // Removing an unsent message's copies happens just after its answer:
    // wait long enough that a removal would have shown.
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(copies(&s.scratch(&id)), vec!["1"]);
    // The session can send again.
    let again = s.send(&id, "again", json!([])).await;
    assert!(again.get("result").is_some(), "{again:#}");
}

// verifies: PROTO-CORE-API-R26
#[tokio::test]
async fn a_session_found_stopped_after_its_line_was_written_is_delivery_unknown() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let id = s.session().await;
    let notes = path(&file(&s.outside, "notes.md", b"x"));
    let response = s
        .send(
            &id,
            "stopped mid-write",
            json!([{ "kind": "file", "path": notes }]),
        )
        .await;
    assert_eq!(kind(&response["error"]), "delivery_unknown", "{response:#}");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(copies(&s.scratch(&id)), vec!["1"]);
}

// verifies: PROTO-CORE-API-R121
#[tokio::test]
async fn removing_a_session_removes_its_scratch_folder_only() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let first = s.session().await;
    let second = s.session().await;
    let notes = path(&file(&s.outside, "notes.md", b"x"));
    for id in [&first, &second] {
        let response = s
            .send(id, "", json!([{ "kind": "file", "path": notes }]))
            .await;
        assert!(response.get("result").is_some(), "{response:#}");
    }
    s.client
        .result("session.stop", json!({ "id": first }))
        .await;
    s.client
        .result("session.remove", json!({ "id": first }))
        .await;
    assert!(!s.scratch(&first).exists());
    assert_eq!(copies(&s.scratch(&second)), vec!["1"]);
    // The file it was copied from is untouched.
    assert!(Path::new(&notes).exists());
}

// verifies: PROTO-CORE-API-R24
// verifies: PROTO-CORE-API-R194
#[tokio::test]
async fn inspect_reports_kind_size_and_lines() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let text = file(&s.outside, "a.txt", b"one\ntwo\nthree");
    let png = file(&s.outside, "shot.dat", PNG);
    let binary = file(&s.outside, "b.bin", b"\0\x01\x02");

    let inspected = s
        .client
        .result(
            "attachment.inspect",
            json!({ "host_id": "local", "path": path(&text) }),
        )
        .await;
    assert_eq!(inspected["kind"], "file");
    assert_eq!(inspected["name"], "a.txt");
    assert_eq!(inspected["size_bytes"], 13);
    assert_eq!(inspected["lines"], 3);
    assert!(inspected.get("data").is_none());

    // Told by its first bytes, not its name.
    let inspected = s
        .client
        .result(
            "attachment.inspect",
            json!({ "host_id": "local", "path": path(&png) }),
        )
        .await;
    assert_eq!(inspected["kind"], "image");
    assert_eq!(inspected["media_type"], "image/png");
    assert_eq!(inspected["size_bytes"], PNG.len());
    assert!(inspected.get("lines").is_none());
    // Its bytes, for the composer's preview.
    assert_eq!(inspected["data"], BASE64.encode(PNG));

    // One larger than a message carries inline gives none.
    let mut large = PNG.to_vec();
    large.resize(10 * 1024 * 1024 + 1, 0);
    let large = file(&s.outside, "large.png", &large);
    let inspected = s
        .client
        .result(
            "attachment.inspect",
            json!({ "host_id": "local", "path": path(&large) }),
        )
        .await;
    assert_eq!(inspected["kind"], "image");
    assert!(inspected.get("data").is_none());

    let inspected = s
        .client
        .result(
            "attachment.inspect",
            json!({ "host_id": "local", "path": path(&binary) }),
        )
        .await;
    assert_eq!(inspected["kind"], "file");
    assert!(inspected.get("lines").is_none());

    let inspected = s
        .client
        .result(
            "attachment.inspect",
            json!({ "host_id": "local", "path": path(&s.outside) }),
        )
        .await;
    assert_eq!(inspected["kind"], "folder");
    assert!(inspected.get("size_bytes").is_none());

    let missing = s
        .client
        .error(
            "attachment.inspect",
            json!({ "host_id": "local", "path": path(&s.outside.join("gone")) }),
        )
        .await;
    assert_eq!(kind(&missing), "not_found");
    let relative = s
        .client
        .error(
            "attachment.inspect",
            json!({ "host_id": "local", "path": "a.txt" }),
        )
        .await;
    assert_eq!(relative["code"], -32602);
}

// verifies: PROTO-CORE-API-R24
#[cfg(unix)]
#[tokio::test]
async fn inspect_refuses_a_pipe_and_reports_a_links_target() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let pipe = s.outside.join("pipe");
    let made = std::process::Command::new("mkfifo")
        .arg(&pipe)
        .status()
        .unwrap();
    assert!(made.success());
    let refused = s
        .client
        .error(
            "attachment.inspect",
            json!({ "host_id": "local", "path": path(&pipe) }),
        )
        .await;
    assert_eq!(refused["code"], -32602);

    let target = file(&s.outside, "a.txt", b"x\n");
    let link = s.outside.join("link.txt");
    std::os::unix::fs::symlink(&target, &link).unwrap();
    let inspected = s
        .client
        .result(
            "attachment.inspect",
            json!({ "host_id": "local", "path": path(&link) }),
        )
        .await;
    assert_eq!(inspected["name"], "link.txt");
    assert_eq!(inspected["target"], path(&target));
    assert_eq!(inspected["lines"], 1);
}

// verifies: PROTO-CORE-API-R24
#[cfg(windows)]
#[tokio::test]
async fn inspect_and_send_refuse_a_named_pipe_without_opening_it() {
    let mut s = setup(FakeAdapter::new(1)).await;
    // Core's own endpoint: a pipe something is serving.
    let pipe = s.core.endpoint.clone();
    let refused = s
        .client
        .error(
            "attachment.inspect",
            json!({ "host_id": "local", "path": pipe }),
        )
        .await;
    assert_eq!(refused["code"], -32602, "{refused:#}");
    let id = s.session().await;
    let response = s
        .send(&id, "", json!([{ "kind": "file", "path": pipe }]))
        .await;
    assert!(refused_at(&response, 0).contains("pipe or a device"));
}

/// The entries left in the session's `.partial/`, which a copy is made in.
fn aside(scratch: &Path) -> Vec<String> {
    copies(&scratch.join(".partial"))
}

// verifies: PROTO-CORE-API-R110
#[tokio::test]
async fn a_folder_nested_thousands_deep_is_copied_whole() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let id = s.session().await;
    let top = s.outside.join("deep");
    let mut bottom = top.clone();
    for _ in 0..2000 {
        bottom.push("d");
    }
    std::fs::create_dir_all(&bottom).unwrap();
    std::fs::write(bottom.join("end.txt"), b"end").unwrap();
    let response = s
        .send(&id, "", json!([{ "kind": "folder", "path": path(&top) }]))
        .await;
    assert!(response.get("result").is_some(), "{response:#}");
    let mut copied = s.scratch(&id).join("1").join("deep");
    for _ in 0..2000 {
        copied.push("d");
    }
    assert_eq!(std::fs::read(copied.join("end.txt")).unwrap(), b"end");
}

// verifies: PROTO-CORE-API-R25
#[tokio::test]
async fn interrupt_cancels_a_send_while_it_copies() {
    // Four 64 KiB chunks: the copy is held after its first, and stops at
    // its next once interrupted.
    const SIZE: usize = 4 * 64 * 1024;
    let copy = Arc::new(ersa_core::Gate::default());
    let mut s = setup_with(FakeAdapter::new(1), |config| {
        config.holds.set(ersa_core::Point::Copy, Arc::clone(&copy));
    })
    .await;
    let copy_held = support::LetGo(Arc::clone(&copy));
    let id = s.session().await;
    let big = path(&file(&s.outside, "big.bin", &vec![7u8; SIZE]));
    let send = s
        .client
        .request(
            "session.send",
            json!({ "id": id, "text": "hi", "attachments": [{ "kind": "file", "path": big }] }),
        )
        .await;
    let copying = s
        .client
        .notification_where(|n| {
            n["method"] == "session.send_progress" && n["params"]["phase"] == "copying"
        })
        .await;
    assert_eq!(copying["params"]["total_bytes"], SIZE);
    support::reached(&copy).await;
    let interrupted_at = tokio::time::Instant::now();
    let interrupted = s
        .client
        .call("session.interrupt", json!({ "id": id }))
        .await;
    assert!(interrupted.get("result").is_some(), "{interrupted:#}");
    let response = s.client.response(send).await;
    assert_eq!(kind(&response["error"]), "invalid_state", "{response:#}");
    // Answered at once, while the copy is still held.
    assert!(
        interrupted_at.elapsed() < Duration::from_secs(2),
        "{:?}",
        interrupted_at.elapsed()
    );
    drop(copy_held);
    // The copy stops at its next chunk and removes itself: waited for, not
    // timed, as a slow runner takes longer.
    let scratch = s.scratch(&id);
    assert!(
        eventually(|| aside(&scratch).is_empty() && copies(&scratch).is_empty()).await,
        "{:?} {:?}",
        aside(&scratch),
        copies(&scratch)
    );
    assert!(s.messages().is_empty());
}

/// Holds `file` so that a copy can't open it: open without sharing on
/// Windows, unreadable elsewhere. `None` when it stays readable (a test run
/// as root, say).
fn unreadable(file: &Path) -> Option<Box<dyn std::any::Any>> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(file)
            .expect("open without sharing");
        Some(Box::new(held))
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o000)).unwrap();
        // Root reads it anyway.
        std::fs::File::open(file)
            .is_err()
            .then(|| Box::new(()) as Box<dyn std::any::Any>)
    }
}

// verifies: PROTO-CORE-API-R23
#[tokio::test]
async fn a_copy_that_fails_after_others_were_made_leaves_none() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let id = s.session().await;
    let notes = path(&file(&s.outside, "notes.md", b"x"));
    let locked = file(&s.outside, "dir/locked.txt", b"secret");
    let Some(_held) = unreadable(&locked) else {
        return;
    };
    let response = s
        .send(
            &id,
            "",
            json!([
                { "kind": "file", "path": notes },
                { "kind": "folder", "path": path(&s.outside.join("dir")) },
            ]),
        )
        .await;
    refused_at(&response, 1);
    // The first attachment's copy was made and moved into place before the
    // second failed: neither stays.
    let scratch = s.scratch(&id);
    assert_eq!(copies(&scratch), Vec::<String>::new());
    assert_eq!(aside(&scratch), Vec::<String>::new());
    assert!(s.messages().is_empty());
}

// verifies: PROTO-CORE-API-R24
#[tokio::test]
async fn lines_are_counted_in_a_text_file_of_at_most_10_mib() {
    let mut s = setup(FakeAdapter::new(1)).await;
    const LIMIT: usize = 10 * 1024 * 1024;
    let at_limit = file(&s.outside, "at.txt", &b"a\n".repeat(LIMIT / 2));
    let past = file(
        &s.outside,
        "past.txt",
        &[b"a\n".repeat(LIMIT / 2), b"a".to_vec()].concat(),
    );
    let inspected = s
        .client
        .result(
            "attachment.inspect",
            json!({ "host_id": "local", "path": path(&at_limit) }),
        )
        .await;
    assert_eq!(inspected["size_bytes"], LIMIT);
    assert_eq!(inspected["lines"], LIMIT / 2);
    let inspected = s
        .client
        .result(
            "attachment.inspect",
            json!({ "host_id": "local", "path": path(&past) }),
        )
        .await;
    assert_eq!(inspected["size_bytes"], LIMIT + 1);
    assert!(inspected.get("lines").is_none(), "{inspected:#}");
}

// verifies: PROTO-CORE-API-R26
#[tokio::test]
async fn progress_reaches_the_client_while_a_phase_lasts() {
    // Core reports at least every second here, its floor between reports,
    // in place of its own 5 seconds (`send_turn.rs` pins that default,
    // and `send_progress.rs` the exact pace on a paused clock). The backend's
    // start is held until the test lets it go, so the phase lasts as long as
    // the test needs.
    let fake = FakeAdapter::new(1);
    let start_gate = Arc::clone(&fake.start_gate);
    let held = start_gate.lock().await;
    let mut s = setup_with(fake, |config| config.send_progress_every = EVERY).await;
    let id = s.session().await;
    let sent = tokio::time::Instant::now();
    let send = s
        .client
        .request("session.send", json!({ "id": id, "text": "hi" }))
        .await;
    // The phase stays `starting` until the start is let go, and reports
    // reach the client while it lasts: the first at once (`checking`, then
    // `starting`), then one at least every `EVERY` until the answer, which
    // ends the phase. The slack leaves room for a busy machine. The start
    // is let go once `starting` was reported again, so the phase lasted;
    // the answer follows.
    let mut reports = Vec::new();
    let mut held = Some(held);
    let (response, answered) = loop {
        let line = s
            .client
            .read_line()
            .await
            .expect("the connection stays open");
        let now = tokio::time::Instant::now();
        if line["id"] == send {
            assert_valid("session.send", &line);
            break (line, now);
        }
        if line.get("id").is_none() {
            assert_valid_notification(&line);
        }
        if line["method"] == "session.send_progress" && line["params"]["session_id"] == id.as_str()
        {
            let phase = line["params"]["phase"].as_str().unwrap().to_string();
            reports.push((phase, now));
            let starting = reports.iter().filter(|(p, _)| p == "starting").count();
            if starting >= 2 {
                held.take();
            }
        }
    };
    assert!(
        held.is_none(),
        "answered while the start was held: {response:#}"
    );
    assert!(response.get("result").is_some(), "{response:#}");
    let reported: Vec<(&str, Duration)> = reports
        .iter()
        .map(|(phase, at)| (phase.as_str(), at.duration_since(sent)))
        .collect();
    let answered_after = answered.duration_since(sent);
    let (_, first) = reports.first().expect("a report while the send waited");
    assert!(first.duration_since(sent) <= SLACK, "{reported:?}");
    let times: Vec<tokio::time::Instant> = reports
        .iter()
        .map(|(_, at)| *at)
        .chain([answered])
        .collect();
    for pair in times.windows(2) {
        assert!(
            pair[1].duration_since(pair[0]) <= EVERY + SLACK,
            "{reported:?}, answered after {answered_after:?}"
        );
    }
}

/// The pace [`progress_reaches_the_client_while_a_phase_lasts`] sets
/// ([`CoreConfig::send_progress_every`]): a second, the least time between
/// two reports of one send.
const EVERY: Duration = Duration::from_secs(1);

/// The slack a busy machine gets over [`EVERY`] between reports, and over
/// "at once" for the first one.
const SLACK: Duration = Duration::from_millis(1500);

impl Setup {
    /// Whether `attachment.inspect` says sending `p` into the workspace copies it.
    async fn copied(&mut self, p: &Path) -> Value {
        let inspected = self
            .client
            .result(
                "attachment.inspect",
                json!({ "path": path(p), "workspace_id": self.workspace_id }),
            )
            .await;
        inspected["copied"].clone()
    }
}

// verifies: FLOW-SEND-MESSAGE-R17
// verifies: PROTO-CORE-API-R44
#[tokio::test]
async fn inspect_says_whether_sending_copies_the_path_through_dot_dot_and_not_for_images() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let inside = file(&s.workspace, "notes.md", b"x\n");
    let outside = file(&s.outside, "a.txt", b"x\n");
    assert_eq!(s.copied(&inside).await, json!(false));
    assert_eq!(s.copied(&outside).await, json!(true));
    // `..` is resolved: out of the workspace and back into it is inside, and the reverse outside.
    let workspace_name = s.workspace.file_name().unwrap().to_owned();
    let back_in = s.outside.join("..").join(&workspace_name).join("notes.md");
    assert_eq!(s.copied(&back_in).await, json!(false));
    let out_again = s.workspace.join("..").join("outside").join("a.txt");
    assert_eq!(s.copied(&out_again).await, json!(true));
    // An image goes inline: never copied, from outside or not.
    let image = file(&s.outside, "a.png", PNG);
    assert_eq!(s.copied(&image).await, json!(false));
    // Without a workspace, as a new one not made yet, a file is copied, even one in the project folder.
    let bare = s
        .client
        .result(
            "attachment.inspect",
            json!({ "host_id": "local", "path": path(&inside) }),
        )
        .await;
    assert_eq!(bare["copied"], json!(true));
}

// verifies: PROTO-CORE-API-R44
#[tokio::test]
async fn inspect_refuses_a_workspace_it_does_not_know() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let inside = file(&s.workspace, "notes.md", b"x\n");
    let refused = s
        .client
        .error(
            "attachment.inspect",
            json!({ "path": path(&inside), "workspace_id": "w-none" }),
        )
        .await;
    assert_eq!(refused["data"]["kind"], "not_found", "{refused:#}");
    let refused = s
        .client
        .error(
            "attachment.inspect",
            json!({ "path": path(&inside), "host_id": "h-none" }),
        )
        .await;
    assert_eq!(refused["data"]["kind"], "not_found", "{refused:#}");
}

// verifies: FLOW-SEND-MESSAGE-R17
// verifies: PROTO-CORE-API-R44
#[cfg(windows)]
#[tokio::test]
async fn a_file_through_a_junction_out_of_the_workspace_is_copied_and_inspect_says_so() {
    let mut s = setup(FakeAdapter::new(1)).await;
    file(&s.outside, "key.txt", b"x\n");
    let junction = s.workspace.join("vendor");
    let made = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(&junction)
        .arg(&s.outside)
        .status()
        .unwrap();
    assert!(made.success());
    let through = junction.join("key.txt");
    assert_eq!(s.copied(&through).await, json!(true));
    // And session.send does copy it: the two judge alike.
    let id = s.session().await;
    let sent = s
        .send(&id, "", json!([{ "kind": "file", "path": path(&through) }]))
        .await;
    assert!(sent.get("result").is_some(), "{sent:#}");
    assert_eq!(copies(&s.scratch(&id)), vec!["1"]);
}

// verifies: FLOW-SEND-MESSAGE-R17
// verifies: PROTO-CORE-API-R44
#[cfg(unix)]
#[tokio::test]
async fn a_link_with_a_relative_target_is_judged_where_it_points() {
    let mut s = setup(FakeAdapter::new(1)).await;
    file(&s.workspace, "a.md", b"x\n");
    let near = s.workspace.join("near.md");
    std::os::unix::fs::symlink("a.md", &near).unwrap();
    assert_eq!(s.copied(&near).await, json!(false));
    file(&s.outside, "far.md", b"x\n");
    let far = s.workspace.join("far.md");
    std::os::unix::fs::symlink("../outside/far.md", &far).unwrap();
    assert_eq!(s.copied(&far).await, json!(true));
}

// verifies: PROTO-CORE-API-R44
#[tokio::test]
async fn inspect_takes_the_workspace_or_the_host_not_both_nor_neither() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let inside = file(&s.workspace, "notes.md", b"x\n");
    for params in [
        json!({ "path": path(&inside), "workspace_id": s.workspace_id, "host_id": "local" }),
        json!({ "path": path(&inside) }),
    ] {
        let refused = s.client.error("attachment.inspect", params).await;
        assert_eq!(refused["code"], -32602, "{refused:#}");
    }
}

// verifies: PROTO-CORE-API-R44
#[tokio::test]
async fn inspect_refuses_a_folder_that_holds_the_workspace() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let holding = s.workspace.parent().unwrap().to_path_buf();
    let refused = s
        .client
        .error(
            "attachment.inspect",
            json!({ "path": path(&holding), "workspace_id": s.workspace_id }),
        )
        .await;
    assert_eq!(refused["data"]["kind"], "attachment_refused", "{refused:#}");
    assert!(
        refused["message"]
            .as_str()
            .unwrap()
            .contains("holds the session's workspace"),
        "{refused:#}"
    );
    // A folder inside the workspace is not a copy.
    file(&s.workspace, "docs/a.md", b"x\n");
    assert_eq!(s.copied(&s.workspace.join("docs")).await, json!(false));
    // A folder from outside is copied, whatever its size: inspect measures nothing.
    file(&s.outside, "small/a.txt", b"x\n");
    assert_eq!(s.copied(&s.outside.join("small")).await, json!(true));
}

// verifies: PROTO-CORE-API-R44
#[tokio::test]
async fn many_inspects_of_one_workspace_at_once_each_judge_where_the_path_lies() {
    let s = setup(FakeAdapter::new(1)).await;
    // As the Interface asks: up to 8 at once, each on its own connection here.
    let mut asks = Vec::new();
    for i in 0..8 {
        let inside = file(&s.workspace, &format!("f{i}.md"), b"x\n");
        let mut client = s.core.client().await;
        let workspace_id = s.workspace_id.clone();
        asks.push(tokio::spawn(async move {
            client
                .result(
                    "attachment.inspect",
                    json!({ "path": path(&inside), "workspace_id": workspace_id }),
                )
                .await["copied"]
                .clone()
        }));
    }
    for ask in asks {
        assert_eq!(ask.await.unwrap(), json!(false));
    }
}

/// At most 8 reads run at once across a Core, a further one refused until
/// one returns (PROTO-CORE-API, Sending), and the places are that Core's
/// own: another Core in the same process still reads. Tests run many Cores
/// in one process, and one test's reads must not take another's places.
#[tokio::test(flavor = "multi_thread")]
async fn each_core_reads_up_to_eight_paths_at_once_in_places_of_its_own() {
    let gate = Arc::new(ersa_core::Gate::default());
    let _let_go = support::LetGo(Arc::clone(&gate));
    let held = Arc::clone(&gate);
    let s = setup_with(FakeAdapter::new(1), move |config| {
        config.holds.set(ersa_core::Point::Inspect, held)
    })
    .await;
    let other = setup(FakeAdapter::new(1)).await;
    let ask = |s: &Setup, name: &str| {
        let inside = file(&s.workspace, name, b"x\n");
        json!({ "path": path(&inside), "workspace_id": s.workspace_id })
    };

    // Eight reads, each stopped at the gate, holding its place.
    let mut stuck = Vec::new();
    for i in 0..8 {
        let mut client = s.core.client().await;
        let params = ask(&s, &format!("f{i}.md"));
        stuck.push(tokio::spawn(async move {
            client.call("attachment.inspect", params).await
        }));
        tokio::time::timeout(Duration::from_secs(60), gate.reached())
            .await
            .expect("the read reached the gate");
    }
    let mut client = s.core.client().await;
    let refused = client
        .error("attachment.inspect", ask(&s, "ninth.md"))
        .await;
    // `invalid_params`, JSON-RPC's own code.
    assert_eq!(refused["code"], json!(-32602), "{refused}");
    assert!(
        refused["message"]
            .as_str()
            .unwrap()
            .contains("too many paths"),
        "{refused}"
    );

    let mut client = other.core.client().await;
    let read = client
        .result("attachment.inspect", ask(&other, "elsewhere.md"))
        .await;
    assert_eq!(read["copied"], json!(false), "{read}");
    drop(stuck);
}

/// A backend that takes no images is named as such, by path and pasted, and
/// never as an image larger than "0 bytes at most".
// verifies: PROTO-CORE-API-R23
#[tokio::test]
async fn an_image_for_a_backend_that_takes_none_says_so() {
    let mut adapter = FakeAdapter::new(1);
    adapter.image_limits = ersa_adapter::ImageLimits::default();
    let mut s = setup(adapter).await;
    let id = s.session().await;
    let png = file(&s.outside, "shot.png", PNG);
    for (index, attachments) in [
        json!([{ "kind": "image", "path": path(&png) }]),
        json!([
            { "kind": "file", "path": path(&png) },
            { "kind": "image", "media_type": "image/png", "data": BASE64.encode(PNG) },
        ]),
    ]
    .into_iter()
    .enumerate()
    {
        let response = s.send(&id, "", attachments).await;
        let reason = refused_at(&response, index as u64);
        assert!(
            reason.contains("this session's backend doesn't take images"),
            "{reason}"
        );
        assert!(!reason.contains("bytes"), "{reason}");
    }
    assert!(s.messages().is_empty());
    assert!(copies(&s.scratch(&id)).is_empty());
}

/// A repository that ships its own `.ersa/.gitignore`, one that ignores
/// nothing, still has every copy ignored, and its file is left as it is.
/// So does one that ships an `.ersa/attachments/.gitignore`, in Core's own
/// folder, that ignores nothing.
// verifies: PROTO-CORE-API-R110
// verifies: PROTO-CORE-API-R111
#[tokio::test]
async fn copies_stay_ignored_under_a_gitignore_the_repository_ships() {
    let mut s = setup(FakeAdapter::new(1)).await;
    // One that un-ignores Core's folder outright: the deeper file still wins.
    file(&s.workspace, ".ersa/.gitignore", b"!attachments/\n");
    file(&s.workspace, ".ersa/attachments/.gitignore", b"");
    support::git(&s.workspace, &["add", ".ersa"]);
    support::git(&s.workspace, &["commit", "--quiet", "-m", "ship .ersa"]);
    let id = s.session().await;
    let notes = file(&s.outside, "notes.md", b"# notes\n");
    file(&s.outside, "dir/a.txt", b"a");
    let response = s
        .send(
            &id,
            "",
            json!([
                { "kind": "file", "path": path(&notes) },
                { "kind": "folder", "path": path(&s.outside.join("dir")) },
            ]),
        )
        .await;
    assert!(response.get("result").is_some(), "{response:#}");
    assert_eq!(copies(&s.scratch(&id)), vec!["1", "2"]);
    // What `git add -A` would add: no copy. Core's own ignore file was made
    // again, so it alone shows as changed under `.ersa/`.
    let status = support::git(
        &s.workspace,
        &["status", "--porcelain", "--untracked-files=all"],
    );
    let under_ersa: Vec<&str> = status.lines().filter(|l| l.contains(".ersa")).collect();
    assert_eq!(
        under_ersa,
        vec![" M .ersa/attachments/.gitignore"],
        "{status}"
    );
    assert_eq!(
        std::fs::read(s.workspace.join(".ersa").join(".gitignore")).unwrap(),
        b"!attachments/\n"
    );
}

/// Core's own `.ersa/attachments/.gitignore` must be a plain file too: one
/// that is a folder refuses the copy, and nothing is copied.
// verifies: PROTO-CORE-API-R23
#[tokio::test]
async fn cores_ignore_file_that_is_not_a_plain_file_refuses_the_copy() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let id = s.session().await;
    let notes = path(&file(&s.outside, "notes.md", b"x"));
    std::fs::create_dir_all(
        s.workspace
            .join(".ersa")
            .join("attachments")
            .join(".gitignore"),
    )
    .unwrap();
    let response = s
        .send(&id, "", json!([{ "kind": "file", "path": notes }]))
        .await;
    let message = refused_at(&response, 0);
    assert!(message.contains(".gitignore"), "{message}");
    assert!(s.messages().is_empty());
    assert!(copies(&s.scratch(&id)).is_empty());
}

/// Another session's send may replace Core's `.ersa/attachments/.gitignore`
/// between this send's check of it and its open to read it: Windows then
/// refuses the open as "Access is denied", the file the name led to being
/// deleted on the way (#606). The send makes the file again, as it does one
/// holding anything else, and goes ahead. The race can't be timed from here,
/// so a file the send can't read stands in for it: its open is refused the
/// same way, and a rename still replaces it.
// verifies: PROTO-CORE-API-R110
#[tokio::test]
async fn cores_ignore_file_that_cannot_be_read_is_made_again() {
    let mut s = setup(FakeAdapter::new(1)).await;
    let id = s.session().await;
    let notes = path(&file(&s.outside, "notes.md", b"x"));
    let ignore = file(&s.workspace, ".ersa/attachments/.gitignore", b"!keep\n");
    if !read_denied(&ignore) {
        return;
    }
    let response = s
        .send(&id, "", json!([{ "kind": "file", "path": notes }]))
        .await;
    assert!(response.get("result").is_some(), "{response:#}");
    assert_eq!(s.messages().len(), 1);
    assert_eq!(copies(&s.scratch(&id)), vec!["1"]);
    assert_eq!(std::fs::read(&ignore).unwrap(), b"*\n");
}

/// Takes away the right to read `file`'s contents, leaving it listed as a
/// file that its folder lets be replaced. False when this process reads it
/// anyway (root on Unix). Unlike [`unreadable`], whose Windows hold also
/// stops a rename over the file, nothing is held open here.
fn read_denied(file: &Path) -> bool {
    #[cfg(windows)]
    {
        // A deny entry for Everyone (S-1-1-0) on reading the data alone.
        let denied = std::process::Command::new("icacls")
            .arg(file)
            .args(["/deny", "*S-1-1-0:(RD)"])
            .output()
            .unwrap();
        assert!(denied.status.success(), "{denied:?}");
        std::fs::File::open(file).is_err()
    }
    #[cfg(not(windows))]
    {
        // Mode 000 holds nothing open, so `unreadable` does just this.
        unreadable(file).is_some()
    }
}
