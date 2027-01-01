//! The projection of a session's raw lines (PROTO-ANTIGRAVITY-ACP, A turn):
//! recordings against golden files, and hand-written logs for what no
//! recording shows.
//!
//! When a change to the projection is intended, rewrite the golden files with
//! `ERSA_BLESS=1 cargo test -p ersa-adapter-antigravity --test projection` and
//! review the diff like code (PROTO-AGENT-EVENTS, Conformance).

mod common;

use std::path::{Path, PathBuf};

use common::{Recorded, fixture, fixture_of};
use ersa_adapter::Direction::{Backend, Host};
use ersa_adapter::{Adapter, Direction, Projected, Projector, RawLine};
use ersa_adapter_antigravity::AntigravityAdapter;
use ersa_protocol::schema::validate_event;
use serde_json::{Value, json};
use time::format_description::well_known::Rfc3339;
use time::{Duration, OffsetDateTime};

/// A log of one session: each line's direction, its time in milliseconds,
/// and its message.
type Log = Vec<(Direction, u64, Value)>;

/// Projects `log` as Core does, and checks every event against the schema.
/// Each event comes with the index of the line it came from.
fn project_with(projector: &mut dyn Projector, log: &Log) -> Vec<(usize, Projected)> {
    let mut out = Vec::new();
    for (index, (dir, t, message)) in log.iter().enumerate() {
        let ts = OffsetDateTime::UNIX_EPOCH + Duration::milliseconds(*t as i64);
        let line = RawLine {
            index: index as u64,
            ts: ts.format(&Rfc3339).unwrap(),
            dir: *dir,
            line: message.to_string(),
        };
        let projected = projector.project(&line);
        assert!(!projected.is_empty(), "line {index} projects to nothing");
        for one in projected {
            let event = serde_json::to_value(&one.event).unwrap();
            validate_event(&event).unwrap_or_else(|e| panic!("line {index}: {e:?}\n{event}"));
            if event["type"] == "backend.passthrough" {
                assert_eq!(event["payload"], *message, "the whole line is carried");
            }
            out.push((index, one));
        }
    }
    out
}

fn projector() -> Box<dyn Projector> {
    AntigravityAdapter::with_program("never-run").projector()
}

/// The events of `log`, as JSON, without the lines that only pass through.
fn events(log: &Log) -> Vec<Value> {
    let projected = project_with(projector().as_mut(), log);
    let events = projected.iter().map(|(_, one)| json!(one.event));
    events
        .filter(|event| event["type"] != "backend.passthrough")
        .collect()
}

/// The events' types, with a state's or an outcome's value.
fn types(events: &[Value]) -> Vec<String> {
    let name = |event: &Value| {
        let detail = event.get("state").or(event.get("outcome"));
        let kind = event["type"].as_str().unwrap();
        detail.map_or(kind.to_string(), |d| {
            format!("{kind} {}", d.as_str().unwrap())
        })
    };
    events.iter().map(name).collect()
}

// ---------------------------------------------------------------------------
// Recordings

/// The recording's sessions as Ersa would have run them, one log for each
/// session of each process. A process that held two, which Ersa's never do
/// (fixture 05), gives each session the lines that name it, the answers to
/// them, and the handshake.
fn sessions(recording: &[Recorded]) -> Vec<Log> {
    let mut logs = Vec::new();
    let processes = recording.iter().map(|m| m.process).max().unwrap();
    for process in 1..=processes {
        let lines: Vec<&Recorded> = recording.iter().filter(|m| m.process == process).collect();
        let answer_to = |id: &Value| {
            let mut answers = lines.iter().filter(|m| m.message.get("method").is_none());
            answers.find(|m| m.from_server && m.message["id"] == *id)
        };
        // The session a line of the client's or the server's belongs to;
        // none for the handshake. A fork names the original, and belongs to
        // the session it opens.
        let session_of = |m: &Recorded| -> Option<String> {
            let request = match m.message.get("method") {
                Some(_) => m,
                None => lines.iter().find(|r| {
                    r.from_server != m.from_server
                        && r.message.get("method").is_some()
                        && r.message["id"] == m.message["id"]
                })?,
            };
            let named = request.message["params"]["sessionId"].as_str();
            let opened =
                || answer_to(&request.message["id"])?.message["result"]["sessionId"].as_str();
            opened().or(named).map(String::from)
        };
        let mut ids: Vec<String> = lines.iter().filter_map(|m| session_of(m)).collect();
        let mut seen = std::collections::HashSet::new();
        ids.retain(|id| seen.insert(id.clone()));
        for id in ids {
            let own = lines
                .iter()
                .filter(|m| session_of(m).is_none_or(|session| session == id));
            logs.push(
                own.map(|m| {
                    let dir = if m.from_server { Backend } else { Host };
                    (dir, m.at, m.message.clone())
                })
                .collect(),
            );
        }
    }
    logs
}

/// One JSON object per event, led by the index of its raw line. A line that
/// passes through is given by its kind alone: `project_with` has checked
/// that it is carried whole.
fn render(projected: &[(usize, Projected)]) -> String {
    let mut text = String::new();
    for (raw, one) in projected {
        let mut event = json!(one.event);
        if event["type"] == "backend.passthrough" {
            event.as_object_mut().unwrap().remove("payload");
        }
        let message_id = one.message_id.as_ref();
        let message_id = message_id.map_or(String::new(), |id| {
            format!(r#""message_id":{},"#, json!(id))
        });
        text.push_str(&format!(r#"{{"raw":{raw},{message_id}"event":{event}}}"#));
        text.push('\n');
    }
    text
}

fn golden(version: &str, name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(format!("tests/golden/{version}/{name}.events.jsonl"))
}

/// Projects each recording of CLI `version`, a log for each of the `count`
/// sessions it ran, and compares it with its golden files.
fn check_goldens(version: &str, recordings: &[(&str, usize)]) {
    let bless = std::env::var("ERSA_BLESS").is_ok_and(|v| v == "1");
    let mut differing = Vec::new();
    for &(name, count) in recordings {
        let logs = sessions(&fixture_of(version, name));
        assert_eq!(logs.len(), count, "{name}: a log for each session it ran");
        for (n, log) in logs.iter().enumerate() {
            let rendered = render(&project_with(projector().as_mut(), log));
            let again = render(&project_with(projector().as_mut(), log));
            assert_eq!(rendered, again, "the same log gives the same events");
            let file = golden(version, &format!("{name}.{}", n + 1));
            if bless {
                std::fs::create_dir_all(file.parent().unwrap()).unwrap();
                std::fs::write(&file, &rendered).unwrap();
            }
            let expected = std::fs::read_to_string(&file).unwrap_or_default();
            if expected.replace("\r\n", "\n") != rendered {
                differing.push(file);
            }
        }
    }
    assert!(
        differing.is_empty(),
        "the projection differs from {differing:?}; if intended, rerun with ERSA_BLESS=1 and review the diff"
    );
}

// verifies: PROTO-ANTIGRAVITY-ACP-R09
// verifies: PROTO-ANTIGRAVITY-ACP-R10
// verifies: PROTO-ANTIGRAVITY-ACP-R12
// verifies: PROTO-ANTIGRAVITY-ACP-R17
// verifies: PROTO-ANTIGRAVITY-ACP-R19
// verifies: PROTO-ANTIGRAVITY-ACP-R39
#[test]
fn each_recording_projects_to_its_golden_files() {
    check_goldens(
        "1.5.31",
        &[
            ("02-open-elsewhere", 2),
            ("04-two-processes", 2),
            ("05-process-per-session", 2),
            ("06-steer-and-cancel", 1),
            ("07-models", 1),
            ("09-question-and-attachments", 1),
            ("10-tool-servers", 1),
            ("13-resume-and-fork", 3),
            ("16-question-shapes", 1),
            ("17-images", 1),
            ("22-delete-command", 1),
            ("23-mode-mid-turn", 2),
        ],
    );
    check_goldens(
        "1.6.7",
        &[("00-tool-servers-again", 3), ("01-rename-ways", 5)],
    );
}

/// The recordings whose calls name files. They were made on Windows, and a
/// path is given in the host's own form, so only Windows gives these events.
// verifies: PROTO-ANTIGRAVITY-ACP-R12
// verifies: PROTO-ANTIGRAVITY-ACP-R13
// verifies: PROTO-ANTIGRAVITY-ACP-R17
#[cfg(windows)]
#[test]
fn each_recording_with_paths_projects_to_its_golden_files() {
    check_goldens(
        "1.5.31",
        &[
            ("01-turn-and-controls", 1),
            ("08-permissions-and-modes", 1),
            ("11-plan-mode", 1),
            ("14-edit-and-long-command", 1),
            ("18-plan-approved", 1),
            ("19-attachment-shapes", 1),
            ("21-resume-shapes", 3),
        ],
    );
}

/// Fixture 14's first prompt has one word of a file changed.
// verifies: PROTO-ANTIGRAVITY-ACP-R12
#[test]
fn a_recorded_edit_carries_the_text_it_replaces_and_the_new_text() {
    let events = events(&sessions(&fixture("14-edit-and-long-command"))[0]);
    let call = events.iter().find(|e| e["name"] == "edit_file").unwrap();
    assert_eq!(
        call["edits"],
        json!([{ "path": call["target"], "old_text": "red", "new_text": "blue" }])
    );
    assert!(call["target"].as_str().unwrap().ends_with("note.txt"));
}

/// Fixture 06's first turn: a message during it, and the answer to the first
/// prompt, end nothing.
// verifies: PROTO-ANTIGRAVITY-ACP-R09
// verifies: PROTO-ANTIGRAVITY-ACP-R11
#[test]
fn a_recorded_steered_turn_is_one_turn_and_its_text_goes_on_in_one_block() {
    let events = events(&sessions(&fixture("06-steer-and-cancel"))[0]);
    let end = events.iter().position(|e| e["type"] == "turn.completed");
    let turn = &events[..=end.unwrap()];

    let count = |kind: &str| turn.iter().filter(|e| e["type"] == kind).count();
    assert_eq!(count("turn.started"), 1);
    assert_eq!(count("user.message"), 2);
    let text: Vec<&Value> = turn
        .iter()
        .filter(|e| e["type"] == "assistant.text")
        .collect();
    let finals: Vec<&&Value> = text.iter().filter(|e| e["final"] == true).collect();
    assert_eq!(finals.len(), 2, "the counting, then `done`");
    let counted = finals[0]["text"].as_str().unwrap();
    assert!(counted.starts_with("1 apple\n2 ball\n3 cat"), "{counted}");
    assert!(counted.ends_with("40 nut"), "{counted}");
    assert_eq!(finals[1]["text"], "\n\ndone");
    let of_first = text
        .iter()
        .filter(|e| e["block_id"] == finals[0]["block_id"]);
    assert_eq!(of_first.count(), 8, "seven chunks and the end");
}

/// Fixture 09's second prompt: a thought and the text after it are both
/// `step-5`.
// verifies: PROTO-ANTIGRAVITY-ACP-R11
#[test]
fn a_thought_and_the_text_that_shares_its_message_id_are_two_blocks() {
    let log = &sessions(&fixture("09-question-and-attachments"))[0];
    let events = events(log);
    let thinking: Vec<&Value> = events
        .iter()
        .filter(|e| e["type"] == "assistant.thinking")
        .collect();
    let [thought, ended] = thinking[..] else {
        panic!("{thinking:?}");
    };
    assert_eq!(thought["final"], false);
    let summary = thought["summary"].as_str().unwrap();
    assert!(summary.starts_with("Reviewing the attached items"));
    assert_eq!(ended["final"], true);
    assert_eq!(ended["summary"], thought["summary"]);
    assert_eq!(ended["block_id"], thought["block_id"]);

    let text = events.iter().find(|e| {
        e["type"] == "assistant.text" && e["text"].as_str().unwrap().starts_with("- [note.txt]")
    });
    assert_ne!(text.unwrap()["block_id"], thought["block_id"]);
}

/// The model and mode the projector reports over `log`, one entry for each
/// change.
fn reports(log: &Log) -> Vec<(String, String)> {
    let mut projector = projector();
    let mut seen: Vec<(String, String)> = Vec::new();
    for line in log {
        project_with(projector.as_mut(), &vec![line.clone()]);
        let model = projector.reported_model().unwrap_or("-");
        let mode = projector.reported_permission_mode().unwrap_or("-");
        let now = (model.to_string(), mode.to_string());
        if seen.last() != Some(&now) && now.0 != "-" {
            seen.push(now);
        }
    }
    seen
}

fn pairs(expected: &[(&str, &str)]) -> Vec<(String, String)> {
    let owned = |(model, mode): &(&str, &str)| (model.to_string(), mode.to_string());
    expected.iter().map(owned).collect()
}

// verifies: PROTO-ANTIGRAVITY-ACP-R40
#[test]
fn the_model_and_mode_reported_are_the_ones_the_recorded_server_gave() {
    let of = |name: &str| reports(&sessions(&fixture(name))[0]);
    assert_eq!(
        of("01-turn-and-controls"),
        pairs(&[
            ("gemini-4-neon", "default"),
            ("gemini-4-hydrogen", "default"),
            ("gemini-4-hydrogen", "accept-edits"),
        ])
    );
    assert_eq!(
        of("08-permissions-and-modes"),
        pairs(&[
            ("gemini-4-neon", "default"),
            ("gemini-4-hydrogen", "default"),
            ("gemini-4-hydrogen", "accept-edits"),
            ("gemini-4-hydrogen", "auto"),
        ])
    );
    let models: Vec<String> = of("07-models").into_iter().map(|seen| seen.0).collect();
    assert_eq!(
        models,
        [
            "gemini-4-neon",
            "gemini-4-hydrogen",
            "gemini-4-neon",
            "gemini-4-carbon",
            "gemini-helium",
            "gemini-4-hydrogen",
            "gemini-pro-orchestrator-neon",
            "gemini-pro-orchestrator",
            "claude-opus-5-5",
            "claude-sonnet-5-5",
            "gemini-4-hydrogen",
        ]
    );
}

/// An accepted `session/set_mode` answers `{}` and a refused one with an
/// error; each update says what changed without an answer.
// verifies: PROTO-ANTIGRAVITY-ACP-R40
#[test]
fn a_mode_and_a_model_are_reported_from_each_line_that_gives_one() {
    let model = |value: &str| json!({ "id": "m", "category": "model", "currentValue": value, "options": [] });
    let mode = |value: &str| json!({ "id": "o", "category": "mode", "currentValue": value, "options": [] });
    let set_mode = |id: u64, mode: &str| {
        sent(
            id,
            "session/set_mode",
            json!({ "sessionId": "s", "modeId": mode }),
        )
    };
    let log = vec![
        sent(1, "session/new", json!({ "cwd": "w" })),
        answer(
            1,
            json!({ "sessionId": "s", "configOptions": [model("a"), mode("default")] }),
        ),
        set_mode(2, "plan"),
        answer(2, json!({})),
        set_mode(3, "auto"),
        refused(3, -32602, "no"),
        update(json!({ "sessionUpdate": "current_mode_update", "currentModeId": "accept-edits" })),
        update(json!({ "sessionUpdate": "config_option_update", "configOptions": [model("b")] })),
        sent(4, "session/set_config_option", json!({})),
        answer(4, json!({ "configOptions": [model("c"), mode("auto")] })),
    ];

    assert_eq!(
        reports(&log),
        pairs(&[
            ("a", "default"),
            ("a", "plan"),
            ("a", "accept-edits"),
            ("b", "accept-edits"),
            ("c", "auto"),
        ])
    );
}

/// The mode the running turn is said to follow while a change waits, after
/// each line of `log`: one entry for each change of it, with the line's time.
fn waits(log: &Log) -> Vec<(u64, Option<String>)> {
    let mut projector = projector();
    let mut seen = vec![(0, None)];
    for line in log {
        project_with(projector.as_mut(), &vec![line.clone()]);
        let now = projector.turn_permission_mode().map(String::from);
        if seen.last().unwrap().1 != now {
            seen.push((line.1, now));
        }
    }
    seen.remove(0);
    seen
}

/// Fixture 23: to `auto` as a request waits and as a command runs, and from
/// `auto` to `default`. Each is said from the server's answer to the end of
/// the turn, and a change made between turns never is.
// verifies: PROTO-ANTIGRAVITY-ACP-R47
#[test]
fn a_recorded_change_of_mode_waits_from_its_answer_to_the_turns_end() {
    let logs = sessions(&fixture("23-mode-mid-turn"));
    let follows = |mode: &str| Some(mode.to_string());
    assert_eq!(
        waits(&logs[0]),
        [
            (6229, follows("default")),
            (19522, None),
            (34157, follows("default")),
            (49848, None),
            (56995, follows("auto")),
            (74809, None),
        ]
    );
    assert_eq!(waits(&logs[1]), [], "set after a resume, before its turn");
}

/// What a turn follows as changes come that no recording shows. Each line
/// after the turn's start is named by its place, which is its time too.
// verifies: PROTO-ANTIGRAVITY-ACP-R47
#[test]
fn a_change_of_mode_waits_only_when_the_running_turn_began_in_another() {
    let mode = |value: &str| json!({ "id": "o", "category": "mode", "currentValue": value, "options": [] });
    let set = |id: u64, mode: &str| sent(id, "session/set_mode", json!({ "modeId": mode }));
    let prompt = |id: u64| sent(id, "session/prompt", json!({ "prompt": [] }));
    let ended = |id: u64| answer(id, json!({ "stopReason": "end_turn", "usage": {} }));
    let steered = |id: u64| answer(id, json!({ "stopReason": "end_turn" }));
    let took = |id: u64| answer(id, json!({}));
    let updated = |mode: &str| {
        update(json!({ "sessionUpdate": "current_mode_update", "currentModeId": mode }))
    };
    // The session is open in `default`, then `lines`: what is said to be
    // followed after each.
    let after = |lines: Vec<(Direction, u64, Value)>| -> Vec<Option<String>> {
        let mut projector = projector();
        let open = vec![
            sent(1, "session/new", json!({ "cwd": "w" })),
            answer(
                1,
                json!({ "sessionId": "s", "configOptions": [mode("default")] }),
            ),
        ];
        project_with(projector.as_mut(), &open);
        lines
            .into_iter()
            .map(|line| {
                project_with(projector.as_mut(), &vec![line]);
                projector.turn_permission_mode().map(String::from)
            })
            .collect()
    };
    let default = || Some("default".to_string());

    let back = vec![
        prompt(2),
        set(3, "auto"),
        took(3),
        set(4, "default"),
        took(4),
    ];
    assert_eq!(
        after(back),
        [None, None, default(), default(), None],
        "changed back"
    );
    let refused = vec![prompt(2), set(3, "auto"), refused(3, -32602, "no")];
    assert_eq!(after(refused), [None, None, None], "refused");
    let same = vec![prompt(2), set(3, "default"), took(3)];
    assert_eq!(after(same), [None, None, None], "the mode it is in");
    let idle = vec![set(2, "auto"), took(2)];
    assert_eq!(after(idle), [None, None], "no turn running");
    let late = vec![set(2, "auto"), prompt(3), took(2), set(4, "plan"), took(4)];
    let auto = Some("auto".to_string());
    assert_eq!(
        after(late),
        [None, None, None, None, auto],
        "written before the prompt and answered after it, the turn began in it"
    );
    let steer = vec![
        prompt(2),
        set(3, "auto"),
        took(3),
        prompt(4),
        steered(2),
        ended(4),
    ];
    assert_eq!(
        after(steer),
        [None, None, default(), default(), default(), None],
        "a message during the turn leaves it as it was"
    );
    let queued = vec![
        prompt(2),
        set(3, "auto"),
        took(3),
        prompt(4),
        ended(2),
        ended(4),
    ];
    assert_eq!(
        after(queued),
        [None, None, default(), default(), None, None],
        "the turn that follows at once begins in the new mode"
    );
    let own = vec![prompt(2), updated("auto")];
    assert_eq!(after(own), [None, None], "the server's own change");
    let first = vec![prompt(2), set(3, "auto"), updated("auto"), took(3)];
    assert_eq!(
        after(first),
        [None, None, None, default()],
        "the update before the answer"
    );
}

/// Fixture 13's second process: the view already has what was said before.
// verifies: PROTO-ANTIGRAVITY-ACP-R41
#[test]
fn a_resumed_session_repeats_nothing_and_its_next_message_is_a_turn() {
    let events = events(&sessions(&fixture("13-resume-and-fork"))[1]);

    let of_type = |kind: &'static str| events.iter().filter(move |e| e["type"] == kind);
    assert_eq!(of_type("session.started").count(), 1);
    let said: Vec<&Value> = of_type("user.message").map(|e| &e["text"]).collect();
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(said[0].as_str().unwrap().starts_with("Which word"));
    let replies: Vec<&Value> = of_type("assistant.text")
        .filter(|e| e["final"] == true)
        .map(|e| &e["text"])
        .collect();
    assert_eq!(replies, ["lantern"]);
    assert_eq!(of_type("turn.completed").count(), 1);
}

/// Fixture 03 makes a session, then in a second process loads it, resumes it
/// and forks it.
// verifies: PROTO-ANTIGRAVITY-ACP-R04
#[test]
fn each_way_of_opening_a_session_announces_it_once() {
    let recording = fixture("03-history-and-list");
    let asked = |method: &str| {
        common::result_of(&recording, |m| m["method"] == method)["sessionId"].clone()
    };
    let (new, forked) = (asked("session/new"), asked("session/fork"));
    let mut started = Vec::new();
    for process in [1, 2] {
        let lines = recording.iter().filter(|m| m.process == process);
        let log: Log = lines
            .map(|m| {
                let dir = if m.from_server { Backend } else { Host };
                (dir, m.at, m.message.clone())
            })
            .collect();
        let events = events(&log);
        started.extend(
            events
                .into_iter()
                .filter(|e| e["type"] == "session.started"),
        );
    }

    let ids: Vec<&Value> = started.iter().map(|e| &e["backend_session_id"]).collect();
    assert_eq!(ids, [&new, &new, &new, &forked]);
    for event in &started {
        assert_eq!(event["backend"], "antigravity");
        assert_eq!(event["backend_version"], "1.5.31");
        let cwd = event["cwd"].as_str().unwrap();
        assert!(cwd.contains("ersa-rec-"), "{cwd}");
        let model = event["model"].as_str().unwrap();
        assert!(model.starts_with("gemini-"), "{model}");
    }
}

// ---------------------------------------------------------------------------
// Hand-written logs

fn sent(id: u64, method: &str, params: Value) -> (Direction, u64, Value) {
    let message = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
    (Host, 0, message)
}

fn prompt(id: u64, text: &str) -> (Direction, u64, Value) {
    let prompt = json!([{ "type": "text", "text": text }]);
    sent(
        id,
        "session/prompt",
        json!({ "sessionId": "s", "prompt": prompt }),
    )
}

fn answer(id: u64, result: Value) -> (Direction, u64, Value) {
    (
        Backend,
        0,
        json!({ "jsonrpc": "2.0", "id": id, "result": result }),
    )
}

/// An answer that ends a turn, as the server's do.
fn ended(id: u64, reason: &str) -> (Direction, u64, Value) {
    let usage = json!({ "outputTokens": 1 });
    answer(id, json!({ "stopReason": reason, "usage": usage }))
}

fn refused(id: u64, code: i64, message: &str) -> (Direction, u64, Value) {
    let error = json!({ "code": code, "message": message });
    (
        Backend,
        0,
        json!({ "jsonrpc": "2.0", "id": id, "error": error }),
    )
}

fn update(update: Value) -> (Direction, u64, Value) {
    let params = json!({ "sessionId": "s", "update": update });
    let message = json!({ "jsonrpc": "2.0", "method": "session/update", "params": params });
    (Backend, 0, message)
}

fn chunk(kind: &str, message_id: &str, text: &str) -> (Direction, u64, Value) {
    let content = json!({ "type": "text", "text": text });
    update(json!({ "sessionUpdate": kind, "content": content, "messageId": message_id }))
}

fn text(message_id: &str, words: &str) -> (Direction, u64, Value) {
    chunk("agent_message_chunk", message_id, words)
}

fn thought(message_id: &str, words: &str) -> (Direction, u64, Value) {
    chunk("agent_thought_chunk", message_id, words)
}

/// The words events: which kind, the text so far, and whether it ended.
fn words(events: &[Value]) -> Vec<(&str, &str, bool)> {
    let words = events.iter().filter_map(|event| {
        let (kind, field) = match event["type"].as_str()? {
            "assistant.text" => ("text", "text"),
            "assistant.thinking" => ("thinking", "summary"),
            _ => return None,
        };
        Some((kind, event[field].as_str()?, event["final"].as_bool()?))
    });
    words.collect()
}

/// The start's own order: the handshake gives the version, the session's
/// answer the id and the model, the request the folder.
// verifies: PROTO-ANTIGRAVITY-ACP-R04
#[test]
fn session_started_joins_what_three_lines_say() {
    let model = json!({ "id": "model", "category": "model", "currentValue": "gemini-x", "options": [{ "value": "gemini-x", "name": "X" }] });
    let opened = json!({ "sessionId": "s", "configOptions": [model] });
    let events = events(&vec![
        sent(1, "initialize", json!({})),
        answer(1, json!({ "agentInfo": { "version": "3.2.1" } })),
        sent(2, "session/new", json!({ "cwd": "C:\\work" })),
        answer(2, opened),
    ]);

    assert_eq!(
        events,
        [json!({
            "type": "session.started",
            "backend": "antigravity",
            "backend_version": "3.2.1",
            "model": "gemini-x",
            "cwd": "C:\\work",
            "capabilities": [],
            "backend_session_id": "s",
        })]
    );
}

// verifies: PROTO-ANTIGRAVITY-ACP-R06
#[test]
fn a_request_refused_for_want_of_a_sign_in_asks_the_person_to_sign_in() {
    let wanted = json!({
        "type": "error",
        "code": "authentication_failed",
        "message": "Authentication required",
        "recoverable": true,
        "action": "log_in",
    });
    for method in ["initialize", "session/new", "session/set_mode"] {
        let log = vec![
            sent(1, method, json!({})),
            refused(1, -32000, "Authentication required"),
        ];
        assert_eq!(events(&log), std::slice::from_ref(&wanted), "{method}");
    }

    let turn = events(&vec![
        prompt(1, "hi"),
        refused(1, -32000, "Authentication required"),
    ]);
    assert_eq!(turn[3], wanted);
    assert_eq!(
        types(&turn[4..]),
        ["turn.completed error", "session.state idle"]
    );
}

/// Only a refusal of ours that is about the sign-in says so: the start that
/// made any other gives its reason itself.
#[test]
fn another_refusal_of_a_setting_passes_through() {
    let log = vec![
        sent(1, "session/set_mode", json!({})),
        refused(1, -32602, "Unknown mode"),
        // Nobody asked for this one.
        refused(9, -32000, "Authentication required"),
    ];
    assert_eq!(events(&log), [] as [Value; 0]);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R09
// verifies: PROTO-ANTIGRAVITY-ACP-R34
#[test]
fn a_message_starts_a_turn_and_one_sent_during_it_joins_it() {
    let events = events(&vec![
        prompt(1, "first"),
        prompt(2, "second"),
        answer(1, json!({ "stopReason": "end_turn" })),
        ended(2, "end_turn"),
        prompt(3, "third"),
    ]);

    assert_eq!(
        types(&events),
        [
            "turn.started",
            "session.state running",
            "user.message",
            "user.message",
            "turn.completed success",
            "session.state idle",
            "turn.started",
            "session.state running",
            "user.message",
        ]
    );
    let started = json!({ "type": "turn.started", "turn": 1, "trigger": "user" });
    assert_eq!(events[0], started);
    let message = json!({ "type": "user.message", "text": "second", "origin": "human" });
    assert_eq!(events[3], message);
    assert_eq!(events[6]["turn"], 2);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R10
#[test]
fn each_stop_reason_has_its_outcome() {
    for (reason, outcome, is_error) in [
        ("end_turn", "success", false),
        ("cancelled", "interrupted", false),
        ("max_turn_requests", "max_turns", false),
        ("max_tokens", "error", true),
        ("refusal", "error", true),
        ("something_new", "error", true),
    ] {
        let mut log = vec![prompt(1, "hi"), ended(1, reason)];
        log[0].1 = 1_000;
        log[1].1 = 3_250;
        let completed = &events(&log)[3];
        assert_eq!(
            *completed,
            json!({
                "type": "turn.completed",
                "turn": 1,
                "outcome": outcome,
                "duration_ms": 2250,
                "is_error": is_error,
            }),
            "{reason}"
        );
    }
}

/// A turn with no later message ends whatever its answer lacks.
// verifies: PROTO-ANTIGRAVITY-ACP-R10
#[test]
fn an_end_without_usage_and_no_later_message_ends_the_turn() {
    let log = vec![
        prompt(1, "hi"),
        answer(1, json!({ "stopReason": "end_turn" })),
    ];
    let completed = &events(&log)[3];
    assert_eq!(completed["outcome"], "success");
}

/// The message was written before the end of the turn reached the adapter:
/// the answer has `usage`, so the turn ended and the message starts the next.
// verifies: PROTO-ANTIGRAVITY-ACP-R10
#[test]
fn a_message_written_just_as_a_turn_ends_starts_the_next() {
    for reason in ["end_turn", "cancelled"] {
        let mut log = vec![
            prompt(1, "first"),
            prompt(2, "second"),
            ended(1, reason),
            text("step-2", "hello"),
            ended(2, "end_turn"),
        ];
        log[2].1 = 500;
        log[4].1 = 800;
        let events = events(&log);
        let completed = events.iter().position(|e| e["type"] == "turn.completed");
        let completed = completed.unwrap();
        assert_eq!(events[completed]["duration_ms"], 500);
        assert_eq!(events[completed + 1]["type"], "turn.started");
        assert_eq!(events[completed + 1]["turn"], 2);
        let last = &events[events.len() - 2];
        assert_eq!(last["type"], "turn.completed");
        assert_eq!(last["turn"], 2);
        assert_eq!(last["duration_ms"], 300);
    }
}

// verifies: PROTO-ANTIGRAVITY-ACP-R10
// verifies: PROTO-ANTIGRAVITY-ACP-R36
#[test]
fn a_refused_message_says_why_and_ends_its_turn() {
    let events = events(&vec![
        prompt(1, "hi"),
        refused(1, -32602, "Image too large"),
    ]);

    let why = json!({
        "type": "error",
        "code": "backend_error",
        "message": "Image too large",
        "recoverable": true,
    });
    assert_eq!(events[3], why);
    assert_eq!(
        types(&events[4..]),
        ["turn.completed error", "session.state idle"]
    );
}

/// The server refuses the message sent during a turn, and the turn it was to
/// join goes on.
// verifies: PROTO-ANTIGRAVITY-ACP-R37
#[test]
fn an_earlier_message_still_unanswered_has_a_turn_to_go_on_in() {
    let events = events(&vec![
        prompt(1, "first"),
        text("step-1", "one"),
        prompt(2, "second"),
        refused(2, -32602, "Image too large"),
        text("step-1", " two"),
        ended(1, "end_turn"),
    ]);

    assert_eq!(
        types(&events[4..]),
        [
            "user.message",
            "error",
            "assistant.text",
            "turn.completed error",
            "turn.started",
            "assistant.text",
            "assistant.text",
            "turn.completed success",
            "session.state idle",
        ]
    );
    // The block ended with the turn, so what follows is another.
    assert_ne!(events[6]["block_id"], events[9]["block_id"]);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R11
#[test]
fn chunks_of_one_message_grow_one_block_until_another_message_comes() {
    let log = vec![
        prompt(1, "hi"),
        text("step-1", "a"),
        text("step-1", "b"),
        text("step-2", "c"),
        thought("step-3", "d"),
        text("step-3", "e"),
        thought("step-3", "f"),
        ended(1, "end_turn"),
    ];
    let events = events(&log);

    assert_eq!(
        words(&events),
        [
            ("text", "a", false),
            ("text", "ab", false),
            ("text", "ab", true),
            ("text", "c", false),
            ("text", "c", true),
            ("thinking", "d", false),
            ("text", "e", false),
            ("thinking", "df", false),
            ("thinking", "df", true),
            ("text", "e", true),
        ]
    );
    let ids: std::collections::HashSet<&str> = events
        .iter()
        .filter_map(|e| e["block_id"].as_str())
        .collect();
    assert_eq!(ids.len(), 4, "a block for each message and kind");
    // Text carries the id the server's own history gives it; thinking is in
    // no history.
    for (_, one) in project_with(projector().as_mut(), &log) {
        let event = json!(one.event);
        match event["type"].as_str().unwrap() {
            "assistant.text" => assert!(one.message_id.unwrap().starts_with("step-")),
            _ => assert_eq!(one.message_id, None),
        }
    }
}

/// What comes between two chunks: only a tool call ends the block.
// verifies: PROTO-ANTIGRAVITY-ACP-R11
#[test]
fn only_a_tool_call_ends_a_block_part_way_through_a_message() {
    let one_block = [
        prompt(2, "more"),
        update(json!({ "sessionUpdate": "usage_update", "used": 1, "size": 2 })),
        update(json!({ "sessionUpdate": "session_info_update", "title": "T" })),
        update(json!({ "sessionUpdate": "tool_call_update", "status": "in_progress" })),
        update(json!({ "sessionUpdate": "available_commands_update" })),
    ];
    let around = |between: (Direction, u64, Value)| {
        events(&vec![
            prompt(1, "hi"),
            thought("step-1", "t"),
            text("step-1", "a"),
            between,
            text("step-1", "b"),
        ])
    };
    let whole = [
        ("thinking", "t", false),
        ("text", "a", false),
        ("text", "ab", false),
    ];
    for between in one_block {
        let label = between.2.to_string();
        assert_eq!(words(&around(between)), whole, "{label}");
    }

    let call = json!({ "sessionUpdate": "tool_call", "toolCallId": "c", "status": "pending" });
    let events = around(update(call));
    assert_eq!(
        words(&events),
        [
            ("thinking", "t", false),
            ("text", "a", false),
            ("thinking", "t", true),
            ("text", "a", true),
            ("text", "b", false),
        ]
    );
}

// verifies: PROTO-ANTIGRAVITY-ACP-R35
#[test]
fn words_that_come_with_no_turn_running_pass_through() {
    let log = vec![
        text("step-1", "before"),
        prompt(1, "hi"),
        ended(1, "end_turn"),
        text("step-2", "after"),
        thought("step-3", "after"),
    ];
    assert_eq!(words(&events(&log)), []);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R14
#[test]
fn usage_gives_the_context_and_the_turns_output() {
    let turn = json!({ "antigravity": { "turnUsage": { "inputTokens": 9, "outputTokens": 22 } } });
    let events = events(&vec![
        update(json!({ "sessionUpdate": "usage_update", "used": 0, "size": 1_048_576 })),
        update(
            json!({ "sessionUpdate": "usage_update", "used": 10_368, "size": 200, "_meta": turn }),
        ),
    ]);
    assert_eq!(
        events,
        [
            json!({ "type": "usage.updated", "context_tokens": 0, "context_window": 1_048_576 }),
            json!({
                "type": "usage.updated",
                "context_tokens": 10_368,
                "context_window": 200,
                "turn_output_tokens": 22,
            }),
        ]
    );
}

// verifies: PROTO-ANTIGRAVITY-ACP-R15
#[test]
fn a_title_is_the_sessions_during_a_turn_and_after_it() {
    let title = |title: Value| {
        vec![update(
            json!({ "sessionUpdate": "session_info_update", "title": title }),
        )]
    };
    let mut projector = projector();
    assert_eq!(projector.announced_title(), None);

    project_with(projector.as_mut(), &vec![prompt(1, "hi")]);
    project_with(projector.as_mut(), &title(json!("During")));
    assert_eq!(projector.announced_title(), Some((1, "During")));

    project_with(projector.as_mut(), &vec![ended(1, "end_turn")]);
    project_with(projector.as_mut(), &title(json!("After")));
    assert_eq!(projector.announced_title(), Some((2, "After")));

    // An update about something else leaves it.
    project_with(projector.as_mut(), &title(Value::Null));
    assert_eq!(projector.announced_title(), Some((2, "After")));
}

/// A `tool_call` for the call `id`, with `fields` beside it.
fn call(id: &str, status: &str, fields: Value) -> (Direction, u64, Value) {
    let mut message = json!({ "sessionUpdate": "tool_call", "toolCallId": id, "status": status });
    let fields = fields.as_object().unwrap().clone();
    message.as_object_mut().unwrap().extend(fields);
    update(message)
}

/// A `tool_call_update` for the call `id`, with the result's `content`.
fn call_update(id: &str, status: &str, content: Value) -> (Direction, u64, Value) {
    update(json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": id,
        "status": status,
        "content": content,
    }))
}

fn text_block(text: &str) -> Value {
    json!({ "type": "content", "content": { "type": "text", "text": text } })
}

/// The one `tool.requested` of a `tool_call` with `fields`.
fn requested(fields: Value) -> Value {
    let events = events(&vec![call("c", "in_progress", fields)]);
    let [event] = &events[..] else {
        panic!("{events:?}");
    };
    event.clone()
}

// verifies: PROTO-ANTIGRAVITY-ACP-R12
#[test]
fn a_call_carries_the_target_and_edits_its_kind_gives() {
    let file = if cfg!(windows) {
        r"C:\w\a.txt"
    } else {
        "/w/a.txt"
    };
    let other = if cfg!(windows) {
        r"C:\w\b.txt"
    } else {
        "/w/b.txt"
    };
    let locations = json!([{ "path": file }, { "path": other }]);
    let input = json!({ "CommandLine": "cargo test", "Content": "words" });
    let command = (json!("cargo test"), json!("command"), Value::Null);
    let path = (json!(file), json!("path"), Value::Null);
    let written = json!([{ "path": file, "new_text": "words" }]);
    let written = (json!(file), json!("path"), written);
    let change = json!({ "Target": "old", "Replacement": "new" });
    let changed = json!([{ "path": file, "old_text": "old", "new_text": "new" }]);
    let changed = (json!(file), json!("path"), changed);
    let nothing = (Value::Null, Value::Null, Value::Null);
    for (name, kind, locations, input, expected) in [
        ("run_command", "execute", &Value::Null, &input, &command),
        // A command is its own target, whatever files the call names.
        ("run_command", "execute", &locations, &input, &command),
        ("run_command", "execute", &locations, &json!({}), &nothing),
        ("write_file", "edit", &locations, &input, &written),
        ("write_file", "edit", &locations, &json!({}), &path),
        ("write_file", "edit", &Value::Null, &input, &nothing),
        ("edit_file", "edit", &locations, &change, &changed),
        // Half a change is none: with no text replaced it would read as a
        // whole file written.
        (
            "edit_file",
            "edit",
            &locations,
            &json!({ "Replacement": "new" }),
            &path,
        ),
        (
            "edit_file",
            "edit",
            &locations,
            &json!({ "Target": "old" }),
            &path,
        ),
        ("edit_file", "edit", &Value::Null, &change, &nothing),
        // Each tool's own texts, and no other's.
        ("edit_file", "edit", &locations, &input, &path),
        ("write_file", "edit", &locations, &change, &path),
        ("read_file", "read", &locations, &input, &path),
        ("mcp_ersa_echo", "other", &Value::Null, &input, &nothing),
        ("mcp_ersa_echo", "other", &json!([]), &input, &nothing),
    ] {
        let fields = json!({
            "name": name,
            "kind": kind,
            "title": "a title",
            "locations": locations,
            "rawInput": input,
        });
        let event = requested(fields);
        let got = (
            event["target"].clone(),
            event["target_kind"].clone(),
            event["edits"].clone(),
        );
        assert_eq!(got, *expected, "{name} {locations} {input}");
    }

    // The rest of the event: the call's own id, name and input, and no more.
    assert_eq!(
        requested(
            json!({ "name": "ask_question", "kind": "other", "title": "Run it", "rawInput": { "q": [1] } })
        ),
        json!({
            "type": "tool.requested",
            "tool_use_id": "c",
            "name": "ask_question",
            "input": { "q": [1] },
        })
    );
}

/// The result of one call whose ending has `status` and `content`.
fn ending(status: &str, content: Value) -> Value {
    let log = vec![
        call("c", "in_progress", json!({ "name": "t" })),
        call_update("c", status, content),
    ];
    let events = events(&log);
    assert_eq!(types(&events), ["tool.requested", "tool.result"]);
    events[1].clone()
}

// verifies: PROTO-ANTIGRAVITY-ACP-R12
#[test]
fn an_ending_is_the_calls_result_in_the_words_of_its_text_blocks() {
    let result = |content: &str, is_error: bool| json!({ "type": "tool.result", "tool_use_id": "c", "content": content, "is_error": is_error });
    let diff = json!({ "type": "diff", "path": "/w/a", "newText": "words" });
    let image = json!({ "type": "content", "content": { "type": "image", "data": "aGk=", "mimeType": "image/png" } });
    for (content, words) in [
        (Value::Null, ""),
        (json!([diff]), ""),
        (json!([text_block("one")]), "one"),
        (
            json!([text_block("one"), image, text_block("two")]),
            "one\ntwo",
        ),
    ] {
        assert_eq!(
            ending("completed", content.clone()),
            result(words, false),
            "{content}"
        );
    }
    assert_eq!(
        ending("failed", json!([text_block("no")])),
        result("no", true)
    );
}

// verifies: PROTO-ANTIGRAVITY-ACP-R12
#[test]
fn a_call_gets_one_result_from_its_ending_and_nothing_else_is_one() {
    let content = json!([text_block("done")]);
    let events = events(&vec![
        // Nobody asked for this one.
        call_update("x", "completed", content.clone()),
        call("c", "in_progress", json!({ "name": "t" })),
        call_update("c", "pending", content.clone()),
        call_update("c", "in_progress", content.clone()),
        call_update("c", "completed", content.clone()),
        call_update("c", "completed", content.clone()),
        call_update("c", "failed", content),
    ]);
    assert_eq!(types(&events), ["tool.requested", "tool.result"]);
}

/// A session's record gives a call once, already ended (fixture 03).
// verifies: PROTO-ANTIGRAVITY-ACP-R12
#[test]
fn a_call_that_arrives_ended_is_requested_and_answered_at_once() {
    for (status, is_error) in [("completed", false), ("failed", true)] {
        let fields = json!({ "name": "t", "content": [text_block("done")] });
        let log = vec![
            call("c", status, fields),
            call_update("c", "completed", Value::Null),
        ];
        let events = events(&log);
        assert_eq!(
            types(&events),
            ["tool.requested", "tool.result"],
            "{status}"
        );
        assert_eq!(events[1]["content"], "done");
        assert_eq!(events[1]["is_error"], is_error);
        // Both carry the call's id, which is what the record and the live
        // stream are matched by.
        for (_, one) in project_with(projector().as_mut(), &log) {
            if one.event.type_name() != "backend.passthrough" {
                assert_eq!(one.message_id.as_deref(), Some("c"));
            }
        }
    }
}

/// A command can run on past its turn, and its end still finishes its card.
// verifies: PROTO-ANTIGRAVITY-ACP-R12
#[test]
fn a_call_and_its_ending_are_shown_with_no_turn_running() {
    let events = events(&vec![
        prompt(1, "hi"),
        call("a", "in_progress", json!({ "name": "t" })),
        ended(1, "end_turn"),
        call_update("a", "completed", Value::Null),
        call("b", "completed", json!({ "name": "t" })),
    ]);
    assert_eq!(
        types(&events[6..]),
        ["tool.result", "tool.requested", "tool.result"]
    );
}

/// Where `spelled` turns up in a call that writes it: its target, its edit,
/// its input and its result.
fn paths_of(spelled: &str) -> [String; 4] {
    let fields = json!({
        "name": "write_file",
        "kind": "edit",
        "locations": [{ "path": spelled }],
        "rawInput": { "Path": spelled, "Content": "words" },
        "content": [text_block(spelled)],
    });
    let events = events(&vec![call("c", "completed", fields)]);
    [
        &events[0]["target"],
        &events[0]["edits"][0]["path"],
        &events[0]["input"]["Path"],
        &events[1]["content"],
    ]
    .map(|path| path.as_str().unwrap().to_string())
}

// verifies: PROTO-ANTIGRAVITY-ACP-R13
#[cfg(windows)]
#[test]
fn on_windows_a_calls_paths_are_given_in_the_hosts_form() {
    for spelled in ["/C:/Work/a b.txt", r"C:/Work\a b.txt", r"C:\Work\a b.txt"] {
        let [target, edit, input, content] = paths_of(spelled);
        assert_eq!(target, r"C:\Work\a b.txt", "{spelled}");
        assert_eq!(edit, r"C:\Work\a b.txt", "{spelled}");
        // The tool's own arguments and output are as it gave them.
        assert_eq!([input.as_str(), content.as_str()], [spelled, spelled]);
    }
}

// verifies: PROTO-ANTIGRAVITY-ACP-R13
#[cfg(unix)]
#[test]
fn on_unix_a_calls_paths_are_as_the_server_spells_them() {
    for spelled in ["/work/a b.txt", r"/work/a\b.txt", "/C:/work/a"] {
        let paths = paths_of(spelled);
        assert_eq!(paths, [spelled; 4].map(String::from), "{spelled}");
    }
}

/// `project_with` writes JSON, so this line is given to the projector as is.
#[test]
fn a_line_that_is_not_json_passes_through() {
    let line = RawLine {
        index: 0,
        ts: "2026-12-22T00:00:00Z".into(),
        dir: Backend,
        line: "not JSON".into(),
    };
    let projected = projector().project(&line);
    let [one] = &projected[..] else {
        panic!("{} events", projected.len());
    };
    let event = json!(one.event);
    assert_eq!(event["type"], "backend.passthrough");
    assert_eq!(event["backend"], "antigravity");
    assert_eq!(event["kind"], "unknown");
    assert_eq!(event["payload"], "not JSON");
}

/// A permission request with the server's id `id`, for the call `call`.
fn ask(id: &str, call: Value) -> (Direction, u64, Value) {
    let options = json!([
        { "optionId": "allow", "kind": "allow_once" },
        { "optionId": "deny", "kind": "reject_once" },
    ]);
    let params = json!({ "sessionId": "s", "toolCall": call, "options": options });
    let method = "session/request_permission";
    let message = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
    (Backend, 0, message)
}

/// The adapter's answer to the server's request `id`.
fn decide(id: &str, option: &str) -> (Direction, u64, Value) {
    let result = json!({ "outcome": { "outcome": "selected", "optionId": option } });
    let message = json!({ "jsonrpc": "2.0", "id": id, "result": result });
    (Host, 0, message)
}

// verifies: PROTO-ANTIGRAVITY-ACP-R17
#[test]
fn a_request_has_no_description_when_the_agent_gave_none() {
    let call = json!({ "toolCallId": "c", "name": "t", "rawInput": { "a": 1 } });

    let events = events(&vec![ask("7", call)]);

    assert_eq!(events[0]["request_id"], "c/7");
    assert_eq!(events[0]["tool_use_id"], "c");
    assert_eq!(events[0]["tool_name"], "t");
    assert_eq!(events[0]["input"], json!({ "a": 1 }));
    assert_eq!(events[0].get("description"), None);
}

/// The server waits on it, so the person has to see it.
// verifies: PROTO-ANTIGRAVITY-ACP-R17
#[test]
fn a_request_without_a_call_id_or_a_name_is_still_shown() {
    let log = vec![ask("1", json!({ "rawInput": {} }))];

    let events = events(&log);
    let projected = project_with(projector().as_mut(), &log);

    assert_eq!(events[0]["type"], "error");
    assert_eq!(events[0]["code"], "protocol");
    assert_eq!(events[1]["request_id"], "/1");
    assert_eq!(events[1]["tool_use_id"], "");
    assert_eq!(events[1]["tool_name"], "unknown");
    let last = json!(projected.last().unwrap().1.event);
    assert_eq!(last["type"], "backend.passthrough");
}

// verifies: PROTO-ANTIGRAVITY-ACP-R34
// verifies: PROTO-ANTIGRAVITY-ACP-R38
#[test]
fn the_session_waits_until_the_last_request_is_answered() {
    let call = |id: &str| json!({ "toolCallId": id, "name": "t" });
    let events = events(&vec![
        prompt(1, "hi"),
        ask("1", call("a")),
        ask("2", call("b")),
        decide("2", "allow"),
        decide("1", "deny"),
        ask("3", call("c")),
        ended(1, "end_turn"),
        prompt(2, "and then"),
        ended(2, "end_turn"),
        decide("3", "allow"),
    ]);

    // After the turn's start and the message.
    assert_eq!(
        types(&events[3..]),
        [
            "permission.requested",
            "session.state waiting_user",
            "permission.requested",
            "session.state waiting_user",
            "permission.decided",
            "permission.decided",
            "session.state running",
            "permission.requested",
            "session.state waiting_user",
            "turn.completed success",
            "session.state waiting_user",
            "turn.started",
            "session.state waiting_user",
            "user.message",
            "turn.completed success",
            "session.state waiting_user",
            "permission.decided",
            "session.state idle",
        ]
    );
    let decided: Vec<(&Value, &Value)> = events
        .iter()
        .filter(|event| event["type"] == "permission.decided")
        .map(|event| (&event["request_id"], &event["behavior"]))
        .collect();
    assert_eq!(
        decided,
        [
            (&json!("b/2"), &json!("allow")),
            (&json!("a/1"), &json!("deny")),
            (&json!("c/3"), &json!("allow")),
        ]
    );
}

/// An elicitation with the server's id `id` and the form's `fields`.
fn elicit(id: &str, mode: &str, fields: Value) -> (Direction, u64, Value) {
    let schema = json!({ "type": "object", "properties": fields });
    let params =
        json!({ "sessionId": "s", "toolCallId": "c", "mode": mode, "requestedSchema": schema });
    let method = "elicitation/create";
    let message = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
    (Backend, 0, message)
}

/// The adapter's answer to the elicitation `id`.
fn reply(id: &str, result: Value) -> (Direction, u64, Value) {
    let message = json!({ "jsonrpc": "2.0", "id": id, "result": result });
    (Host, 0, message)
}

/// A field of one choice between `Yes` and `No`.
fn choice(title: &str) -> Value {
    let options = json!([{ "const": "1", "title": "Yes" }, { "const": "2", "title": "No" }]);
    json!({ "type": "string", "title": title, "oneOf": options })
}

// verifies: PROTO-ANTIGRAVITY-ACP-R19
#[test]
fn a_forms_questions_keep_their_numbers_order_and_say_which_take_words() {
    let fields = json!({
        "q10": choice("tenth"),
        "q2": choice("second"),
        "q2_other": { "type": "string" },
    });

    let events = events(&vec![elicit("1", "form", fields)]);

    assert_eq!(
        types(&events),
        ["question.asked", "session.state waiting_user"]
    );
    assert_eq!(events[0]["request_id"], "c/1");
    let asked = events[0]["questions"].as_array().unwrap();
    let asked: Vec<(&Value, &Value)> = asked
        .iter()
        .map(|q| (&q["text"], &q["takes_text"]))
        .collect();
    assert_eq!(
        asked,
        [
            (&json!("second"), &json!(true)),
            (&json!("tenth"), &json!(false)),
        ]
    );
}

/// The backend withdraws a question the adapter answers `cancel`.
#[test]
fn a_canceled_question_was_answered_by_the_backend() {
    let events = events(&vec![
        elicit("1", "form", json!({ "q1": choice("one") })),
        reply("1", json!({ "action": "cancel" })),
    ]);

    assert_eq!(events[2]["type"], "question.answered");
    assert_eq!(events[2]["request_id"], "c/1");
    assert_eq!(events[2]["answered_by"], "backend");
    assert_eq!(events[2]["answers"], json!([]));
    assert_eq!(events[2]["declined"], false);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R20
#[test]
fn a_form_of_another_shape_and_its_cancel_only_pass_through() {
    let good = choice("one");
    let no_title = json!({ "oneOf": good["oneOf"] });
    let other = json!({ "type": "string" });
    for (mode, fields) in [
        ("url", json!({ "q1": good })),
        ("form", json!({})),
        ("form", json!({ "colour": good })),
        ("form", json!({ "q1": good, "note": other })),
        ("form", json!({ "q1": good, "q2_other": other })),
        ("form", json!({ "q1": good, "note_other": other })),
        ("form", json!({ "q1": no_title })),
        ("form", json!({ "q1": { "title": "t" } })),
        ("form", json!({ "q1": { "title": "t", "oneOf": [] } })),
        (
            "form",
            json!({ "q1": { "title": "t", "oneOf": [{ "title": "Yes" }] } }),
        ),
        (
            "form",
            json!({ "q1": { "title": "t", "oneOf": [{ "const": "1" }] } }),
        ),
        // One field Ersa can't read spoils the form.
        ("form", json!({ "q1": good, "q2": { "title": "t" } })),
    ] {
        let log = vec![
            elicit("1", mode, fields.clone()),
            reply("1", json!({ "action": "cancel" })),
        ];

        assert!(events(&log).is_empty(), "{mode} {fields}");
    }
}

// verifies: PROTO-ANTIGRAVITY-ACP-R38
#[test]
fn a_pending_question_holds_the_session_until_it_and_every_request_are_answered() {
    let events = events(&vec![
        prompt(1, "hi"),
        ask("1", json!({ "toolCallId": "a", "name": "t" })),
        elicit("2", "form", json!({ "q1": choice("one") })),
        decide("1", "allow"),
        ended(1, "end_turn"),
        reply("2", json!({ "action": "decline" })),
        // And the other way round: the question is answered first.
        elicit("3", "form", json!({ "q1": choice("two") })),
        ask("4", json!({ "toolCallId": "d", "name": "t" })),
        reply("3", json!({ "action": "decline" })),
        decide("4", "allow"),
    ]);

    // After the turn's start and the message.
    assert_eq!(
        types(&events[3..]),
        [
            "permission.requested",
            "session.state waiting_user",
            "question.asked",
            "session.state waiting_user",
            "permission.decided",
            "turn.completed success",
            "session.state waiting_user",
            "question.answered",
            "session.state idle",
            "question.asked",
            "session.state waiting_user",
            "permission.requested",
            "session.state waiting_user",
            "question.answered",
            "permission.decided",
            "session.state idle",
        ]
    );
}

/// The server waits on it, so the person has to see it.
// verifies: PROTO-ANTIGRAVITY-ACP-R19
#[test]
fn a_question_that_names_no_call_is_still_shown() {
    let mut line = elicit("1", "form", json!({ "q1": choice("one") }));
    let params = line.2["params"].as_object_mut().unwrap();
    params.remove("toolCallId");
    let log = vec![line];

    let projected = project_with(projector().as_mut(), &log);

    let events: Vec<Value> = projected.iter().map(|(_, one)| json!(one.event)).collect();
    assert_eq!(
        types(&events),
        [
            "error",
            "question.asked",
            "session.state waiting_user",
            "backend.passthrough"
        ]
    );
    assert_eq!(events[0]["code"], "protocol");
    assert_eq!(events[1]["request_id"], "/1");
}
