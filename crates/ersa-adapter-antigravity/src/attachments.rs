//! A message's attachments as the server takes them
//! (PROTO-ANTIGRAVITY-ACP, Attachments): after the message's text, one block
//! for each, in the order the person added them.
//!
//! Sending builds the blocks; projecting reads them back.

use ersa_adapter::{ImageLimits, OutgoingAttachment, OutgoingMessage};
use ersa_protocol::events::MessageAttachment;
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use serde_json::{Value, json};

/// The images the server takes, each type as a recording shows it
/// (fixtures 09 and 17), at most as large as the vendor's page allows
/// (PROTO-ANTIGRAVITY-ACP-R25). Core refuses any other before it is sent.
pub(crate) const IMAGES: ImageLimits = ImageLimits {
    media_types: &["image/png", "image/gif", "image/jpeg", "image/webp"],
    max_bytes: 20 * 1024 * 1024,
};

/// What an address's path keeps as it is; every other byte is escaped.
const ESCAPED: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'.')
    .remove(b'_')
    .remove(b'~')
    .remove(b'/')
    .remove(b':');

/// The `file:` address of the folder `cwd`, with no `/` at its end. A path
/// that begins with a drive or with a network share's `\\\\` is a Windows one
/// whatever host reads it, so a recorded line projects alike everywhere. A
/// share's server is the address's host, so it takes the place of the third
/// slash.
fn folder_address(cwd: &str) -> String {
    let slashed = || cwd.replace('\\', "/");
    let path = match cwd.as_bytes() {
        [drive, b':', ..] if drive.is_ascii_alphabetic() => format!("/{}", slashed()),
        [b'\\', b'\\', ..] => slashed().split_off(2),
        _ => cwd.to_string(),
    };
    format!("file://{}", utf8_percent_encode(&path, ESCAPED))
}

/// The blocks of a `session/prompt` for `message`, in a session whose folder
/// is `cwd`.
pub(crate) fn blocks(message: &OutgoingMessage, cwd: &str) -> Vec<Value> {
    let mut blocks = Vec::new();
    if !message.text.is_empty() {
        blocks.push(json!({ "type": "text", "text": message.text }));
    }
    let folder = folder_address(cwd);
    // Core gives a path relative to the workspace, with `/` between its
    // parts. A folder's address ends in `/`, which is all that tells it from
    // a file's.
    let link = |path: &str, end: &str| {
        let name = path.rsplit('/').next().unwrap_or(path);
        let uri = format!("{folder}/{}{end}", utf8_percent_encode(path, ESCAPED));
        json!({ "type": "resource_link", "uri": uri, "name": name })
    };
    for attachment in &message.attachments {
        blocks.push(match attachment {
            OutgoingAttachment::Image { media_type, data } => {
                json!({ "type": "image", "data": data, "mimeType": media_type })
            }
            OutgoingAttachment::File { path } => link(path, ""),
            OutgoingAttachment::Folder { path } => link(path, "/"),
        });
    }
    blocks
}

/// The attachments among a prompt's `blocks`, in their order, each path
/// relative to the session's folder `cwd` again
/// (PROTO-ANTIGRAVITY-ACP-R39). Any other block is no attachment.
pub(crate) fn read(blocks: &[Value], cwd: &str) -> Vec<MessageAttachment> {
    let folder = folder_address(cwd) + "/";
    let one = |block: &Value| match block["type"].as_str()? {
        "image" => Some(MessageAttachment::Image {
            media_type: block["mimeType"].as_str()?.into(),
            data: block["data"].as_str()?.into(),
        }),
        "resource_link" => {
            let path = block["uri"].as_str()?.strip_prefix(&folder)?;
            let decoded = |path: &str| percent_decode_str(path).decode_utf8_lossy().into_owned();
            Some(match path.strip_suffix('/') {
                Some(path) => MessageAttachment::Folder {
                    path: decoded(path),
                },
                None => MessageAttachment::File {
                    path: decoded(path),
                },
            })
        }
        _ => None,
    };
    blocks.iter().filter_map(one).collect()
}
