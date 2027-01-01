//! Deleting a session's conversation with the CLI's own command
//! (PROTO-ANTIGRAVITY-ACP, Session record, Deleting), against stand-ins that
//! print what the recorded one did.

mod common;

use std::io;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{Servers, Stuck, answer, fixture, lists, lists_at, refusal, result_of};
use ersa_adapter::fake::FakeTransport;
use ersa_adapter::{
    Adapter, AdapterError, CallOff, Process, ProcessSpec, RecordDeletion, Transport, async_trait,
};
use ersa_adapter_antigravity::AntigravityAdapter;
use serde_json::Value;

const FOLDER: &str = r"C:\work";

/// The session fixture 22 deletes.
const SESSION: &str = "b3b52778-9752-4013-b512-0dfe94e61f9b";

/// What `clean --yes` printed in fixture 22, and how it exited.
fn recorded_clean() -> (Vec<String>, i32) {
    let meta = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../docs/briefs/protocol/fixtures/antigravity/1.5.31/22-delete-command.meta.json");
    let meta: Value = serde_json::from_str(&std::fs::read_to_string(meta).unwrap()).unwrap();
    let ran = &meta["commands"][1];
    assert_eq!(
        ran["args"],
        serde_json::json!(["conversations", "clean", "--yes", SESSION])
    );
    let printed = ran["stdout"].as_str().unwrap();
    let exit = ran["exit"].as_i64().unwrap();
    (printed.lines().map(String::from).collect(), exit as i32)
}

/// A CLI with a script for each of its servers in turn, and one for `clean`.
struct Cli {
    servers: Arc<Servers>,
    clean: Box<dyn Transport>,
    cleaned: Mutex<Vec<ProcessSpec>>,
}

impl Cli {
    fn new(
        servers: impl IntoIterator<Item = FakeTransport>,
        clean: impl Transport + 'static,
    ) -> Arc<Cli> {
        Arc::new(Cli {
            servers: Servers::new(servers),
            clean: Box::new(clean),
            cleaned: Mutex::default(),
        })
    }

    /// The commands started beside the server.
    fn cleaned(&self) -> Vec<ProcessSpec> {
        self.cleaned.lock().unwrap().clone()
    }
}

#[async_trait]
impl Transport for Cli {
    async fn spawn(&self, spec: ProcessSpec) -> io::Result<Box<dyn Process>> {
        if spec.args == ["acp"] {
            return self.servers.spawn(spec).await;
        }
        // The command skips a conversation that a process has open.
        let ended = self.servers.ended.lock().unwrap().len();
        assert_eq!(ended, self.servers.started(), "a server is still up");
        let folder = spec.cwd.as_deref().expect("a folder to run in");
        assert_ne!(folder, FOLDER);
        assert_eq!(std::fs::read_dir(folder)?.count(), 0);
        self.cleaned.lock().unwrap().push(spec.clone());
        self.clean.spawn(spec).await
    }
}

async fn delete(
    cli: &Arc<Cli>,
    session: &str,
    call_off: &CallOff,
) -> Result<RecordDeletion, AdapterError> {
    AntigravityAdapter::with_program("stand-in")
        .delete_record(Arc::clone(cli) as _, FOLDER, session, call_off)
        .await
}

// verifies: PROTO-ANTIGRAVITY-ACP-R43
// verifies: PROTO-ANTIGRAVITY-ACP-R44
#[tokio::test]
async fn a_listed_session_is_deleted_by_the_command_with_its_whole_id() {
    let (printed, exit) = recorded_clean();
    let clean = FakeTransport::new(printed).with_exit_code(exit);
    let cli = Cli::new([lists(&["another", SESSION]), lists(&["another"])], clean);

    let result = delete(&cli, SESSION, &CallOff::default()).await;

    assert_eq!(result.unwrap(), RecordDeletion::Deleted);
    assert_eq!(cli.servers.started(), 2);
    let ran = cli.cleaned();
    assert_eq!(ran.len(), 1);
    assert_eq!(ran[0].program, "stand-in");
    assert_eq!(ran[0].args, ["conversations", "clean", "--yes", SESSION]);
    let folder = ran[0].cwd.as_deref().unwrap();
    assert!(!Path::new(folder).exists(), "{folder} is left");
}

/// Renamed before its first message, so it is listed with no turn.
// verifies: PROTO-ANTIGRAVITY-ACP-R55
#[tokio::test]
async fn a_session_listed_with_no_turn_is_deleted_by_the_command() {
    let never = lists_at(&[SESSION], "0001-01-01T00:00:00Z");
    let clean = FakeTransport::new(["Deleted"]).with_exit_code(0);
    let cli = Cli::new([never, lists(&[])], clean);

    let result = delete(&cli, SESSION, &CallOff::default()).await;

    assert_eq!(result.unwrap(), RecordDeletion::Deleted);
    assert_eq!(cli.cleaned().len(), 1);
}

/// The command would take the second as a prefix of the listed one.
// verifies: PROTO-ANTIGRAVITY-ACP-R43
#[tokio::test]
async fn an_id_the_server_does_not_list_counts_as_deleted_and_never_reaches_the_command() {
    for id in ["0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08", "b3b52778", ""] {
        let cli = Cli::new([lists(&[SESSION])], FakeTransport::new(["unused"]));

        let result = delete(&cli, id, &CallOff::default()).await;

        assert_eq!(result.unwrap(), RecordDeletion::Deleted, "{id}");
        assert_eq!(cli.cleaned(), [], "{id}");
    }
}

/// Nothing says then that the session is gone, before the command or after.
// verifies: PROTO-ANTIGRAVITY-ACP-R44
#[tokio::test]
async fn a_list_that_cannot_be_read_fails_the_deletion_with_its_reason() {
    let handshake = result_of(&fixture("00-probe"), |m| m["method"] == "initialize");
    let refuses = || {
        FakeTransport::new(Vec::<String>::new())
            .hold_open()
            .wait_for_stdin(|_| Ok(()))
            .then_stdout([answer(1, handshake.clone())])
            .wait_for_stdin(|_| Ok(()))
            .then_stdout([refusal(2, -32603, "Internal error")])
    };
    for (servers, commands) in [
        (vec![refuses()], 0),
        (vec![lists(&[SESSION]), refuses()], 1),
    ] {
        let cli = Cli::new(servers, FakeTransport::new([DELETED]));

        let error = delete(&cli, SESSION, &CallOff::default()).await;

        let error = error.unwrap_err().to_string();
        assert!(error.contains("Internal error"), "{error}");
        assert_eq!(cli.cleaned().len(), commands);
    }
}

const MATCHED: &str = "Matched 1 conversation(s) to delete (480.0 KB on disk):";
const DELETED: &str = "Deleted 1 conversation(s), reclaimed 480.0 KB.";

/// It exits as if it had deleted the conversation, and the server still
/// lists it, or it fails, and the server is not asked.
// verifies: PROTO-ANTIGRAVITY-ACP-R44
#[tokio::test]
async fn a_command_that_did_not_delete_the_conversation_fails_with_its_words() {
    let row = "  b3b52778  480.0 KB  2026-12-26  main  Count the turnips";
    for (stdout, stderr, code, asked, says) in [
        (
            &[MATCHED, row][..],
            &["disk error"][..],
            1,
            1,
            "it exited 1 and said: Matched 1 conversation(s) to delete (480.0 KB on disk): \
             disk error",
        ),
        (
            &[MATCHED, row, DELETED],
            &[],
            0,
            2,
            "(480.0 KB on disk): Deleted 1 conversation(s), reclaimed 480.0 KB.",
        ),
        (&[], &[], 0, 2, "it exited 0 and said: nothing"),
    ] {
        let clean = FakeTransport::new(stdout.to_vec())
            .with_stderr(stderr.to_vec())
            .with_exit_code(code);
        let cli = Cli::new([lists(&[SESSION]), lists(&[SESSION])], clean);

        let error = delete(&cli, SESSION, &CallOff::default()).await;

        let error = error.unwrap_err().to_string();
        assert!(error.ends_with(says), "{error}");
        assert!(!error.contains("turnips"), "the title is left out: {error}");
        assert_eq!(cli.servers.started(), asked);
    }
}

/// A process the command left behind can hold its output open for good.
// verifies: PROTO-ANTIGRAVITY-ACP-R44
#[tokio::test(start_paused = true)]
async fn the_command_is_over_once_it_has_exited() {
    let (printed, _) = recorded_clean();
    let clean = FakeTransport::new(printed).stdout_outlives_process();
    let cli = Cli::new([lists(&[SESSION]), lists(&[])], clean);

    let result = delete(&cli, SESSION, &CallOff::default()).await;

    assert_eq!(result.unwrap(), RecordDeletion::Deleted);
}

// verifies: PROTO-ANTIGRAVITY-ACP-R45
#[tokio::test]
async fn a_deletion_called_off_before_the_command_starts_none() {
    let cli = Cli::new([lists(&[SESSION])], FakeTransport::new([DELETED]));
    let call_off = CallOff::default();
    call_off.call_off();

    let error = delete(&cli, SESSION, &call_off).await.unwrap_err();

    assert!(matches!(&error, AdapterError::Io(e) if e.kind() == io::ErrorKind::Interrupted));
    assert_eq!(cli.cleaned(), []);
}

/// Core gives up after 30 seconds. The first list takes 10 of the 25 here.
// verifies: PROTO-ANTIGRAVITY-ACP-R45
#[tokio::test(start_paused = true)]
async fn a_command_still_running_25_seconds_into_the_deletion_is_ended() {
    let stuck = Stuck::default();
    let handshake = result_of(&fixture("00-probe"), |m| m["method"] == "initialize");
    let entry = serde_json::json!({ "sessionId": SESSION });
    let slow = FakeTransport::new(Vec::<String>::new())
        .hold_open()
        .wait_for_stdin(|_| Ok(()))
        .then_pause(Duration::from_secs(10))
        .then_stdout([answer(1, handshake)])
        .wait_for_stdin(|_| Ok(()))
        .then_stdout([answer(2, serde_json::json!({ "sessions": [entry] }))]);
    let cli = Cli::new([slow], stuck.clone());
    let began = tokio::time::Instant::now();

    let error = delete(&cli, SESSION, &CallOff::default()).await;

    let error = error.unwrap_err().to_string();
    assert!(error.contains("did not end in time"), "{error}");
    assert_eq!(cli.cleaned().len(), 1);
    assert_eq!(stuck.kills.load(Ordering::SeqCst), 1);
    assert_eq!(began.elapsed(), Duration::from_secs(25));
}
