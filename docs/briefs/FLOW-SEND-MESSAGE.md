---
id: FLOW-SEND-MESSAGE
type: flow
title: Write to a session
status: ready
references: [LAY-SHELL, PROTO-CORE-API]
adrs: [0011, 0042]
---

# Write to a session

## Intent

The user writes to the agent in the composer, on the new-session screen and on every session, and can add files, images and folders to a message. A message goes as one turn; from the moment it is sent until the turn ends, the composer's send becomes stop, which cancels a message that hasn't reached the agent and otherwise interrupts the turn. While the agent works, Enter still sends: the message waits in the backend, which takes it into the agent's work at its next step or runs it when the turn ends, as in Claude Desktop, and stop leaves it waiting. When a message can't be sent, the composer says why above the box and keeps the message, so nothing the user wrote is lost. When Ersa can't reach the sessions, the composer says so and waits.

An attachment is a file, an image or a folder that goes with a message. The user adds one from the composer's attach menu (files, images, or a folder, each through the system's dialog), by pasting an image, or by dropping files, images and folders on the box. Attachments sit in the box above the words, each with its name and a detail (an image's or file's size, a text file's line count, or that it is a folder), except an image Ersa holds the bytes of, which shows as a preview of itself, as in Claude Desktop's composer; each can be removed before sending. A dialog that fails to open is not a cancel: the composer says so above its box, so the user knows to try again (R23). An image goes to the backend as an image the agent sees. A file or folder goes as its path, which the agent reads itself; one from outside the session's workspace is copied into the session's scratch folder in the workspace first, so the agent reads it where it works (PROTO-CORE-API, Turns and attachments). The transcript shows a sent message's attachments with it.

`docs/design/COMPOSER.md` says how the composer looks in each state.

## Requirements

- **FLOW-SEND-MESSAGE-R01**: When the user presses Enter, or chooses send, with words or an attachment in the composer, Ersa shall send them to the active session as one message and clear the composer once the session has accepted it; Shift+Enter shall start a new line.
- **FLOW-SEND-MESSAGE-R02**: Anything the user writes or attaches while a message is being sent shall stay in the composer after that message is accepted.
- **FLOW-SEND-MESSAGE-R03**: From the moment the user sends until the agent's turn ends, the composer shall offer stop in place of send; choosing stop before the message reaches the agent shall cancel the send and keep the message in the composer, and choosing it after shall interrupt the turn.
- ~~**FLOW-SEND-MESSAGE-R04**~~: retired 2026-11-09 (a message written while the agent works is sent and waits), replaced by R18.
- **FLOW-SEND-MESSAGE-R05**: When a message is refused, Ersa shall show the reason above the composer's box, in the user's terms, and keep the message and its attachments in the composer until the user sends again or changes it.
- **FLOW-SEND-MESSAGE-R06**: When Ersa can't reach the sessions, the composer shall say so above its box and be unavailable, keeping what the user had written, until Ersa reaches them again.
- **FLOW-SEND-MESSAGE-R07**: The composer's attach menu shall offer adding files, adding images and adding a folder, each through the system's dialog, and shall say that attachments can also be pasted or dropped on the box.
- **FLOW-SEND-MESSAGE-R08**: When the user pastes an image into the composer, Ersa shall attach it; when the user drops files, images or folders on the composer's box, Ersa shall attach each of them.
- ~~**FLOW-SEND-MESSAGE-R09**~~: retired 2026-12-15 (an image whose bytes Ersa holds shows as itself), replaced by R26 to R28.
- **FLOW-SEND-MESSAGE-R10**: When an attachment is one Ersa can't send (an image of a kind or size the backend does not take, a folder too large to copy, or a path that no longer exists), Ersa shall say why beside that attachment and send nothing until the user removes it.
- **FLOW-SEND-MESSAGE-R11**: The transcript shall show each message's attachments with it: an image as an image, a file or folder by its name.
- **FLOW-SEND-MESSAGE-R12**: Adding the same file or folder twice to one message shall attach it once.
- **FLOW-SEND-MESSAGE-R13**: Ersa shall attach only a path the user named: one picked in the system's dialog or dropped on the box.
- ~~**FLOW-SEND-MESSAGE-R14**~~: retired 2026-11-07 (a file or folder is judged by its target), replaced by R17.
- **FLOW-SEND-MESSAGE-R15**: When Ersa can't tell whether a message reached the agent (the session was lost mid-send, or the send got no answer), the composer shall say so above its box and keep the message, and shall not say it failed.
- ~~**FLOW-SEND-MESSAGE-R16**~~: retired 2026-12-15 (a new session's first message says where it is in the transcript, FLOW-NEW-SESSION-R58), replaced by R29.
- **FLOW-SEND-MESSAGE-R29**: While a message sent from a session's composer is on its way to the agent, the composer shall show where it is: how far its attachments are copied, or that the backend is starting.
- **FLOW-SEND-MESSAGE-R17**: Before the message is sent, a file or folder whose target is outside the session's workspace shall say that it will be copied into the workspace, and where.
- **FLOW-SEND-MESSAGE-R18**: While the agent is working, Enter with words or an attachment in the composer shall send them as one message, which waits and runs when the turn ends, and the composer shall clear once the session has accepted it.
- **FLOW-SEND-MESSAGE-R19**: While a sent message waits in the backend, the status line above the composer's box shall say so, from the session's `waiting` so that it survives a reload. In the window that sent it, one waiting message shall be named by its first words, or by its first attachment when it has none; otherwise, and when several wait, the line shall say how many.
- **FLOW-SEND-MESSAGE-R21**: After the user chooses stop, Ersa shall take no further choice of stop until the turn it stops has ended, or, when the stop only canceled a message on its way, until that message is canceled.
- **FLOW-SEND-MESSAGE-R22**: When the user pastes a clipboard that holds both text and an image, Ersa shall attach the image and paste the text.
- **FLOW-SEND-MESSAGE-R23**: When the system's dialog for adding an attachment fails to open, the composer shall attach nothing and, while its box is available, say above the box that Ersa couldn't open it, in place of what was said there; it shall stop saying so when the user next chooses an item of the attach menu, attaches something, or sends a message.
- **FLOW-SEND-MESSAGE-R24**: When, after the dialog failed, a send's outcome becomes one Ersa can't tell, a message is refused or a change to the session is refused, the composer shall stop saying that the dialog failed.
- **FLOW-SEND-MESSAGE-R25**: When the user leaves a session, for another session, the new-session screen or a page, and later comes back to it, the session's composer shall hold the words and attachments that were in its box when the user left, and the last message sent from it as that message has ended meanwhile: cleared once the session accepted it (R01, R02), kept with its reason once it was refused (R05, R10), kept and said to be unknown when Ersa can't tell (R15), and otherwise showing where it is (R29). Each session's composer shall hold only its own, and shall keep it as long as the window is open, through archiving the session and resuming it. A line about the composer itself, such as R23's, is not kept.
- **FLOW-SEND-MESSAGE-R20**: When the user chooses stop while a message waits, Ersa shall interrupt only the running turn, and the waiting message shall run next.
- **FLOW-SEND-MESSAGE-R26**: Each attachment that does not show as a preview (R27) shall show its name and its detail: the size of an image, the line count of a text file and the size of any other file, or that it is a folder.
- **FLOW-SEND-MESSAGE-R27**: An image whose bytes Ersa holds, one pasted or one picked or dropped whose bytes Core gave (an image of at most 10 MB), shall show as a preview of itself in place of its name and detail, giving its name and size to assistive technology, unless it is marked as one Ersa can't send (R10).
- **FLOW-SEND-MESSAGE-R28**: Each attachment shall offer to remove it before the message is sent.

## Verification

The replay server refuses `session.send` and `session.interrupt` (PROTO-CORE-API, Conformance), so R01, R03 and R05 run against a fake client in the Interface's tests, and end to end against a real Core with a stand-in backend. The system's dialogs and the clipboard are replaced by stand-ins in the Interface's tests; dropping and pasting in the running app is an owner check.

## Open questions

- Whether a session's unsent words should survive a reload of the window or a restart of Ersa, as a draft kept in storage. R25 keeps them while the window lives; what Claude Desktop does across a restart is not recorded.
- Whether a pasted clipboard holding both text and an image, as copied spreadsheet cells do, should attach the image at all: R22 keeps both so nothing is lost, and the user removes the one they don't want.
- Dictation: whether the composer takes speech, and through what (the owner's mockup draws a microphone beside the session controls).
- Whether a block of text the user writes that looks like Ersa's attachment list can be told from Ersa's own (PROTO-CLAUDE-CODE-STREAM, User message).
- Whether Ersa should refuse attachments that are likely secrets before copying them (PROTO-CORE-API).
- Whether pasting files copied in the system's file manager attaches them, where the webview gives their contents but not their paths.
- How the user sends Enter's newline and send on a keyboard without Shift, and whether Ctrl+Enter sends.
