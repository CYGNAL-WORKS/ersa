//! `ersa-core harness-tools`: the program a backend starts to reach a
//! session's harness tools (PROTO-HARNESS-TOOLS, Parties), first against an
//! endpoint of the test's own, then as the stand-in Antigravity CLI starts
//! it for a session of a real `ersa-core serve`.

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use ersa_core::platform::{self, BoxStream, Listener};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, Command};

const WAIT: Duration = Duration::from_secs(60);

/// A label no other test uses.
fn label(name: &str) -> String {
    format!("cli-tools-{name}-{}", std::process::id())
}

fn program(endpoint: &str) -> Child {
    Command::new(env!("CARGO_BIN_EXE_ersa-core"))
        .args(["harness-tools", "--endpoint", endpoint])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap()
}

async fn in_time<F: Future>(doing: F) -> F::Output {
    tokio::time::timeout(WAIT, doing).await.expect("in time")
}

async fn line<R: AsyncRead + Unpin>(lines: &mut Lines<BufReader<R>>) -> Option<String> {
    // A pipe that is closed under a read gives an error on Windows.
    in_time(lines.next_line()).await.ok().flatten()
}

async fn write(to: &mut (impl AsyncWrite + Unpin), text: &str) {
    to.write_all(format!("{text}\n").as_bytes()).await.unwrap();
    to.flush().await.unwrap();
}

/// The program joined to a connection the test holds.
async fn joined(name: &str) -> (Child, BoxStream) {
    let label = label(name);
    let endpoint = platform::labelled_endpoint(&label).unwrap();
    let mut listener = Listener::bind(&endpoint).await.unwrap();
    let child = program(&label);
    let stream = in_time(listener.accept()).await.unwrap();
    (child, stream)
}

// verifies: PROTO-HARNESS-TOOLS-R13
#[tokio::test]
async fn the_program_carries_each_line_as_it_is_and_ends_when_its_input_does() {
    let (mut child, stream) = joined("input").await;
    let (read, mut to_program) = tokio::io::split(stream);
    let mut from_program = BufReader::new(read).lines();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap()).lines();

    write(&mut stdin, "{ \"a\":  \"é\" }").await;
    assert_eq!(line(&mut from_program).await.unwrap(), "{ \"a\":  \"é\" }");
    write(&mut to_program, "not json").await;
    assert_eq!(line(&mut stdout).await.unwrap(), "not json");

    drop(stdin);
    assert_eq!(in_time(child.wait()).await.unwrap().code(), Some(0));
}

// verifies: PROTO-HARNESS-TOOLS-R13
#[tokio::test]
async fn the_program_ends_when_the_endpoint_closes_and_fails_when_there_is_none() {
    let (mut child, stream) = joined("closes").await;
    let _open = child.stdin.take();
    drop(stream);
    assert_eq!(in_time(child.wait()).await.unwrap().code(), Some(0));

    let nobody = in_time(program(&label("nobody")).wait_with_output()).await;
    let nobody = nobody.unwrap();
    assert_eq!(nobody.status.code(), Some(1));
    let said = String::from_utf8_lossy(&nobody.stderr).into_owned();
    assert!(said.contains("cannot reach the session's tools"), "{said}");
}

/// The stand-in for `agy`, as a command that keeps what it stores in `home`.
fn stand_in(folder: &Path) -> std::path::PathBuf {
    let script =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/fixtures/fake-agy-acp.mjs");
    let home = folder.join("home");
    std::fs::create_dir(&home).unwrap();
    let (home, script) = (home.display(), script.display());
    #[cfg(windows)]
    let (file, text) = (
        folder.join("agy.cmd"),
        format!("@echo off\r\nset \"USERPROFILE={home}\"\r\nnode \"{script}\" %*\r\n"),
    );
    #[cfg(not(windows))]
    let (file, text) = (
        folder.join("agy"),
        format!("#!/bin/sh\nexport HOME='{home}'\nexec node '{script}' \"$@\"\n"),
    );
    std::fs::write(&file, text).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    file
}

struct Client {
    lines: Lines<BufReader<tokio::io::ReadHalf<BoxStream>>>,
    write: tokio::io::WriteHalf<BoxStream>,
    /// Events that came while an answer was awaited.
    events: Vec<Value>,
}

impl Client {
    async fn next(&mut self) -> Value {
        serde_json::from_str(&line(&mut self.lines).await.expect("a line")).unwrap()
    }

    async fn call(&mut self, method: &str, params: Value) -> Value {
        let request = json!({ "jsonrpc": "2.0", "id": method, "method": method, "params": params });
        write(&mut self.write, &request.to_string()).await;
        loop {
            let message = self.next().await;
            if message["id"] == method {
                let result = message.get("result");
                return result.unwrap_or_else(|| panic!("{message:#}")).clone();
            }
            self.events.push(message);
        }
    }

    /// The next event of the type `kind`.
    async fn event(&mut self, kind: &str) -> Value {
        loop {
            let message = match self.events.is_empty() {
                true => self.next().await,
                false => self.events.remove(0),
            };
            let event = &message["params"]["event"]["event"];
            if event["type"] == kind {
                return event.clone();
            }
        }
    }
}

/// The whole way: Core gives the CLI its own program, the CLI starts it, and
/// a call the person allows is answered with the person's other sessions.
// verifies: PROTO-HARNESS-TOOLS-R13
// verifies: PROTO-ANTIGRAVITY-ACP-R48
#[tokio::test]
async fn an_antigravity_session_lists_the_persons_sessions_through_the_program() {
    let dir = tempfile::tempdir().unwrap();
    let endpoint_label = label("serve");
    let _core = Command::new(env!("CARGO_BIN_EXE_ersa-core"))
        .args(["serve", "--endpoint", &endpoint_label, "--data-dir"])
        .arg(dir.path().join("data"))
        .env("ERSA_AGY", stand_in(dir.path()))
        .env("ERSA_CLAUDE", dir.path().join("no-claude"))
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let endpoint = platform::labelled_endpoint(&endpoint_label).unwrap();
    let stream = in_time(async {
        loop {
            match ersa_core::connect(&endpoint).await {
                Ok(stream) => return stream,
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            }
        }
    });
    let (read, write) = tokio::io::split(stream.await);
    let mut client = Client {
        lines: BufReader::new(read).lines(),
        write,
        events: Vec::new(),
    };
    let hello = json!({ "client": "ersa-cli-tests", "client_version": "0", "api_versions": [9] });
    client.call("core.hello", hello).await;
    // A folder with no version control: its sessions work in the folder.
    let folder = dir.path().join("work");
    std::fs::create_dir(&folder).unwrap();
    let add = json!({ "host_id": "local", "path": folder, "trusted": true });
    let project = client.call("project.add", add).await;
    let workspaces = json!({ "project_id": project["id"] });
    let workspace = client.call("workspace.list", workspaces).await[0].clone();
    let create = json!({ "workspace_id": workspace["id"], "backend": "antigravity" });
    let other = client.call("session.create", create.clone()).await["id"].clone();
    let asking = client.call("session.create", create).await["id"].clone();
    let subscribe = json!({ "id": asking, "from_seq": 0 });
    client.call("session.subscribe", subscribe).await;

    let text =
        "With the tools of the ersa tool server, make only these calls, each once: list_sessions.";
    let send = json!({ "id": asking, "text": text });
    client.call("session.send", send).await;
    let asked = client.event("permission.requested").await;
    assert_eq!(asked["tool_name"], "mcp_ersa_list_sessions");
    let allow = json!({ "id": asking, "request_id": asked["request_id"], "behavior": "allow" });
    client.call("session.decide_permission", allow).await;
    let result = client.event("tool.result").await;
    assert_eq!(result["is_error"], false, "{result}");
    let told = result["content"].as_str().unwrap();
    assert_eq!(told.lines().count(), 1, "{told}");
    assert!(told.contains(other.as_str().unwrap()), "{told}");
    assert!(told.contains("project work, antigravity"), "{told}");
    client.call("core.shutdown", json!({})).await;
}
