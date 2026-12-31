//! The projection from raw logs to Ersa events, over every recorded fixture
//! and a few hand-written logs for cases no fixture shows yet.
//!
//! Each fixture's projection is compared with a committed golden file under
//! `tests/golden/`. When a change to the projection is intended, rewrite them
//! with `ERSA_BLESS=1 cargo test -p ersa-adapter-claude --test projection` and
//! review the diff like code (PROTO-AGENT-EVENTS, Conformance).

mod common;

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use common::{events, fixture, fixtures, log, project};
use ersa_adapter::Direction::{Backend, Host};
use ersa_protocol::events::*;
use ersa_protocol::schema::validate_event;
use serde_json::{Value, json};

fn golden_path(fixture_name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/golden")
        .join(format!("{fixture_name}.events.jsonl"))
}

/// One JSON object per event: the raw line it came from and the message id
/// the session record shares, then the event. Written by hand so the line
/// leads, where a reviewer looks first.
fn render(projection: &[(u64, ersa_adapter::Projected)]) -> String {
    let mut text = String::new();
    for (raw, projected) in projection {
        let event = serde_json::to_string(&projected.event).unwrap();
        let message_id = match &projected.message_id {
            Some(id) => format!(r#""message_id":{},"#, serde_json::to_string(id).unwrap()),
            None => String::new(),
        };
        text.push_str(&format!(r#"{{"raw":{raw},{message_id}"event":{event}}}"#));
        text.push('\n');
    }
    text
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R11
// verifies: PROTO-AGENT-EVENTS-R09
#[test]
fn every_fixture_projects_to_its_golden_file_and_validates() {
    let bless = std::env::var("ERSA_BLESS").is_ok_and(|v| v == "1");
    let mut mismatched = Vec::new();
    for fixture in fixtures() {
        let projection = project(&fixture.raw_log());
        for (_, projected) in &projection {
            let payload = serde_json::to_value(&projected.event).unwrap();
            validate_event(&payload).unwrap_or_else(|e| {
                panic!(
                    "{}: event failed the schema:\n{e}\n{payload:#}",
                    fixture.name
                )
            });
        }

        let rendered = render(&projection);
        let path = golden_path(&fixture.name);
        if bless {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, &rendered).unwrap();
            continue;
        }
        // Git may check text files out with CRLF line ends on Windows.
        let golden = fs::read_to_string(&path)
            .unwrap_or_else(|_| {
                panic!("{} has no golden file; run with ERSA_BLESS=1", fixture.name)
            })
            .replace("\r\n", "\n");
        if golden != rendered {
            mismatched.push(fixture.name);
        }
    }
    assert!(
        mismatched.is_empty(),
        "projection differs from the golden file for {mismatched:?}; \
         if intended, rerun with ERSA_BLESS=1 and review the diff"
    );
}

// verifies: PROTO-AGENT-EVENTS-R03
#[test]
fn projecting_the_same_log_twice_gives_identical_events() {
    for fixture in fixtures() {
        let log = fixture.raw_log();
        assert_eq!(project(&log), project(&log), "{}", fixture.name);
    }
}

// verifies: PROTO-AGENT-EVENTS-R02
// verifies: PROTO-CLAUDE-CODE-STREAM-R09
#[test]
fn every_raw_line_yields_at_least_one_event() {
    for fixture in fixtures() {
        let log = fixture.raw_log();
        let projection = project(&log);
        for line in &log {
            assert!(
                projection.iter().any(|(to, _)| *to == line.index),
                "{}: raw line {} yielded no event",
                fixture.name,
                line.index
            );
        }
    }
}

// verifies: PROTO-AGENT-EVENTS-R07
#[test]
fn streamed_text_shares_a_block_id_and_ends_with_exactly_one_final() {
    let mut streamed_blocks = 0;
    for fixture in fixtures() {
        let mut blocks: BTreeMap<String, Vec<bool>> = BTreeMap::new();
        for event in events(&fixture.raw_log()) {
            if let Event::AssistantText(text) = event {
                blocks.entry(text.block_id).or_default().push(text.is_final);
            }
        }
        for (block_id, finals) in blocks {
            assert_eq!(
                finals.last(),
                Some(&true),
                "{}: {block_id} never ends",
                fixture.name
            );
            assert_eq!(
                finals.iter().filter(|f| **f).count(),
                1,
                "{}: {block_id}",
                fixture.name
            );
            if finals.len() > 1 {
                streamed_blocks += 1;
            }
        }
    }
    assert!(streamed_blocks > 0, "no fixture streamed a text block");

    // Fixture 02 streams "ready": a partial with the text so far, then the
    // final from the complete `assistant` line, covering the whole stream.
    let projection = project(&fixture("02-partial-messages").raw_log());
    let texts: Vec<_> = projection
        .iter()
        .filter_map(|(to, p)| match &p.event {
            Event::AssistantText(t) => Some((*to, t.text.as_str(), t.is_final)),
            _ => None,
        })
        .collect();
    assert_eq!(texts, [(4, "ready", false), (5, "ready", true)]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R30
// verifies: PROTO-AGENT-EVENTS-R04
#[test]
fn can_use_tool_projects_to_one_permission_request_and_the_answer_to_a_decision() {
    let events = events(&fixture("11-stream-permission-prompt-tool-stdio").raw_log());
    let requests: Vec<&PermissionRequested> = events
        .iter()
        .filter_map(|e| match e {
            Event::PermissionRequested(r) => Some(r),
            _ => None,
        })
        .collect();
    assert_eq!(requests.len(), 1);
    let request = requests[0];
    assert_eq!(request.request_id, "1ddd13c0-dd2c-4061-a8a8-86574059182e");
    assert_eq!(request.tool_use_id, "toolu_014GgKrCJ9rQgRzPv9jaW7rc");
    assert_eq!(request.tool_name, "Bash");
    assert_eq!(request.display_name.as_deref(), Some("Bash"));
    assert_eq!(
        request.description.as_deref(),
        Some("Write the word probe to probe.txt")
    );
    assert_eq!(request.input["command"], "echo probe > probe.txt");
    assert!(
        request
            .blocked_path
            .as_deref()
            .unwrap()
            .ends_with(r"ersa-rec-zww2Oe\probe.txt")
    );
    let kinds: Vec<_> = request.suggestions.iter().map(|s| s.kind).collect();
    assert_eq!(
        kinds,
        [SuggestionKind::AllowRule, SuggestionKind::AllowDirectory]
    );
    assert_eq!(
        request.suggestions[0].label,
        "Always allow Bash(echo probe *) in this project's local settings"
    );
    // The payload is the CLI's own object, for the driver to hand back.
    assert_eq!(
        request.suggestions[0].payload["rules"][0]["ruleContent"],
        "echo probe *"
    );
    assert_eq!(request.flags, PermissionFlags::default());

    // The shelf waits on the user, then the host's answer decides it.
    let position = |wanted: &dyn Fn(&Event) -> bool| events.iter().position(wanted).unwrap();
    let requested = position(&|e| matches!(e, Event::PermissionRequested(_)));
    assert_eq!(
        events[requested + 1],
        Event::SessionState(SessionState {
            state: LifecycleState::WaitingUser,
            reason: None
        })
    );
    let decided = position(&|e| matches!(e, Event::PermissionDecided(_)));
    assert!(decided > requested);
    assert_eq!(
        events[decided],
        Event::PermissionDecided(PermissionDecided {
            request_id: request.request_id.clone(),
            behavior: PermissionBehavior::Allow,
            decided_by: DecidedBy::User,
            message: None,
            applied_suggestions: None,
        })
    );
    assert_eq!(
        events[decided + 1],
        Event::SessionState(SessionState {
            state: LifecycleState::Running,
            reason: None
        })
    );
}

#[test]
fn the_host_user_message_starts_the_turn() {
    let events = events(&fixture("11-stream-permission-prompt-tool-stdio").raw_log());
    // Line 0 is the host's initialize, line 1 the CLI's answer, line 2 the
    // user message; `system/init` only comes after it.
    assert!(
        matches!(events[0], Event::BackendPassthrough(ref p) if p.kind == "control_request/initialize")
    );
    assert!(
        matches!(events[1], Event::BackendPassthrough(ref p) if p.kind == "control_response/success")
    );
    assert_eq!(
        events[2],
        Event::TurnStarted(TurnStarted {
            turn: 1,
            trigger: TurnTrigger::User
        })
    );
    assert!(
        matches!(events[4], Event::UserMessage(ref m) if m.text.starts_with("Use the Bash tool"))
    );
    assert!(
        matches!(events[5], Event::SessionStarted(ref s) if s.capabilities.contains(&"interrupt_receipt_v1".to_string()))
    );
}

#[test]
fn every_turn_event_falls_inside_a_turn() {
    for fixture in fixtures() {
        let mut open = false;
        for event in events(&fixture.raw_log()) {
            match event {
                Event::TurnStarted(_) => {
                    assert!(!open, "{}: a turn started inside a turn", fixture.name);
                    open = true;
                }
                Event::TurnCompleted(_) => {
                    assert!(open, "{}: turn completed with none open", fixture.name);
                    open = false;
                }
                Event::AssistantText(_)
                | Event::AssistantThinking(_)
                | Event::ToolRequested(_)
                | Event::ToolResult(_)
                | Event::PermissionRequested(_)
                | Event::PermissionDecided(_) => {
                    assert!(
                        open,
                        "{}: {} outside a turn",
                        fixture.name,
                        event.type_name()
                    );
                }
                _ => {}
            }
        }
    }
}

// verifies: PROTO-CORE-API-R25
#[test]
fn an_interrupted_turn_completes_as_interrupted() {
    // Recorded: an interrupt control request five seconds into a long answer.
    // The CLI ends the turn with an error result whose terminal_reason is
    // aborted_streaming.
    let completed: Vec<TurnCompleted> = events(&fixture("07-stream-interrupt").raw_log())
        .into_iter()
        .filter_map(|e| match e {
            Event::TurnCompleted(t) => Some(t),
            _ => None,
        })
        .collect();
    assert_eq!(completed.len(), 1);
    assert_eq!(completed[0].outcome, TurnOutcome::Interrupted);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R08
// verifies: PROTO-AGENT-EVENTS-R05
#[test]
fn result_projects_to_one_turn_completed_and_one_usage_update() {
    let projection = project(&fixture("11-stream-permission-prompt-tool-stdio").raw_log());
    let result_line = 13;
    let from_result: Vec<&Event> = projection
        .iter()
        .filter(|(to, _)| *to == result_line)
        .map(|(_, p)| &p.event)
        .collect();
    assert_eq!(
        from_result,
        [
            &Event::TurnCompleted(TurnCompleted {
                turn: Some(1),
                outcome: TurnOutcome::Success,
                duration_ms: Some(10358),
                is_error: false,
                final_text: Some(
                    "The command succeeded. It exited cleanly with no output, and `probe.txt` now \
                     exists in `C:/Users/user\\AppData\\Local\\Temp\\ersa-rec-zww2Oe` containing \
                     the word \"probe\"."
                        .into()
                ),
            }),
            &Event::UsageUpdated(UsageUpdated {
                // The turn's last API call: 32 in, 136 cache writes, 40001
                // cache reads, 75 out. The top-level counts sum both calls.
                context_tokens: Some(40_244),
                context_window: Some(1_000_000),
                cost_usd_total: Some(0.8216802500000001),
                turns: Some(1),
                turn_output_tokens: None,
                rate_limit: None,
            }),
            &Event::SessionState(SessionState {
                state: LifecycleState::Idle,
                reason: None
            }),
        ]
    );

    // Two turns: cost is the session's running total, as the CLI reports it.
    let costs: Vec<f64> = events(&fixture("07-stream-two-turns").raw_log())
        .into_iter()
        .filter_map(|e| match e {
            Event::UsageUpdated(u) => u.cost_usd_total,
            _ => None,
        })
        .collect();
    assert_eq!(costs, [0.77, 0.8826925]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R08
#[test]
fn rate_limit_event_projects_to_a_rate_limit_update() {
    let events = events(&fixture("11-stream-permission-prompt-tool-stdio").raw_log());
    let rate_limits: Vec<&RateLimit> = events
        .iter()
        .filter_map(|e| match e {
            Event::UsageUpdated(u) => u.rate_limit.as_ref(),
            _ => None,
        })
        .collect();
    assert_eq!(rate_limits.len(), 1);
    assert_eq!(rate_limits[0].status, "allowed");
    assert_eq!(
        rate_limits[0].resets_at.as_deref(),
        Some("2026-11-04T20:00:00Z")
    );
    assert_eq!(rate_limits[0].detail.as_deref(), Some("seven_day"));
}

/// The usage windows of every `usage.updated` a log projects to.
fn windows_reported(log: &[ersa_adapter::RawLine]) -> Vec<Option<Vec<UsageWindow>>> {
    events(log)
        .into_iter()
        .filter_map(|e| match e {
            Event::UsageUpdated(u) => u.rate_limit.map(|r| r.windows),
            _ => None,
        })
        .collect()
}

fn window(id: &str, label: &str, used: f64, resets_at: Option<&str>) -> UsageWindow {
    UsageWindow {
        id: id.into(),
        label: label.into(),
        used,
        resets_at: resets_at.map(Into::into),
    }
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R76
#[test]
fn a_recorded_rate_limit_event_reports_both_its_windows_in_order() {
    let reported = windows_reported(&fixture("11-stream-permission-prompt-tool-stdio").raw_log());
    // The share is `utilization` as the line gives it, from 0 to 1, never a
    // percent; Claude Desktop's names label the keys the adapter knows. The
    // recording carries the redactor's placeholder share, the same in every
    // window, since the login's real figures are its owner's.
    assert_eq!(
        reported,
        [Some(vec![
            window(
                "seven_day",
                "Weekly · all models",
                0.5,
                Some("2026-11-04T20:00:00Z")
            ),
            window(
                "seven_day_overage_included",
                "Weekly · Fable",
                0.5,
                Some("2026-11-04T20:00:00Z")
            ),
        ])]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R76
#[test]
fn windows_keep_the_lines_order_and_an_unknown_key_is_its_own_label() {
    // Out of alphabetical order on purpose, so a projection that sorts the
    // keys fails; `opus_week` is a key the adapter has no name for. A window
    // may carry a `status` and may lack `resetsAt`.
    let line = r#"{"type":"rate_limit_event","session_id":"s","uuid":"u","rate_limit_info":{"status":"allowed_warning","resetsAt":1793822400,"rateLimitType":"five_hour","unifiedWindows":{"seven_day":{"utilization":0.5,"resetsAt":1793822400,"status":"allowed"},"five_hour":{"utilization":1.2,"resetsAt":1793804400},"opus_week":{"utilization":0.25}}}}"#;
    assert_eq!(
        windows_reported(&log(&[(Backend, line)])),
        [Some(vec![
            window(
                "seven_day",
                "Weekly · all models",
                0.5,
                Some("2026-11-04T20:00:00Z")
            ),
            window(
                "five_hour",
                "5-hour limit",
                1.2,
                Some("2026-11-04T15:00:00Z")
            ),
            window("opus_week", "opus_week", 0.25, None),
        ])]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R76
#[test]
fn a_line_without_unified_windows_reports_no_windows() {
    let line = r#"{"type":"rate_limit_event","session_id":"s","uuid":"u","rate_limit_info":{"status":"allowed","resetsAt":1793822400,"rateLimitType":"seven_day"}}"#;
    assert_eq!(windows_reported(&log(&[(Backend, line)])), [None]);
    // An empty object is a report of no windows, which replaces the last list.
    let empty = line.replace(
        r#""rateLimitType":"seven_day""#,
        r#""rateLimitType":"seven_day","unifiedWindows":{}"#,
    );
    assert_eq!(windows_reported(&log(&[(Backend, &empty)])), [Some(vec![])]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R05
// verifies: PROTO-AGENT-EVENTS-R22
#[test]
fn authentication_failure_is_a_session_error_not_transcript_text() {
    let events = events(&fixture("00-not-logged-in").raw_log());
    assert!(!events.iter().any(|e| matches!(e, Event::AssistantText(_))));
    let errors: Vec<&ErrorEvent> = events
        .iter()
        .filter_map(|e| match e {
            Event::Error(e) => Some(e),
            _ => None,
        })
        .collect();
    assert_eq!(
        errors,
        [&ErrorEvent {
            code: ErrorCode::AuthenticationFailed,
            message: "Not logged in · Please run /login".into(),
            recoverable: true,
            action: Some(ErrorAction::LogIn),
        }]
    );
    // The turn still ends, as an error, without echoing the error as text.
    assert!(events.iter().any(|e| matches!(
        e,
        Event::TurnCompleted(TurnCompleted {
            outcome: TurnOutcome::Error,
            final_text: None,
            ..
        })
    )));
}

// A session Claude Code started in its minimal mode (`--bare`) fails its first
// message as if signed out, but signing in can't help: its `system/init` has
// none of `scratchpad_path`, `memory_paths` and `messaging_socket_path`
// (2.1.316/37-bare-mode).
// verifies: PROTO-CLAUDE-CODE-STREAM-R53
// verifies: PROTO-AGENT-EVENTS-R22
#[test]
fn a_session_started_in_minimal_mode_fails_with_its_own_reason_not_a_sign_in() {
    let events = events(&fixture("37-bare-mode").raw_log());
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
    // The words are the adapter's; the fields are the requirement.
    assert_eq!(error.code, ErrorCode::BackendError);
    assert!(!error.recoverable);
    assert_eq!(error.action, None);
    assert!(!error.message.is_empty());
}

/// The one `error` a log projects to.
fn only_error(log: &[ersa_adapter::RawLine]) -> ErrorEvent {
    let errors: Vec<ErrorEvent> = events(log)
        .into_iter()
        .filter_map(|e| match e {
            Event::Error(e) => Some(e),
            _ => None,
        })
        .collect();
    let [error] = errors.as_slice() else {
        panic!("expected one error, got {errors:?}");
    };
    error.clone()
}

// A signed-out user with auto-memory off lacks `scratchpad_path` and
// `memory_paths` but keeps `messaging_socket_path`: signing in helps them.
// verifies: PROTO-CLAUDE-CODE-STREAM-R53
// verifies: PROTO-AGENT-EVENTS-R22
#[test]
fn a_signed_out_user_with_auto_memory_off_is_asked_to_sign_in() {
    let error = only_error(&fixture("38-signed-out-no-auto-memory").raw_log());
    assert_eq!(error.code, ErrorCode::AuthenticationFailed);
    assert_eq!(error.action, Some(ErrorAction::LogIn));
}

// Any one of the three fields says the CLI did not start in minimal mode: the
// bare fixture with one of them put back fails as a sign-in failure.
// verifies: PROTO-CLAUDE-CODE-STREAM-R53
// verifies: PROTO-AGENT-EVENTS-R22
#[test]
fn any_one_of_the_three_fields_means_not_minimal_mode() {
    for field in ["scratchpad_path", "memory_paths", "messaging_socket_path"] {
        let mut log = fixture("37-bare-mode").raw_log();
        let init = log
            .iter_mut()
            .find(|l| l.line.contains(r#""subtype":"init""#))
            .expect("the fixture has a system/init");
        let mut value: Value = serde_json::from_str(&init.line).unwrap();
        value[field] = json!("C:/somewhere");
        init.line = value.to_string();

        let error = only_error(&log);
        assert_eq!(error.code, ErrorCode::AuthenticationFailed, "{field}");
        assert_eq!(error.action, Some(ErrorAction::LogIn), "{field}");
    }
}

const INIT_REQUEST: &str = r#"{"type":"control_request","request_id":"ersa-init-1","request":{"subtype":"initialize","hooks":{}}}"#;

fn init_response(version: &str) -> String {
    json!({
        "type": "control_response",
        "response": {
            "subtype": "success",
            "request_id": "ersa-init-1",
            "response": { "commands": [], "models": [], "claude_code_version": version }
        }
    })
    .to_string()
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R10
#[test]
fn a_cli_newer_than_tested_gets_a_warning_notice_and_the_session_continues() {
    let newer = init_response("2.2.0");
    let projected = events(&log(&[(Host, INIT_REQUEST), (Backend, &newer)]));
    assert_eq!(
        projected[1],
        Event::SessionNotice(SessionNotice {
            level: NoticeLevel::Warning,
            code: NoticeCode::BackendVersionUntested,
            message:
                "Claude Code 2.2.0 is newer than the newest version Ersa was tested with (2.1.330)."
                    .into(),
            pid: None,
        })
    );

    for version in ["2.1.330", "2.1.316", "2.1.302", "2.1.0"] {
        let tested = init_response(version);
        let projected = events(&log(&[(Host, INIT_REQUEST), (Backend, &tested)]));
        assert!(
            matches!(projected[1], Event::BackendPassthrough(ref p) if p.kind == "control_response/success"),
            "{version}: {projected:?}"
        );
    }
}

// The newest release recorded is within the tested range: its recordings,
// whose CLI answers its own version, carry no untested-version notice.
// verifies: PROTO-CLAUDE-CODE-STREAM-R10
#[test]
fn no_recording_of_the_newest_recorded_release_gets_the_untested_notice() {
    // The version folders, compared as numbers (`2.1.330` after `2.1.99`).
    let version = |name: &str| -> Vec<u64> {
        name.split('.')
            .map(|part| part.parse().unwrap_or(0))
            .collect()
    };
    let newest = fs::read_dir(common::fixtures_root())
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.is_dir())
        .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
        .max_by_key(|name| version(name))
        .unwrap();
    let recordings: Vec<_> = fixtures()
        .into_iter()
        .filter(|f| f.name.starts_with(&format!("{newest}/")))
        .collect();
    assert!(!recordings.is_empty(), "no recordings of {newest}");
    for fixture in recordings {
        let untested = events(&fixture.raw_log()).into_iter().find(|e| {
            matches!(e, Event::SessionNotice(n) if n.code == NoticeCode::BackendVersionUntested)
        });
        assert_eq!(untested, None, "{}", fixture.name);
    }
}

// verifies: PROTO-AGENT-EVENTS-R10
// verifies: PROTO-AGENT-EVENTS-R02
#[test]
fn a_line_that_cannot_be_projected_is_a_recoverable_error_and_projection_continues() {
    let events = events(&log(&[
        (Backend, "not json {"),
        // A modelled type whose fields do not fit.
        (Backend, r#"{"type":"rate_limit_event","uuid":"u"}"#),
        (Backend, r#"{"type":"keep_alive"}"#),
    ]));
    let summary: Vec<String> = events
        .iter()
        .map(|e| match e {
            Event::Error(e) => format!("error {:?} recoverable={}", e.code, e.recoverable),
            Event::BackendPassthrough(p) => {
                format!("passthrough {} {}", p.kind, p.payload.is_string())
            }
            other => other.type_name().to_string(),
        })
        .collect();
    assert_eq!(
        summary,
        [
            "error Protocol recoverable=true",
            "passthrough unparsed true",
            "error Protocol recoverable=true",
            "passthrough rate_limit_event false",
            "passthrough keep_alive false",
        ]
    );
    assert_eq!(
        events[1],
        Event::BackendPassthrough(BackendPassthrough {
            backend: "claude-code".into(),
            kind: "unparsed".into(),
            payload: Value::String("not json {".into()),
        })
    );
}

#[test]
fn a_prompt_the_cli_withdraws_is_decided_by_the_backend() {
    let fixture_lines = fixture("11-stream-permission-prompt-tool-stdio").stdout;
    let can_use_tool = &fixture_lines[4];
    let cancel =
        r#"{"type":"control_cancel_request","request_id":"1ddd13c0-dd2c-4061-a8a8-86574059182e"}"#;
    let events = events(&log(&[
        (Backend, can_use_tool),
        (Backend, cancel),
        (Backend, cancel),
    ]));
    let decided: Vec<&PermissionDecided> = events
        .iter()
        .filter_map(|e| match e {
            Event::PermissionDecided(d) => Some(d),
            _ => None,
        })
        .collect();
    assert_eq!(
        decided.len(),
        1,
        "a second cancel for the same id is only passed through"
    );
    assert_eq!(decided[0].behavior, PermissionBehavior::Deny);
    assert_eq!(decided[0].decided_by, DecidedBy::Backend);
}

#[test]
fn an_answer_that_applies_suggestions_names_their_indices() {
    let fixture_lines = fixture("11-stream-permission-prompt-tool-stdio").stdout;
    let can_use_tool = &fixture_lines[4];
    let answer = json!({
        "type": "control_response",
        "response": {
            "subtype": "success",
            "request_id": "1ddd13c0-dd2c-4061-a8a8-86574059182e",
            "response": {
                "behavior": "allow",
                "updatedInput": { "command": "echo probe > probe.txt" },
                "updatedPermissions": [{
                    "type": "addDirectories",
                    "directories": ["C:/Users/user\\AppData\\Local\\Temp\\ersa-rec-zww2Oe"],
                    "destination": "session"
                }]
            }
        }
    })
    .to_string();
    let events = events(&log(&[(Backend, can_use_tool), (Host, &answer)]));
    let decided = events
        .iter()
        .find_map(|e| match e {
            Event::PermissionDecided(d) => Some(d),
            _ => None,
        })
        .expect("decided");
    assert_eq!(decided.applied_suggestions, Some(vec![1]));
}

// ---------------------------------------------------------------------------
// Drift, interleaving, and unfinished work

/// A short summary of each event, for asserting sequences.
fn summary(events: &[Event]) -> Vec<String> {
    events
        .iter()
        .map(|e| match e {
            Event::TurnStarted(t) => format!("turn.started {} {:?}", t.turn, t.trigger),
            Event::TurnCompleted(t) => {
                format!("turn.completed {} {:?}", t.turn.unwrap(), t.outcome)
            }
            Event::SessionState(s) => format!("session.state {:?}", s.state),
            Event::AssistantText(t) => {
                format!("assistant.text {} {:?} {}", t.block_id, t.text, t.is_final)
            }
            Event::AssistantThinking(t) => {
                format!(
                    "assistant.thinking {} {:?} {}",
                    t.block_id, t.summary, t.is_final
                )
            }
            Event::PermissionDecided(d) => format!("permission.decided {}", d.request_id),
            Event::PermissionRequested(r) => format!("permission.requested {}", r.request_id),
            Event::Error(e) => format!("error {:?}", e.code),
            Event::BackendPassthrough(p) => format!("passthrough {}", p.kind),
            other => other.type_name().to_string(),
        })
        .collect()
}

const USER_MESSAGE: &str =
    r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"hi"}]}}"#;

// verifies: PROTO-AGENT-EVENTS-R10
#[test]
fn a_result_whose_shape_drifted_still_closes_the_turn() {
    // `usage` is gone, so the typed model cannot read it.
    let drifted = r#"{"type":"result","subtype":"success","is_error":false,"duration_ms":1200,"total_cost_usd":0.5,"session_id":"s","uuid":"u"}"#;
    let events = events(&log(&[
        (Host, USER_MESSAGE),
        (Backend, drifted),
        (Host, USER_MESSAGE),
    ]));
    assert_eq!(
        summary(&events),
        [
            "turn.started 1 User",
            "session.state Running",
            "user.message",
            "error Protocol",
            "turn.completed 1 Error",
            "usage.updated",
            "session.state Idle",
            "passthrough result/success",
            // The turn really closed: the next message starts turn 2.
            "turn.started 2 User",
            "session.state Running",
            "user.message",
        ]
    );
    let completed = events
        .iter()
        .find_map(|e| match e {
            Event::TurnCompleted(t) => Some(t),
            _ => None,
        })
        .unwrap();
    assert_eq!(completed.duration_ms, Some(1200));
    assert_eq!(completed.final_text, None);
    assert!(
        events
            .iter()
            .any(|e| matches!(e, Event::UsageUpdated(u) if u.cost_usd_total == Some(0.5)))
    );
}

// verifies: PROTO-AGENT-EVENTS-R10
#[test]
fn an_init_whose_shape_drifted_still_starts_the_session() {
    // `permissionMode` and `apiKeySource` are gone.
    let drifted = r#"{"type":"system","subtype":"init","session_id":"s","uuid":"u","claude_code_version":"2.1.302","model":"m","cwd":"C:/w","capabilities":["interrupt_receipt_v1"]}"#;
    let events = events(&log(&[(Host, USER_MESSAGE), (Backend, drifted)]));
    assert_eq!(
        summary(&events)[3..],
        [
            "error Protocol",
            "session.started",
            "passthrough system/init"
        ]
    );
    assert_eq!(
        events[4],
        Event::SessionStarted(SessionStarted {
            backend: "claude-code".into(),
            backend_version: "2.1.302".into(),
            model: "m".into(),
            cwd: "C:/w".into(),
            capabilities: vec!["interrupt_receipt_v1".into()],
            backend_session_id: Some("s".into()),
        })
    );
}

// verifies: PROTO-AGENT-EVENTS-R04
#[test]
fn a_can_use_tool_whose_shape_drifted_still_reaches_the_shelf() {
    // Null suggestions, a structured reason, and no `tool_use_id`.
    let drifted = json!({
        "type": "control_request",
        "request_id": "r-9",
        "request": {
            "subtype": "can_use_tool",
            "tool_name": "Bash",
            "input": { "command": "ls" },
            "permission_suggestions": null,
            "decision_reason": { "rule": "ask" },
            "default_to_no": true
        }
    })
    .to_string();
    let events = events(&log(&[(Backend, &drifted)]));
    let request = events
        .iter()
        .find_map(|e| match e {
            Event::PermissionRequested(r) => Some(r),
            _ => None,
        })
        .expect("a permission request");
    assert_eq!(request.request_id, "r-9");
    assert_eq!(request.tool_name, "Bash");
    assert_eq!(request.input["command"], "ls");
    assert!(request.suggestions.is_empty());
    assert!(request.flags.default_to_no);
    assert_eq!(
        request.reason,
        Some(PermissionReason {
            kind: "unspecified".into(),
            text: r#"{"rule":"ask"}"#.into(),
        })
    );
}

fn stream(parent: Option<&str>, event: Value) -> String {
    json!({ "type": "stream_event", "session_id": "s", "uuid": "u", "parent_tool_use_id": parent, "event": event })
        .to_string()
}

fn message_start(id: &str) -> Value {
    json!({ "type": "message_start", "message": { "id": id, "model": "m", "role": "assistant", "content": [] } })
}

fn text_delta(text: &str) -> Value {
    json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": text } })
}

// verifies: PROTO-AGENT-EVENTS-R07
// verifies: PROTO-CLAUDE-CODE-STREAM-R109
#[test]
fn a_subagents_stream_shows_nothing_and_leaves_the_main_agents_block_alone() {
    let events = events(&log(&[
        (Host, USER_MESSAGE),
        (Backend, &stream(None, message_start("main"))),
        (Backend, &stream(Some("toolu_sub"), message_start("sub"))),
        (Backend, &stream(None, text_delta("Hel"))),
        (Backend, &stream(Some("toolu_sub"), text_delta("Sub"))),
        (Backend, &stream(None, text_delta("lo"))),
    ]));
    let texts: Vec<String> = summary(&events)
        .into_iter()
        .filter(|s| s.starts_with("assistant.text"))
        .collect();
    assert_eq!(
        texts,
        [
            r#"assistant.text main/0 "Hel" false"#,
            r#"assistant.text main/0 "Hello" false"#,
        ]
    );
}

fn thinking_delta(text: &str) -> Value {
    json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "thinking_delta", "thinking": text } })
}

/// The types of the events the last of `lines` projects to.
fn types_of_last(lines: &[(ersa_adapter::Direction, &str)]) -> Vec<&'static str> {
    let last = lines.len() as u64 - 1;
    project(&log(lines))
        .iter()
        .filter(|(to, _)| *to == last)
        .map(|(_, p)| p.event.type_name())
        .collect()
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R109
#[test]
fn a_subagents_words_and_thinking_are_no_words_of_the_agents() {
    let reply = |parent: Option<&str>, block: Value| {
        json!({ "type": "assistant", "session_id": "s", "uuid": "u9", "parent_tool_use_id": parent,
            "message": { "id": "m9", "model": "m", "role": "assistant", "content": [block] } })
        .to_string()
    };
    let text = json!({ "type": "text", "text": "31 files" });
    let thought = json!({ "type": "thinking", "thinking": "Count them.", "signature": "" });
    let call =
        json!({ "type": "tool_use", "id": "toolu_2", "name": "Glob", "input": { "pattern": "*" } });

    for (block, shown) in [
        (&text, "assistant.text"),
        (&thought, "assistant.thinking"),
        (&call, "tool.requested"),
    ] {
        let own = reply(None, block.clone());
        assert_eq!(
            types_of_last(&[(Host, USER_MESSAGE), (Backend, &own)]),
            [shown]
        );
    }
    for block in [&text, &thought] {
        let subagents = reply(Some("toolu_1"), block.clone());
        assert_eq!(
            types_of_last(&[(Host, USER_MESSAGE), (Backend, &subagents)]),
            ["backend.passthrough"]
        );
    }
    // Its calls still show, inside the card of the call that started it.
    let subagents = reply(Some("toolu_1"), call);
    assert_eq!(
        types_of_last(&[(Host, USER_MESSAGE), (Backend, &subagents)]),
        ["tool.requested"]
    );

    // As they stream: the thinking's start and growth, and the text's growth.
    for event in [
        thinking_start(0),
        thinking_delta("Count"),
        text_delta("31 fi"),
    ] {
        let start = stream(Some("toolu_1"), message_start("sub"));
        let opened = stream(Some("toolu_1"), thinking_start(0));
        let line = stream(Some("toolu_1"), event);
        assert_eq!(
            types_of_last(&[
                (Host, USER_MESSAGE),
                (Backend, &start),
                (Backend, &opened),
                (Backend, &line)
            ]),
            ["backend.passthrough"]
        );
    }
}

// verifies: PROTO-AGENT-EVENTS-R07
// verifies: PROTO-CLAUDE-CODE-STREAM-R109
#[test]
fn blocks_still_streaming_when_the_turn_ends_are_finished() {
    let result = &fixture("11-stream-permission-prompt-tool-stdio").stdout[10];
    let projection = project(&log(&[
        (Host, USER_MESSAGE),
        (Backend, &stream(None, message_start("main"))),
        (Backend, &stream(None, text_delta("First"))),
        (Backend, &stream(Some("toolu_sub"), message_start("sub"))),
        (Backend, &stream(Some("toolu_sub"), text_delta("Sub"))),
        (Backend, &stream(None, message_start("later"))),
        (Backend, &stream(None, text_delta("Interrupted mid"))),
        // An interrupt or API error: no complete `assistant` lines, then the end.
        (Backend, result),
    ]));
    // Finished in the order their streams started, the subagent's not at all.
    let at_result: Vec<String> = projection
        .iter()
        .filter(|(to, _)| *to == 7)
        .map(|(_, p)| summary(std::slice::from_ref(&p.event)).remove(0))
        .collect();
    assert_eq!(
        at_result,
        [
            r#"assistant.text main/0 "First" true"#,
            r#"assistant.text later/0 "Interrupted mid" true"#,
            "turn.completed 1 Success",
            "usage.updated",
            "session.state Idle",
        ]
    );
}

fn thinking_start(index: u64) -> Value {
    json!({ "type": "content_block_start", "index": index, "content_block": { "type": "thinking", "thinking": "", "signature": "" } })
}

// verifies: PROTO-AGENT-EVENTS-R07
// verifies: FLOW-READ-TRANSCRIPT-R11
#[test]
fn thinking_shows_from_its_first_stream_event_and_ends_once() {
    // Every fixture's thinking block starts unfinished and ends once, on the
    // same block id as its complete `assistant` line.
    let mut streamed_blocks = 0;
    for fixture in fixtures() {
        let mut blocks: BTreeMap<String, Vec<bool>> = BTreeMap::new();
        for event in events(&fixture.raw_log()) {
            if let Event::AssistantThinking(thinking) = event {
                blocks
                    .entry(thinking.block_id)
                    .or_default()
                    .push(thinking.is_final);
            }
        }
        for (block_id, finals) in blocks {
            assert_eq!(
                finals.last(),
                Some(&true),
                "{}: {block_id} never ends",
                fixture.name
            );
            assert_eq!(
                finals.iter().filter(|f| **f).count(),
                1,
                "{}: {block_id}",
                fixture.name
            );
            if finals.first() == Some(&false) {
                streamed_blocks += 1;
            }
        }
    }
    assert!(streamed_blocks > 0, "no fixture streamed a thinking block");

    // Interrupted while thinking: no complete `assistant` line, then the end.
    let result = &fixture("11-stream-permission-prompt-tool-stdio").stdout[10];
    let summaries = summary(&events(&log(&[
        (Host, USER_MESSAGE),
        (Backend, &stream(None, message_start("main"))),
        (Backend, &stream(None, thinking_start(0))),
        (Backend, result),
    ])));
    let thinking: Vec<&String> = summaries
        .iter()
        .filter(|s| s.starts_with("assistant.thinking"))
        .collect();
    assert_eq!(
        thinking,
        [
            "assistant.thinking main/0 None false",
            "assistant.thinking main/0 None true"
        ]
    );
}

#[test]
fn the_session_stays_waiting_while_any_prompt_is_pending() {
    let ask = &fixture("11-stream-permission-prompt-tool-stdio").stdout[4];
    let second = ask.replace("1ddd13c0-dd2c-4061-a8a8-86574059182e", "second");
    let answer = |id: &str| {
        json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": id, "response": { "behavior": "deny", "message": "no" } }
        })
        .to_string()
    };
    let first_answer = answer("1ddd13c0-dd2c-4061-a8a8-86574059182e");
    let second_answer = answer("second");
    let events = events(&log(&[
        (Host, USER_MESSAGE),
        (Backend, ask),
        (Backend, &second),
        (Host, &first_answer),
        (Host, &second_answer),
    ]));
    assert_eq!(
        summary(&events)[3..],
        [
            "permission.requested 1ddd13c0-dd2c-4061-a8a8-86574059182e",
            "session.state WaitingUser",
            "permission.requested second",
            "session.state WaitingUser",
            // One answered, one still waiting: no `running` yet.
            "permission.decided 1ddd13c0-dd2c-4061-a8a8-86574059182e",
            "permission.decided second",
            "session.state Running",
        ]
    );
}

#[test]
fn a_message_queued_during_a_turn_gets_a_turn_of_its_own() {
    let out = fixture("07-stream-two-turns").stdout;
    let (init, result) = (&out[0], &out[5]);
    let events = events(&log(&[
        (Host, USER_MESSAGE),
        (Backend, init),
        // Sent while turn 1 runs: it joins turn 1 as a message...
        (Host, USER_MESSAGE),
        (Backend, result),
        // ...and the CLI's next `init` starts the turn that answers it.
        (Backend, init),
    ]));
    let turns: Vec<String> = summary(&events)
        .into_iter()
        .filter(|s| s.starts_with("turn."))
        .collect();
    assert_eq!(
        turns,
        [
            "turn.started 1 User",
            "turn.completed 1 Success",
            "turn.started 2 User"
        ]
    );
}

// verifies: PROTO-AGENT-EVENTS-R04
#[test]
fn a_can_use_tool_missing_its_tool_name_and_input_still_reaches_the_shelf() {
    let defective = json!({
        "type": "control_request",
        "request_id": "r-10",
        "request": { "subtype": "can_use_tool", "input": "not an object" }
    })
    .to_string();
    let events = events(&log(&[(Host, USER_MESSAGE), (Backend, &defective)]));
    assert_eq!(
        summary(&events)[3..],
        [
            "error Protocol",
            "permission.requested r-10",
            "session.state WaitingUser",
            "passthrough control_request/can_use_tool",
        ]
    );
    let Event::PermissionRequested(request) = &events[4] else {
        panic!("expected the request");
    };
    assert_eq!(request.tool_name, "unknown");
    assert!(request.input.is_empty());
}

#[test]
fn prompts_left_pending_when_a_turn_ends_are_settled_by_the_backend() {
    let out = fixture("11-stream-permission-prompt-tool-stdio").stdout;
    let (ask, result) = (&out[4], &out[10]);
    let late_answer = json!({
        "type": "control_response",
        "response": {
            "subtype": "success",
            "request_id": "1ddd13c0-dd2c-4061-a8a8-86574059182e",
            "response": { "behavior": "deny", "message": "too late" }
        }
    })
    .to_string();
    let events = events(&log(&[
        (Host, USER_MESSAGE),
        (Backend, ask),
        // The turn ends with the prompt unanswered and never withdrawn.
        (Backend, result),
        (Host, &late_answer),
    ]));
    assert_eq!(
        summary(&events)[3..],
        [
            "permission.requested 1ddd13c0-dd2c-4061-a8a8-86574059182e",
            "session.state WaitingUser",
            "permission.decided 1ddd13c0-dd2c-4061-a8a8-86574059182e",
            "turn.completed 1 Success",
            "usage.updated",
            "session.state Idle",
            // The late answer settles nothing and does not undo `idle`.
            "passthrough control_response/success",
        ]
    );
    assert!(matches!(
        &events[5],
        Event::PermissionDecided(d)
            if d.behavior == PermissionBehavior::Deny && d.decided_by == DecidedBy::Backend
    ));
}

/// The `turn_output_tokens` of each turn, in order: one list per turn.
fn turn_output_tokens(events: &[Event]) -> Vec<Vec<u64>> {
    let mut turns: Vec<Vec<u64>> = Vec::new();
    for event in events {
        match event {
            Event::TurnStarted(_) => turns.push(Vec::new()),
            Event::UsageUpdated(UsageUpdated {
                turn_output_tokens: Some(tokens),
                ..
            }) => turns
                .last_mut()
                .expect("a count outside a turn")
                .push(*tokens),
            _ => {}
        }
    }
    turns
}

// verifies: PROTO-AGENT-EVENTS-R17
#[test]
fn each_line_reporting_output_usage_projects_the_turns_output_tokens_so_far() {
    // Three turns with partial messages. Turns 2 and 3 each make two API
    // calls around a tool use, and each message's count arrives twice: an
    // early one on its `assistant` line (16), the final one on the later
    // `message_delta` (84).
    let fixture = fixture("00-session-tools");
    let events = events(&fixture.raw_log());
    assert_eq!(
        turn_output_tokens(&events),
        [vec![4, 4], vec![16, 84, 87, 87], vec![16, 84, 90, 90]]
    );

    // Each turn's last count is what the CLI's own `result` says the turn
    // generated, so no message was counted twice or missed.
    let results: Vec<u64> = fixture
        .stdout
        .iter()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|v| v["type"] == "result")
        .map(|v| v["usage"]["output_tokens"].as_u64().unwrap())
        .collect();
    let last: Vec<u64> = turn_output_tokens(&events)
        .iter()
        .map(|t| *t.last().unwrap())
        .collect();
    assert_eq!(last, results);

    // A synthetic message (a failed login, a local command's output) made no
    // API call, so it gives no count.
    for name in ["00-not-logged-in", "03-local-command"] {
        let synthetic = common::events(&common::fixture(name).raw_log());
        assert_eq!(
            turn_output_tokens(&synthetic),
            [Vec::<u64>::new()],
            "{name}"
        );
    }

    // Only the count and the line's context in use (PROTO-CLAUDE-CODE-STREAM-R71)
    // ride on these events, and the `result` line's usage carries no count:
    // it belongs to the running turn.
    for event in &events {
        if let Event::UsageUpdated(usage) = event
            && usage.turn_output_tokens.is_some()
        {
            assert_eq!(
                usage,
                &UsageUpdated {
                    turn_output_tokens: usage.turn_output_tokens,
                    context_tokens: usage.context_tokens,
                    ..UsageUpdated::default()
                }
            );
        }
    }
}

// verifies: PROTO-AGENT-EVENTS-R17
#[test]
fn the_turns_output_tokens_never_decrease_and_start_again_each_turn() {
    let delta = |id: &str, tokens: u64| {
        json!({
            "type": "stream_event",
            "session_id": "s",
            "uuid": format!("d-{id}-{tokens}"),
            "api_message_id": id,
            "event": { "type": "message_delta", "delta": {}, "usage": { "output_tokens": tokens } }
        })
        .to_string()
    };
    let reply = |id: &str, tokens: u64| {
        json!({
            "type": "assistant",
            "session_id": "s",
            "uuid": format!("u-{id}-{tokens}"),
            "message": {
                "id": id, "model": "m", "role": "assistant",
                "content": [{ "type": "text", "text": "x" }],
                "usage": { "output_tokens": tokens }
            }
        })
        .to_string()
    };
    let result = json!({
        "type": "result", "subtype": "success", "is_error": false, "duration_ms": 1,
        "usage": { "output_tokens": 0 }
    })
    .to_string();
    let lines = [
        (Host, USER_MESSAGE.to_string()),
        (Backend, delta("m1", 50)),
        // An earlier count for m1 arriving late lowers nothing.
        (Backend, reply("m1", 10)),
        (Backend, reply("m2", 5)),
        (Backend, delta("m2", 7)),
        (Backend, result.clone()),
        // A stray count between turns opens no turn and counts toward none.
        (Backend, delta("m9", 99)),
        (Host, USER_MESSAGE.to_string()),
        // The same message id in a later turn is a new count.
        (Backend, delta("m1", 3)),
        // Absurd counts saturate rather than wrap.
        (Backend, delta("m3", u64::MAX)),
    ];
    let entries: Vec<(ersa_adapter::Direction, &str)> =
        lines.iter().map(|(d, l)| (*d, l.as_str())).collect();
    let events = events(&log(&entries));
    assert_eq!(
        turn_output_tokens(&events),
        [vec![50, 50, 55, 57], vec![3, u64::MAX]]
    );
    let started = events
        .iter()
        .filter(|e| matches!(e, Event::TurnStarted(_)))
        .count();
    assert_eq!(started, 2);
}

// ---------------------------------------------------------------------------
// Questions (PROTO-CLAUDE-CODE-STREAM, Questions), on the 2.1.316 recordings:
// the CLI asks three questions (single choice, multi-select, single choice)
// and the host answers, declines, or interrupts.

const ANSWERED_ID: &str = "0b943641-f720-4e34-be39-211ee791e85a";
const INTERRUPTED_ID: &str = "df763cc1-4136-4a49-873a-296881a62e00";
const DECLINED_ID: &str = "d7df0a3d-44a7-4570-a8fe-eb171fd6e8c8";

fn option(id: &str, label: &str, description: &str) -> QuestionOption {
    QuestionOption {
        id: id.into(),
        label: label.into(),
        description: Some(description.into()),
    }
}

fn question(
    id: &str,
    text: &str,
    header: &str,
    options: Vec<QuestionOption>,
    multi_select: bool,
) -> Question {
    Question {
        id: id.into(),
        text: text.into(),
        header: Some(header.into()),
        options: Some(options),
        multi_select,
        takes_text: true,
    }
}

fn the_question(events: &[Event]) -> &QuestionAsked {
    let asked: Vec<&QuestionAsked> = events
        .iter()
        .filter_map(|e| match e {
            Event::QuestionAsked(q) => Some(q),
            _ => None,
        })
        .collect();
    assert_eq!(asked.len(), 1, "one question.asked");
    asked[0]
}

fn the_answer(events: &[Event]) -> &QuestionAnswered {
    let answered: Vec<&QuestionAnswered> = events
        .iter()
        .filter_map(|e| match e {
            Event::QuestionAnswered(a) => Some(a),
            _ => None,
        })
        .collect();
    assert_eq!(answered.len(), 1, "one question.answered");
    answered[0]
}

fn no_permission_events(events: &[Event]) {
    assert!(
        !events.iter().any(|e| matches!(
            e,
            Event::PermissionRequested(_) | Event::PermissionDecided(_)
        )),
        "a question is not a permission request"
    );
}

/// The state the session moves to right after the first event `wanted` matches.
fn state_after(events: &[Event], wanted: &dyn Fn(&Event) -> bool) -> LifecycleState {
    let at = events.iter().position(wanted).expect("the event");
    match &events[at + 1] {
        Event::SessionState(s) => s.state,
        other => panic!("expected a session.state after it, got {other:?}"),
    }
}

// verifies: PROTO-AGENT-EVENTS-R18
// verifies: PROTO-CLAUDE-CODE-STREAM-R30
#[test]
fn the_question_tool_projects_to_one_question_and_no_permission_request() {
    let events = events(&fixture("2.1.316/07-question-answer").raw_log());
    no_permission_events(&events);
    assert_eq!(
        *the_question(&events),
        QuestionAsked {
            request_id: ANSWERED_ID.into(),
            questions: vec![
                question(
                    "0",
                    "Which color do you want?",
                    "Color",
                    vec![
                        option("0", "Red", "Warm color"),
                        option("1", "Blue", "Cool color")
                    ],
                    false,
                ),
                question(
                    "1",
                    "Which fruits do you want?",
                    "Fruits",
                    vec![
                        option("0", "Apple", "Crisp"),
                        option("1", "Pear", "Juicy"),
                        option("2", "Plum", "Tart"),
                    ],
                    true,
                ),
                question(
                    "2",
                    "Which name do you want?",
                    "Name",
                    vec![option("0", "Ann", "Short"), option("1", "Bob", "Simple")],
                    false,
                ),
            ],
        }
    );
    assert_eq!(
        state_after(&events, &|e| matches!(e, Event::QuestionAsked(_))),
        LifecycleState::WaitingUser
    );
}

// verifies: PROTO-AGENT-EVENTS-R19
#[test]
fn the_hosts_answer_projects_to_the_answers_by_question_and_option_id() {
    let events = events(&fixture("2.1.316/07-question-answer").raw_log());
    no_permission_events(&events);
    assert_eq!(
        *the_answer(&events),
        QuestionAnswered {
            request_id: ANSWERED_ID.into(),
            answers: vec![
                // "Blue": the second option.
                Answer {
                    id: "0".into(),
                    value: AnswerValue::One("1".into()),
                    own_words: false,
                },
                // "Apple, Pear": the first two options.
                Answer {
                    id: "1".into(),
                    value: AnswerValue::Many(vec!["0".into(), "1".into()]),
                    own_words: false,
                },
                // No option has this label: the user's own words.
                Answer {
                    id: "2".into(),
                    value: AnswerValue::One("Carol, from my own words".into()),
                    own_words: true,
                },
            ],
            declined: false,
            answered_by: AnsweredBy::User,
        }
    );
    assert_eq!(
        state_after(&events, &|e| matches!(e, Event::QuestionAnswered(_))),
        LifecycleState::Running
    );
}

// verifies: PROTO-AGENT-EVENTS-R19
#[test]
fn a_declined_question_projects_as_declined_with_no_answers() {
    let events = events(&fixture("2.1.316/09-question-deny").raw_log());
    no_permission_events(&events);
    assert_eq!(the_question(&events).request_id, DECLINED_ID);
    assert_eq!(
        *the_answer(&events),
        QuestionAnswered {
            request_id: DECLINED_ID.into(),
            answers: Vec::new(),
            declined: true,
            answered_by: AnsweredBy::User,
        }
    );
}

// verifies: PROTO-AGENT-EVENTS-R19
#[test]
fn a_question_the_cli_withdraws_after_an_interrupt_is_answered_by_the_backend() {
    let events = events(&fixture("2.1.316/08-question-interrupt").raw_log());
    no_permission_events(&events);
    assert_eq!(the_question(&events).request_id, INTERRUPTED_ID);
    assert_eq!(
        *the_answer(&events),
        QuestionAnswered {
            request_id: INTERRUPTED_ID.into(),
            answers: Vec::new(),
            declined: false,
            answered_by: AnsweredBy::Backend,
        }
    );
    let outcome = events
        .iter()
        .find_map(|e| match e {
            Event::TurnCompleted(t) => Some(t.outcome),
            _ => None,
        })
        .expect("the turn ends");
    assert_eq!(outcome, TurnOutcome::Interrupted);
}

// verifies: PROTO-AGENT-EVENTS-R19
#[test]
fn a_question_left_unanswered_when_the_turn_ends_is_answered_by_the_backend() {
    let out = fixture("2.1.316/07-question-answer").stdout;
    // The request, then the turn's `result` with nothing in between.
    let (ask, result) = (&out[3], &out[12]);
    let events = events(&log(&[
        (Host, USER_MESSAGE),
        (Backend, ask),
        (Backend, result),
    ]));
    no_permission_events(&events);
    assert_eq!(
        *the_answer(&events),
        QuestionAnswered {
            request_id: ANSWERED_ID.into(),
            answers: Vec::new(),
            declined: false,
            answered_by: AnsweredBy::Backend,
        }
    );
    let position = |wanted: &dyn Fn(&Event) -> bool| events.iter().position(wanted).unwrap();
    assert!(
        position(&|e| matches!(e, Event::QuestionAnswered(_)))
            < position(&|e| matches!(e, Event::TurnCompleted(_)))
    );
}

#[test]
fn questions_sharing_one_text_share_its_answer() {
    let request = json!({
        "type": "control_request",
        "request_id": "q",
        "request": {
            "subtype": "can_use_tool",
            "tool_name": "AskUserQuestion",
            "input": { "questions": [
                { "question": "Which?", "options": [{ "label": "A" }, { "label": "B" }], "multiSelect": false },
                { "question": "Which?", "options": [{ "label": "B" }, { "label": "A" }], "multiSelect": true }
            ] }
        }
    })
    .to_string();
    let answer = json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": "q", "response": {
            "behavior": "allow",
            "updatedInput": { "questions": [], "answers": { "Which?": "A", "Nobody asked?": "x" } }
        } }
    })
    .to_string();
    let events = events(&log(&[
        (Host, USER_MESSAGE),
        (Backend, &request),
        (Host, &answer),
    ]));
    let answers: Vec<(&str, &AnswerValue)> = the_answer(&events)
        .answers
        .iter()
        .map(|a| (a.id.as_str(), &a.value))
        .collect();
    // Each question reads the value against its own options; the key that
    // names no question is left out.
    assert_eq!(
        answers,
        [
            ("0", &AnswerValue::One("0".into())),
            ("1", &AnswerValue::Many(vec!["1".into()])),
        ]
    );
}

// verifies: PROTO-AGENT-EVENTS-R10
#[test]
fn a_question_without_questions_still_reaches_the_user_with_an_error() {
    let request = json!({
        "type": "control_request",
        "request_id": "q",
        "request": { "subtype": "can_use_tool", "tool_name": "AskUserQuestion", "input": {} }
    })
    .to_string();
    let events = events(&log(&[(Host, USER_MESSAGE), (Backend, &request)]));
    assert_eq!(
        summary(&events),
        [
            "turn.started 1 User",
            "session.state Running",
            "user.message",
            "error Protocol",
            "question.asked",
            "session.state WaitingUser",
            "passthrough control_request/can_use_tool",
        ]
    );
    assert!(the_question(&events).questions.is_empty());
}

/// The `tool.requested` events a fixture's live stream projects, by tool name.
fn tool_requests(fixture_name: &str) -> Vec<ToolRequested> {
    events(&fixture(fixture_name).raw_log())
        .into_iter()
        .filter_map(|event| match event {
            Event::ToolRequested(request) => Some(request),
            _ => None,
        })
        .collect()
}

fn the_request<'a>(requests: &'a [ToolRequested], name: &str) -> &'a ToolRequested {
    let mut named = requests.iter().filter(|r| r.name == name);
    let request = named.next().unwrap_or_else(|| panic!("no {name} call"));
    assert!(named.next().is_none(), "more than one {name} call");
    request
}

// Recorded on 2.1.316: each tool in Tool targets and edits that the CLI
// offers, and the tools its deferred ones load through.
// verifies: PROTO-CLAUDE-CODE-STREAM-R48
// verifies: PROTO-AGENT-EVENTS-R20
// verifies: PROTO-AGENT-EVENTS-R21
// verifies: PROTO-AGENT-EVENTS-R23
#[test]
fn recorded_tool_calls_carry_the_target_and_edits_the_table_gives() {
    const SCRATCH: &str = r"C:/Users/user\AppData\Local\Temp";
    let edit = |path: &str, old: Option<&str>, new: &str| FileEdit {
        path: path.into(),
        old_text: old.map(Into::into),
        new_text: new.into(),
        every_occurrence: false,
    };

    let requests = tool_requests("2.1.316/28-tool-edit");
    let notes = format!(r"{SCRATCH}\ersa-rec-tEzd1M\NOTES.md");
    let call = the_request(&requests, "Edit");
    assert_eq!(call.target.as_deref(), Some(notes.as_str()));
    assert_eq!(
        call.edits,
        Some(vec![edit(
            &notes,
            Some("Notes for the scratch repository."),
            "Notes, edited."
        )])
    );

    // A whole file written: no replaced text.
    let requests = tool_requests("2.1.316/29-tool-write");
    let hello = format!(r"{SCRATCH}\ersa-rec-QII59F\hello.txt");
    let call = the_request(&requests, "Write");
    assert_eq!(call.target.as_deref(), Some(hello.as_str()));
    assert_eq!(call.edits, Some(vec![edit(&hello, None, "Hello\nWorld\n")]));

    // An Edit with `replace_all` true: one edit, made everywhere.
    let requests = tool_requests("2.1.316/36-tool-edit-replace-all");
    let notes = format!(r"{SCRATCH}\ersa-rec-o32uKM\NOTES.md");
    let call = the_request(&requests, "Edit");
    assert_eq!(call.target.as_deref(), Some(notes.as_str()));
    assert_eq!(
        call.edits,
        Some(vec![FileEdit {
            every_occurrence: true,
            ..edit(&notes, Some("scratch"), "draft")
        }])
    );

    // NotebookEdit edits cells, not text: a target and no edits. ToolSearch
    // loads the deferred tool first, and targets its query.
    let requests = tool_requests("2.1.316/30-tool-notebook-edit");
    let notebook = format!(r"{SCRATCH}\ersa-rec-9CpFGX\nb.ipynb");
    let call = the_request(&requests, "NotebookEdit");
    assert_eq!(call.target.as_deref(), Some(notebook.as_str()));
    assert_eq!(call.edits, None);
    let call = the_request(&requests, "Read");
    assert_eq!(
        (call.target.as_deref(), &call.edits),
        (Some(notebook.as_str()), &None)
    );
    let call = the_request(&requests, "ToolSearch");
    assert_eq!(
        (call.target.as_deref(), &call.edits),
        (Some("select:NotebookEdit"), &None)
    );

    let requests = tool_requests("2.1.316/00-session-tools");
    let call = the_request(&requests, "Read");
    let readme = format!(r"{SCRATCH}\ersa-rec-m4YrBk\README.md");
    assert_eq!(
        (call.target.as_deref(), &call.edits),
        (Some(readme.as_str()), &None)
    );

    for (fixture_name, tool, target) in [
        ("2.1.316/31-tool-grep", "Grep", "scratch"),
        ("2.1.316/32-tool-glob", "Glob", "*.md"),
        (
            "2.1.316/33-tool-web-search",
            "WebSearch",
            "Tauri 2 release notes",
        ),
        (
            "2.1.302/05-bash-write-default",
            "Bash",
            "echo probe > probe.txt",
        ),
        (
            "2.1.316/33-tool-web-search",
            "ToolSearch",
            "select:WebSearch",
        ),
        (
            "2.1.316/35-tool-powershell",
            "PowerShell",
            "Get-ChildItem -Name",
        ),
        // The CLI lists `Task` in `system/init` but names the call `Agent`.
        ("2.1.316/34-tool-agent", "Agent", "Count files"),
        // The subagent's own call, inside the Agent call.
        ("2.1.316/34-tool-agent", "Glob", "*"),
    ] {
        let requests = tool_requests(fixture_name);
        let call = the_request(&requests, tool);
        assert_eq!(call.target.as_deref(), Some(target), "{fixture_name}");
        assert_eq!(call.edits, None, "{fixture_name}");
    }
}

// Recorded on 2.1.316: every call to a tool in Tool targets and edits says
// the kind its tool gives its target, including a subagent's own call.
// verifies: PROTO-CLAUDE-CODE-STREAM-R61
// verifies: PROTO-AGENT-EVENTS-R26
#[test]
fn recorded_tool_calls_say_what_kind_their_target_is() {
    let kind_of = |tool: &str| match tool {
        "Read" | "Write" | "Edit" | "NotebookEdit" => TargetKind::Path,
        "Bash" | "PowerShell" => TargetKind::Command,
        "Grep" | "Glob" | "WebSearch" | "ToolSearch" => TargetKind::Search,
        "Agent" => TargetKind::Task,
        other => panic!("{other} is not a recorded tool of the table"),
    };
    let mut seen = std::collections::BTreeSet::new();
    for fixture_name in [
        "2.1.316/00-session-tools",
        "2.1.316/28-tool-edit",
        "2.1.316/29-tool-write",
        "2.1.316/30-tool-notebook-edit",
        "2.1.316/31-tool-grep",
        "2.1.316/32-tool-glob",
        "2.1.316/33-tool-web-search",
        "2.1.316/34-tool-agent",
        "2.1.316/35-tool-powershell",
        "2.1.316/36-tool-edit-replace-all",
    ] {
        for call in tool_requests(fixture_name) {
            assert!(
                call.target.is_some(),
                "{fixture_name}: {} has no target",
                call.name
            );
            assert_eq!(
                call.target_kind,
                Some(kind_of(&call.name)),
                "{fixture_name}: {}",
                call.name
            );
            seen.insert(call.name.clone());
        }
    }
    // Every tool the CLI was recorded with appears, so a fixture that stops
    // carrying one is noticed.
    let expected: std::collections::BTreeSet<String> = [
        "Read",
        "Write",
        "Edit",
        "NotebookEdit",
        "Bash",
        "PowerShell",
        "Grep",
        "Glob",
        "WebSearch",
        "ToolSearch",
        "Agent",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    assert_eq!(seen, expected);
}

// ---------------------------------------------------------------------------
// Messages written during a turn (PROTO-CLAUDE-CODE-STREAM, Sequencing)

/// The turn boundaries, states and user messages of a projection, each with
/// the raw line it was projected at.
fn turns_and_messages(lines: &[ersa_adapter::RawLine]) -> Vec<(u64, String)> {
    project(lines)
        .into_iter()
        .filter_map(|(at, projected)| {
            let what = match projected.event {
                Event::TurnStarted(t) => format!("turn.started {}", t.turn),
                Event::TurnCompleted(t) => format!("turn.completed {}", t.turn.unwrap()),
                Event::SessionState(s) => format!("session.state {:?}", s.state),
                Event::UserMessage(m) => format!("user.message {}", m.text),
                _ => return None,
            };
            Some((at, what))
        })
        .collect()
}

/// The raw line index of each echo of a host message.
fn echoes(lines: &[ersa_adapter::RawLine]) -> Vec<u64> {
    lines
        .iter()
        .filter(|line| line.line.contains(r#""isReplay":true"#))
        .map(|line| line.index)
        .collect()
}

fn without_lines(sequence: Vec<(u64, String)>) -> Vec<String> {
    sequence.into_iter().map(|(_, what)| what).collect()
}

/// The projector's count of waiting messages after each raw line that
/// changes it, as `(line, count)`.
fn waiting_counts(lines: &[ersa_adapter::RawLine]) -> Vec<(u64, u32)> {
    let mut projector = ersa_adapter_claude::ClaudeProjector::new();
    let mut counts = Vec::new();
    let mut last = 0;
    for line in lines {
        ersa_adapter::Projector::project(&mut projector, line);
        let now = ersa_adapter::Projector::waiting(&projector);
        if now != last {
            counts.push((line.index, now));
            last = now;
        }
    }
    counts
}

/// The raw line index of each host user message.
fn host_messages(lines: &[ersa_adapter::RawLine]) -> Vec<u64> {
    lines
        .iter()
        .filter(|line| line.dir == Host && line.line.contains(r#""type":"user""#))
        .map(|line| line.index)
        .collect()
}

const ESSAY: &str = "user.message Write an essay of about 400 words on the history of lighthouses. Do not use any tools.";
const READ_THRICE: &str = "user.message Use the Read tool to read README.md. After that, read it \
     again with the Read tool. After that, read it a third time with the Read tool. Do these one \
     at a time, one tool call per reply, then say done.";

// verifies: PROTO-CLAUDE-CODE-STREAM-R63
// verifies: PROTO-CLAUDE-CODE-STREAM-R64
// verifies: PROTO-CLAUDE-CODE-STREAM-R67
#[test]
fn messages_written_during_a_turn_open_the_next_turn_when_the_cli_echoes_them() {
    // Fixture 53: two messages written while the first turn runs. The CLI
    // takes them into the next turn together and echoes them as one
    // message, as its record keeps them.
    let lines = fixture("53-replay-two-messages-during-turn").raw_log();
    let sequence = turns_and_messages(&lines);
    assert_eq!(
        without_lines(sequence.clone()),
        [
            "turn.started 1",
            "session.state Running",
            ESSAY,
            "turn.completed 1",
            // They wait in the CLI, so the session is still working (R44).
            "session.state Running",
            "turn.started 2",
            "session.state Running",
            // Not joined to the turn that was running when written (R43).
            "user.message Now reply with the single word: second\n\nNow reply with the single word: third",
            "turn.completed 2",
            "session.state Idle",
        ]
    );
    // Projected at the CLI's echo, which comes after the first message's.
    let joined = sequence
        .iter()
        .find(|(_, what)| what.ends_with("third"))
        .unwrap();
    assert_eq!(joined.0, echoes(&lines)[1]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R63
// verifies: PROTO-CLAUDE-CODE-STREAM-R67
#[test]
fn a_message_a_turn_that_uses_tools_takes_in_joins_it_where_the_cli_echoes_it() {
    // Fixture 52: written while the turn's first tool call ran, the message
    // reaches the model at the turn's next call, and no turn of its own
    // follows. The CLI echoes it there.
    let lines = fixture("52-replay-message-during-tool-turn").raw_log();
    let sequence = turns_and_messages(&lines);
    assert_eq!(
        without_lines(sequence.clone()),
        [
            "turn.started 1",
            "session.state Running",
            READ_THRICE,
            "user.message Now reply with the single word: second",
            "turn.completed 1",
            // Nothing waits once the turn has taken it in.
            "session.state Idle",
        ]
    );
    let second = sequence
        .iter()
        .find(|(_, what)| what.ends_with("second"))
        .unwrap();
    assert_eq!(second.0, echoes(&lines)[1]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R67
#[test]
fn an_interrupted_turn_with_a_message_waiting_leaves_the_session_working() {
    // Fixture 54: interrupting ends only the running turn; the waiting
    // message then runs as the next.
    let sequence = without_lines(turns_and_messages(
        &fixture("24-interrupt-with-waiting").raw_log(),
    ));
    let completed = sequence
        .iter()
        .position(|what| what == "turn.completed 1")
        .unwrap();
    assert_eq!(
        sequence[completed + 1..],
        [
            "session.state Running",
            "turn.started 2",
            "session.state Running",
            "user.message Now reply with the single word: second",
            "turn.completed 2",
            "session.state Idle",
        ]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R68
#[test]
fn the_count_of_waiting_messages_follows_the_handovers_and_the_echoes() {
    // Fixture 53: each message written during the turn waits until the CLI
    // takes them all in at once; the message that opened the first turn
    // never waited.
    let lines = fixture("53-replay-two-messages-during-turn").raw_log();
    let (sent, echoed) = (host_messages(&lines), echoes(&lines));
    assert_eq!(
        waiting_counts(&lines),
        [(sent[1], 1), (sent[2], 2), (echoed[1], 0)]
    );
    // Fixture 52: taken into the running turn at its echo.
    let lines = fixture("52-replay-message-during-tool-turn").raw_log();
    let (sent, echoed) = (host_messages(&lines), echoes(&lines));
    assert_eq!(waiting_counts(&lines), [(sent[1], 1), (echoed[1], 0)]);
}

fn user_text(text: &str) -> String {
    json!({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text}]}})
        .to_string()
}

fn echo_of(text: &str, uuid: &str) -> String {
    echo_of_blocks(&[text], uuid)
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R65
// verifies: PROTO-CLAUDE-CODE-STREAM-R68
#[test]
fn the_echo_of_a_message_that_opened_its_turn_does_not_take_in_one_waiting() {
    // The first message's echo can come after a second was written: it
    // repeats the first, which already shows, and the second still waits.
    let out = fixture("07-stream-two-turns").stdout;
    let (init, result) = (&out[0], &out[5]);
    let (first, second) = (user_text("one"), user_text("two"));
    let lines = log(&[
        (Host, &first),
        (Backend, init),
        (Host, &second),
        (Backend, &echo_of("one", "u-1")),
        (Backend, result),
        (Backend, init),
        (Backend, &echo_of("two", "u-2")),
    ]);
    assert_eq!(waiting_counts(&lines), [(2, 1), (6, 0)]);
    assert_eq!(
        without_lines(turns_and_messages(&lines)),
        [
            "turn.started 1",
            "session.state Running",
            "user.message one",
            "turn.completed 1",
            "session.state Running",
            "turn.started 2",
            "session.state Running",
            "user.message two",
        ]
    );
}

fn echo_of_blocks(texts: &[&str], uuid: &str) -> String {
    let content: Vec<Value> = texts
        .iter()
        .map(|text| json!({"type": "text", "text": text}))
        .collect();
    json!({
        "type": "user",
        "message": {"role": "user", "content": content},
        "isReplay": true,
        "uuid": uuid,
        "session_id": "s",
        "parent_tool_use_id": null,
    })
    .to_string()
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R65
// verifies: PROTO-CLAUDE-CODE-STREAM-R67
// verifies: PROTO-CLAUDE-CODE-STREAM-R68
#[test]
fn a_message_taken_in_with_one_that_opened_its_turn_is_still_shown() {
    // Written a moment after a message to an idle CLI, before the CLI took
    // that one in: the CLI takes both into the turn and echoes them joined,
    // the first's blocks first (as fixture 53 joins two).
    let out = fixture("07-stream-two-turns").stdout;
    let (init, result) = (&out[0], &out[5]);
    let (first, second) = (user_text("one"), user_text("two"));
    let lines = log(&[
        (Host, &first),
        (Host, &second),
        (Backend, init),
        (Backend, &echo_of_blocks(&["one\n", "two"], "u-1")),
        (Backend, result),
    ]);
    assert_eq!(waiting_counts(&lines), [(1, 1), (3, 0)]);
    assert_eq!(
        without_lines(turns_and_messages(&lines)),
        [
            "turn.started 1",
            "session.state Running",
            "user.message one",
            "user.message two",
            "turn.completed 1",
            "session.state Idle",
        ]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R66
// verifies: PROTO-CLAUDE-CODE-STREAM-R67
// verifies: PROTO-CLAUDE-CODE-STREAM-R68
#[test]
fn a_local_commands_output_marked_as_an_echo_takes_in_no_waiting_message() {
    // The CLI marks a model change's output as an echo too (fixture 26,
    // mid-turn). It repeats no host message, so the message waiting still
    // waits, and shows at its own echo.
    let model_changed = fixture("26-controls-during-turn").stdout[6].clone();
    assert!(
        model_changed.contains(r#""isReplay":true"#)
            && model_changed.contains("local-command-stdout")
    );
    let out = fixture("07-stream-two-turns").stdout;
    let (init, result) = (&out[0], &out[5]);
    let (first, second) = (user_text("one"), user_text("two"));
    let lines = log(&[
        (Host, &first),
        (Backend, init),
        (Backend, &echo_of("one", "u-1")),
        (Host, &second),
        (Backend, &model_changed),
        (Backend, result),
        (Backend, init),
        (Backend, &echo_of("two", "u-2")),
        (Backend, result),
    ]);
    assert_eq!(waiting_counts(&lines), [(3, 1), (7, 0)]);
    assert_eq!(
        without_lines(turns_and_messages(&lines)),
        [
            "turn.started 1",
            "session.state Running",
            "user.message one",
            "turn.completed 1",
            "session.state Running",
            "turn.started 2",
            "session.state Running",
            "user.message two",
            "turn.completed 2",
            "session.state Idle",
        ]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R66
// verifies: PROTO-CLAUDE-CODE-STREAM-R68
#[test]
fn a_local_commands_output_before_an_idle_messages_echo_leaves_its_match_alone() {
    // The model-change output arrives before the echo that takes in "one"
    // and "two" together: it repeats neither, so "one" is still the
    // message the joined echo starts with, and "two" shows from its rest.
    let model_changed = fixture("26-controls-during-turn").stdout[6].clone();
    let out = fixture("07-stream-two-turns").stdout;
    let (init, result) = (&out[0], &out[5]);
    let (first, second) = (user_text("one"), user_text("two"));
    let lines = log(&[
        (Host, &first),
        (Host, &second),
        (Backend, init),
        (Backend, &model_changed),
        (Backend, &echo_of_blocks(&["one\n", "two"], "u-1")),
        (Backend, result),
    ]);
    assert_eq!(waiting_counts(&lines), [(1, 1), (4, 0)]);
    let messages: Vec<String> = without_lines(turns_and_messages(&lines))
        .into_iter()
        .filter(|what| what.starts_with("user.message"))
        .collect();
    assert_eq!(messages, ["user.message one", "user.message two"]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R65
// verifies: PROTO-CLAUDE-CODE-STREAM-R67
#[test]
fn a_command_echoed_only_as_its_output_does_not_hold_up_later_echoes() {
    // `/compact` written to an idle CLI comes back only as its output
    // (fixture 27), never as itself. After its turn, a message written to
    // the idle CLI and one written a moment later are still matched.
    let compacted = fixture("27-compact-between-turns").stdout[17].clone();
    assert!(compacted.contains(r#""isReplay":true"#) && compacted.contains("Compacted"));
    let out = fixture("07-stream-two-turns").stdout;
    let (init, result) = (&out[0], &out[5]);
    let (compact, three, four) = (user_text("/compact"), user_text("three"), user_text("four"));
    let lines = log(&[
        (Host, &compact),
        (Backend, init),
        (Backend, &compacted),
        (Backend, result),
        (Host, &three),
        (Host, &four),
        (Backend, init),
        (Backend, &echo_of_blocks(&["three\n", "four"], "u-3")),
        (Backend, result),
    ]);
    let sequence = without_lines(turns_and_messages(&lines));
    assert!(
        sequence.contains(&"user.message four".to_string()),
        "{sequence:?}"
    );
    assert_eq!(sequence.last().unwrap(), "session.state Idle");
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R63
// verifies: PROTO-CLAUDE-CODE-STREAM-R64
// verifies: PROTO-CLAUDE-CODE-STREAM-R67
// verifies: PROTO-CLAUDE-CODE-STREAM-R68
#[test]
fn an_echo_takes_in_only_the_waiting_messages_it_holds() {
    // Three written while a turn runs; the CLI takes in two, and the third
    // arrives in the instant before Ersa reads their echo. It still waits,
    // and shows at its own echo.
    let out = fixture("07-stream-two-turns").stdout;
    let (init, result) = (&out[0], &out[5]);
    let (one, two, three, four) = (
        user_text("one"),
        user_text("two"),
        user_text("three"),
        user_text("four"),
    );
    let lines = log(&[
        (Host, &one),
        (Backend, init),
        (Backend, &echo_of("one", "u-1")),
        (Host, &two),
        (Host, &three),
        (Backend, result),
        (Backend, init),
        (Host, &four),
        (Backend, &echo_of_blocks(&["two\n", "three"], "u-2")),
        (Backend, result),
        (Backend, init),
        (Backend, &echo_of("four", "u-4")),
        (Backend, result),
    ]);
    assert_eq!(
        waiting_counts(&lines),
        [(3, 1), (4, 2), (7, 3), (8, 1), (11, 0)]
    );
    assert_eq!(
        without_lines(turns_and_messages(&lines)),
        [
            "turn.started 1",
            "session.state Running",
            "user.message one",
            "turn.completed 1",
            "session.state Running",
            "turn.started 2",
            "session.state Running",
            // The two the echo holds, as one message (R64).
            "user.message two\n\nthree",
            "turn.completed 2",
            // "four" still waits (R67).
            "session.state Running",
            "turn.started 3",
            "session.state Running",
            "user.message four",
            "turn.completed 3",
            "session.state Idle",
        ]
    );
}

/// The `user.message` events of a fixture's projection, each with the message
/// id it carries and whether a turn was open when it came.
fn user_messages(name: &str) -> Vec<(Option<String>, UserMessage, bool)> {
    let mut open = false;
    let mut found = Vec::new();
    for (_, projected) in project(&fixture(name).raw_log()) {
        match projected.event {
            Event::TurnStarted(_) => open = true,
            Event::TurnCompleted(_) => open = false,
            Event::UserMessage(message) => found.push((projected.message_id, message, open)),
            _ => {}
        }
    }
    found
}

// verifies: FLOW-CO-WORK-R02
// verifies: PROTO-CLAUDE-CODE-STREAM-R100
#[test]
fn a_message_from_another_session_is_from_that_session_live() {
    // An idle session starts a turn on it (06-b); a busy one takes it in after its tool (07-a).
    for (name, uuid, from, sender, body) in [
        (
            "2.1.330/06-pair-messaging-b",
            "afafd251-60d9-459e-9436-bf813c58a482",
            r"uds:\\.\pipe\LOCAL\cc-msg-24266b86a4bf7b0e86b812113d5800d5",
            "scratch-a-542672",
            "Hello from A",
        ),
        (
            "2.1.330/07-pair-message-mid-turn-a",
            "93742f3d-dcee-4dd5-b08f-c08ddb1c653a",
            r"uds:\\.\pipe\LOCAL\cc-msg-a81a9cc10dbabf54ddd5c73b08842780",
            "scratch-b-270e89",
            "Hello from B",
        ),
    ] {
        let messages = user_messages(name);
        let (id, message, in_turn) = messages
            .iter()
            .find(|(_, m, _)| m.origin == MessageOrigin::PeerSession)
            .unwrap_or_else(|| panic!("{name}: no message from another session"));
        assert_eq!(id.as_deref(), Some(uuid), "{name}");
        assert_eq!(
            message.text, body,
            "{name}: the words the sender wrote, not the CLI's wrapper"
        );
        assert_eq!(
            message.peer,
            Some(Peer {
                address: from.into(),
                name: sender.into(),
                session_id: None,
            }),
            "{name}"
        );
        assert!(in_turn, "{name}: the message belongs to a turn");
        // Never the person's own words.
        assert!(
            !messages
                .iter()
                .any(|(_, m, _)| m.origin == MessageOrigin::Human
                    && m.text.contains("cross-session-message")),
            "{name}"
        );
    }
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R100
#[test]
fn a_message_from_another_session_with_no_turn_open_opens_one_by_the_system() {
    // As the CLI would deliver one before its `system/init` for the turn: the adapter opens the turn itself.
    let line = json!({
        "type": "user",
        "message": { "role": "user", "content": "<cross-session-message from=\"uds:x\" from-name=\"a\">
Hi
</cross-session-message>" },
        "session_id": "s",
        "parent_tool_use_id": null,
        "uuid": "peer-1",
        "isReplay": true,
        "origin": { "kind": "peer", "from": "uds:x", "name": "a", "body": "Hi" },
    })
    .to_string();
    let events = events(&log(&[(Backend, &line)]));
    assert_eq!(
        events,
        vec![
            Event::TurnStarted(TurnStarted {
                turn: 1,
                trigger: TurnTrigger::System
            }),
            Event::SessionState(SessionState {
                state: LifecycleState::Running,
                reason: None
            }),
            Event::UserMessage(UserMessage {
                text: "Hi".into(),
                origin: MessageOrigin::PeerSession,
                peer: Some(Peer {
                    address: "uds:x".into(),
                    name: "a".into(),
                    session_id: None,
                }),
                attachments: Vec::new(),
            }),
        ]
    );
}

/// A `user` line whose `origin` is a hand-back's, shaped as the record's
/// attachment holds it (fixture note `2.1.330/handback-notes-2026-12-15.txt`),
/// with `handback` as given. The live line itself is not recorded.
fn hand_back_line(handback: Option<Value>) -> Value {
    let mut line = json!({
        "type": "user",
        "message": { "role": "user", "content": "<agent-message from=\"a1b2c3\">
[Subagent hand-back] The report follows:
  31 files
</agent-message>" },
        "session_id": "s",
        "parent_tool_use_id": null,
        "uuid": "hand-back-1",
        "isReplay": true,
        "origin": {
            "kind": "peer",
            "from": "a1b2c3",
            "senderTaskId": "a1b2c3",
            "name": "web-fetch",
            "body": "[Subagent hand-back] The report follows:\n  31 files",
            "handbackReportText": "31 files",
            "handbackToolUseId": "toolu_1",
        },
    });
    if let Some(handback) = handback {
        line["origin"]["handback"] = handback;
    }
    line
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R102
#[test]
fn a_subagents_hand_back_is_no_message_and_opens_no_turn_live() {
    let line = hand_back_line(Some(json!(true)));
    let only_passthrough = Event::BackendPassthrough(BackendPassthrough {
        backend: "claude-code".into(),
        kind: "user".into(),
        payload: line.clone(),
    });
    let text = line.to_string();

    // An idle session: nothing but the passthrough, so no turn opened. It has
    // the line's id, by which Core shows a message once (PROTO-AGENT-EVENTS-R12).
    let idle = project(&log(&[(Backend, &text)]));
    assert_eq!(idle.len(), 1, "{idle:?}");
    assert_eq!(idle[0].1.event, only_passthrough);
    assert_eq!(idle[0].1.message_id.as_deref(), Some("hand-back-1"));

    // A busy one, its turn opened by another session's message: the hand-back
    // adds the passthrough alone to the turn.
    let opener = hand_back_line(None).to_string();
    let before = events(&log(&[(Backend, &opener)]));
    let busy = events(&log(&[(Backend, &opener), (Backend, &text)]));
    assert_eq!(busy[..before.len()], before);
    assert_eq!(busy[before.len()..], [only_passthrough]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R100
#[test]
fn a_peer_origin_not_marked_a_hand_back_is_still_another_sessions_message_live() {
    for handback in [None, Some(json!(false))] {
        let line = hand_back_line(handback).to_string();
        let messages: Vec<_> = events(&log(&[(Backend, &line)]))
            .into_iter()
            .filter_map(|e| match e {
                Event::UserMessage(m) => Some(m),
                _ => None,
            })
            .collect();
        assert_eq!(messages.len(), 1, "{line}");
        assert_eq!(messages[0].origin, MessageOrigin::PeerSession, "{line}");
        assert_eq!(
            messages[0].peer,
            Some(Peer {
                address: "a1b2c3".into(),
                name: "web-fetch".into(),
                session_id: None,
            }),
            "{line}"
        );
    }
}

/// The `tool.result` of one call in a fixture's live projection.
fn tool_result_of(fixture_name: &str, tool_use_id: &str) -> ToolResult {
    project(&fixture(fixture_name).raw_log())
        .into_iter()
        .find_map(|(_, p)| match p.event {
            Event::ToolResult(r) if r.tool_use_id == tool_use_id => Some(r),
            _ => None,
        })
        .unwrap_or_else(|| panic!("{fixture_name} has no result for {tool_use_id}"))
}

/// The 8 by 8 picture both 2.1.330 fixtures' tools return.
const PICTURE: &str = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGPQqnqEFTEMLQkA6vNhgffDdFYAAAAASUVORK5CYII=";

// verifies: PROTO-CLAUDE-CODE-STREAM-R101
// verifies: PROTO-AGENT-EVENTS-R28
#[test]
fn an_image_the_read_tool_returns_is_carried_in_images_and_leaves_content_empty() {
    let result = tool_result_of("2.1.330/05-read-image", "toolu_013goakHe3mHxzMtoUmNu8yU");
    assert_eq!(
        result.images,
        vec![ToolImage {
            media_type: "image/png".into(),
            data: PICTURE.into(),
        }]
    );
    assert_eq!(result.content, ToolResultContent::Text(String::new()));
    assert!(!result.is_error);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R101
// verifies: PROTO-AGENT-EVENTS-R28
#[test]
fn an_image_an_mcp_tool_returns_is_carried_in_images_without_the_clis_note_of_its_copy() {
    let result = tool_result_of(
        "2.1.330/10-mcp-tool-calls",
        "toolu_013FkCpMZWvNz37bfZFzqduz",
    );
    assert_eq!(
        result.images,
        vec![ToolImage {
            media_type: "image/png".into(),
            data: PICTURE.into(),
        }]
    );
    // The text the CLI adds after the image, naming where it kept a copy, is not the tool's: the result held only
    // the image.
    assert_eq!(result.content, ToolResultContent::Text(String::new()));
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R101
// verifies: PROTO-AGENT-EVENTS-R28
#[test]
fn a_results_images_keep_their_order_and_its_other_blocks_stay_content() {
    let lines = log(&[(
        Backend,
        r#"{"type":"user","uuid":"u1","session_id":"s","parent_tool_use_id":null,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":[
            {"type":"image","source":{"type":"base64","media_type":"image/png","data":"AAA"}},
            {"type":"text","text":"between"},
            {"type":"text","text":"[Image: source: C:/copy.png]"},
            {"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":"BBB"}},
            {"type":"image","source":{"type":"url","url":"https://example.com/c.png"}}
        ]}]}}"#,
    )]);
    let result = project(&lines)
        .into_iter()
        .find_map(|(_, p)| match p.event {
            Event::ToolResult(r) => Some(r),
            _ => None,
        })
        .expect("a tool result");
    assert_eq!(
        result.images,
        vec![
            ToolImage {
                media_type: "image/png".into(),
                data: "AAA".into()
            },
            ToolImage {
                media_type: "image/jpeg".into(),
                data: "BBB".into()
            },
        ]
    );
    // An image with no base64 data to carry stays in content, as the tool gave it, beside the text; beside the tool's
    // own words, the CLI's note stays too.
    assert_eq!(
        result.content,
        ToolResultContent::Structured(json!([
            {"type": "text", "text": "between"},
            {"type": "text", "text": "[Image: source: C:/copy.png]"},
            {"type": "image", "source": {"type": "url", "url": "https://example.com/c.png"}}
        ]))
    );
}

/// The `task.ended` events of a log, and how many passthroughs of each kind it
/// gives.
fn task_events(lines: &[ersa_adapter::RawLine]) -> (Vec<TaskEnded>, Vec<String>) {
    let mut ended = Vec::new();
    let mut passed = Vec::new();
    for event in events(lines) {
        match event {
            Event::TaskEnded(task) => ended.push(task),
            Event::BackendPassthrough(p) => passed.push(p.kind),
            other => panic!("unexpected {other:?}"),
        }
    }
    (ended, passed)
}

// Only a background task's notification is a task's end: the CLI sends one for
// a foreground call too, whose own result says it ended (2.1.330/48).
// verifies: PROTO-CLAUDE-CODE-STREAM-R106
#[test]
fn a_background_tasks_notification_is_its_end_and_a_foreground_calls_is_not() {
    let line = |v: Value| v.to_string();
    let started = |task: &str, background: Value| {
        line(
            json!({"type": "system", "subtype": "task_started", "task_id": task,
            "tool_use_id": format!("toolu_{task}"), "is_backgrounded": background}),
        )
    };
    let notified = |task: &str, status: &str| {
        line(
            json!({"type": "system", "subtype": "task_notification", "task_id": task,
            "tool_use_id": format!("toolu_{task}"), "status": status, "summary": "Done"}),
        )
    };
    let lines = [
        started("back", true.into()),
        started("front", false.into()),
        started("unsaid", Value::Null),
        notified("front", "completed"),
        notified("unsaid", "completed"),
        notified("never-started", "completed"),
        notified("back", "completed"),
        notified("back", "failed"),
        notified("back", "killed"),
        // One that names no call.
        line(json!({"type": "system", "subtype": "task_notification",
            "task_id": "back", "status": "completed"})),
    ];
    let lines: Vec<_> = lines.iter().map(|l| (Backend, l.as_str())).collect();
    let (ended, passed) = task_events(&log(&lines));
    let end = |tool_use_id: Option<&str>, status| TaskEnded {
        tool_use_id: tool_use_id.map(String::from),
        status,
    };
    assert_eq!(
        ended,
        [
            end(Some("toolu_back"), TaskStatus::Completed),
            end(Some("toolu_back"), TaskStatus::Failed),
            end(Some("toolu_back"), TaskStatus::Stopped),
            end(None, TaskStatus::Completed),
        ]
    );
    assert_eq!(
        passed,
        [["system/task_started"; 3], ["system/task_notification"; 3]].concat()
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R106
#[test]
fn the_recorded_background_tasks_end_once_and_the_foreground_ones_never() {
    let ends = |name: &str| -> Vec<TaskEnded> {
        events(&fixture(name).raw_log())
            .into_iter()
            .filter_map(|e| match e {
                Event::TaskEnded(task) => Some(task),
                _ => None,
            })
            .collect()
    };
    for (name, call) in [
        (
            "2.1.330/60-tool-agent-background",
            "toolu_012aSzaetzJPRfamF7H4L4e5",
        ),
        (
            "2.1.330/61-tool-agent-handback",
            "toolu_01MQBKTMDcKuRiPY5Vum38Mq",
        ),
    ] {
        assert_eq!(
            ends(name),
            [TaskEnded {
                tool_use_id: Some(call.into()),
                status: TaskStatus::Completed,
            }],
            "{name}"
        );
    }
    assert_eq!(ends("2.1.330/48-tool-agent"), []);
}

/// Where the projector says other sessions reach this one, after `lines`.
fn address_after(lines: &[ersa_adapter::RawLine]) -> Option<String> {
    let mut projector = ersa_adapter_claude::ClaudeProjector::new();
    for line in lines {
        ersa_adapter::Projector::project(&mut projector, line);
    }
    ersa_adapter::Projector::messaging_address(&projector).map(String::from)
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R108
#[test]
fn a_sessions_address_is_the_one_its_messages_name_it_by() {
    // Each recorded pair: the message one session heard names the address the
    // other's own stream gives.
    for (sender, receiver) in [
        ("2.1.330/06-pair-messaging-a", "2.1.330/06-pair-messaging-b"),
        (
            "2.1.330/07-pair-message-mid-turn-b",
            "2.1.330/07-pair-message-mid-turn-a",
        ),
    ] {
        let heard = events(&fixture(receiver).raw_log())
            .into_iter()
            .find_map(|e| match e {
                Event::UserMessage(m) => m.peer,
                _ => None,
            })
            .unwrap();
        assert_eq!(
            address_after(&fixture(sender).raw_log()),
            Some(heard.address),
            "{sender}"
        );
    }
    // The latest announcement's, kept through one that gives none, and none
    // before any.
    let init = |path: Option<&str>| {
        let mut init = json!({"type": "system", "subtype": "init", "session_id": "s"});
        if let Some(path) = path {
            init["messaging_socket_path"] = path.into();
        }
        init.to_string()
    };
    let (none, one, two) = (init(None), init(Some("/tmp/1")), init(Some("/tmp/2")));
    let after = |lines: &[&String]| {
        let lines: Vec<_> = lines.iter().map(|l| (Backend, l.as_str())).collect();
        address_after(&log(&lines))
    };
    assert_eq!(after(&[&none]), None);
    assert_eq!(after(&[&one, &two]).as_deref(), Some("uds:/tmp/2"));
    assert_eq!(after(&[&one, &none]).as_deref(), Some("uds:/tmp/1"));
}
