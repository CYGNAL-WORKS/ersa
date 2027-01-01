//! Renaming a session, which the server has no way to do: the CLI's hub does
//! it (ADR 0061; PROTO-ANTIGRAVITY-ACP, Session record, Renaming). The hub is
//! a web service on this machine, `agy --hub`. It is started for one rename,
//! asked for that title alone, and ended.

use std::collections::BTreeMap;
use std::io;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::time::Duration;

use ersa_adapter::{AdapterError, Transport};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::Instant;

use crate::command;
use crate::driver::AntigravityAdapter;
use crate::list;
use crate::probe::empty_folder;

/// The longest title recorded, which came back whole (fixture 1.6.7/01).
pub(crate) const MAX_TITLE_CHARS: usize = 300;

/// How long a whole rename may take before its hub is ended. Core gives up
/// after 30 seconds and tells the person the session kept its name, so
/// nothing may still be naming it then (PROTO-ANTIGRAVITY-ACP-R51).
const RENAME_LIMIT: Duration = Duration::from_secs(25);

/// How long to wait before asking again whether the hub is ready, which
/// takes it about a quarter of a second (fixture 1.6.7/01).
const READY_POLL: Duration = Duration::from_millis(100);

/// The variable the hub takes its token from, and the header a call gives it
/// in. Arguments are no place for it: other programs can read them.
const TOKEN_VARIABLE: &str = "ANTIGRAVITY_SERVER_CSRF_TOKEN";
const TOKEN_HEADER: &str = "x-antigravity-csrf-token";

/// The call that sets a title.
const UPDATE: &str = "/product.v1.ConversationService/UpdateConversation";

/// More than any answer to the two requests made here.
const MAX_ANSWER_BYTES: u64 = 64 * 1024;

/// Renames session `id`, which a process of Ersa's has open.
pub(crate) async fn rename_live(
    adapter: &AntigravityAdapter,
    transport: &dyn Transport,
    id: &str,
    title: &str,
) -> Result<(), AdapterError> {
    let deadline = Instant::now() + RENAME_LIMIT;
    rename(adapter, transport, empty_folder()?, id, title, deadline).await
}

/// Renames session `id`, which no process of Ersa's has open. One the server
/// does not list has no record to rename (PROTO-ANTIGRAVITY-ACP-R52): what
/// the hub does with an id it does not know is not recorded.
pub(crate) async fn rename_stopped(
    adapter: &AntigravityAdapter,
    transport: &dyn Transport,
    id: &str,
    title: &str,
) -> Result<(), AdapterError> {
    let deadline = Instant::now() + RENAME_LIMIT;
    let listing = list::holds(adapter, transport, id, deadline).await;
    let (folder, listed) = listing.map_err(|e| match e {
        // Core reads `NotFound` as no record, and here the CLI is missing.
        AdapterError::Io(e) if e.kind() == io::ErrorKind::NotFound => {
            AdapterError::NotStarted(e.to_string())
        }
        e => e,
    })?;
    if !listed {
        let gone = "Antigravity does not list this session";
        return Err(io::Error::new(io::ErrorKind::NotFound, gone).into());
    }
    rename(adapter, transport, folder, id, title, deadline).await
}

/// Runs a hub in `folder`, an empty one, for as long as it takes to name
/// session `id` (PROTO-ANTIGRAVITY-ACP-R50, R51).
async fn rename(
    adapter: &AntigravityAdapter,
    transport: &dyn Transport,
    folder: TempDir,
    id: &str,
    title: &str,
    deadline: Instant,
) -> Result<(), AdapterError> {
    let port = free_port().await?;
    let token = uuid::Uuid::new_v4().to_string();
    let args = ["--hub", "--hub-port", &port.to_string()];
    let env = BTreeMap::from([(TOKEN_VARIABLE.to_string(), token.clone())]);
    let cwd = folder.path().to_string_lossy();
    let hub = adapter.spawn_with(transport, &args, &cwd, env).await?;

    let mut answer = None;
    let named = async {
        answer = Some(tokio::time::timeout_at(deadline, name(port, &token, id, title)).await);
    };
    // Once named, or out of time, the hub is killed. What it prints is thrown
    // away: an address that holds the token.
    command::until_end(hub, named).await?;
    let failed = |why: String| Err(AdapterError::Protocol(why));
    match answer {
        Some(Ok(Ok((200, _)))) => Ok(()),
        Some(Ok(Ok((status, body)))) => failed(format!(
            "Antigravity did not rename the session: {}",
            why_refused(status, &body)
        )),
        Some(Ok(Err(e))) => Err(e.into()),
        Some(Err(_)) => failed(format!(
            "Antigravity did not rename the session within {} seconds.",
            RENAME_LIMIT.as_secs()
        )),
        // The hub ended by itself first, as an older CLI's does at once.
        None => failed(
            "Antigravity stopped before it could rename the session. Renaming one needs \
             Antigravity 1.6.0 or later."
                .into(),
        ),
    }
}

/// A port nothing listens on now.
async fn free_port() -> io::Result<u16> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    Ok(listener.local_addr()?.port())
}

/// Waits until the hub on `port` is ready, then has it set the title: the
/// status it answered with, and the answer's body.
async fn name(port: u16, token: &str, id: &str, title: &str) -> io::Result<(u16, String)> {
    let health =
        format!("GET /healthz HTTP/1.1\r\nHost: localhost:{port}\r\nConnection: close\r\n\r\n");
    while !matches!(ask(port, &health).await, Ok((200, _))) {
        tokio::time::sleep(READY_POLL).await;
    }
    let body = json!({ "conversationId": id, "annotations": { "title": title } }).to_string();
    let update = format!(
        "POST {UPDATE} HTTP/1.1\r\nHost: localhost:{port}\r\nConnection: close\r\n\
         Content-Type: application/json\r\nConnect-Protocol-Version: 1\r\n\
         {TOKEN_HEADER}: {token}\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    ask(port, &update).await
}

/// Sends one HTTP request and reads the answer to its end. Written here
/// because Core has no HTTP client, and these two requests need only the
/// status and, for a refusal, its words.
async fn ask(port: u16, request: &str) -> io::Result<(u16, String)> {
    let mut stream = connect(port).await?;
    stream.write_all(request.as_bytes()).await?;
    let mut answer = Vec::new();
    stream
        .take(MAX_ANSWER_BYTES)
        .read_to_end(&mut answer)
        .await?;
    let answer = String::from_utf8_lossy(&answer);
    let (head, body) = answer.split_once("\r\n\r\n").unwrap_or((&answer, ""));
    let status = head
        .split(' ')
        .nth(1)
        .and_then(|status| status.parse().ok());
    let status =
        status.ok_or_else(|| io::Error::other("Antigravity's hub did not answer in HTTP"))?;
    Ok((status, body.to_string()))
}

/// The hub listens on `localhost`, which can be either address.
async fn connect(port: u16) -> io::Result<TcpStream> {
    tokio::select! {
        Ok(stream) = TcpStream::connect((Ipv4Addr::LOCALHOST, port)) => Ok(stream),
        Ok(stream) = TcpStream::connect((Ipv6Addr::LOCALHOST, port)) => Ok(stream),
        else => Err(io::ErrorKind::ConnectionRefused.into()),
    }
}

/// The refusal's own words, `message` of its JSON
/// (https://connectrpc.com/docs/protocol), else its status. The body can come
/// in chunks, whose lengths stand around the JSON.
fn why_refused(status: u16, body: &str) -> String {
    let json = body.find('{').zip(body.rfind('}'));
    json.and_then(|(from, to)| serde_json::from_str::<Value>(&body[from..=to]).ok())
        .and_then(|refusal| refusal["message"].as_str().map(String::from))
        .unwrap_or_else(|| format!("its web service answered with status {status}"))
}
