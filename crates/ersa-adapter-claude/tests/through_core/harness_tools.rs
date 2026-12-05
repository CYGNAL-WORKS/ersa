//! The harness tools server through Core with the real Claude adapter: a
//! stub CLI plays the server's start as 2.1.330 recorded it (fixture
//! `09-mcp-server-start`), and Core's own server answers it
//! (PROTO-HARNESS-TOOLS, Parties; PROTO-CLAUDE-CODE-STREAM, `mcp_message`).

use std::time::Duration;

use crate::claude::{fixtures_of, parse};
use crate::naming::{claude_core, create};
use crate::support::tempdir;
use ersa_adapter::fake::FakeTransport;
use ersa_adapter::recording::Recording;

/// Whether a stdin line is a control request of `subtype`, or, for `mcp`,
/// the answer to an `mcp_message`.
fn is(kind: &'static str) -> impl Fn(&str) -> Result<(), String> + Send + Sync + 'static {
    move |line| {
        let v = parse(line);
        let found = if v.pointer("/response/response/mcp_response").is_some() {
            Some("mcp")
        } else {
            v["request"]["subtype"].as_str()
        };
        if found == Some(kind) {
            Ok(())
        } else {
            Err(format!("expected {kind}, got {line}"))
        }
    }
}

/// A new Claude Code session declares the server, and the CLI's
/// `tools/list` is answered by Core's server, under the CLI's own request
/// id, listing `start_session`.
// verifies: PROTO-HARNESS-TOOLS-R01
// verifies: PROTO-CLAUDE-CODE-STREAM-R98
#[tokio::test(flavor = "multi_thread")]
async fn a_new_sessions_cli_lists_the_harness_tools_from_core() {
    let lines = Recording::load(&fixtures_of("2.1.330").join("09-mcp-server-start.jsonl"))
        .expect("fixture loads")
        .stdout();
    let transport = FakeTransport::new(Vec::<String>::new())
        .wait_for_stdin(is("initialize"))
        .then_stdout(&lines[..1])
        .wait_for_stdin(is("mcp"))
        .then_stdout(&lines[1..2])
        .wait_for_stdin(is("get_context_usage"))
        .then_stdout(&lines[2..4])
        .wait_for_stdin(is("mcp"))
        .then_stdout(&lines[4..6])
        .wait_for_stdin(is("mcp"))
        .hold_open();
    let home = tempdir();
    let core = claude_core(&transport, home.path()).await;
    let mut client = core.client().await;
    create(&core, &mut client).await;

    let tools_list = parse(&lines[5]);
    assert_eq!(tools_list["request"]["message"]["method"], "tools/list");
    let request_id = tools_list["request_id"].clone();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    let answer = loop {
        let found = transport
            .stdin_lines()
            .iter()
            .map(|l| parse(l))
            .find(|v| v["response"]["request_id"] == request_id);
        if let Some(answer) = found {
            break answer;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "no answer to tools/list: {:#?} {:?}",
            transport.stdin_lines(),
            transport.stub_failures()
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    };

    let initialize = parse(&transport.stdin_lines()[0]);
    assert_eq!(
        initialize["request"]["sdkMcpServers"],
        serde_json::json!(["ersa"])
    );
    let listed = &answer["response"]["response"]["mcp_response"];
    assert_eq!(listed["id"], 1, "{answer:#}");
    let names: Vec<&str> = listed["result"]["tools"]
        .as_array()
        .unwrap_or_else(|| panic!("{answer:#}"))
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["start_session"]);
}
