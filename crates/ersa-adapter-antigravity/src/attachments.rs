//! A message's attachments as the server takes them
//! (PROTO-ANTIGRAVITY-ACP, Attachments): after the message's text, one block
//! for each, in the order the person added them.

use ersa_adapter::{ImageLimits, OutgoingAttachment, OutgoingMessage};
use serde_json::{Value, json};

/// The images the server takes, each type as a recording shows it
/// (fixtures 09 and 17), at most as large as the vendor's page allows
/// (PROTO-ANTIGRAVITY-ACP-R25). Core refuses any other before it is sent.
pub(crate) const IMAGES: ImageLimits = ImageLimits {
    media_types: &["image/png", "image/gif", "image/jpeg", "image/webp"],
    max_bytes: 20 * 1024 * 1024,
};

/// The blocks of a `session/prompt` for `message`.
pub(crate) fn blocks(message: &OutgoingMessage) -> Vec<Value> {
    let mut blocks = vec![json!({ "type": "text", "text": message.text })];
    for attachment in &message.attachments {
        match attachment {
            OutgoingAttachment::Image { media_type, data } => {
                blocks.push(json!({ "type": "image", "data": data, "mimeType": media_type }));
            }
            OutgoingAttachment::File { .. } | OutgoingAttachment::Folder { .. } => {}
        }
    }
    blocks
}
