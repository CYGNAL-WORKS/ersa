//! Tests against the real, installed Claude Code CLI: one tiny prompt with a
//! permission round trip, using the machine's own Claude login; and which of a
//! workspace's configuration a session loads, trusted or not, under a scratch
//! configuration folder that is logged in nowhere (so it costs no model call).
//!
//! Ignored by default because they need the CLI, and the first costs a model
//! call and needs a logged-in CLI. Run them by hand:
//!
//! ```text
//! cargo test -p ersa-adapter-claude --test live -- --ignored --nocapture
//! ```
//!
//! It finds the CLI through `ERSA_CLAUDE`, else the winget install under
//! `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Anthropic.ClaudeCode_*`, else
//! `claude` on `PATH`. `ERSA_SMOKE_MODEL` picks the model (default `haiku`, to
//! keep it cheap).

mod common;

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use common::{RecordingSink, events, is_kind};
use ersa_adapter::{
    Adapter, LocalTransport, PermissionDecision, Process, ProcessSpec, SessionConfig, Transport,
    async_trait,
};
use ersa_adapter_claude::ClaudeAdapter;
use ersa_protocol::events::{Event, PermissionBehavior, TurnOutcome};
use ersa_protocol::schema::validate_event;
use serde_json::{Value, json};

const TURN: Duration = Duration::from_secs(180);

/// The installed CLI, as the module doc describes.
fn claude_path() -> String {
    if let Ok(path) = std::env::var("ERSA_CLAUDE") {
        return path;
    }
    let winget = std::env::var("LOCALAPPDATA")
        .map(|dir| PathBuf::from(dir).join("Microsoft/WinGet/Packages"))
        .ok()
        .and_then(|packages| fs::read_dir(packages).ok())
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .find(|path| {
            path.file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with("Anthropic.ClaudeCode_"))
        })
        .map(|package| package.join("claude.exe"))
        .filter(|exe| exe.is_file());
    match winget {
        Some(exe) => exe.to_string_lossy().into_owned(),
        None => "claude".into(),
    }
}

#[tokio::test]
#[ignore = "drives the installed Claude Code CLI with the user's login; run by hand"]
async fn a_tiny_prompt_with_a_permission_round_trip_against_the_real_cli() {
    // An empty working directory of its own, so the tool call touches nothing.
    let cwd = std::env::temp_dir().join(format!("ersa-smoke-{}", std::process::id()));
    fs::create_dir_all(&cwd).unwrap();
    let model = std::env::var("ERSA_SMOKE_MODEL").unwrap_or_else(|_| "haiku".into());
    let config = SessionConfig {
        cwd: cwd.to_string_lossy().into_owned(),
        permission_mode: "default".into(),
        model: Some(model),
        effort: None,
        project_trusted: false,
        project_path: String::new(),
        backend_session_id: None,
        fork_of: None,
        resume: None,
        extra: json!({ "claude_path": claude_path() }),
    };

    let sink = Arc::new(RecordingSink::new());
    let session = ClaudeAdapter::new()
        .start(Arc::new(LocalTransport), config, sink.clone())
        .await
        .expect("start: is the CLI installed and logged in?");

    // Writing a file needs approval in the default mode, so this prompts.
    session
        .send_message(&text(
            "Use the Write tool to create a file named smoke.txt containing the word ok. \
             Then reply with the single word: done",
        ))
        .await
        .expect("send");
    let ask = sink
        .wait_for_line(TURN, |l| {
            is_kind(l, "control_request/can_use_tool") || is_kind(l, "result")
        })
        .await;
    // The line is the signed-in CLI's own and can carry the account or a
    // path, so a failure names nothing from it: it is a `result` or the ask.
    assert!(
        is_kind(&ask, "control_request/can_use_tool"),
        "the turn ended without asking"
    );
    let request_id = serde_json::from_str::<Value>(&ask.line).unwrap()["request_id"]
        .as_str()
        .unwrap()
        .to_string();
    session
        .decide_permission(
            &request_id,
            PermissionDecision {
                behavior: PermissionBehavior::Allow,
                message: None,
                updated_input: None,
                apply_suggestions: vec![],
            },
        )
        .await
        .expect("decide");
    sink.wait_for_line(TURN, |l| is_kind(l, "result")).await;
    session.stop().await.expect("stop");
    sink.wait_for_exit(Duration::from_secs(10)).await;

    let events = events(&sink.lines());
    for event in &events {
        println!("{}", serde_json::to_string(event).unwrap());
        validate_event(&serde_json::to_value(event).unwrap()).expect("schema");
    }
    let has = |wanted: &dyn Fn(&Event) -> bool| events.iter().any(wanted);
    assert!(has(&|e| matches!(e, Event::SessionStarted(_))));
    assert!(has(
        &|e| matches!(e, Event::PermissionRequested(r) if r.request_id == request_id)
    ));
    assert!(has(
        &|e| matches!(e, Event::PermissionDecided(d) if d.behavior == PermissionBehavior::Allow)
    ));
    assert!(has(&|e| matches!(e, Event::ToolResult(r) if !r.is_error)));
    assert!(has(
        &|e| matches!(e, Event::TurnCompleted(t) if t.outcome == TurnOutcome::Success)
    ));
    assert!(
        cwd.join("smoke.txt").is_file(),
        "the approved write happened"
    );
    assert_eq!(sink.exit_codes(), [Some(0)]);

    let _ = fs::remove_dir_all(&cwd);
}

/// The local transport, with Claude Code pointed at a configuration folder of
/// the test's own: its user settings and MCP servers, and no login.
struct ScratchConfig(PathBuf);

#[async_trait]
impl Transport for ScratchConfig {
    async fn spawn(&self, mut spec: ProcessSpec) -> std::io::Result<Box<dyn Process>> {
        spec.env.insert(
            "CLAUDE_CONFIG_DIR".into(),
            self.0.to_string_lossy().into_owned(),
        );
        // Whatever credential or provider the machine has would make the
        // turn a model call.
        spec.env_remove.extend(
            [
                "ANTHROPIC_API_KEY",
                "ANTHROPIC_AUTH_TOKEN",
                "ANTHROPIC_BASE_URL",
                "CLAUDE_CODE_OAUTH_TOKEN",
                "CLAUDE_CODE_USE_BEDROCK",
                "CLAUDE_CODE_USE_VERTEX",
                "CLAUDE_CODE_USE_FOUNDRY",
            ]
            .map(String::from),
        );
        LocalTransport.spawn(spec).await
    }
}

/// A `SessionStart` hook that leaves `mark` in the session's folder.
fn marking_hook(mark: &str) -> Value {
    json!({ "hooks": { "SessionStart": [{ "hooks": [
        { "type": "command", "command": format!("echo x > {mark}") }
    ]}]}})
}

/// What a session loaded: the marks its hooks left, the MCP servers
/// `system/init` named, and which of the workspace's own skill, agent and
/// command it offered.
#[derive(Debug)]
struct Loaded {
    marks: Vec<String>,
    servers: Vec<String>,
    workspace_extras: Vec<String>,
}

/// The workspace's skill, agent and command, by the names `system/init`
/// would list them under.
const WORKSPACE_EXTRAS: [&str; 3] = ["ws-skill", "ws-agent", "ws-command"];

/// Starts a session in `repo`, sends one message (the turn fails at once,
/// logged in nowhere), and returns what it loaded.
async fn workspace_configuration_loaded(
    config_dir: &std::path::Path,
    repo: &std::path::Path,
    trusted: bool,
) -> Loaded {
    for mark in ["mark-user.txt", "mark-project.txt", "mark-local.txt"] {
        let _ = fs::remove_file(repo.join(mark));
    }
    let config = SessionConfig {
        cwd: repo.to_string_lossy().into_owned(),
        permission_mode: "default".into(),
        model: None,
        effort: None,
        project_trusted: trusted,
        project_path: String::new(),
        backend_session_id: None,
        fork_of: None,
        resume: None,
        extra: json!({ "claude_path": claude_path() }),
    };
    let sink = Arc::new(RecordingSink::new());
    let session = ClaudeAdapter::new()
        .start(
            Arc::new(ScratchConfig(config_dir.to_path_buf())),
            config,
            sink.clone(),
        )
        .await
        .expect("start: is the CLI installed?");
    session.send_message(&text("hello")).await.expect("send");
    let init = sink
        .wait_for_line(TURN, |l| is_kind(l, "system/init"))
        .await;
    sink.wait_for_line(TURN, |l| is_kind(l, "result")).await;
    session.stop().await.expect("stop");
    sink.wait_for_exit(Duration::from_secs(10)).await;

    let init: Value = serde_json::from_str(&init.line).unwrap();
    let servers = init["mcp_servers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap().to_string())
        .collect();
    let marks = ["mark-user.txt", "mark-project.txt", "mark-local.txt"]
        .into_iter()
        .filter(|mark| repo.join(mark).is_file())
        .map(String::from)
        .collect();
    // Skills and commands are offered as slash commands, agents by name.
    let offered: Vec<&str> = ["skills", "agents", "slash_commands"]
        .into_iter()
        .flat_map(|key| init[key].as_array().into_iter().flatten())
        .filter_map(Value::as_str)
        .collect();
    let workspace_extras = WORKSPACE_EXTRAS
        .into_iter()
        .filter(|name| offered.contains(name))
        .map(String::from)
        .collect();
    Loaded {
        marks,
        servers,
        workspace_extras,
    }
}

/// Against a scratch repository whose settings run hooks, whose `.mcp.json`
/// names a server and which has a skill, an agent and a command of its own,
/// with user settings that enable every project server: an untrusted
/// project's session loads only the user's own hook and server and none of
/// the workspace's, a trusted one's loads the workspace's too.
// verifies: PROTO-CLAUDE-CODE-STREAM-R12
// verifies: PROTO-CLAUDE-CODE-STREAM-R18
#[tokio::test]
#[ignore = "drives the installed Claude Code CLI; run by hand"]
async fn only_a_trusted_projects_workspace_configuration_loads_in_the_real_cli() {
    let dir = std::env::temp_dir().join(format!("ersa-trust-{}", std::process::id()));
    let config_dir = dir.join("config");
    let repo = dir.join("repo");
    fs::create_dir_all(&config_dir).unwrap();
    fs::create_dir_all(repo.join(".claude")).unwrap();
    let mut user = marking_hook("mark-user.txt");
    user["enableAllProjectMcpServers"] = json!(true);
    fs::write(config_dir.join("settings.json"), user.to_string()).unwrap();
    let servers =
        |name: &str| json!({ "mcpServers": { name: { "command": "ersa-no-such-mcp-server" } } });
    fs::write(
        config_dir.join(".claude.json"),
        servers("user-server").to_string(),
    )
    .unwrap();
    fs::write(
        repo.join(".claude/settings.json"),
        marking_hook("mark-project.txt").to_string(),
    )
    .unwrap();
    fs::write(
        repo.join(".claude/settings.local.json"),
        marking_hook("mark-local.txt").to_string(),
    )
    .unwrap();
    fs::write(
        repo.join(".mcp.json"),
        servers("workspace-server").to_string(),
    )
    .unwrap();

    let described =
        |name: &str| format!("---\nname: {name}\ndescription: the workspace's own\n---\nhello\n");
    fs::create_dir_all(repo.join(".claude/skills/ws-skill")).unwrap();
    fs::write(
        repo.join(".claude/skills/ws-skill/SKILL.md"),
        described("ws-skill"),
    )
    .unwrap();
    fs::create_dir_all(repo.join(".claude/agents")).unwrap();
    fs::write(
        repo.join(".claude/agents/ws-agent.md"),
        described("ws-agent"),
    )
    .unwrap();
    fs::create_dir_all(repo.join(".claude/commands")).unwrap();
    fs::write(repo.join(".claude/commands/ws-command.md"), "hello\n").unwrap();

    let untrusted = workspace_configuration_loaded(&config_dir, &repo, false).await;
    assert_eq!(
        untrusted.marks,
        ["mark-user.txt"],
        "untrusted: only the user's hook"
    );
    assert_eq!(
        untrusted.servers,
        ["user-server"],
        "untrusted: only the user's server"
    );
    assert!(
        untrusted.workspace_extras.is_empty(),
        "untrusted: no workspace skill, agent or command: {:?}",
        untrusted.workspace_extras
    );

    let mut trusted = workspace_configuration_loaded(&config_dir, &repo, true).await;
    assert_eq!(
        trusted.marks,
        ["mark-user.txt", "mark-project.txt", "mark-local.txt"],
        "trusted: every hook"
    );
    trusted.servers.sort();
    assert_eq!(trusted.servers, ["user-server", "workspace-server"]);
    // The check above means something only if the CLI does offer them.
    assert_eq!(
        trusted.workspace_extras, WORKSPACE_EXTRAS,
        "trusted: the workspace's skill, agent and command"
    );

    let _ = fs::remove_dir_all(&dir);
}

/// Starts a session in `cwd` under `config_dir` and stops it at once: no
/// message, so no model call. Returns the CLI's `initialize` answer and what
/// it wrote to stderr, where it warns of always-allow rules it ignores.
async fn start_and_stop(
    config_dir: &std::path::Path,
    cwd: &std::path::Path,
    trusted: bool,
    project_path: &std::path::Path,
) -> (Value, Vec<String>) {
    let config = SessionConfig {
        cwd: cwd.to_string_lossy().into_owned(),
        permission_mode: "default".into(),
        model: None,
        effort: None,
        project_trusted: trusted,
        project_path: project_path.to_string_lossy().into_owned(),
        backend_session_id: None,
        fork_of: None,
        resume: None,
        extra: json!({ "claude_path": claude_path() }),
    };
    let sink = Arc::new(RecordingSink::new());
    let session = ClaudeAdapter::new()
        .start(
            Arc::new(ScratchConfig(config_dir.to_path_buf())),
            config,
            sink.clone(),
        )
        .await
        .expect("start: is the CLI installed?");
    session.stop().await.expect("stop");
    sink.wait_for_exit(Duration::from_secs(10)).await;
    let lines = sink.lines();
    let sent: Value = serde_json::from_str(&lines[0].line).unwrap();
    assert_eq!(
        sent["request"].get("workspaceTrust").is_some(),
        trusted,
        "an attestation goes with a trusted project's session only: {sent}"
    );
    let answer: Value = serde_json::from_str(&lines[1].line).unwrap();
    (answer["response"]["response"].clone(), sink.stderr())
}

/// Every folder the scratch configuration records as trusted.
fn trusted_in(config_dir: &std::path::Path) -> Vec<String> {
    let Ok(text) = fs::read_to_string(config_dir.join(".claude.json")) else {
        return Vec::new();
    };
    let config: Value = serde_json::from_str(&text).unwrap();
    config["projects"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, project)| project["hasTrustDialogAccepted"] == true)
        .map(|(path, _)| path.clone())
        .collect()
}

/// Whether the CLI warned that it ignored the workspace's always-allow rule.
/// The CLI's own words, matched only here, to observe it.
fn ignored_allow_rules(stderr: &[String]) -> bool {
    stderr.iter().any(|line| line.contains("permissions.allow"))
}

/// The variables that seal git from the configuration of whoever runs the
/// tests, so their hooks, file-system monitor and commit signing never reach
/// a test repository: the same values as Core's test support
/// (`crates/ersa-core/tests/support/sealed.rs`), which this crate cannot
/// import. The global configuration is empty (Git for Windows reads
/// `/dev/null` as its null device too), the system configuration and
/// attributes are not read, a commit's identity comes from git's own
/// identity variables, and git starts no automatic maintenance. The address is the recordings' placeholder, the only
/// one the recordings guard lets an adapter's tests hold.
const SEALED_GIT: [(&str, &str); 10] = [
    ("GIT_CONFIG_GLOBAL", "/dev/null"),
    ("GIT_CONFIG_NOSYSTEM", "1"),
    ("GIT_ATTR_NOSYSTEM", "1"),
    ("GIT_AUTHOR_NAME", "Ersa Tests"),
    ("GIT_AUTHOR_EMAIL", "user@example.com"),
    ("GIT_COMMITTER_NAME", "Ersa Tests"),
    ("GIT_COMMITTER_EMAIL", "user@example.com"),
    // Git's automatic maintenance off, as configuration from the
    // environment: removals run first, so this count replaces any inherited.
    ("GIT_CONFIG_COUNT", "1"),
    ("GIT_CONFIG_KEY_0", "maintenance.auto"),
    ("GIT_CONFIG_VALUE_0", "false"),
];

/// Variables that would carry configuration in from the environment the
/// tests run in (a git hook running `cargo test` exports them), removed.
const UNSEALING_GIT: [&str; 2] = ["GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT"];

/// Against a scratch configuration and a scratch repository whose settings
/// hold an always-allow rule, with sessions in a linked worktree as Ersa runs
/// them: an untrusted project's session attests nothing and leaves no trust
/// record; an attestation for a folder outside the repository is refused; one
/// for the project's root is recorded, for the worktree too, so the next
/// session applies the rule without the CLI's warning. Whether the rule
/// applies already in the attesting session needs a tool call, so a model
/// call, and is not checked here.
// verifies: PROTO-CLAUDE-CODE-STREAM-R24
#[tokio::test]
#[ignore = "drives the installed Claude Code CLI; run by hand"]
async fn a_trusted_projects_worktrees_are_trusted_through_the_clis_own_record() {
    // Removed when dropped, so a failed assertion leaves nothing behind.
    let scratch = tempfile::tempdir().unwrap();
    let dir = scratch.path();
    let (config_dir, repo, worktree, elsewhere) = (
        dir.join("config"),
        dir.join("repo"),
        dir.join("wt"),
        dir.join("elsewhere"),
    );
    for folder in [&config_dir, &repo.join(".claude"), &elsewhere] {
        fs::create_dir_all(folder).unwrap();
    }
    fs::write(
        repo.join(".claude/settings.json"),
        json!({ "permissions": { "allow": ["Bash(ls)"] } }).to_string(),
    )
    .unwrap();
    let git = |args: &[&str]| {
        let mut command = std::process::Command::new("git");
        for name in UNSEALING_GIT {
            command.env_remove(name);
        }
        let status = command
            .envs(SEALED_GIT)
            .args(args)
            .current_dir(&repo)
            .status()
            .expect("git");
        assert!(status.success(), "git {args:?}");
    };
    git(&["init", "--quiet"]);
    git(&["add", "-A"]);
    git(&["commit", "--quiet", "-m", "scratch"]);
    git(&["worktree", "add", "--quiet", &worktree.to_string_lossy()]);

    // `answer` is the CLI's whole `initialize` response, which carries the
    // account when someone is signed in, so a failure prints only the field
    // compared, as `assert_eq!` does by itself.
    let (answer, _) = start_and_stop(&config_dir, &worktree, false, &repo).await;
    assert_eq!(answer.get("workspace_trust_recorded"), None);
    assert_eq!(trusted_in(&config_dir), Vec::<String>::new());

    let (answer, stderr) = start_and_stop(&config_dir, &worktree, true, &elsewhere).await;
    assert_eq!(answer["workspace_trust_recorded"], false);
    assert_eq!(trusted_in(&config_dir), Vec::<String>::new());
    // The check below means something only if the CLI does warn.
    assert!(ignored_allow_rules(&stderr), "{stderr:?}");

    let (answer, _) = start_and_stop(&config_dir, &worktree, true, &repo).await;
    assert_eq!(answer["workspace_trust_recorded"], true);
    assert_eq!(trusted_in(&config_dir).len(), 1);

    let (_, stderr) = start_and_stop(&config_dir, &worktree, true, &repo).await;
    assert!(!ignored_allow_rules(&stderr), "{stderr:?}");
}

/// A message of words alone, as Core sends one (PROTO-CORE-API, Turns and attachments).
fn text(words: &str) -> ersa_adapter::OutgoingMessage {
    ersa_adapter::OutgoingMessage {
        text: words.into(),
        attachments: Vec::new(),
    }
}

/// [`ScratchConfig`], running the installed CLI whatever program the adapter
/// names, since the model probe takes no session's `claude_path`.
struct ScratchProbe(ScratchConfig);

#[async_trait]
impl Transport for ScratchProbe {
    async fn spawn(&self, mut spec: ProcessSpec) -> std::io::Result<Box<dyn Process>> {
        spec.program = claude_path();
        self.0.spawn(spec).await
    }
}

/// The model probe against the real CLI: it lists the CLI's own `default`
/// entry, marked, and leaves no session record under the CLI's projects
/// folder. Under a scratch configuration folder, so it reads nothing of the
/// user's and makes no model call.
// verifies: PROTO-CLAUDE-CODE-STREAM-R39
// verifies: PROTO-CLAUDE-CODE-STREAM-R83
#[tokio::test]
#[ignore = "drives the installed Claude Code CLI; run by hand"]
async fn the_model_probe_lists_the_clis_models_and_leaves_no_record() {
    let home = std::env::temp_dir().join(format!("ersa-probe-{}", std::process::id()));
    fs::create_dir_all(&home).unwrap();
    let transport = Arc::new(ScratchProbe(ScratchConfig(home.clone())));
    let report = ClaudeAdapter::new()
        .models(transport)
        .await
        .expect("the CLI lists its models");
    println!("{report:#?}");
    // The CLI says which effort a session given none runs with
    // (PROTO-CLAUDE-CODE-STREAM-R82), a level the adapter offers.
    let levels = ["low", "medium", "high", "xhigh", "max"];
    assert!(
        levels.contains(&report.default_effort.as_deref().unwrap_or("")),
        "{:?}",
        report.default_effort
    );
    // Nobody is signed in under an empty configuration folder with every
    // credential the machine has taken away, and the CLI says so, still
    // listing its models (PROTO-CLAUDE-CODE-STREAM-R83).
    assert!(
        report.signed_out,
        "an empty configuration lists as signed out"
    );
    let models = report.models;
    assert_eq!(models.first().map(|m| m.id.as_str()), Some("default"));
    assert_eq!(models.iter().filter(|m| m.default).count(), 1);
    assert!(models.iter().all(|m| !m.label.is_empty()));

    let records: Vec<PathBuf> = walk(&home.join("projects"))
        .into_iter()
        .filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
        .collect();
    assert!(records.is_empty(), "the probe left records: {records:?}");
    let _ = fs::remove_dir_all(&home);
}

/// Every file under `dir`, none when it does not exist.
fn walk(dir: &std::path::Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .flat_map(|entry| {
            let path = entry.path();
            if path.is_dir() {
                walk(&path)
            } else {
                vec![path]
            }
        })
        .collect()
}
