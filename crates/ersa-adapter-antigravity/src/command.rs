//! The CLI's one-shot commands: those that answer and exit, beside the
//! server, `agy acp`; and how a process of its own is run to its end.

use std::future::Future;
use std::pin::pin;
use std::time::Duration;

use ersa_adapter::{AdapterError, LineReader, Process, ProcessExit, Transport};

use crate::driver::AntigravityAdapter;

/// How long the output may go on after the command has exited: a process it
/// left behind can hold the pipe open for good.
const REST_OF_OUTPUT: Duration = Duration::from_secs(1);

/// How a command ended, and what it printed until then.
pub(crate) struct Ended {
    pub(crate) exit: ProcessExit,
    pub(crate) stdout: Vec<String>,
    pub(crate) stderr: Vec<String>,
}

/// Runs `agy` with `args` in the folder `cwd`, with no input, to its exit.
/// `None` when `stop` came first: the command is killed then.
pub(crate) async fn run(
    adapter: &AntigravityAdapter,
    transport: &dyn Transport,
    args: &[&str],
    cwd: &str,
    stop: impl Future<Output = ()>,
) -> Result<Option<Ended>, AdapterError> {
    let mut process = adapter.spawn(transport, args, cwd).await?;
    drop(process.take_stdin());
    until_end(process, stop).await
}

/// Waits for `process` to exit, reading what it prints. `None` when `stop`
/// came first: the process is killed then.
pub(crate) async fn until_end(
    mut process: Box<dyn Process>,
    stop: impl Future<Output = ()>,
) -> Result<Option<Ended>, AdapterError> {
    let (out, err) = (process.take_stdout(), process.take_stderr());
    let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
    let exit = {
        // `pin!` lets the loop poll the same two futures again each round.
        let mut stop = pin!(stop);
        let mut read = pin!(async {
            tokio::join!(read_into(out, &mut stdout), read_into(err, &mut stderr));
        });
        let mut all_read = false;
        let exit = loop {
            tokio::select! {
                exit = process.wait() => break exit?,
                // Read while it runs, so a full pipe never holds it up.
                () = &mut read, if !all_read => all_read = true,
                () = &mut stop => {
                    process.kill().await?;
                    return Ok(None);
                }
            }
        };
        if !all_read {
            // What came in time is kept.
            let _ = tokio::time::timeout(REST_OF_OUTPUT, read).await;
        }
        exit
    };
    Ok(Some(Ended {
        exit,
        stdout,
        stderr,
    }))
}

/// Adds each line of `reader` to `lines`, until it ends or fails.
async fn read_into(reader: Option<Box<dyn LineReader>>, lines: &mut Vec<String>) {
    if let Some(mut reader) = reader {
        while let Ok(Some(line)) = reader.next_line().await {
            lines.push(line);
        }
    }
}
