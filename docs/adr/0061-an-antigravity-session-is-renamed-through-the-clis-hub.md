# 0061: An Antigravity session is renamed through the CLI's hub

- Status: accepted
- Date: 2026-12-31
- Extends: 0055, which chose the Agent Client Protocol server as the one interface to Antigravity
- Related briefs: PROTO-ANTIGRAVITY-ACP, ARCH-CORE

## Context

A person running several Antigravity sessions tells them apart by their names, and the Agent Client Protocol server has no way to give one. The owner, 2026-12-24: "we need parity". Asked on 2026-12-31 whether Ersa should use a web service an update could break or go without Rename for now: "We should use whatever rename feature that VSIX uses". Antigravity's extension for VS Code (1.14.0, read on 2026-12-24) has no rename of its own. It runs the CLI's hub, `agy --hub`, a web service on this machine, and shows the hub's page.

He then pointed out the CLI's own `/rename` and asked "Can we retry the streaming json mode?". Recorded on CLI 1.6.7 (`antigravity/1.6.7/01-rename-ways`):

- `/rename` in streaming JSON is refused, as in print mode: it works in the CLI's own screen alone, and Ersa drives no terminal (PRD-ERSA, Out of scope).
- The hub renamed a session that was closed, one open in another process and one with no message yet. The server's list showed each new title, and no title of the CLI's own making replaced it. The hub was ready in under half a second, ran none of the folder's hooks, did not take up a turn that had been cut off, and left nothing running.

The hub's page (https://antigravity.google/docs/cli/hub) describes the service and none of its calls. The CLI ships a description of them for its own agents.

## Options considered

1. **The hub, for a rename alone.** What the vendor's own page does. An update can change the call without notice, and it is a second interface.
2. **No Rename until the server has one** (https://github.com/google-antigravity/antigravity-cli/issues/2660). Nothing to break, and no parity.
3. **Writing the CLI's files.** Nothing describes them, and the backend owns them.

## Decision

Option 1. Ersa starts a hub for one rename, with a token made for it, asks it for that title and nothing else, and ends it. Everything else goes through the Agent Client Protocol server, as ADR 0055 has it.

## Consequences

- A rename takes about a second, and longer for a stopped session, which is looked up in the server's list first.
- Renaming needs CLI 1.6.0 or later. On an older one it fails and says so.
- Ersa reaches the hub over this machine's loopback address, outside the transport that carries an adapter's processes. For a session on a remote host the remote design has to carry it (ARCH-CORE, Open questions).
- Once the server has a rename of its own, Ersa uses that and this record ends.
