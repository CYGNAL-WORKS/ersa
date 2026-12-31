//! A stand-in for a backend CLI, for the Shell's tests: Core starts it
//! as Claude Code (`ERSA_CLAUDE`), so a test can start, quit or fail a
//! session without a real CLI or a model call.
//!
//! - With `--version`, it prints a version the way the CLI does, and exits.
//! - With `ERSA_STAND_IN_SLEEP` set, it sleeps: the grandchild below.
//! - With `ERSA_STAND_IN_FAIL` set, it fails to start: it writes the
//!   variable's value to stderr, as a CLI says why it cannot run, and exits 1.
//! - With `ERSA_STAND_IN_FAIL_RESUME` naming a file, while that file is
//!   there a start with `--resume`, as Core starts a stopped session again,
//!   fails: it waits until the file says `go` (a minute at most), as a CLI
//!   slow to say why it can't run, then writes `RESUME_FAILED` to stderr and
//!   exits 1. So a check decides when the start fails. Detection and new
//!   sessions, which pass no `--resume`, are not touched.
//! - With a file named `ersa-stand-in-start` in its working folder, as a
//!   check puts in a project's folder, its start waits while the file says
//!   `hold` (50 s at most, within Core's minute for the handshake), as a CLI
//!   slow to start; `fail` makes it write `START_FAILED` to stderr and exit 1,
//!   and anything else lets it start. Detection runs in Core's own folder,
//!   so only a session in that project waits.
//! - With `ERSA_STAND_IN_ANSWER` set, it answers the host's `initialize`
//!   request with one model, the CLI's own `default` entry, so detection
//!   lists it and the session starts and takes messages; that entry
//!   resolves to the model `ANTHROPIC_MODEL` names, when it names one; it answers
//!   `get_settings` with `low` as the effort a session given none runs
//!   with, so detection marks it the default effort; it then accepts
//!   each change of model, permission mode or effort, and each rename, as
//!   the CLI does.
//!   With `CLAUDE_CONFIG_DIR` set, its first message writes a session record
//!   under the `--session-id` it was started with, as the CLI does, so
//!   Core's look finds the session there (FLOW-RESUME-SESSION-R33); the
//!   record names no folder, so it is never listed as a session started
//!   outside Ersa. Sent the message `limits`, it reports the plan's usage windows as the
//!   CLI's `rate_limit_event` does, with made-up shares: a 5-hour limit at
//!   84 percent resetting in 1 hr 15 min, and a weekly limit at 62 percent
//!   resetting in three days. Sent the message `tool`, it calls the Read
//!   tool once and reports its result, as the CLI does, so the transcript
//!   shows a finished tool card to open; sent `image`, it reads a picture
//!   the same way, its result the picture alone, as the CLI carries an
//!   image a tool returns. Sent `write <name>`, it asks the
//!   host's permission to use its Write tool on `<name>` in its working
//!   folder, offering one rule to allow it from then on, as the CLI asks
//!   (`can_use_tool`); allowed, it writes the word `probe` to the path the
//!   answer gives, so a check sees the answer reached it. Sent `peer`, it
//!   delivers a message from another session named `scratch-a`, as the
//!   CLI delivers one with a `peer` origin (2.1.330/06-pair-messaging-b);
//!   sent `address`, it announces that session's address as its own, as the
//!   CLI's `system/init` does, so the message links to this session.
//!   Sent `start <title>`, it calls Ersa's harness tool `start_session`
//!   with that title and the first message `hello`, as the CLI carries a
//!   tool call to the server `ersa` (an `mcp_message`, 2.1.330/10-mcp-tool-calls),
//!   and reads the answer as any other.
//!   Sent a message starting `play`, it echoes the message, as the CLI
//!   echoes one it takes into a turn, and plays one recorded turn of the
//!   real CLI: by turns a tool turn (2.1.330/04-summarize-notes: two tool
//!   calls and a short answer) and an essay turn (the first turn of
//!   2.1.330/34-message-during-turn: thinking, then about 400 words of
//!   streamed markdown), each written at once; `play live` plays the essay
//!   turn on its recorded timing instead. Each turn's ids get a suffix of
//!   their own, so a long session made of them repeats none
//!   (`live/long-session.live.ts`).
//!   With `ERSA_STAND_IN_SIGNED_OUT` naming a file too, while that file is
//!   there its `initialize` answer carries the account a signed-out CLI
//!   reports, so Core lists it as signed out (PROTO-CLAUDE-CODE-STREAM-R83);
//!   with the file removed, as a sign-in elsewhere would, it can run again. Asked to sign in
//!   (`claude_authenticate`), it refuses in words of its own, so a sign-in
//!   is refused with the backend's reason and no page is ever opened.
//! - Otherwise it starts that grandchild, writes `<own pid> <grandchild pid>`
//!   to the file named by `ERSA_STAND_IN_PIDS`, and reads its input until
//!   the input closes, which is how Core tells the CLI to stop. Its
//!   grandchild keeps sleeping: Core must end it with the session.
//!
//! An example so `cargo test` builds it beside the tests, which find it at
//! `target/<profile>/examples/`.

use std::io::{BufRead, Read, Write};

/// Why a resume fails while `ERSA_STAND_IN_FAIL_RESUME`'s file is there.
const RESUME_FAILED: &str = "This stand-in was told not to resume.";

/// Why a start fails when its working folder's `ersa-stand-in-start` says `fail`.
const START_FAILED: &str = "This stand-in was told not to start.";

/// What the stand-in says when asked to sign in, which it never does.
const SIGN_IN_REFUSED: &str = "This stand-in doesn't sign in.";
use std::process::{Command, Stdio};
use std::time::Duration;

use ersa_adapter::Direction;
use ersa_core::replay::Recording;

fn main() {
    if std::env::args().any(|arg| arg == "--version") {
        println!("2.1.302 (Claude Code)");
        return;
    }
    if std::env::var_os("ERSA_STAND_IN_SLEEP").is_some() {
        std::thread::sleep(Duration::from_secs(600));
        return;
    }
    if let Some(message) = std::env::var_os("ERSA_STAND_IN_FAIL") {
        eprintln!("{}", message.to_string_lossy());
        std::process::exit(1);
    }
    let resuming = std::env::args().any(|arg| arg == "--resume");
    let told_to_fail = std::env::var_os("ERSA_STAND_IN_FAIL_RESUME")
        .is_some_and(|file| std::path::Path::new(&file).exists());
    if resuming && told_to_fail {
        // Held until the check says `go`, so the start fails when the check
        // has done what it does first, such as leaving the session.
        let file = std::env::var_os("ERSA_STAND_IN_FAIL_RESUME").unwrap_or_default();
        for _ in 0..600 {
            if std::fs::read_to_string(&file).is_ok_and(|said| said.trim() == "go") {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        eprintln!("{RESUME_FAILED}");
        std::process::exit(1);
    }
    // Held while its folder's gate says `hold`, so a check sees a start that
    // takes a moment, then lets it start or makes it fail.
    let gate = std::path::Path::new("ersa-stand-in-start");
    for _ in 0..500 {
        match std::fs::read_to_string(gate).map(|said| said.trim().to_owned()) {
            Ok(said) if said == "hold" => std::thread::sleep(Duration::from_millis(100)),
            Ok(said) if said == "fail" => {
                eprintln!("{START_FAILED}");
                std::process::exit(1);
            }
            _ => break,
        }
    }
    let me = std::env::current_exe().expect("the stand-in's own path");
    // Never waited on: it outlives this process until Core ends it.
    #[allow(clippy::zombie_processes)]
    let grandchild = Command::new(me)
        .env("ERSA_STAND_IN_SLEEP", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("start the grandchild");
    if let Some(path) = std::env::var_os("ERSA_STAND_IN_PIDS") {
        // Written whole and then renamed, so a reader never sees half of it.
        let path = std::path::PathBuf::from(path);
        let partial = path.with_extension("partial");
        let pids = format!("{} {}", std::process::id(), grandchild.id());
        std::fs::write(&partial, pids).expect("write the pids");
        std::fs::rename(&partial, &path).expect("publish the pids");
    }
    if std::env::var_os("ERSA_STAND_IN_ANSWER").is_some() {
        answer_initialize();
    }
    let mut input = Vec::new();
    let _ = std::io::stdin().lock().read_to_end(&mut input);
}

/// Whether a `user` line from the host says exactly `text`, given as a
/// string or as one text block.
fn said(message: &serde_json::Value, text: &str) -> bool {
    text_of(message) == Some(text)
}

/// The text of a `user` line from the host, given as a string or as its
/// first text block.
fn text_of(message: &serde_json::Value) -> Option<&str> {
    let content = &message["message"]["content"];
    content
        .as_str()
        .or_else(|| content.as_array()?.iter().find_map(|b| b["text"].as_str()))
}

/// The model its `default` entry resolves to: the one `ANTHROPIC_MODEL`
/// names when it is set, so a check sees which model Core started the CLI
/// with, else a name of its own.
fn default_model() -> String {
    std::env::var("ANTHROPIC_MODEL")
        .ok()
        .filter(|m| !m.is_empty())
        .unwrap_or_else(|| "stand-in-model".into())
}

/// Asks the host's permission to write `name` in the working folder, as the
/// CLI's `can_use_tool` request does (2.1.302 fixture
/// `11-stream-permission-prompt-tool-stdio`), with one rule offered.
fn ask_to_write(request_id: &str, name: &str) {
    let folder = std::env::current_dir().unwrap_or_default();
    let path = folder.join(name);
    let request = serde_json::json!({
        "type": "control_request",
        "request_id": request_id,
        "request": {
            "subtype": "can_use_tool",
            "tool_name": "Write",
            "display_name": "Write",
            "input": { "file_path": path.to_string_lossy(), "content": "probe" },
            "description": format!("Write {name}"),
            "permission_suggestions": [{
                "type": "addRules",
                "rules": [{ "toolName": "Write" }],
                "behavior": "allow",
                "destination": "session",
            }],
            "tool_use_id": format!("toolu_{request_id}"),
        },
    });
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{request}");
    let _ = out.flush();
}

/// Calls the harness tool `start_session` with `title` and the first
/// message `hello`: one `tools/call` to the server `ersa`, JSON-RPC id `id`,
/// carried as the CLI carries one (`mcp_message`).
fn start_session(request_id: &str, id: u32, title: &str) {
    let request = serde_json::json!({
        "type": "control_request",
        "request_id": request_id,
        "request": {
            "subtype": "mcp_message",
            "server_name": "ersa",
            "message": {
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": "start_session", "arguments": { "title": title, "message": "hello" } },
            },
        },
    });
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{request}");
    let _ = out.flush();
}

/// Writes the session's record, one user entry, under
/// `$CLAUDE_CONFIG_DIR/projects/stand-in/<--session-id>.jsonl`, once: the
/// CLI files a record with its first message. Without either, nothing.
fn write_record() {
    let Some(home) = std::env::var_os("CLAUDE_CONFIG_DIR") else {
        return;
    };
    let Some(id) = session_id_arg() else {
        return;
    };
    let dir = std::path::Path::new(&home)
        .join("projects")
        .join("stand-in");
    let file = dir.join(format!("{id}.jsonl"));
    if file.exists() {
        return;
    }
    // A bookkeeping entry the CLI writes first, which holds no prompt: the
    // record then gives the session no title, as the stand-in's stream does.
    // Stamped with the time it is written, as the CLI stamps it: Core takes
    // the session's creation time from it, so two sessions started one after
    // the other are as old as they are, and the newer one is the newest.
    let line = serde_json::json!({
        "type": "queue-operation",
        "operation": "enqueue",
        "timestamp": ersa_core::persistence::now_rfc3339(),
        "sessionId": id,
    });
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(
        file,
        format!(
            "{line}
"
        ),
    );
}

/// Writes a `rate_limit_event` line with two usage windows, made up, whose
/// reset times are counted from now so the window shows each way of saying
/// when a limit resets (docs/design/COMPOSER.md, The context ring).
fn report_limits() {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("a clock after 1970")
        .as_secs();
    let line = serde_json::json!({
        "type": "rate_limit_event",
        "session_id": "stand-in",
        "uuid": "stand-in-limits",
        "rate_limit_info": {
            "status": "allowed_warning",
            "unifiedWindows": {
                // Just under 1 hr 15 min, which the list rounds up to it for the next half minute.
                "five_hour": { "utilization": 0.84, "resetsAt": now + 75 * 60 - 30 },
                "seven_day": { "utilization": 0.62, "resetsAt": now + 3 * 24 * 3600 },
            },
        },
    });
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

/// Where the session named `scratch-a` is reached.
const PEER_PIPE: &str = r"\\.\pipe\LOCAL\cc-msg-stand-in";

/// Writes the `system/init` line of a turn, which says where other sessions
/// reach this one (PROTO-CLAUDE-CODE-STREAM-R108).
fn announce_address() {
    let line = serde_json::json!({
        "type": "system",
        "subtype": "init",
        "session_id": "stand-in",
        "messaging_socket_path": PEER_PIPE,
    });
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

/// Writes a message from another session as the CLI delivers one: an echoed
/// `user` line whose `origin` names the sender and holds its words, its text
/// wrapping them in the CLI's element (PROTO-CLAUDE-CODE-STREAM, `user`).
fn deliver_peer_message() {
    let from = format!("uds:{PEER_PIPE}");
    let line = serde_json::json!({
        "type": "user",
        "message": {
            "role": "user",
            "content": format!("<cross-session-message from=\"{from}\" from-name=\"scratch-a\" from-mode=\"prompting\">\nHello from A\n</cross-session-message>"),
        },
        "session_id": "stand-in",
        "parent_tool_use_id": null,
        "uuid": "stand-in-peer-message",
        "isReplay": true,
        "isSynthetic": true,
        "origin": { "kind": "peer", "from": from, "msg_id": "stand-in-peer", "name": "scratch-a", "fromMode": "prompting", "body": "Hello from A", "verifiedLocal": true },
    });
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

/// Writes one call of the Read tool and its result, as the CLI's
/// `assistant` and `user` lines carry them, so a tool card shows it done.
fn report_tool_call() {
    report_read(
        "toolu_stand_in",
        "notes.txt",
        serde_json::json!("A line the stand-in read."),
    );
}

/// A picture of 320 by 200 pixels, base64: a sky with a moon.
const PICTURE: &str = include_str!("stand_in_picture.b64");

/// Writes one call of the Read tool on a picture and its result, the
/// picture alone, as the CLI carries an image a tool returns
/// (2.1.330/05-read-image), so a tool card shows the image.
fn report_image_call() {
    let image = serde_json::json!([{
        "type": "image",
        "source": { "type": "base64", "data": PICTURE.trim(), "media_type": "image/png" },
    }]);
    report_read("toolu_stand_in_image", "picture.png", image);
}

/// Writes a call of the Read tool on `path` with its id, and its result.
fn report_read(id: &str, path: &str, content: serde_json::Value) {
    let call = serde_json::json!({
        "type": "assistant",
        "message": {
            "id": "msg_stand_in_tool",
            "model": "stand-in-model",
            "type": "message",
            "role": "assistant",
            "content": [{ "type": "tool_use", "id": id, "name": "Read", "input": { "file_path": path } }],
        },
        "parent_tool_use_id": null,
        "session_id": "stand-in",
        "uuid": format!("{id}-call"),
    });
    let result = serde_json::json!({
        "type": "user",
        "message": {
            "role": "user",
            "content": [{ "type": "tool_result", "tool_use_id": id, "content": content, "is_error": false }],
        },
        "parent_tool_use_id": null,
        "session_id": "stand-in",
        "uuid": format!("{id}-result"),
    });
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{call}");
    let _ = writeln!(out, "{result}");
    let _ = out.flush();
}

/// The two recordings `play` plays from: the CLI's stdout lines and the
/// recorder's notes, which give when each line arrived.
const TOOL_TURN: (&str, &str) = (
    include_str!(
        "../../../../docs/briefs/protocol/fixtures/claude-code/2.1.330/04-summarize-notes.jsonl"
    ),
    include_str!(
        "../../../../docs/briefs/protocol/fixtures/claude-code/2.1.330/04-summarize-notes.meta.json"
    ),
);
const ESSAY_TURN: (&str, &str) = (
    include_str!(
        "../../../../docs/briefs/protocol/fixtures/claude-code/2.1.330/34-message-during-turn.jsonl"
    ),
    include_str!(
        "../../../../docs/briefs/protocol/fixtures/claude-code/2.1.330/34-message-during-turn.meta.json"
    ),
);

/// Plays recorded turn `n`: echoes the host's `message` as the CLI echoes a
/// message it takes into a turn, then writes the recording's first turn
/// after its own echo, through its `result`. Odd turns are the tool turn,
/// even ones the essay; `live` plays the essay on its recorded timing.
fn play_turn(message: &serde_json::Value, n: u32, live: bool) {
    let essay = live || n.is_multiple_of(2);
    let (stdout, notes) = if essay { ESSAY_TURN } else { TOOL_TURN };
    // Read as Core's replay server reads a recording, which refuses one whose
    // times do not match its lines.
    let notes = serde_json::from_str(notes).expect("the notes are JSON");
    let recording = Recording::parse(stdout, notes).expect("the recording reads whole");
    // The CLI's own lines, each with when it arrived in milliseconds.
    let lines: Vec<(u64, serde_json::Value)> = recording
        .lines()
        .iter()
        .filter(|line| line.dir == Direction::Backend)
        .map(|line| {
            let value = serde_json::from_str(&line.line).expect("a recorded line is JSON");
            (line.at_ms, value)
        })
        .collect();
    // The recording's echo of its own prompt starts the turn, and its first
    // `result` ends it; what comes before is the handshake.
    let start = lines
        .iter()
        .position(|(_, v)| v["type"] == "user" && v["isReplay"] == true)
        .expect("the recording echoes its prompt");
    let end = lines
        .iter()
        .position(|(_, v)| v["type"] == "result")
        .expect("the recording ends a turn");
    let session = session_id_arg().unwrap_or_else(|| "stand-in".into());
    let echo = serde_json::json!({
        "type": "user",
        "message": { "role": "user", "content": message["message"]["content"].clone() },
        "session_id": session,
        "parent_tool_use_id": null,
        "uuid": format!("stand-in-echo-{n}"),
        "isReplay": true,
    });
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{echo}");
    let _ = out.flush();
    let mut before = lines[start].0;
    for (at_ms, recorded) in &lines[start + 1..=end] {
        // Written at once, unless live: then as far apart as recorded.
        if live {
            std::thread::sleep(Duration::from_millis(at_ms.saturating_sub(before)));
        }
        before = *at_ms;
        let mut line = recorded.clone();
        own_ids(&mut line, n, &session);
        let _ = writeln!(out, "{line}");
        let _ = out.flush();
    }
}

/// Gives every id in a recorded line turn `n`'s suffix, so no two played
/// turns share a message, block or tool call, and names the stand-in's own
/// session in place of the recorded one.
fn own_ids(value: &mut serde_json::Value, n: u32, session: &str) {
    match value {
        serde_json::Value::Object(map) => {
            for (key, field) in map.iter_mut() {
                let id = field.as_str().map(String::from);
                match (key.as_str(), id) {
                    ("session_id", Some(_)) => *field = serde_json::json!(session),
                    (
                        "uuid" | "id" | "api_message_id" | "tool_use_id" | "parent_tool_use_id"
                        | "request_id",
                        Some(id),
                    ) => *field = serde_json::json!(format!("{id}-t{n}")),
                    _ => own_ids(field, n, session),
                }
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                own_ids(item, n, session);
            }
        }
        _ => {}
    }
}

/// The session id Core started it with (`--session-id`), if it gave one.
fn session_id_arg() -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter()
        .position(|a| a == "--session-id")
        .and_then(|at| args.get(at + 1))
        .cloned()
}

/// Reads the host's lines, answering `initialize` with success and the
/// CLI's `default` model entry (PROTO-CLAUDE-CODE-STREAM, the handshake),
/// `get_settings` with `low` applied as the effort, and each change of
/// model, permission mode or effort with success, the mode echoed as the
/// CLI answers it; anything else is read and ignored.
fn answer_initialize() {
    // How many permission requests it has made, for each its own id.
    let mut asked = 0;
    // How many recorded turns it has played, so each turn's ids are its own.
    let mut played: u32 = 0;
    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { return };
        let Ok(message) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        if message["type"] == "user" {
            write_record();
            if said(&message, "limits") {
                report_limits();
            }
            if said(&message, "tool") {
                report_tool_call();
            }
            if said(&message, "image") {
                report_image_call();
            }
            if said(&message, "address") {
                announce_address();
            }
            if said(&message, "peer") {
                deliver_peer_message();
            }
            if text_of(&message).is_some_and(|t| t == "play" || t.starts_with("play ")) {
                played += 1;
                play_turn(&message, played, said(&message, "play live"));
            }
            if let Some(title) =
                text_of(&message).and_then(|t| t.strip_prefix("start ").map(String::from))
            {
                asked += 1;
                start_session(&format!("stand-in-start-{asked}"), asked, &title);
            }
            if let Some(name) =
                text_of(&message).and_then(|t| t.strip_prefix("write ").map(String::from))
            {
                asked += 1;
                ask_to_write(&format!("stand-in-write-{asked}"), &name);
            }
            continue;
        }
        // The host's answer to a permission request: allowed, the file is written where the answer says.
        if message["type"] == "control_response" {
            let answer = &message["response"]["response"];
            if answer["behavior"] == "allow"
                && let Some(path) = answer["updatedInput"]["file_path"].as_str()
            {
                let _ = std::fs::write(path, "probe");
            }
            continue;
        }
        if message["type"] != "control_request" {
            continue;
        }
        let response = match message["request"]["subtype"].as_str() {
            Some("set_permission_mode") => {
                serde_json::json!({ "mode": message["request"]["mode"] })
            }
            Some("set_model" | "apply_flag_settings" | "rename_session") => serde_json::json!({}),
            Some("get_settings") => serde_json::json!({ "applied": { "effort": "low" } }),
            _ => serde_json::Value::Null,
        };
        // A sign-in is refused, in words of the backend's own, as a CLI
        // refuses one its settings rule out (PROTO-CLAUDE-CODE-STREAM,
        // Signing in): no sign-in is ever played here, and no page opened.
        if message["request"]["subtype"] == "claude_authenticate" {
            let refusal = serde_json::json!({
                "type": "control_response",
                "response": { "subtype": "error", "request_id": message["request_id"], "error": SIGN_IN_REFUSED },
            });
            let mut out = std::io::stdout().lock();
            let _ = writeln!(out, "{refusal}");
            let _ = out.flush();
            continue;
        }
        if !response.is_null() {
            let answer = serde_json::json!({
                "type": "control_response",
                "response": { "subtype": "success", "request_id": message["request_id"], "response": response },
            });
            let mut out = std::io::stdout().lock();
            let _ = writeln!(out, "{answer}");
            let _ = out.flush();
            continue;
        }
        if message["request"]["subtype"] == "initialize" {
            let mut answer = serde_json::json!({
                "type": "control_response",
                "response": {
                    "subtype": "success",
                    "request_id": message["request_id"],
                    "response": {
                        "models": [{
                            "value": "default",
                            "displayName": "Default (recommended)",
                            "resolvedModel": default_model(),
                            "supportedEffortLevels": ["low", "high"],
                        }],
                    },
                },
            });
            // The shape a signed-out CLI was recorded giving: no token, the first-party provider, and no key.
            let signed_out = std::env::var_os("ERSA_STAND_IN_SIGNED_OUT");
            if signed_out.is_some_and(|file| std::path::Path::new(&file).exists()) {
                answer["response"]["response"]["account"] =
                    serde_json::json!({ "tokenSource": "none", "apiProvider": "firstParty" });
            }
            let mut out = std::io::stdout().lock();
            let _ = writeln!(out, "{answer}");
            let _ = out.flush();
        }
    }
}
