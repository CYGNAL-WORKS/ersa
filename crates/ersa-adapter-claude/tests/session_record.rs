//! The CLI's session record: its projection, against the stream recorded for
//! the same run, and the list of a directory's sessions
//! (PROTO-CLAUDE-CODE-STREAM, Session record and Listing).
//!
//! Each `<version>/record/<stem>.jsonl` fixture is the record as it stood
//! after the run whose stream is `<version>/<stem>.jsonl`. Its projection is
//! compared with a golden file under `tests/golden/<version>/record/`; rewrite
//! them with `ERSA_BLESS=1 cargo test -p ersa-adapter-claude --test
//! session_record` and review the diff. Record a new fixture pair (stream and
//! record) with `node scripts/record-claude-session.mjs`.

mod common;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use common::{fixtures, fixtures_root};
use ersa_adapter::{Direction, Projector};
use ersa_adapter_claude::ClaudeProjector;
use ersa_adapter_claude::record::{
    RecordCache, RecordEvent, SessionList, encoded_cwd, find_record, list_records, list_sessions,
    project_record, read_record, record_version,
};
use ersa_protocol::events::*;
use ersa_protocol::schema::validate_event;
use serde_json::{Value, json};

/// A record fixture: its `<version>/<stem>` name and its text.
struct RecordFixture {
    name: String,
    text: String,
}

fn record_fixtures() -> Vec<RecordFixture> {
    let mut found = Vec::new();
    for version in fs::read_dir(fixtures_root()).unwrap() {
        let version = version.unwrap().path();
        let Ok(files) = fs::read_dir(version.join("record")) else {
            continue;
        };
        for file in files {
            let file = file.unwrap().path();
            let name = file.file_name().unwrap().to_str().unwrap().to_string();
            let Some(stem) = name.strip_suffix(".jsonl") else {
                continue;
            };
            found.push(RecordFixture {
                name: format!("{}/{stem}", version.file_name().unwrap().to_string_lossy()),
                // Git may check text files out with CRLF line ends on Windows.
                text: fs::read_to_string(&file).unwrap().replace("\r\n", "\n"),
            });
        }
    }
    found.sort_by(|a, b| a.name.cmp(&b.name));
    assert!(!found.is_empty(), "no session-record fixtures found");
    found
}

/// A record made of these entries, each ended by a newline as the CLI writes.
fn record(entries: &[Value]) -> String {
    entries.iter().map(|e| format!("{e}\n")).collect()
}

/// The events of a record, without their attribution.
fn events_of(entries: &[Value]) -> Vec<Event> {
    project_record(&record(entries))
        .into_iter()
        .map(|e| e.event)
        .collect()
}

/// Events only the live stream yields: the turn a message belongs to, the
/// session's activity, and the running turn's output tokens. The record has
/// messages, not turns.
fn live_only(event: &Event) -> bool {
    matches!(
        event,
        Event::TurnStarted(_)
            | Event::SessionState(_)
            | Event::UsageUpdated(UsageUpdated {
                turn_output_tokens: Some(_),
                ..
            })
    )
}

// verifies: PROTO-AGENT-EVENTS-R17
#[test]
fn events_read_from_a_session_record_carry_no_turn_output_tokens() {
    let records = record_fixtures();
    assert!(!records.is_empty());
    for record in records {
        for event in project_record(&record.text) {
            let payload = serde_json::to_value(&event.event).unwrap();
            assert!(
                payload.get("turn_output_tokens").is_none(),
                "{}: {payload}",
                record.name
            );
        }
    }
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R15
// verifies: PROTO-CLAUDE-CODE-STREAM-R23
// verifies: PROTO-CLAUDE-CODE-STREAM-R97
#[test]
fn record_messages_project_to_the_same_events_as_the_stream_messages() {
    let records = record_fixtures();
    let mut compared = 0;
    let mut local_commands = 0;
    let mut kinds = BTreeSet::new();
    for stream in fixtures() {
        let Some(record) = records.iter().find(|r| r.name == stream.name) else {
            continue;
        };

        // The stream's events, by the uuid of the `user`/`assistant` line
        // that produced them.
        let mut live: Vec<(String, Vec<Event>)> = Vec::new();
        let mut projector = ClaudeProjector::new();
        for line in stream.raw_log() {
            let events: Vec<Event> = projector
                .project(&line)
                .into_iter()
                .map(|p| p.event)
                .filter(|e| !live_only(e))
                .collect();
            let value: Value = serde_json::from_str(&line.line).unwrap();
            let is_message = matches!(value["type"].as_str(), Some("user" | "assistant"));
            // The echo of a message written to an idle CLI repeats one shown
            // from its host line, and projects to nothing more; the echo of
            // messages that waited is their `user.message` (R43).
            let repeats = value["isReplay"] == true
                && events
                    .iter()
                    .all(|e| matches!(e, Event::BackendPassthrough(_)));
            if line.dir == Direction::Backend && is_message && !repeats && !from_a_subagent(&value)
            {
                live.push((value["uuid"].as_str().unwrap().to_string(), events));
            }
        }
        assert!(
            !live.is_empty(),
            "{}: no messages on the stream",
            stream.name
        );

        let mut from_record: HashMap<String, Vec<Event>> = HashMap::new();
        for event in project_record(&record.text) {
            if let Some(id) = event.message_id {
                from_record.entry(id).or_default().push(event.event);
            }
        }
        // The kind each record entry has, by uuid; a message a turn took in
        // part way is a `queue-operation` under its echo's id, `commandUuid`
        // (PROTO-CLAUDE-CODE-STREAM-R77).
        let record_kinds: HashMap<String, String> = record
            .text
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter_map(|e| {
                let id = e["uuid"].as_str().or(e["commandUuid"].as_str())?;
                Some((id.into(), e["type"].as_str()?.into()))
            })
            .collect();
        let elided: HashSet<String> = record
            .text
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|e| e["ersa_elided"] == true)
            .filter_map(|e| e["uuid"].as_str().map(String::from))
            .collect();
        for (uuid, events) in live {
            let kind = record_kinds
                .get(&uuid)
                .unwrap_or_else(|| panic!("{}: {uuid} is not in the record", stream.name));
            // An older fixture trimmed its local command's entry to its links.
            if elided.contains(&uuid) {
                continue;
            }
            let recorded = from_record
                .get(&uuid)
                .unwrap_or_else(|| panic!("{}: {uuid} is not in the record", stream.name));
            if kind == "system" {
                // A local command's output: a synthetic `assistant` message on
                // the stream, a `system/local_command` entry in the record.
                // R23: the same events, each block id being the entry's uuid
                // and the block's index, since the record lacks the synthetic
                // message's own id.
                let events: Vec<Event> = events
                    .into_iter()
                    .enumerate()
                    .map(|(index, event)| match event {
                        Event::AssistantText(text) => Event::AssistantText(AssistantText {
                            block_id: format!("{uuid}/{index}"),
                            text: text.text,
                            is_final: text.is_final,
                        }),
                        other => panic!("{}: {uuid}: unexpected {other:?}", stream.name),
                    })
                    .collect();
                assert!(!events.is_empty(), "{}: {uuid}", stream.name);
                assert_eq!(recorded, &events, "{}: {uuid}", stream.name);
                local_commands += 1;
                continue;
            }
            // A session the CLI started in its minimal mode: only the live
            // stream shows the mode, so live its sign-in failure is the
            // minimal-mode error (PROTO-CLAUDE-CODE-STREAM-R53) and read back
            // it is a sign-in failure (PROTO-AGENT-EVENTS-R22).
            const MINIMAL_MODE: [(&str, &str); 2] = [
                (
                    "2.1.316/37-bare-mode",
                    "e1632d1e-dd8e-4819-bf67-b98092b915b9",
                ),
                (
                    "2.1.330/51-bare-mode",
                    "95ace4a7-60d4-480a-af79-03896d36ed25",
                ),
            ];
            if MINIMAL_MODE.contains(&(stream.name.as_str(), uuid.as_str())) {
                assert!(
                    matches!(
                        (events.as_slice(), recorded.as_slice()),
                        (
                            [Event::Error(ErrorEvent {
                                code: ErrorCode::BackendError,
                                ..
                            })],
                            [Event::Error(ErrorEvent {
                                code: ErrorCode::AuthenticationFailed,
                                ..
                            })]
                        )
                    ),
                    "{}: {uuid}: {events:?} live, {recorded:?} from the record",
                    stream.name
                );
                continue;
            }
            // Known divergences, named one by one so a new one still fails:
            // a message the CLI wrote itself mid-session (the interrupt
            // marker, a compaction's summary, a control's local-command
            // output) is a passthrough on the stream, which carries no user
            // message of Ersa's (R43). From the record the marker is an
            // interrupted turn's end, which live comes from `result` (R105),
            // the output is the agent's words (R104), and the summary a
            // `system` user message.
            const LIVE_DIFFERS: [(&str, &str, &str); 14] = [
                (
                    "2.1.316/24-interrupt-with-waiting",
                    "81ed5a84-2659-408a-8579-9fd3bd5e552a",
                    "turn.completed",
                ),
                (
                    "2.1.316/25-controls-between-turns",
                    "2133cd80-e536-4965-bd30-0bd1c6878d9c",
                    "assistant.text",
                ),
                (
                    "2.1.316/26-controls-during-turn",
                    "aee13dda-0ccd-4b0d-b552-fee7e98444b8",
                    "assistant.text",
                ),
                (
                    "2.1.316/27-compact-between-turns",
                    "edd25fc7-164c-4bdb-9cd7-c6dad3bc6290",
                    "user.message",
                ),
                (
                    "2.1.316/27-compact-between-turns",
                    "4a38e294-a743-40c9-88f3-5bb34f74eaae",
                    "assistant.text",
                ),
                (
                    "2.1.316/44-context-usage",
                    "d6ad44a0-b4d7-40d9-80fe-03e6b14a3198",
                    "user.message",
                ),
                (
                    "2.1.316/46-context-usage-during-compact",
                    "b71e802e-b469-49f4-b181-a80e628d5f34",
                    "user.message",
                ),
                // The interrupt marker after an MCP call stopped mid-wait.
                (
                    "2.1.330/11-mcp-slow-call",
                    "2223baa4-6125-4c90-9f3c-dd4b8fc062be",
                    "turn.completed",
                ),
                // 2.1.330's interrupt markers: between two tool results,
                // during text, and with a message waiting.
                (
                    "2.1.330/16-parallel-tools-interrupt-between-results",
                    "9b19ac5d-2bdb-4c95-91f1-4f2fd2f97c16",
                    "turn.completed",
                ),
                (
                    "2.1.330/22-interrupt-during-text",
                    "a3a04afe-e623-44ab-b9a4-fba147536d0b",
                    "turn.completed",
                ),
                (
                    "2.1.330/36-interrupt-with-waiting",
                    "b09dfca3-4ebe-4ab0-8fef-1e3fcaf7c2ee",
                    "turn.completed",
                ),
                // 2.1.330's compaction summaries. Unlike 2.1.316, 2.1.330
                // writes no local-command exchange for `set_model`.
                (
                    "2.1.330/39-compact-between-turns",
                    "a8d72a2a-975b-4c99-8ba2-ea5cfbf7e01b",
                    "user.message",
                ),
                (
                    "2.1.330/54-context-usage",
                    "52b5e76c-1964-4cec-a5ea-726985bb8170",
                    "user.message",
                ),
                (
                    "2.1.330/56-context-usage-during-compact",
                    "19eea70a-6e91-4972-b3a7-eeb42bb7acb1",
                    "user.message",
                ),
            ];
            if let Some((_, _, expected)) = LIVE_DIFFERS
                .iter()
                .find(|(name, id, _)| *name == stream.name && *id == uuid)
            {
                let as_known = match (events.as_slice(), recorded.as_slice()) {
                    ([Event::BackendPassthrough(live)], [from_record]) => {
                        let nobodys = !matches!(
                            from_record,
                            Event::UserMessage(m) if m.origin != MessageOrigin::System
                        );
                        live.kind == "user" && from_record.type_name() == *expected && nobodys
                    }
                    _ => false,
                };
                assert!(
                    as_known,
                    "{}: {uuid}: no longer the known divergence; drop it from the list",
                    stream.name
                );
                continue;
            }
            assert_eq!(recorded, &events, "{}: {uuid}", stream.name);
            for event in events {
                let kind = serde_json::to_value(&event).unwrap()["type"].clone();
                kinds.insert(kind.as_str().unwrap().to_string());
            }
            compared += 1;
        }
    }
    assert!(compared > 0, "no stream fixture has a record");
    assert!(local_commands > 0, "no local command's output was compared");
    // Every kind of message content the record carries was compared. The
    // model thinks only sometimes, so a thinking block is compared when a
    // recording has one.
    let mut expected = vec!["assistant.text", "tool.requested", "tool.result"];
    if records
        .iter()
        .any(|r| r.text.contains(r#""type":"thinking""#))
    {
        expected.push("assistant.thinking");
    }
    for kind in expected {
        assert!(kinds.contains(kind), "no {kind} was compared");
    }
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R11
// verifies: PROTO-CLAUDE-CODE-STREAM-R15
#[test]
fn every_record_fixture_projects_to_its_golden_file_and_validates() {
    let bless = std::env::var("ERSA_BLESS").is_ok_and(|v| v == "1");
    let mut mismatched = Vec::new();
    for record in record_fixtures() {
        let projection = project_record(&record.text);
        let mut rendered = String::new();
        for event in &projection {
            let payload = serde_json::to_value(&event.event).unwrap();
            validate_event(&payload).unwrap_or_else(|e| {
                panic!(
                    "{}: event failed the schema:\n{e}\n{payload:#}",
                    record.name
                )
            });
            // A projection that could not read an entry fails the fixture;
            // a sign-in failure the CLI wrote into the record is history.
            assert!(
                !matches!(
                    event.event,
                    Event::Error(ErrorEvent { ref code, .. }) if *code != ErrorCode::AuthenticationFailed
                ),
                "{}: {:?}",
                record.name,
                event.event
            );
            rendered.push_str(
                &json!({ "message_id": event.message_id, "ts": event.ts, "backend_version": event.backend_version, "event": payload })
                    .to_string(),
            );
            rendered.push('\n');
        }

        let (version, stem) = record.name.split_once('/').unwrap();
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/golden")
            .join(version)
            .join("record")
            .join(format!("{stem}.events.jsonl"));
        if bless {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, &rendered).unwrap();
            continue;
        }
        let golden = fs::read_to_string(&path)
            .unwrap_or_else(|_| panic!("{} has no golden file; run with ERSA_BLESS=1", record.name))
            .replace("\r\n", "\n");
        if golden != rendered {
            mismatched.push(record.name);
        }
    }
    assert!(
        mismatched.is_empty(),
        "projection differs from the golden file for {mismatched:?}; \
         if intended, rerun with ERSA_BLESS=1 and review the diff"
    );
}

fn prompt(uuid: &str, parent: Option<&str>, text: &str) -> Value {
    json!({"type": "user", "uuid": uuid, "parentUuid": parent, "isSidechain": false,
        "message": {"role": "user", "content": text}})
}

fn reply(uuid: &str, parent: &str, message_id: &str, text: &str) -> Value {
    json!({"type": "assistant", "uuid": uuid, "parentUuid": parent, "isSidechain": false,
        "message": {"id": message_id, "model": "m", "role": "assistant",
            "content": [{"type": "text", "text": text}]}})
}

fn texts(events: &[Event]) -> Vec<String> {
    events
        .iter()
        .filter_map(|e| match e {
            Event::UserMessage(m) => Some(format!("user: {}", m.text)),
            Event::AssistantText(t) => Some(format!("assistant: {}", t.text)),
            _ => None,
        })
        .collect()
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R97
#[test]
fn only_the_branch_that_ends_the_record_is_projected() {
    // A prompt, a reply, a rewind to the first prompt with an edited second
    // prompt, and a subagent's entries written into the main record.
    let entries = [
        prompt("u1", None, "First"),
        reply("a1", "u1", "msg_1", "One"),
        prompt("u2", Some("a1"), "Abandoned"),
        reply("a2", "u2", "msg_2", "Abandoned reply"),
        json!({"type": "user", "uuid": "s1", "parentUuid": "a1", "isSidechain": true,
            "message": {"role": "user", "content": "Subagent task"}}),
        json!({"type": "assistant", "uuid": "s2", "parentUuid": "s1", "isSidechain": true,
            "message": {"id": "msg_s", "model": "m", "role": "assistant",
                "content": [{"type": "text", "text": "Subagent reply"}]}}),
        prompt("u3", Some("a1"), "Edited"),
        reply("a3", "u3", "msg_3", "Edited reply"),
        // Entries that are not messages can end the chain.
        json!({"type": "attachment", "uuid": "t1", "parentUuid": "a3", "isSidechain": false}),
        json!({"type": "custom-title", "customTitle": "Title", "sessionId": "s"}),
        // A subagent still working writes the latest leaf of all.
        json!({"type": "assistant", "uuid": "s3", "parentUuid": "s2", "isSidechain": true,
            "message": {"id": "msg_s2", "model": "m", "role": "assistant",
                "content": [{"type": "text", "text": "Subagent later"}]}}),
    ];
    assert_eq!(
        texts(&events_of(&entries)),
        [
            "user: First",
            "assistant: One",
            "user: Edited",
            "assistant: Edited reply"
        ]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R97
#[test]
fn a_damaged_line_mid_record_loses_no_history_silently() {
    // The CLI crashed mid-write once; later entries chain through the entry
    // that line held.
    let text = format!(
        "{}\n{}\n{{\"type\":\"user\",\"uuid\":\"u2\",\"parentUuid\":\"a1\",\"mess\n{}\n{}\n",
        prompt("u1", None, "First"),
        reply("a1", "u1", "msg_1", "One"),
        reply("a2", "u2", "msg_2", "Two"),
        prompt("u3", Some("a2"), "Three"),
    );
    let events: Vec<Event> = project_record(&text).into_iter().map(|e| e.event).collect();
    assert_eq!(
        texts(&events),
        [
            "user: First",
            "assistant: One",
            "assistant: Two",
            "user: Three"
        ]
    );
    // The chain's break and the line itself are both reported.
    let errors = events
        .iter()
        .filter(|e| matches!(e, Event::Error(_)))
        .count();
    assert_eq!(errors, 2, "{events:?}");
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R97
#[test]
fn entries_that_form_no_chain_are_shown_in_file_order_with_an_error() {
    // Two entries naming each other: a cycle, no leaf. A subagent's and a
    // teammate's entries are still left out.
    let entries = [
        prompt("u1", Some("a1"), "Loop"),
        reply("a1", "u1", "msg_1", "Back"),
        json!({"type": "user", "uuid": "s1", "parentUuid": "a1", "isSidechain": true,
            "message": {"role": "user", "content": "Subagent task"}}),
        json!({"type": "user", "uuid": "t1", "parentUuid": "a1", "teamName": "crew",
            "message": {"role": "user", "content": "Teammate task"}}),
    ];
    let events = events_of(&entries);
    assert!(matches!(events[0], Event::Error(_)), "{events:?}");
    assert_eq!(texts(&events), ["user: Loop", "assistant: Back"]);
}

#[test]
fn an_entry_written_twice_is_projected_once() {
    let first = prompt("u1", None, "First");
    let entries = [
        first.clone(),
        reply("a1", "u1", "msg_1", "One"),
        first,
        prompt("u2", Some("a1"), "Second"),
    ];
    assert_eq!(
        texts(&events_of(&entries)),
        ["user: First", "assistant: One", "user: Second"]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R15
// verifies: PROTO-CLAUDE-CODE-STREAM-R97
#[test]
fn parallel_tool_calls_all_stay_in_the_conversation() {
    // Two Read calls in one model message: 2.1.316 chains them one after the
    // other in the record (call, result, call, result), so no branch drops
    // one. Every call and result on the stream is in the record's projection.
    let name = "2.1.316/02-parallel-tools";
    let stream = fixtures()
        .into_iter()
        .find(|f| f.name == name)
        .expect("the fixture exists");
    let record = record_fixtures()
        .into_iter()
        .find(|r| r.name == name)
        .expect("its record exists");
    let tool_ids = |events: Vec<Event>| -> Vec<String> {
        events
            .into_iter()
            .filter_map(|e| match e {
                Event::ToolRequested(t) => Some(format!("requested {}", t.tool_use_id)),
                Event::ToolResult(t) => Some(format!("result {}", t.tool_use_id)),
                _ => None,
            })
            .collect()
    };
    let live = tool_ids(common::events(&stream.raw_log()));
    let recorded = tool_ids(
        project_record(&record.text)
            .into_iter()
            .map(|e| e.event)
            .collect(),
    );
    assert_eq!(
        live.iter().filter(|t| t.starts_with("requested")).count(),
        2
    );
    assert_eq!(recorded, live);
}

/// An assistant entry that calls one tool, as the record writes each tool
/// call of a model message in an entry of its own.
fn tool_call(uuid: &str, parent: &str, message_id: &str, tool_use_id: &str) -> Value {
    json!({"type": "assistant", "uuid": uuid, "parentUuid": parent, "isSidechain": false,
        "message": {"id": message_id, "model": "m", "role": "assistant",
            "content": [{"type": "tool_use", "id": tool_use_id, "name": "Read", "input": {}}]}})
}

/// A `user` entry carrying one tool's result.
fn tool_answer(uuid: &str, parent: &str, tool_use_id: &str) -> Value {
    json!({"type": "user", "uuid": uuid, "parentUuid": parent, "isSidechain": false,
        "message": {"role": "user",
            "content": [{"type": "tool_result", "tool_use_id": tool_use_id, "content": "ok"}]}})
}

/// The tool calls and results a record projects, in order.
fn tool_events(events: &[Event]) -> Vec<String> {
    events
        .iter()
        .filter_map(|e| match e {
            Event::ToolRequested(t) => Some(format!("requested {}", t.tool_use_id)),
            Event::ToolResult(t) => Some(format!("result {}", t.tool_use_id)),
            _ => None,
        })
        .collect()
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R97
#[test]
fn a_result_the_chain_passes_over_is_projected_and_an_abandoned_one_is_not() {
    // As 2.1.330 writes two tool calls in one message (fixtures
    // 06-pair-messaging-a, 07-pair-message-mid-turn-b): both calls first,
    // then each result hung on its own call, and the conversation goes on
    // from the second result. The chain back from the end passes r2, c2
    // and c1 but not r1.
    let entries = [
        prompt("u1", None, "Read both"),
        tool_call("c1", "u1", "msg_1", "toolu_1"),
        tool_call("c2", "c1", "msg_1", "toolu_2"),
        tool_answer("r1", "c1", "toolu_1"),
        tool_answer("r2", "c2", "toolu_2"),
        reply("a1", "r2", "msg_2", "Read them"),
        // A branch the person rewound away from: a call and its result,
        // both off the chain.
        prompt("u2", Some("a1"), "Abandoned"),
        tool_call("c3", "u2", "msg_3", "toolu_3"),
        tool_answer("r3", "c3", "toolu_3"),
        // A result hung on a chain entry whose call is on that abandoned
        // branch: it answers no call on the chain.
        tool_answer("r4", "a1", "toolu_3"),
        prompt("u3", Some("a1"), "Edited"),
        reply("a3", "u3", "msg_4", "Done"),
    ];
    let events = events_of(&entries);
    assert_eq!(
        tool_events(&events),
        [
            "requested toolu_1",
            "requested toolu_2",
            "result toolu_1",
            "result toolu_2"
        ]
    );
    assert_eq!(
        texts(&events),
        [
            "user: Read both",
            "assistant: Read them",
            "user: Edited",
            "assistant: Done"
        ]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R97
#[test]
fn a_compaction_keeps_the_history_before_it() {
    let entries = [
        prompt("u1", None, "Before"),
        reply("a1", "u1", "msg_1", "Old"),
        json!({"type": "system", "subtype": "compact_boundary", "uuid": "c1",
            "parentUuid": null, "logicalParentUuid": "a1", "isSidechain": false}),
        json!({"type": "user", "uuid": "u2", "parentUuid": "c1", "isSidechain": false,
            "isCompactSummary": true, "message": {"role": "user", "content": "Summary"}}),
        prompt("u3", Some("u2"), "After"),
    ];
    let events = events_of(&entries);
    assert_eq!(
        texts(&events),
        [
            "user: Before",
            "assistant: Old",
            "user: Summary",
            "user: After"
        ]
    );
    // The summary is the CLI's, not the person's.
    assert!(matches!(
        &events[2],
        Event::UserMessage(UserMessage {
            origin: MessageOrigin::System,
            ..
        })
    ));
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R97
#[test]
fn a_compaction_that_keeps_a_segment_shows_its_summary_once() {
    // As fixture 2.1.316/44 records it: the entries after the compaction
    // chain to the kept segment's tail, not to the summary, and only the
    // boundary's `preservedSegment` names the summary (its anchor).
    let entries = [
        prompt("u1", None, "Before"),
        reply("a1", "u1", "msg_1", "Old"),
        prompt("k1", Some("a1"), "Kept one"),
        prompt("k2", Some("k1"), "Kept two"),
        json!({"type": "system", "subtype": "compact_boundary", "uuid": "c1",
            "parentUuid": null, "logicalParentUuid": "k2", "isSidechain": false,
            "compactMetadata": {"preservedSegment":
                {"headUuid": "k1", "anchorUuid": "s1", "tailUuid": "k2"}}}),
        json!({"type": "user", "uuid": "s1", "parentUuid": "c1", "isSidechain": false,
            "isCompactSummary": true, "message": {"role": "user", "content": "Summary"}}),
        prompt("u2", Some("k2"), "After"),
        reply("a2", "u2", "msg_2", "New"),
    ];
    let events = events_of(&entries);
    assert_eq!(
        texts(&events),
        [
            "user: Before",
            "assistant: Old",
            "user: Kept one",
            "user: Kept two",
            "user: Summary",
            "user: After",
            "assistant: New",
        ]
    );
    assert!(matches!(
        &events[4],
        Event::UserMessage(UserMessage {
            origin: MessageOrigin::System,
            ..
        })
    ));
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R97
#[test]
fn an_edit_inside_a_kept_segment_leaves_the_old_entry_out() {
    // After the compaction, the person rewound into the kept segment and
    // edited its second entry: the old one is on an abandoned branch.
    let entries = [
        prompt("u1", None, "Before"),
        prompt("k1", Some("u1"), "Kept one"),
        prompt("k2", Some("k1"), "Kept two"),
        json!({"type": "system", "subtype": "compact_boundary", "uuid": "c1",
            "parentUuid": null, "logicalParentUuid": "k2", "isSidechain": false,
            "compactMetadata": {"preservedSegment":
                {"headUuid": "k1", "anchorUuid": "s1", "tailUuid": "k2"}}}),
        json!({"type": "user", "uuid": "s1", "parentUuid": "c1", "isSidechain": false,
            "isCompactSummary": true, "message": {"role": "user", "content": "Summary"}}),
        prompt("u2", Some("k2"), "After"),
        prompt("k2b", Some("k1"), "Kept two, edited"),
    ];
    assert_eq!(
        texts(&events_of(&entries)),
        [
            "user: Before",
            "user: Kept one",
            "user: Summary",
            "user: Kept two, edited"
        ]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R97
#[test]
fn a_kept_segment_whose_summary_is_missing_still_keeps_its_history() {
    let entries = [
        prompt("u1", None, "Before"),
        prompt("k1", Some("u1"), "Kept"),
        json!({"type": "system", "subtype": "compact_boundary", "uuid": "c1",
            "parentUuid": null, "logicalParentUuid": "k1", "isSidechain": false,
            "compactMetadata": {"preservedSegment":
                {"headUuid": "k1", "anchorUuid": "gone", "tailUuid": "k1"}}}),
        prompt("u2", Some("k1"), "After"),
    ];
    let events = project_record(&record(&entries));
    assert!(
        !events.iter().any(|e| matches!(e.event, Event::Error(_))),
        "{events:?}"
    );
    let events: Vec<Event> = events.into_iter().map(|e| e.event).collect();
    assert_eq!(
        texts(&events),
        ["user: Before", "user: Kept", "user: After"]
    );
}

#[test]
fn prompts_are_user_messages_and_what_the_cli_wrote_is_system() {
    let entries = [
        json!({"type": "user", "uuid": "u1", "timestamp": "2026-11-01T10:00:00.000Z", "version": "2.1.316",
            "message": {"role": "user", "content": [{"type": "text", "text": "Hello"}]}}),
        json!({"type": "user", "uuid": "u2", "isMeta": true,
            "message": {"role": "user", "content": "<local-command-caveat>Caveat</local-command-caveat>"}}),
        json!({"type": "user", "uuid": "u3",
            "message": {"role": "user", "content": "<bash-input>ls</bash-input>"}}),
        json!({"type": "user", "uuid": "u4", "isCompactSummary": true,
            "message": {"role": "user", "content": [{"type": "text", "text": "Before this"}]}}),
        json!({"type": "user", "uuid": "u5", "origin": {"kind": "task-notification"},
            "message": {"role": "user", "content": "A task finished"}}),
        json!({"type": "custom-title", "customTitle": "T", "sessionId": "s"}),
        json!({"type": "file-history-snapshot", "messageId": "m", "snapshot": {}}),
        json!({"type": "attachment", "uuid": "a", "attachment": {"type": "date"}}),
    ];
    let events = project_record(&record(&entries));
    assert_eq!(
        events[0],
        RecordEvent {
            message_id: Some("u1".into()),
            ts: Some("2026-11-01T10:00:00.000Z".into()),
            backend_version: Some("2.1.316".into()),
            event: Event::UserMessage(UserMessage {
                text: "Hello".into(),
                origin: MessageOrigin::Human,
                peer: None,
                attachments: Vec::new(),
            }),
        }
    );
    // Four messages the CLI wrote, and nothing from the other entries.
    assert_eq!(events.len(), 5);
    for event in &events[1..] {
        assert!(
            matches!(
                event.event,
                Event::UserMessage(UserMessage {
                    origin: MessageOrigin::System,
                    ..
                })
            ),
            "{event:?}"
        );
    }
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R15
#[test]
fn an_unreadable_or_drifted_complete_entry_is_an_error_and_kept() {
    let text = "\n  \t\n{not json\n";
    let events = project_record(text);
    assert_eq!(events.len(), 2, "{events:?}");
    assert!(matches!(
        events[0].event,
        Event::Error(ErrorEvent {
            code: ErrorCode::Protocol,
            ..
        })
    ));
    assert!(matches!(&events[1].event, Event::BackendPassthrough(p) if p.kind == "unparsed"));

    // An assistant entry without its message: the shape drifted.
    let drifted = json!({"type": "assistant", "uuid": "a1", "requestId": "r"});
    let events = project_record(&record(std::slice::from_ref(&drifted)));
    assert_eq!(events.len(), 2);
    assert!(events.iter().all(|e| e.message_id.as_deref() == Some("a1")));
    assert!(matches!(events[0].event, Event::Error(_)));
    assert!(matches!(&events[1].event, Event::BackendPassthrough(p) if p.payload == drifted));
}

#[test]
fn a_half_written_last_line_is_left_for_the_next_read() {
    let first = prompt("u1", None, "First");
    let whole = record(&[first.clone(), reply("a1", "u1", "msg_1", "One")]);
    // The CLI is in the middle of writing the reply.
    let torn = &whole[..whole.len() - 20];
    assert_eq!(
        project_record(torn),
        project_record(&record(std::slice::from_ref(&first))),
        "the torn line yielded something"
    );
    // A whole last entry with no newline (a crash just before it) counts.
    let unterminated = whole.trim_end();
    assert_eq!(project_record(unterminated), project_record(&whole));
}

#[test]
fn an_oversized_line_is_an_error_without_a_copy_of_it() {
    let huge = format!(
        "{{\"type\":\"user\",\"x\":\"{}\"}}\n",
        "y".repeat(65 * 1024 * 1024)
    );
    let events = project_record(&huge);
    assert_eq!(events.len(), 2);
    assert!(matches!(events[0].event, Event::Error(_)));
    let Event::BackendPassthrough(p) = &events[1].event else {
        panic!("{:?}", events[1]);
    };
    assert!(p.payload.as_str().unwrap().len() <= 4096);
}

// ---------------------------------------------------------------------------
// Listing

const SESSION_A: &str = "0b4ac7de-1f6e-4a39-9d52-5f1e0c3a7b11";
const SESSION_B: &str = "1c5bd8ef-2a7f-4b4a-8e63-6a2f1d4b8c22";
const CWD: &str = r"C:\work\repo";

fn user(text: &str) -> String {
    json!({"type": "user", "uuid": "u", "message": {"role": "user", "content": text}}).to_string()
}

fn entry(kind: &str, key: &str, value: &str) -> String {
    json!({"type": kind, key: value, "sessionId": SESSION_A}).to_string()
}

/// Entries the listing must step over: about 1 KiB each.
fn filler(count: usize) -> Vec<String> {
    let body = "x".repeat(1000);
    (0..count)
        .map(|_| {
            json!({"type": "attachment", "attachment": {"type": "note", "body": body}}).to_string()
        })
        .collect()
}

/// A scratch Claude home with one record per `(session id, lines)`.
fn home_with(records: &[(&str, Vec<String>)]) -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join("projects").join(encoded_cwd(CWD));
    fs::create_dir_all(&dir).unwrap();
    for (id, lines) in records {
        fs::write(dir.join(format!("{id}.jsonl")), lines.join("\n") + "\n").unwrap();
    }
    home
}

fn titles(home: &Path) -> Vec<(String, Option<String>)> {
    list_sessions(home, CWD)
        .unwrap()
        .sessions
        .into_iter()
        .map(|s| (s.session_id, s.title))
        .collect()
}

fn title_of(lines: Vec<String>) -> Option<String> {
    let home = home_with(&[(SESSION_A, lines)]);
    let listed = list_sessions(home.path(), CWD).unwrap();
    assert_eq!(listed.sessions.len(), 1);
    assert!(listed.unreadable.is_empty());
    listed.sessions[0].title.clone()
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R16
#[test]
fn a_session_is_titled_custom_then_ai_then_last_prompt_then_first_prompt() {
    let first = user("First prompt");
    let last = entry("last-prompt", "lastPrompt", "Last prompt");
    let ai = entry("ai-title", "aiTitle", "Generated title");
    let custom = entry("custom-title", "customTitle", "Given title");

    assert_eq!(
        title_of(vec![first.clone()]).as_deref(),
        Some("First prompt")
    );
    assert_eq!(
        title_of(vec![first.clone(), last.clone()]).as_deref(),
        Some("Last prompt")
    );
    // Without a `last-prompt` entry, the last prompt itself.
    assert_eq!(
        title_of(vec![first.clone(), user("Second prompt")]).as_deref(),
        Some("Second prompt")
    );
    assert_eq!(
        title_of(vec![first.clone(), ai.clone(), last.clone()]).as_deref(),
        Some("Generated title")
    );
    assert_eq!(
        title_of(vec![
            first.clone(),
            custom.clone(),
            ai.clone(),
            last.clone()
        ])
        .as_deref(),
        Some("Given title")
    );
    // The latest of each kind wins.
    assert_eq!(
        title_of(vec![
            custom.clone(),
            entry("custom-title", "customTitle", "Renamed"),
            first.clone(),
        ])
        .as_deref(),
        Some("Renamed")
    );
    // Tool results and text the CLI wrote are not prompts.
    let tool_result = json!({"type": "user", "uuid": "t", "message": {"role": "user",
        "content": [{"type": "tool_result", "tool_use_id": "x", "content": "ok"}]}})
    .to_string();
    let meta = json!({"type": "user", "uuid": "m", "isMeta": true,
        "message": {"role": "user", "content": "Caveat"}})
    .to_string();
    let command = user("<command-name>/rename</command-name>");
    let interrupted = user("[Request interrupted by user]");
    assert_eq!(
        title_of(vec![
            meta.clone(),
            first.clone(),
            tool_result.clone(),
            command.clone(),
            interrupted.clone()
        ])
        .as_deref(),
        Some("First prompt")
    );
    assert_eq!(
        title_of(vec![meta, tool_result, command, interrupted]),
        None
    );
}

#[test]
fn a_title_is_one_line_of_bounded_length() {
    assert_eq!(
        title_of(vec![user("Fix the\n\n  build   please")]).as_deref(),
        Some("Fix the build please")
    );
    let long = title_of(vec![user(&"word ".repeat(100))]).unwrap();
    assert_eq!(long.chars().count(), 200);
    assert!(long.ends_with('…'));
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R16
#[test]
fn listing_reads_only_the_head_and_the_tail_of_a_record() {
    // A record of several hundred KiB whose middle holds a custom title: the
    // listing never reads it, so the title comes from the ends.
    let mut lines = vec![user("First prompt")];
    lines.extend(filler(200));
    lines.push(entry("custom-title", "customTitle", "Lost in the middle"));
    lines.extend(filler(200));
    let home = home_with(&[(SESSION_A, lines.clone())]);
    assert_eq!(
        titles(home.path()),
        [(SESSION_A.to_string(), Some("First prompt".to_string()))]
    );

    // The same title near the end is read.
    lines.push(entry("ai-title", "aiTitle", "Near the end"));
    lines.extend(filler(10));
    let home = home_with(&[(SESSION_A, lines)]);
    assert_eq!(
        titles(home.path()),
        [(SESSION_A.to_string(), Some("Near the end".to_string()))]
    );
}

#[test]
fn a_line_cut_by_a_chunk_boundary_is_not_misread() {
    // A damaged line whose end is a whole title entry, placed so the tail
    // chunk begins exactly at that entry's `{`. Read from the boundary, the
    // fragment would parse as a title; the listing must drop the cut line.
    const CHUNK: usize = 64 * 1024;
    let fake = entry("custom-title", "customTitle", "Not a title");
    let last = user("Real last prompt");
    // What follows the fake entry fills the rest of the chunk exactly.
    let rest_len = CHUNK - fake.len();
    let padded_last = format!("{last}{}", " ".repeat(rest_len - last.len() - 1));
    let damaged = format!("{}{fake}", "y".repeat(100 * 1024));
    let lines = vec![user("First prompt"), damaged, padded_last];
    assert_eq!(title_of(lines).as_deref(), Some("Real last prompt"));

    // The head's cut line, likewise: a first prompt longer than a chunk is
    // not read from its start.
    let long_first = user(&"z".repeat(70 * 1024));
    assert_eq!(title_of(vec![long_first]), None);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R16
#[test]
fn the_recorded_session_lists_under_its_custom_title() {
    // The resume fixture's record, renamed with `/rename`, under its own id.
    let record = fixtures_root().join("2.1.316/record/01-session-resume.jsonl");
    let text = fs::read_to_string(record).unwrap();
    let id = text
        .lines()
        .find_map(|l| {
            serde_json::from_str::<Value>(l).ok()?["sessionId"]
                .as_str()
                .map(String::from)
        })
        .unwrap();
    let home = home_with(&[(id.as_str(), text.lines().map(String::from).collect())]);
    let listed = list_sessions(home.path(), CWD).unwrap().sessions;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].session_id, id);
    assert_eq!(listed[0].title.as_deref(), Some("Probe session"));

    // Without its title entry, the session lists under its last prompt.
    let untitled: Vec<String> = text
        .lines()
        .filter(|l| !l.contains("\"custom-title\""))
        .map(String::from)
        .collect();
    let home = home_with(&[(id.as_str(), untitled)]);
    assert_eq!(
        list_sessions(home.path(), CWD).unwrap().sessions[0]
            .title
            .as_deref(),
        Some("What word did you write to probe.txt? Reply with just that word.")
    );
}

/// The last activity a listing reports for a record of `lines`.
fn last_activity_of(lines: Vec<String>) -> Option<String> {
    let home = home_with(&[(SESSION_A, lines)]);
    list_sessions(home.path(), CWD).unwrap().sessions[0]
        .last_activity_at
        .clone()
}

/// `value` with a `timestamp` of `at` added.
fn at(value: Value, at: &str) -> String {
    let mut value = value;
    value["timestamp"] = json!(at);
    value.to_string()
}

/// A session's last activity is the `timestamp` of the latest `user` or
/// `assistant` entry in the tail, by time rather than by place in the file,
/// and never another kind of entry's, however late.
// verifies: PROTO-CLAUDE-CODE-STREAM-R42
#[test]
fn last_activity_is_the_latest_user_or_assistant_entry_in_the_tail() {
    let first = at(prompt("u1", None, "First"), "2026-11-01T10:00:00.000Z");
    let answer = at(
        reply("a1", "u1", "m1", "Answer"),
        "2026-11-01T10:00:05.500Z",
    );
    // Written later in the file, stamped earlier: not the latest.
    let early = at(prompt("u0", None, "Early"), "2026-11-01T09:00:00.000Z");
    // Later entries of other kinds are not conversation.
    let title = at(
        json!({"type": "custom-title", "customTitle": "T", "sessionId": SESSION_A}),
        "2026-11-02T00:00:00.000Z",
    );
    let last = at(
        json!({"type": "last-prompt", "lastPrompt": "First", "sessionId": SESSION_A}),
        "2026-11-02T00:00:01.000Z",
    );
    let system = at(
        json!({"type": "system", "subtype": "turn_duration", "uuid": "s1"}),
        "2026-11-02T00:00:02.000Z",
    );
    assert_eq!(
        last_activity_of(vec![
            first.clone(),
            answer.clone(),
            early,
            title,
            last,
            system
        ])
        .as_deref(),
        Some("2026-11-01T10:00:05.500Z")
    );
    // A tool result is a `user` entry too.
    let result = at(
        json!({"type": "user", "uuid": "t1", "message": {"role": "user",
            "content": [{"type": "tool_result", "tool_use_id": "x", "content": "ok"}]}}),
        "2026-11-01T10:00:09.000Z",
    );
    assert_eq!(
        last_activity_of(vec![first.clone(), answer.clone(), result]).as_deref(),
        Some("2026-11-01T10:00:09.000Z")
    );
    // A record with no conversation entry has none.
    assert_eq!(
        last_activity_of(vec![entry("custom-title", "customTitle", "Only a title")]),
        None
    );

    // Only the tail is read: a conversation entry only the head holds is
    // not the last activity, whatever its time.
    let mut lines = vec![at(
        prompt("u9", None, "Late, at the start"),
        "2026-12-01T00:00:00.000Z",
    )];
    lines.extend(filler(200));
    lines.push(answer);
    assert_eq!(
        last_activity_of(lines).as_deref(),
        Some("2026-11-01T10:00:05.500Z")
    );
}

/// The recorded session's last activity is its latest `user` or
/// `assistant` entry's time, though an entry of another kind follows them.
// verifies: PROTO-CLAUDE-CODE-STREAM-R42
#[test]
fn the_recorded_session_s_last_activity_is_its_latest_conversation_entry() {
    let record = fixtures_root().join("2.1.316/record/01-session-resume.jsonl");
    let text = fs::read_to_string(record).unwrap();
    let entries: Vec<Value> = text
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    let id = entries
        .iter()
        .find_map(|e| e["sessionId"].as_str().map(String::from))
        .unwrap();
    // The fixture's times are all in one zone and form, so as text they
    // sort as times.
    let conversation = entries
        .iter()
        .filter(|e| matches!(e["type"].as_str(), Some("user" | "assistant")))
        .filter_map(|e| e["timestamp"].as_str().map(String::from))
        .max()
        .expect("the fixture has turns");
    // A later entry of another kind, as the CLI appends after a turn.
    let mut lines: Vec<String> = text.lines().map(String::from).collect();
    lines.push(at(
        json!({"type": "custom-title", "customTitle": "Later", "sessionId": id}),
        "2099-01-01T00:00:00.000Z",
    ));
    let home = home_with(&[(id.as_str(), lines)]);
    let listed = list_sessions(home.path(), CWD).unwrap().sessions;
    assert_eq!(listed[0].last_activity_at, Some(conversation));
}

#[test]
fn listing_skips_what_is_not_a_record_and_orders_newest_first() {
    let home = home_with(&[
        (SESSION_A, vec![user("Older")]),
        (SESSION_B, vec![user("Newer")]),
    ]);
    let dir = home.path().join("projects").join(encoded_cwd(CWD));
    // Not records: another file, a folder named like one, a name that is no id.
    fs::write(dir.join(format!("{SESSION_A}.desktop-released.json")), "{}").unwrap();
    fs::create_dir(dir.join(SESSION_B)).unwrap();
    fs::create_dir(dir.join("2d6ce9f0-3b8a-4c5b-9f74-7b3e2e5c9d33.jsonl")).unwrap();
    fs::write(dir.join("--resume.jsonl"), user("Hostile")).unwrap();
    let older = fs::File::options()
        .write(true)
        .open(dir.join(format!("{SESSION_A}.jsonl")))
        .unwrap();
    older
        .set_modified(SystemTime::now() - Duration::from_secs(3600))
        .unwrap();

    let listed: SessionList = list_sessions(home.path(), CWD).unwrap();
    let ids: Vec<&str> = listed
        .sessions
        .iter()
        .map(|s| s.session_id.as_str())
        .collect();
    assert_eq!(ids, [SESSION_B, SESSION_A]);
    assert!(listed.unreadable.is_empty());

    // A directory with no records at all lists nothing.
    assert_eq!(
        list_sessions(home.path(), r"C:\elsewhere").unwrap(),
        SessionList::default()
    );
}

#[cfg(windows)]
#[test]
fn a_record_that_cannot_be_opened_is_reported_not_dropped() {
    use std::os::windows::fs::OpenOptionsExt;
    let home = home_with(&[
        (SESSION_A, vec![user("Readable")]),
        (SESSION_B, vec![user("Locked")]),
    ]);
    let locked = home
        .path()
        .join("projects")
        .join(encoded_cwd(CWD))
        .join(format!("{SESSION_B}.jsonl"));
    // Held open with no sharing, as another program might: opening it fails
    // with a sharing violation.
    let _held = fs::File::options()
        .read(true)
        .share_mode(0)
        .open(&locked)
        .unwrap();
    let listed = list_sessions(home.path(), CWD).unwrap();
    assert_eq!(listed.sessions.len(), 1);
    assert_eq!(listed.sessions[0].session_id, SESSION_A);
    assert_eq!(listed.unreadable, [locked]);
}

/// A scratch Claude home holding `record` as session `id`'s record, under
/// the directory the CLI would use for `cwd`.
fn record_home(cwd: &str, id: &str, record: &str) -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join("projects").join(encoded_cwd(cwd));
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join(format!("{id}.jsonl")), record).unwrap();
    home
}

const SESSION: &str = "d34f0c1b-64ee-437e-a4e3-3487df29a506";

// verifies: PROTO-AGENT-EVENTS-R11
#[test]
fn a_session_record_read_twice_yields_identical_events() {
    for fixture in record_fixtures() {
        let home = record_home("C:/work", SESSION, &fixture.text);
        let read = || read_record(home.path(), "C:/work", SESSION).unwrap();
        let first = read();
        assert!(!first.is_empty(), "{}", fixture.name);
        assert_eq!(first, read(), "{}", fixture.name);
        assert_eq!(first, project_record(&fixture.text), "{}", fixture.name);
    }
}

#[test]
fn a_record_is_found_by_its_session_id_whatever_the_cwd_is_spelled() {
    let text = record_fixtures().remove(0).text;
    // The CLI spelled the directory `C:\work`; Core asks with `c:/work/`.
    let home = record_home(r"C:\work", SESSION, &text);
    let found = find_record(home.path(), "c:/work/", SESSION).unwrap();
    assert_eq!(
        found,
        Some(
            home.path()
                .join("projects")
                .join(encoded_cwd(r"C:\work"))
                .join(format!("{SESSION}.jsonl"))
        )
    );
    assert_eq!(
        read_record(home.path(), "c:/work/", SESSION).unwrap(),
        project_record(&text)
    );
}

#[test]
fn a_session_with_no_record_has_no_history_and_a_bad_id_is_refused() {
    let empty = tempfile::tempdir().unwrap();
    // No `projects` directory at all: the CLI never ran here.
    assert_eq!(read_record(empty.path(), "C:/work", SESSION).unwrap(), []);
    let home = record_home("C:/work", SESSION, "");
    let other = "00000000-0000-4000-8000-000000000000";
    assert_eq!(read_record(home.path(), "C:/work", other).unwrap(), []);
    // An id that is not a session id never becomes a path.
    let refused = read_record(home.path(), "C:/work", "../../secrets").unwrap_err();
    assert_eq!(refused.kind(), std::io::ErrorKind::InvalidInput);
}

/// Whether a stream line is a subagent's own message. Its entries are a
/// sidechain, kept outside the conversation's record (PROTO-CLAUDE-CODE-STREAM-R97), so the record has
/// no match for it.
fn from_a_subagent(line: &Value) -> bool {
    line["parent_tool_use_id"].is_string()
}

/// The merge key against the real CLI: every message event the projector
/// tags on a recorded stream carries a `uuid` the session record of the same
/// run gives a message with the same events, so Core can match them
/// (PROTO-AGENT-EVENTS-R12). The record may hold more: a resumed session's
/// record keeps the earlier run's messages too.
// verifies: PROTO-AGENT-EVENTS-R12
#[test]
fn live_message_ids_are_the_record_uuids_of_the_same_messages() {
    let records = record_fixtures();
    let mut matched = 0;
    for stream in fixtures() {
        let Some(record) = records.iter().find(|r| r.name == stream.name) else {
            continue;
        };
        let mut projector = ClaudeProjector::new();
        let live: BTreeSet<String> = stream
            .raw_log()
            .iter()
            .flat_map(|line| {
                let projected = projector.project(line);
                let subagent = serde_json::from_str::<Value>(&line.line)
                    .is_ok_and(|value| from_a_subagent(&value));
                if subagent { Vec::new() } else { projected }
            })
            .filter(|p| {
                matches!(
                    p.event,
                    Event::AssistantText(AssistantText { is_final: true, .. })
                        | Event::ToolRequested(_)
                        | Event::ToolResult(_)
                        // A failure the CLI reports as a message, which a
                        // minimal-mode session has instead of a reply.
                        | Event::Error(_)
                )
            })
            .filter_map(|p| p.message_id)
            .collect();
        let recorded: BTreeSet<String> = project_record(&record.text)
            .into_iter()
            .filter(|e| {
                matches!(
                    e.event,
                    Event::AssistantText(_)
                        | Event::ToolRequested(_)
                        | Event::ToolResult(_)
                        | Event::Error(_)
                )
            })
            .filter_map(|e| e.message_id)
            .collect();
        // Entries the fixture trimmed (a local command's output) keep their
        // uuid but nothing to project.
        let elided: BTreeSet<String> = record
            .text
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|e| e["ersa_elided"] == true)
            .filter_map(|e| e["uuid"].as_str().map(String::from))
            .collect();
        assert!(
            !live.is_empty(),
            "{}: no message ids on the stream",
            stream.name
        );
        let unmatched: Vec<&String> = live
            .iter()
            .filter(|id| !recorded.contains(*id) && !elided.contains(*id))
            .collect();
        assert!(unmatched.is_empty(), "{}: {unmatched:?}", stream.name);
        matched += 1;
    }
    assert!(matched > 0, "no stream fixture has a record beside it");
}

#[test]
fn a_cached_record_is_reused_while_unchanged_and_read_again_once_it_grows() {
    let text = record_fixtures().remove(0).text;
    let home = record_home("C:/work", SESSION, &text);
    let cache = RecordCache::default();
    let first = cache.read(home.path(), "C:/work", SESSION).unwrap();
    assert_eq!(*first, project_record(&text));
    assert_eq!(cache.reads(), 1);
    // Unchanged: the same projection, shared, and the file not read again.
    let second = cache.read(home.path(), "C:/work", SESSION).unwrap();
    assert!(std::sync::Arc::ptr_eq(&first, &second));
    assert_eq!(cache.reads(), 1);

    // The CLI appends a turn taken elsewhere: the record is read again.
    let path = find_record(home.path(), "C:/work", SESSION)
        .unwrap()
        .unwrap();
    let grown = format!(
        "{text}{}
",
        json!({"type": "user", "uuid": "u-later", "parentUuid": null,
            "message": {"role": "user", "content": "later"}})
    );
    fs::write(&path, &grown).unwrap();
    let again = cache.read(home.path(), "C:/work", SESSION).unwrap();
    assert_eq!(*again, project_record(&grown));
    assert_eq!(cache.reads(), 2);

    // A session Ersa no longer shows is let go.
    cache.forget(SESSION);
    cache.read(home.path(), "C:/work", SESSION).unwrap();
    assert_eq!(cache.reads(), 3);
}

#[test]
fn an_entry_too_long_to_read_is_reported_unless_it_is_still_being_written() {
    let first = json!({"type": "user", "uuid": "u1", "parentUuid": null,
        "message": {"role": "user", "content": "Hello"}});
    let long = format!(
        "{{\"type\":\"user\",\"uuid\":\"u2\",\"message\":{{\"content\":\"{}\"}}}}",
        "x".repeat(64 * 1024 * 1024 + 10)
    );
    // Whole, with its line end: reported, and the pass carries on.
    let ended = format!("{first}\r\n{long}\r\n{first}\n");
    let events: Vec<Event> = project_record(&ended)
        .into_iter()
        .map(|e| e.event)
        .collect();
    assert!(
        events.iter().any(|e| matches!(e, Event::Error(_))),
        "{:?}",
        events.iter().map(|e| e.type_name()).collect::<Vec<_>>()
    );
    // The last line, still being written: left for the next read, quietly.
    let writing = format!("{first}\n{long}");
    let events: Vec<Event> = project_record(&writing)
        .into_iter()
        .map(|e| e.event)
        .collect();
    assert_eq!(
        events.len(),
        1,
        "{:?}",
        events.iter().map(|e| e.type_name()).collect::<Vec<_>>()
    );
    assert!(matches!(events[0], Event::UserMessage(_)));
}

/// A prompt as long as Core can send (10 MiB of images is about 13.3 MiB of
/// base64, plus its text) reopens from the record.
#[test]
fn a_prompt_as_long_as_core_sends_reopens() {
    let long = json!({"type": "user", "uuid": "u1", "parentUuid": null,
        "message": {"role": "user", "content": "x".repeat(30 * 1024 * 1024)}});
    let events = project_record(&format!("{long}\n"));
    assert_eq!(events.len(), 1);
    assert!(matches!(events[0].event, Event::UserMessage(_)));
}

#[test]
fn a_records_version_changes_when_it_grows() {
    let text = record_fixtures().remove(0).text;
    let home = record_home("C:/work", SESSION, &text);
    let before = record_version(home.path(), "C:/work", SESSION).unwrap();
    assert!(before.is_some());
    assert_eq!(
        record_version(home.path(), "C:/work", SESSION).unwrap(),
        before
    );
    let path = find_record(home.path(), "C:/work", SESSION)
        .unwrap()
        .unwrap();
    fs::write(&path, format!("{text}\n")).unwrap();
    assert_ne!(
        record_version(home.path(), "C:/work", SESSION).unwrap(),
        before
    );
    let other = "00000000-0000-4000-8000-000000000000";
    assert_eq!(record_version(home.path(), "C:/work", other).unwrap(), None);
}

fn local_command(uuid: &str, parent: Option<&str>, content: Value) -> Value {
    serde_json::json!({
        "type": "system", "subtype": "local_command", "uuid": uuid,
        "parentUuid": parent, "isSidechain": false, "content": content,
    })
}

fn blocks(events: &[Event]) -> Vec<(&str, &str)> {
    events
        .iter()
        .map(|e| match e {
            Event::AssistantText(t) => (t.block_id.as_str(), t.text.as_str()),
            other => panic!("unexpected {other:?}"),
        })
        .collect()
}

// The echo of the command (no output tag, as older versions wrote beside the
// output) yields nothing; each output tag yields its text, kept exactly,
// numbered under the entry's uuid.
// verifies: PROTO-CLAUDE-CODE-STREAM-R23
#[test]
fn only_a_local_commands_output_is_projected() {
    let events = events_of(&[
        local_command("a", None, "/allow".into()),
        local_command(
            "b",
            Some("a"),
            "<local-command-stdout>  name  size
  a.txt  3 </local-command-stdout>
             <local-command-stderr>Unknown command: /allow</local-command-stderr>
"
            .into(),
        ),
    ]);
    assert_eq!(
        blocks(&events),
        [
            (
                "b/0",
                "  name  size
  a.txt  3 "
            ),
            ("b/1", "Unknown command: /allow"),
        ]
    );
}

// A tag that is not closed, a changed wrapper, or content that is not a string
// is a drifted entry: an error and the entry kept as it came.
// verifies: PROTO-CLAUDE-CODE-STREAM-R23
#[test]
fn a_drifted_local_command_entry_is_reported_and_kept() {
    for content in [
        Value::from("<local-command-stdout>never closed"),
        Value::from("<local-command-output>x</local-command-output>"),
        serde_json::json!([{"type": "text", "text": "x"}]),
    ] {
        let events = events_of(&[local_command("a", None, content.clone())]);
        assert!(
            matches!(
                events.as_slice(),
                [Event::Error(_), Event::BackendPassthrough(p)] if p.payload["content"] == content
            ),
            "{content}: {events:?}"
        );
    }
}

/// A prompt as a message with attachments is kept: `blocks` after an optional text block.
fn prompt_with(text: Option<&str>, attachments: &[Value]) -> Value {
    let mut content: Vec<Value> = text
        .map(|t| json!({"type": "text", "text": t}))
        .into_iter()
        .collect();
    content.extend(attachments.iter().cloned());
    json!({"type": "user", "uuid": "u", "message": {"role": "user", "content": content}})
}

fn image() -> Value {
    json!({"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "AAAA"}})
}

fn listed(lines: &str) -> Value {
    json!({"type": "text", "text": format!("<ersa-attachments>\n{lines}\n</ersa-attachments>")})
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R26
#[test]
fn a_prompts_images_and_list_are_its_attachments_not_its_text() {
    // Recorded: a prompt with an image and a list, then one of a list alone (fixture 2.1.316/07).
    let fixture = record_fixtures()
        .into_iter()
        .find(|f| f.name.ends_with("07-attachments"))
        .expect("the attachments fixture");
    let prompts: Vec<UserMessage> = project_record(&fixture.text)
        .into_iter()
        .filter_map(|e| match e.event {
            Event::UserMessage(m) if m.origin == MessageOrigin::Human => Some(m),
            _ => None,
        })
        .collect();
    assert_eq!(prompts.len(), 2);
    assert!(
        prompts[0]
            .text
            .starts_with("What colour is the attached image?")
    );
    assert!(!prompts[0].text.contains("ersa-attachments"));
    assert!(
        matches!(&prompts[0].attachments[0], MessageAttachment::Image { media_type, .. } if media_type == "image/png")
    );
    assert_eq!(
        prompts[0].attachments[1..],
        [
            MessageAttachment::File {
                path: "notes/todo.md".into()
            },
            MessageAttachment::Folder { path: "src".into() },
        ]
    );
    assert_eq!(prompts[1].text, "");
    assert_eq!(
        prompts[1].attachments,
        [MessageAttachment::File {
            path: "README.md".into()
        }]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R26
#[test]
fn a_prompt_of_images_the_adapter_cannot_read_still_shows_as_a_turn() {
    // An image from somewhere other than base64, which has no data to show.
    let unreadable =
        json!({"type": "image", "source": {"type": "url", "url": "https://example.com/a.png"}});
    let events = events_of(&[prompt_with(None, &[unreadable])]);
    let prompts: Vec<&UserMessage> = events
        .iter()
        .filter_map(|e| match e {
            Event::UserMessage(m) => Some(m),
            _ => None,
        })
        .collect();
    assert_eq!(prompts.len(), 1);
    assert_eq!(prompts[0].text, "");
    assert!(prompts[0].attachments.is_empty());
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R27
#[test]
fn a_title_leaves_out_attachments_and_passes_over_a_prompt_of_attachments_alone() {
    let with_text = prompt_with(
        Some("Fix the build"),
        &[image(), listed("file: notes/todo.md")],
    )
    .to_string();
    let alone = prompt_with(None, &[image(), listed("folder: src")]).to_string();
    // The prompt's own words title it, without the list.
    assert_eq!(
        title_of(vec![with_text.clone()]).as_deref(),
        Some("Fix the build")
    );
    // A later prompt of attachments alone titles nothing: the rule moves on to the one before.
    assert_eq!(
        title_of(vec![with_text, alone.clone()]).as_deref(),
        Some("Fix the build")
    );
    assert_eq!(title_of(vec![alone]), None);
}

/// A user entry the CLI wrote itself, with `content` as given.
fn meta(content: Value) -> Value {
    json!({"type": "user", "uuid": "m", "isMeta": true, "message": {"role": "user", "content": content}})
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R34
#[test]
fn the_clis_note_of_a_cached_image_passes_through() {
    // Recorded beside the prompt with an image (fixture 2.1.316/07).
    let fixture = record_fixtures()
        .into_iter()
        .find(|f| f.name.ends_with("07-attachments"))
        .expect("the attachments fixture");
    let events: Vec<Event> = project_record(&fixture.text)
        .into_iter()
        .map(|e| e.event)
        .collect();
    assert!(
        !events
            .iter()
            .any(|e| matches!(e, Event::UserMessage(m) if m.text.starts_with("[Image: source: ")))
    );
    assert!(events.iter().any(|e| matches!(e, Event::BackendPassthrough(p) if p.payload.to_string().contains("[Image: source: "))));

    // Several images, one line each, still pass through.
    let two = meta(
        json!([{"type": "text", "text": "[Image: source: C:/a/1.png]\n[Image: source: C:/a/2.png]"}]),
    );
    assert!(
        !events_of(&[two])
            .iter()
            .any(|e| matches!(e, Event::UserMessage(_)))
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R34
#[test]
fn a_cli_note_with_anything_else_in_it_is_still_shown() {
    let mixed =
        meta(json!([{"type": "text", "text": "[Image: source: C:/a/1.png]\nAnd something else"}]));
    let events = events_of(&[mixed]);
    assert!(
        events
            .iter()
            .any(|e| matches!(e, Event::UserMessage(m) if m.origin == MessageOrigin::System))
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R34
#[test]
fn the_same_words_typed_by_the_user_are_their_message() {
    let typed = prompt_with(Some("[Image: source: x]"), &[]);
    let events = events_of(&[typed]);
    assert!(events.iter().any(|e| matches!(e, Event::UserMessage(m)
        if m.origin == MessageOrigin::Human && m.text == "[Image: source: x]")));
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R27
#[test]
fn a_recorded_prompt_of_a_file_list_alone_leaves_the_title_at_the_prompt_before() {
    // Fixture 2.1.316/07 without the CLI's own last-prompt entries, so the title
    // comes from the adapter reading the prompts: the second, a list alone,
    // titles nothing, and the first does.
    let fixture = record_fixtures()
        .into_iter()
        .find(|f| f.name.ends_with("07-attachments"))
        .expect("the attachments fixture");
    let lines: Vec<String> = fixture
        .text
        .lines()
        .filter(|line| !line.contains("\"type\":\"last-prompt\""))
        .map(String::from)
        .collect();
    assert!(
        lines.len() < fixture.text.lines().count(),
        "the fixture's last-prompt entries are gone"
    );
    assert_eq!(
        title_of(lines).as_deref(),
        Some(
            "What colour is the attached image? Then say which attachment paths you were given. Do not open or read them, and do not use any tools."
        )
    );
}

// A record has no `system/init`, so a session Claude Code started in its
// minimal mode reads back as signed out (PROTO-CLAUDE-CODE-STREAM, Bare mode).
// verifies: PROTO-AGENT-EVENTS-R22
#[test]
fn a_minimal_mode_failure_read_from_the_record_is_a_sign_in_failure() {
    let fixture = record_fixtures()
        .into_iter()
        .find(|f| f.name == "2.1.316/37-bare-mode")
        .expect("the bare-mode record fixture");
    let events: Vec<Event> = project_record(&fixture.text)
        .into_iter()
        .map(|e| e.event)
        .collect();
    assert!(!events.iter().any(|e| matches!(e, Event::AssistantText(_))));
    let errors: Vec<&ErrorEvent> = events
        .iter()
        .filter_map(|e| match e {
            Event::Error(e) => Some(e),
            _ => None,
        })
        .collect();
    let [error] = errors.as_slice() else {
        panic!("expected one error, got {errors:?}");
    };
    assert_eq!(error.code, ErrorCode::AuthenticationFailed);
    assert_eq!(error.action, Some(ErrorAction::LogIn));
}

/// The record of a recorded run, as `project_record` reads it.
fn recorded(name: &str) -> Vec<RecordEvent> {
    let path = fixtures_root().join(format!("2.1.316/record/{name}.jsonl"));
    project_record(&fs::read_to_string(path).unwrap().replace("\r\n", "\n"))
}

/// Where in `events` the message under `id` is, checking it is there once.
fn only_place_of(events: &[RecordEvent], id: &str) -> usize {
    let at: Vec<usize> = events
        .iter()
        .enumerate()
        .filter(|(_, e)| e.message_id.as_deref() == Some(id))
        .map(|(i, _)| i)
        .collect();
    assert_eq!(
        at.len(),
        1,
        "the message is read back exactly once: {events:?}"
    );
    at[0]
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R77
#[test]
fn a_message_taken_in_mid_turn_is_read_back_where_the_turn_took_it_in() {
    // Fixture 52: a message written while the first tool call ran. The record
    // has no prompt entry for it, only a `queue-operation` `remove` with
    // reason `absorbed_mid_turn`, between the first tool result and the reply
    // that answers it; its `commandUuid` is the id the live echo gave it.
    let events = recorded("52-replay-message-during-tool-turn");
    let echo_uuid = "0e92c368-3943-4a95-afb9-13c839dfe21b";
    let at = only_place_of(&events, echo_uuid);
    assert_eq!(
        events[at],
        RecordEvent {
            message_id: Some(echo_uuid.into()),
            ts: Some("2026-11-14T20:09:15.456Z".into()),
            backend_version: None,
            event: Event::UserMessage(UserMessage {
                text: "Now reply with the single word: second".into(),
                origin: MessageOrigin::Human,
                peer: None,
                attachments: Vec::new(),
            }),
        }
    );
    let first_result = events
        .iter()
        .position(|e| {
            matches!(&e.event, Event::ToolResult(r)
                if r.tool_use_id == "toolu_01CbmAbqcweia7etWwfxH9vX")
        })
        .expect("the first tool result");
    let reply = events
        .iter()
        .position(|e| matches!(&e.event, Event::AssistantText(t) if t.text == "second"))
        .expect("the reply to the message");
    assert!(
        first_result < at && at < reply,
        "the message sits between the first tool result ({first_result}) and its reply ({reply}), not at {at}"
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R77
#[test]
fn other_queue_operations_are_not_messages() {
    let queued = |operation: &str, reason: Option<&str>| {
        let mut entry = json!({"type": "queue-operation", "operation": operation,
            "timestamp": "2026-11-14T20:09:15.456Z", "sessionId": "s"});
        if let Some(reason) = reason {
            entry["reason"] = json!(reason);
            entry["content"] = json!("words");
            entry["commandUuid"] = json!("c1");
        }
        entry
    };
    let entries = [
        prompt("u1", None, "Hello"),
        queued("enqueue", None),
        queued("dequeue", None),
        queued("remove", Some("cancelled")),
        queued("remove", Some("absorbed_mid_turn")),
    ];
    assert_eq!(
        texts(&events_of(&entries)),
        ["user: Hello", "user: words"],
        "only the `remove` the turn absorbed is a message"
    );
    assert_eq!(texts(&events_of(&entries[..4])), ["user: Hello"]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R77
#[test]
fn a_message_taken_in_mid_turn_keeps_its_attachments_when_read_back() {
    // Fixture 54: the message has words, an image and a file. The `remove`
    // entry's `content` holds only the words and the file list as text; the
    // `queued_command` attachment before it holds the blocks as sent.
    let events = recorded("54-replay-attachments-during-tool-turn");
    let echo_uuid = "efb93296-1625-42a9-821c-48654f45e299";
    let at = only_place_of(&events, echo_uuid);
    let Event::UserMessage(message) = &events[at].event else {
        panic!("{:?}", events[at]);
    };
    assert_eq!(
        message.text,
        "Now reply with one word: the color of the attached image."
    );
    assert_eq!(message.origin, MessageOrigin::Human);
    assert!(
        matches!(message.attachments.as_slice(), [
            MessageAttachment::Image { media_type, .. },
            MessageAttachment::File { path },
        ] if media_type == "image/png" && path == "README.md"),
        "{:?}",
        message.attachments
    );
    assert_eq!(events[at].ts.as_deref(), Some("2026-11-15T22:01:40.121Z"));
}

#[test]
fn a_message_taken_in_mid_turn_on_an_abandoned_branch_is_not_read_back() {
    // A message taken in part way through the first reply's turn, then a
    // rewind in the terminal to the first prompt with a new second prompt.
    // The `remove` entry has no chain fields of its own; its attachment does,
    // and lies on the abandoned branch.
    let taken_in = |parent: &str| {
        json!({"type": "attachment", "uuid": "q1", "parentUuid": parent, "isSidechain": false,
            "attachment": {"type": "queued_command", "source_uuid": "c1",
                "prompt": [{"type": "text", "text": "Taken in"}]}})
    };
    let remove = json!({"type": "queue-operation", "operation": "remove",
        "reason": "absorbed_mid_turn", "content": "Taken in", "commandUuid": "c1"});
    let entries = [
        prompt("u1", None, "Hello"),
        reply("a1", "u1", "m1", "Working"),
        taken_in("a1"),
        remove.clone(),
        reply("a2", "q1", "m2", "Done"),
        prompt("u2", Some("u1"), "Edited"),
    ];
    assert_eq!(texts(&events_of(&entries)), ["user: Hello", "user: Edited"]);
    // Kept when its branch is the conversation.
    assert_eq!(
        texts(&events_of(&entries[..5])),
        [
            "user: Hello",
            "assistant: Working",
            "user: Taken in",
            "assistant: Done"
        ]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R77
#[test]
fn a_message_taken_in_just_before_the_record_ends_is_read_back() {
    // The CLI took a message in and stopped before the next reply: the
    // attachment ends the record, after the conversation's last message.
    let entries = [
        prompt("u1", None, "Hello"),
        reply("a1", "u1", "m1", "Working"),
        json!({"type": "attachment", "uuid": "q1", "parentUuid": "a1", "isSidechain": false,
            "attachment": {"type": "queued_command", "source_uuid": "c1",
                "prompt": [{"type": "text", "text": "Taken in"},
                    {"type": "text", "text": "<ersa-attachments>\nfile: a.txt\n</ersa-attachments>"}]}}),
        json!({"type": "queue-operation", "operation": "remove", "reason": "absorbed_mid_turn",
            "content": "Taken in\n<ersa-attachments>\nfile: a.txt\n</ersa-attachments>",
            "commandUuid": "c1"}),
    ];
    let events = events_of(&entries);
    assert_eq!(
        texts(&events),
        ["user: Hello", "assistant: Working", "user: Taken in"]
    );
    // Its blocks come from the attachment, so the file is an attachment.
    assert!(events.iter().any(|e| matches!(e, Event::UserMessage(m)
        if m.attachments == [MessageAttachment::File { path: "a.txt".into() }])));
}

/// A prompt as the CLI records it, with the working directory it ran in.
fn user_in(cwd: &str, text: &str) -> String {
    json!({"type": "user", "uuid": "u", "cwd": cwd, "message": {"role": "user", "content": text}})
        .to_string()
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R92
#[test]
fn listing_a_directory_names_each_records_own_working_directory() {
    // `C:\work-repo` encodes to the same directory as `C:\work\repo`: the
    // record's own `cwd` is what tells their sessions apart.
    let other = r"C:\work-repo";
    assert_eq!(encoded_cwd(other), encoded_cwd(CWD));
    let queued = json!({"type": "queue-operation", "operation": "enqueue"}).to_string();
    let home = home_with(&[
        (SESSION_A, vec![queued.clone(), user_in(CWD, "here")]),
        (SESSION_B, vec![user_in(other, "there")]),
    ]);
    let dir = home.path().join("projects").join(encoded_cwd(CWD));
    // Neither a file that is not a record nor a folder named like one is listed.
    fs::write(dir.join("notes.txt"), "x").unwrap();
    fs::create_dir(dir.join("2d6ce9f0-3b80-4c5b-9f74-7b3e2e5c9d33.jsonl")).unwrap();
    // A record that names no directory yet is left out.
    let empty = "3e7df0a1-4c91-4d6c-8a85-8c4f3f6dae44";
    fs::write(dir.join(format!("{empty}.jsonl")), queued + "\n").unwrap();

    let listed: Vec<(String, String)> = list_records(home.path(), CWD)
        .unwrap()
        .into_iter()
        .map(|record| (record.backend_session_id, record.cwd))
        .collect();
    assert_eq!(
        listed,
        vec![
            (SESSION_A.to_string(), CWD.to_string()),
            (SESSION_B.to_string(), other.to_string()),
        ]
    );
    // A directory the CLI never wrote lists nothing.
    assert!(
        list_records(home.path(), r"C:\elsewhere")
            .unwrap()
            .is_empty()
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R79
#[test]
fn listing_a_directory_leaves_out_the_runs_the_clis_own_list_hides() {
    let prompt = |entrypoint: &str| {
        json!({"type": "user", "uuid": "u", "cwd": CWD, "entrypoint": entrypoint,
               "message": {"role": "user", "content": "hello"}})
        .to_string()
    };
    let hidden = [
        "3e7df0a1-4c91-4d6c-8a85-8c4f3f6dae44",
        "4f8e01b2-5da2-4e7d-9b96-9d5f4f7ebf55",
        "5a9f12c3-6eb3-4f8e-8ca7-ae6a5a8fc066",
    ];
    let home = home_with(&[
        (SESSION_A, vec![prompt("cli")]),
        (SESSION_B, vec![prompt("ersa")]),
        (hidden[0], vec![prompt("sdk-cli")]),
        (hidden[1], vec![prompt("sdk-ts")]),
        (hidden[2], vec![prompt("sdk-py")]),
    ]);
    let listed: Vec<String> = list_records(home.path(), CWD)
        .unwrap()
        .into_iter()
        .map(|record| record.backend_session_id)
        .collect();
    assert_eq!(listed, [SESSION_A, SESSION_B]);
}

// verifies: FLOW-CO-WORK-R02
// verifies: PROTO-CLAUDE-CODE-STREAM-R100
#[test]
fn a_message_from_another_session_is_from_that_session_read_back() {
    // As a prompt entry, when it started a turn (06-b), and as the `queued_command` attachment read at its `remove`,
    // when a turn took it in after a tool (07-a): under the id the live stream gave it, so it shows once.
    let records = record_fixtures();
    for (name, uuid, sender, body) in [
        (
            "2.1.330/06-pair-messaging-b",
            "afafd251-60d9-459e-9436-bf813c58a482",
            "scratch-a-542672",
            "Hello from A",
        ),
        (
            "2.1.330/07-pair-message-mid-turn-a",
            "93742f3d-dcee-4dd5-b08f-c08ddb1c653a",
            "scratch-b-270e89",
            "Hello from B",
        ),
    ] {
        let record = records.iter().find(|r| r.name == name).unwrap();
        let read = project_record(&record.text);
        let messages: Vec<_> = read
            .iter()
            .filter_map(|e| match &e.event {
                Event::UserMessage(m)
                    if m.text.contains("Hello from") || m.text.contains("cross-session") =>
                {
                    Some((e.message_id.clone(), m.clone()))
                }
                _ => None,
            })
            .collect();
        assert_eq!(messages.len(), 1, "{name}: {messages:?}");
        let (id, message) = &messages[0];
        assert_eq!(id.as_deref(), Some(uuid), "{name}");
        assert_eq!(message.origin, MessageOrigin::PeerSession, "{name}");
        assert_eq!(message.text, body, "{name}");
        assert_eq!(
            message.peer.as_ref().map(|p| p.name.as_str()),
            Some(sender),
            "{name}"
        );
        assert!(
            message
                .peer
                .as_ref()
                .is_some_and(|p| p.session_id.starts_with(r"uds:\\.\pipe\LOCAL\cc-msg-")),
            "{name}"
        );
    }
}

/// The `origin` of a subagent's hand-back, as a record holds it (fixture note
/// `2.1.330/handback-notes-2026-12-15.txt`), or the same without its mark.
fn hand_back_origin(marked: bool) -> Value {
    let mut origin = json!({"kind": "peer", "from": "a1b2c3", "senderTaskId": "a1b2c3",
        "name": "web-fetch", "body": "[Subagent hand-back] The report follows:\n  31 files",
        "handbackReportText": "31 files", "handbackToolUseId": "toolu_1"});
    if marked {
        origin["handback"] = json!(true);
    }
    origin
}

/// A passthrough of `entry` under `id`, as the record's projection gives it.
fn passed_through(id: &str, kind: &str, entry: &Value) -> RecordEvent {
    RecordEvent {
        message_id: Some(id.into()),
        ts: Some("2026-12-15T10:00:00.000Z".into()),
        backend_version: None,
        event: Event::BackendPassthrough(BackendPassthrough {
            backend: "claude-code".into(),
            kind: kind.into(),
            payload: entry.clone(),
        }),
    }
}

/// The origins of the messages a read gives, and the ids they are under.
fn message_origins(read: &[RecordEvent]) -> Vec<(Option<&str>, MessageOrigin)> {
    read.iter()
        .filter_map(|e| match &e.event {
            Event::UserMessage(m) => Some((e.message_id.as_deref(), m.origin)),
            _ => None,
        })
        .collect()
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R102
#[test]
fn a_subagents_hand_back_that_started_a_turn_is_no_message_read_back() {
    let entries = |marked| {
        let mut entry = prompt("u2", Some("a1"), "<agent-message>31 files</agent-message>");
        entry["timestamp"] = json!("2026-12-15T10:00:00.000Z");
        entry["origin"] = hand_back_origin(marked);
        [
            prompt("u1", None, "Hello"),
            reply("a1", "u1", "m1", "Started it"),
            entry,
            reply("a2", "u2", "m2", "31 files"),
        ]
    };
    let hand_back = entries(true);
    let read = project_record(&record(&hand_back));
    assert_eq!(read.len(), 4, "{read:?}");
    assert_eq!(read[2], passed_through("u2", "user", &hand_back[2]));
    assert_eq!(
        message_origins(&read),
        [(Some("u1"), MessageOrigin::Human)],
        "only the person's prompt is a message"
    );
    // The same entry without the mark is another session's message (R100).
    assert_eq!(
        message_origins(&project_record(&record(&entries(false)))),
        [
            (Some("u1"), MessageOrigin::Human),
            (Some("u2"), MessageOrigin::PeerSession)
        ]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R102
#[test]
fn a_subagents_hand_back_taken_in_mid_turn_is_no_message_read_back() {
    let entries = |marked| {
        let report = "<agent-message from=\"a1b2c3\">31 files</agent-message>";
        [
            prompt("u1", None, "Hello"),
            reply("a1", "u1", "m1", "Working"),
            json!({"type": "attachment", "uuid": "q1", "parentUuid": "a1", "isSidechain": false,
                "timestamp": "2026-12-15T10:00:00.000Z",
                "attachment": {"type": "queued_command", "source_uuid": "c1", "isMeta": true,
                    "prompt": report, "origin": hand_back_origin(marked)}}),
            json!({"type": "queue-operation", "operation": "remove",
                "timestamp": "2026-12-15T10:00:00.000Z",
                "reason": "absorbed_mid_turn", "content": report, "commandUuid": "c1"}),
            reply("a2", "q1", "m2", "31 files"),
        ]
    };
    let hand_back = entries(true);
    let read = project_record(&record(&hand_back));
    assert_eq!(read.len(), 5, "{read:?}");
    assert_eq!(read[2], passed_through("q1", "attachment", &hand_back[2]));
    assert_eq!(
        read[3],
        passed_through("c1", "queue-operation", &hand_back[3])
    );
    assert_eq!(
        message_origins(&read),
        [(Some("u1"), MessageOrigin::Human)],
        "only the person's prompt is a message"
    );
    // The same pair without the mark is one message from another session
    // (R100), and the attachment nothing of its own.
    let unmarked = project_record(&record(&entries(false)));
    assert_eq!(unmarked.len(), 4, "{unmarked:?}");
    assert_eq!(
        message_origins(&unmarked),
        [
            (Some("u1"), MessageOrigin::Human),
            (Some("c1"), MessageOrigin::PeerSession)
        ]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R101
// verifies: PROTO-AGENT-EVENTS-R28
#[test]
fn an_image_a_tool_returned_is_read_back_from_the_record_in_images() {
    let records = record_fixtures();
    let results = |name: &str| -> Vec<ToolResult> {
        let record = records
            .iter()
            .find(|r| r.name == name)
            .unwrap_or_else(|| panic!("no record {name}"));
        project_record(&record.text)
            .into_iter()
            .filter_map(|e| match e.event {
                Event::ToolResult(r) if !r.images.is_empty() => Some(r),
                _ => None,
            })
            .collect()
    };
    let picture = ToolImage {
        media_type: "image/png".into(),
        data: "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGPQqnqEFTEMLQkA6vNhgffDdFYAAAAASUVORK5CYII=".into(),
    };

    let read = results("2.1.330/05-read-image");
    assert_eq!(read.len(), 1);
    assert_eq!(read[0].tool_use_id, "toolu_013goakHe3mHxzMtoUmNu8yU");
    assert_eq!(read[0].images, vec![picture.clone()]);
    assert_eq!(read[0].content, ToolResultContent::Text(String::new()));

    let mcp = results("2.1.330/10-mcp-tool-calls");
    assert_eq!(mcp.len(), 1);
    assert_eq!(mcp[0].tool_use_id, "toolu_013FkCpMZWvNz37bfZFzqduz");
    assert_eq!(mcp[0].images, vec![picture]);
    assert_eq!(mcp[0].content, ToolResultContent::Text(String::new()));
}

/// The one event of a `user` entry of these words, with these fields beside
/// its message.
fn entry_event(content: Value, more: Value) -> Event {
    let mut entry = json!({"type": "user", "uuid": "u1", "parentUuid": null, "isSidechain": false,
        "message": {"role": "user", "content": content}});
    entry
        .as_object_mut()
        .unwrap()
        .extend(more.as_object().unwrap().clone());
    let mut events = events_of(&[entry]);
    assert_eq!(events.len(), 1, "{content}: {events:?}");
    events.remove(0)
}

fn human(text: &str) -> Event {
    message_from(MessageOrigin::Human, text)
}

fn message_from(origin: MessageOrigin, text: &str) -> Event {
    Event::UserMessage(UserMessage {
        text: text.into(),
        origin,
        peer: None,
        attachments: Vec::new(),
    })
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R103
#[test]
fn a_slash_command_is_the_persons_message_as_they_typed_it() {
    for (written, typed) in [
        // As 2.1.330/17-local-command writes it.
        (
            "<command-name>/rename</command-name>\n            <command-message>rename</command-message>\n            <command-args>Probe session</command-args>",
            "/rename Probe session",
        ),
        (
            "<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>",
            "/compact",
        ),
        ("<command-name>/cost</command-name>", "/cost"),
        (
            "<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>  a <b> c\n</command-args>\n",
            "/review a <b> c",
        ),
    ] {
        assert_eq!(entry_event(written.into(), json!({})), human(typed));
        let block = json!([{"type": "text", "text": written}]);
        assert_eq!(entry_event(block, json!({})), human(typed));
    }
    // Anything else beside the elements, or no name, is no command.
    for written in [
        "<command-name>/rename</command-name> and more",
        "<command-name>/rename</command-name><other>x</other>",
        "<command-message>rename</command-message>",
        "<command-name>/rename",
    ] {
        assert_eq!(
            entry_event(written.into(), json!({})),
            message_from(MessageOrigin::System, written)
        );
    }
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R104
#[test]
fn a_local_commands_output_in_a_user_entry_reads_as_its_system_entry_does() {
    let (out, err) = (
        "<local-command-stdout>  Compacted </local-command-stdout>",
        "<local-command-stderr>No such model</local-command-stderr>",
    );
    for content in [
        out.to_string(),
        err.to_string(),
        format!("{out}\n  {err}\n"),
        format!("{err}{out}"),
    ] {
        let as_user = project_record(&record(&[prompt("u1", None, &content)]));
        let as_system = project_record(&record(&[local_command("u1", None, content.into())]));
        assert_eq!(as_user, as_system);
        assert!(!as_user.is_empty());
        for (index, event) in as_user.iter().enumerate() {
            assert!(
                matches!(&event.event, Event::AssistantText(t) if t.is_final && t.block_id == format!("u1/{index}")),
                "{event:?}"
            );
        }
    }
    assert_eq!(
        blocks(&events_of(&[prompt("u1", None, &format!("{err}{out}"))])),
        [("u1/0", "No such model"), ("u1/1", "  Compacted ")]
    );
    // With anything beside it, it is still the CLI's, and shows nothing.
    let more = format!("{out} and more");
    assert_eq!(
        entry_event(more.as_str().into(), json!({})),
        message_from(MessageOrigin::System, &more)
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R105
#[test]
fn an_interrupt_marker_is_the_end_of_an_interrupted_turn() {
    let ended = Event::TurnCompleted(TurnCompleted {
        turn: None,
        outcome: TurnOutcome::Interrupted,
        duration_ms: None,
        is_error: true,
        final_text: None,
    });
    for marker in [
        "[Request interrupted by user]",
        "[Request interrupted by user for tool use]",
    ] {
        assert_eq!(entry_event(marker.into(), json!({})), ended);
        let block = json!([{"type": "text", "text": marker}]);
        assert_eq!(entry_event(block, json!({})), ended);
    }
    // Neither field is written at all, as a record keeps neither.
    assert_eq!(
        serde_json::to_value(&ended).unwrap(),
        json!({"type": "turn.completed", "outcome": "interrupted", "is_error": true})
    );
    let quoted = "[Request interrupted by user] is what it said";
    assert_eq!(
        entry_event(quoted.into(), json!({})),
        message_from(MessageOrigin::System, quoted)
    );
}

/// A background task's report as the CLI writes it into a record
/// (2.1.330/60-tool-agent-background), its words naming tags of their own.
fn task_report(call: Option<&str>, status: &str) -> String {
    let call = call.map_or(String::new(), |id| {
        format!("<tool-use-id>{id}</tool-use-id>\n")
    });
    format!(
        "<task-notification>\n<task-id>t1</task-id>\n{call}<output-file>C:/t1.output</output-file>\n\
         <status>{status}</status>\n<summary>Agent \"Count files\" finished</summary>\n\
         <result>It says <status>failed</status> and <tool-use-id>other</tool-use-id>.</result>\n\
         </task-notification>"
    )
}

fn task_ended(call: Option<&str>, status: TaskStatus) -> Event {
    Event::TaskEnded(TaskEnded {
        tool_use_id: call.map(String::from),
        status,
    })
}

fn from_origin(kind: &str) -> Value {
    json!({"origin": {"kind": kind, "producer": "session-task"}})
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R106
#[test]
fn a_background_tasks_report_is_its_end_and_no_message() {
    for (call, word, status) in [
        (Some("toolu_1"), "completed", TaskStatus::Completed),
        (Some("toolu_1"), "failed", TaskStatus::Failed),
        (Some("toolu_1"), "killed", TaskStatus::Stopped),
        (None, "completed", TaskStatus::Completed),
    ] {
        assert_eq!(
            entry_event(
                task_report(call, word).into(),
                from_origin("task-notification")
            ),
            task_ended(call, status)
        );
    }
    // The element without the origin, and the origin without the element.
    let report = task_report(Some("toolu_1"), "completed");
    assert_eq!(
        entry_event(report.as_str().into(), json!({})),
        message_from(MessageOrigin::System, &report)
    );
    assert_eq!(
        entry_event("A task finished".into(), from_origin("task-notification")),
        message_from(MessageOrigin::System, "A task finished")
    );
}

// The shape a real record of CLI 2.1.358 has when a task ends while a turn
// runs (fixture note task-notice-mid-turn-2026-12-30.txt).
// verifies: PROTO-CLAUDE-CODE-STREAM-R107
#[test]
fn what_the_cli_hands_a_running_turn_is_no_message_of_the_persons() {
    let taken_in = |origin: Option<&str>, words: &str| {
        let mut attachment =
            json!({"type": "queued_command", "source_uuid": "c1", "prompt": words});
        if let Some(kind) = origin {
            attachment["origin"] = json!({"kind": kind});
        }
        let read = project_record(&record(&[
            prompt("u1", None, "Hello"),
            reply("a1", "u1", "m1", "Working"),
            json!({"type": "attachment", "uuid": "q1", "parentUuid": "a1", "isSidechain": false,
                "attachment": attachment}),
            json!({"type": "queue-operation", "operation": "remove", "reason": "absorbed_mid_turn",
                "content": words, "commandUuid": "c1"}),
            reply("a2", "q1", "m2", "Done"),
        ]));
        assert_eq!(read.len(), 4, "{read:?}");
        assert_eq!(read[2].message_id.as_deref(), Some("c1"));
        read[2].event.clone()
    };
    let report = task_report(Some("toolu_1"), "completed");
    assert_eq!(
        taken_in(Some("task-notification"), &report),
        task_ended(Some("toolu_1"), TaskStatus::Completed)
    );
    for (origin, words) in [
        ("task-notification", "A task finished"),
        ("hook", "Checked"),
    ] {
        assert_eq!(
            taken_in(Some(origin), words),
            message_from(MessageOrigin::System, words)
        );
    }
    // The person's own stays theirs, with or without its origin named.
    for origin in [None, Some("human")] {
        assert_eq!(taken_in(origin, "And the docs"), human("And the docs"));
    }
}
