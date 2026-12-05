---
id: FLOW-APPROVE-PERMISSION
type: flow
title: Answer a session from the shelf
status: ready
references: [LAY-SHELL, PROTO-CORE-API, PROTO-AGENT-EVENTS, PROTO-HARNESS-TOOLS]
adrs: [0014]
---

# Answer a session from the shelf

## Intent

An agent asks to run a command, edit a file, or use a tool, or asks the user a question. The session's tile in the rail marks that it needs the user, and its chevron is the handle of the shelf. When the user chooses the chevron, the shelf pulls out of the tile over the edge of the transcript and holds the oldest pending request with its controls: what is being asked, and the session's context and cost so far. The user answers there, and the agent continues. The active session never changes: several sessions' requests are answered in turn from the rail, and opening the transcript is available for context but never required. `LAY-SHELL` says where the shelf sits; `docs/design/RAIL.md` (The shelf) says how it looks.

The shelf is the user's to open: a request arriving never opens it or moves focus, and the tile's chevron and its words are how Ersa says a session waits.

The shelf is for sessions other than the active one. The active session's requests are answered on its transcript's cards, so its tile's chevron opens no shelf, and making a session active closes its shelf. The shelf and a transcript card never show the same request at once.

The answers are the ones the request carries: what the backend accepts for it, as the agent offered them. For a permission request that is allowing, denying, and the request's own suggestions; for a question, its options, the user's own words where the question takes them, or declining to answer. Ersa invents no answer of its own to a request. A suggestion's label is where Ersa says how far a lasting answer reaches, so it is always shown whole (R30): Claude Desktop never cuts what its lasting answer covers either (`claude-desktop/permission-2026-11-14.txt`).

What the shelf reads comes from the session's events (`PROTO-AGENT-EVENTS`, Permission and Question): Ersa follows the session's events while its shelf is open (`PROTO-CORE-API`, `session.subscribe`) and stops when it closes, and answers with `session.decide_permission` and `session.answer_question`. The tile's pending list says that a session waits and for how many requests; the events say what each request is, and their order is the requests' order. An answer has four ends: Core applies it and the request goes; Core refuses it; it could not be sent; or it was sent and no reply came, so Ersa can't tell whether Core applied it. Only the last is never called a failure: once Ersa can reach Core, the shelf says it can't tell and offers the answers again, and the composer treats a message the same way (FLOW-SEND-MESSAGE-R15) (R19, R31, R33). An answer Core accepted that is still on its way when Ersa connects anew is let go, so its request can be answered again if it is still pending (R32). A request the shelf can't show, because its kind is unknown or its event is not held, is the oldest when Core has let go of the session's earliest events, and otherwise the newest (R29). The events can say a request is answered before the tile's list does. Until the list catches up and the shelf closes or moves on to a message (R36, R37), the shelf keeps what it last showed, a request's answers unavailable (R34); one that has shown nothing of the kind says that every request from the session is answered (R35), so the user who chose the chevron is told why there is nothing to answer.

The shelf also holds a session's messages to the person, behind its requests, since a request holds up the agent's work and a message is there to be read. A message is not a request: the agent offers no answers for it, so its answers are the person's own, Reply, which sends their words to the session as a message, and Done, which marks it read. The shelf shows the oldest unread message once no request is pending, and moves to the next as each is read. Core's tile says how many messages are unread (`PROTO-CORE-API`); the events say what each one is (`PROTO-AGENT-EVENTS`, Person), and the shelf reads it with the requests. A chevron and a shelf are named for what they hold: a request when one is pending, else a message.

## Requirements

Opening and closing

- **FLOW-APPROVE-PERMISSION-R01**: When the user chooses the chevron of a tile whose session is not the active one and has a pending permission request or question, Ersa shall open that tile's shelf showing the session's oldest pending request, the one whose event came first, with a request it can't show placed as R29 says, and shall leave the active session unchanged.
- **FLOW-APPROVE-PERMISSION-R02**: Ersa shall open a shelf only when the user chooses its tile's chevron; a request arriving for any session shall not open a shelf or move keyboard focus.
- **FLOW-APPROVE-PERMISSION-R03**: When the user opens a shelf while another is open, Ersa shall close the other one, so that at most one shelf is open.
- **FLOW-APPROVE-PERMISSION-R04**: The open shelf shall overlay the transcript and shall not move, resize or scroll it.
- **FLOW-APPROVE-PERMISSION-R05**: When the shelf opens, Ersa shall move keyboard focus to the shelf itself, not to any of its answers, so that no single key answers a request the user has not read.
- **FLOW-APPROVE-PERMISSION-R06**: When the user presses Escape with focus in the shelf or on its chevron, or chooses the chevron again, Ersa shall close the shelf and put keyboard focus on the chevron.
- **FLOW-APPROVE-PERMISSION-R07**: When the user chooses anything outside the shelf and its tile, or keyboard focus leaves them both, Ersa shall close the shelf and leave focus where the user put it.
- ~~**FLOW-APPROVE-PERMISSION-R08**~~: retired 2026-12-04 (the shelf also holds messages to the person, so it stays open for an unread one), replaced by R36 and R37.
- **FLOW-APPROVE-PERMISSION-R36**: When the session's tile lists no pending request and no unread message any longer, however the last one went, Ersa shall close the shelf; when keyboard focus was in the shelf, Ersa shall put it on the tile, since its chevron is gone.
- **FLOW-APPROVE-PERMISSION-R37**: When the session's tile lists no pending request any longer and the session has an unread message to the person, the shelf shall stay open and show the oldest unread message, with keyboard focus on the shelf itself.
- **FLOW-APPROVE-PERMISSION-R38**: When the user chooses the chevron of a tile whose session is not the active one and has an unread message to the person and no pending request, Ersa shall open that tile's shelf showing the session's oldest unread message, and shall leave the active session unchanged.
- **FLOW-APPROVE-PERMISSION-R34**: While the session's events say that every request its tile lists is answered, an open shelf that has shown a request or R25's note shall keep showing what it last showed: the request, with its answers unavailable, or the note.
- **FLOW-APPROVE-PERMISSION-R35**: While the session's events say that every request its tile lists is answered, an open shelf that has shown neither a request nor R25's note shall say that every request from the session is answered.

More than one request

- **FLOW-APPROVE-PERMISSION-R09**: The shelf shall show the shown request's place as "n of m" whenever m is more than one, where n counts the requests whose details the shelf has shown since it opened that are no longer pending, plus one (a request it can't show, R25, is not one of them), and m is n plus the requests still pending after the shown one; a request that arrives while the shelf is open adds to m, and one answered elsewhere before the shelf showed it takes one from m and adds none to n.
- **FLOW-APPROVE-PERMISSION-R10**: When the shown request is answered and others are pending, the shelf shall stay open and show the next oldest, with keyboard focus on the shelf itself.

A permission request

- **FLOW-APPROVE-PERMISSION-R11**: For a permission request, the shelf shall show "Permission request"; what is asked, being the request's description, else the tool's display name, else its name; the tool's input as the transcript's permission card shows it; the blocked path and the reason when the request gives them; and the session's context ring and cost as its tile shows them.
- **FLOW-APPROVE-PERMISSION-R12**: For a permission request, the shelf shall offer the answers the request carries: Deny, Allow, and one answer per suggestion in the request, labeled with the suggestion's label, and no suggestion when the request's flags suppress always allowing.
- **FLOW-APPROVE-PERMISSION-R30**: The shelf and the transcript's permission card shall show each suggestion's whole label, on as many lines as it needs and breaking within a word where it must, never cut.
- **FLOW-APPROVE-PERMISSION-R13**: When the user chooses Allow, Deny, or a suggestion, Ersa shall send `session.decide_permission` with behavior `allow`, `deny`, or `allow` with that suggestion's index in `apply_suggestions`, respectively, and no message or updated input.
- **FLOW-APPROVE-PERMISSION-R14**: Allow shall be the shelf's primary answer, except when the request's flags say it defaults to no, when Deny shall be.

A question

- **FLOW-APPROVE-PERMISSION-R15**: For a question, the shelf shall show "Question", then each of the request's questions with its header when it has one, its text and, beneath it, its options with their descriptions as choices of one, or of any number when the question allows several; and a text field for the user's own words when the question has no options or takes text beside them.
- **FLOW-APPROVE-PERMISSION-R16**: The shelf shall offer Answer for a question, available once every question in the request has an answer; when the user chooses it, Ersa shall send `session.answer_question` with one answer per question: the chosen option's id or the chosen options' ids, or the user's own words with `own_words` set (`PROTO-AGENT-EVENTS`, `question.answered`).
- **FLOW-APPROVE-PERMISSION-R17**: When the active session has a pending question, the transcript's question card shall offer the same answers as the shelf would.
- **FLOW-APPROVE-PERMISSION-R26**: The chevron on the active session's tile shall open no shelf, and when the user makes the session whose shelf is open the active one, Ersa shall close the shelf.
- **FLOW-APPROVE-PERMISSION-R27**: The transcript's permission card shall offer the same answers as the shelf would for that request, with the same primary answer.
- **FLOW-APPROVE-PERMISSION-R28**: For a question, the shelf and the transcript's question card shall also offer Decline, available at once; when the user chooses it, Ersa shall send `session.answer_question` with `declined` and no answers.

A message to the person

- **FLOW-APPROVE-PERMISSION-R39**: For a message to the person, the shelf shall show "Message", the message's words as the transcript shows the agent's text, its images as an attached image shows in a message, and the session's context and cost.
- **FLOW-APPROVE-PERMISSION-R40**: For a message to the person, the shelf shall offer Done, available at once, and Reply, a text field and a send available once the field holds words; it shall offer no answer the message does not.
- **FLOW-APPROVE-PERMISSION-R41**: When the user chooses Done, Ersa shall mark the shown message read; when the user sends a Reply, Ersa shall send the words to the session as a message, as the composer sends one (FLOW-SEND-MESSAGE), and mark the shown message read once the session has accepted it.
- **FLOW-APPROVE-PERMISSION-R42**: When a Reply or Done is refused or could not be sent, the shelf shall say why, in the user's terms, keep a Reply's words in the field, leave the message unread and offer Reply and Done again; when one was sent and no reply came, it shall say that Ersa can't tell whether it reached the session, as R31 says for an answer, and do the same.
- **FLOW-APPROVE-PERMISSION-R47**: A message to the person arriving for any session shall not open a shelf or move keyboard focus.
- **FLOW-APPROVE-PERMISSION-R48**: When a request arrives while the shelf shows a message, the shelf shall keep showing the message, with the words in its Reply field, until the message is read or the shelf closes, and shall then show the oldest pending request before any other message.
- **FLOW-APPROVE-PERMISSION-R49**: When an unread message's event is no longer among the session's events Core holds, the shelf shall say that the session sent a message Ersa can't show here, and offer Done for it.
- **FLOW-APPROVE-PERMISSION-R43**: When the shown message is marked read and the session has another unread message and no pending request, the shelf shall stay open and show the next oldest, with keyboard focus on the shelf itself, and shall show a message's place among the session's unread messages as "n of m" as R09 counts requests.

Sending an answer

- **FLOW-APPROVE-PERMISSION-R18**: When the user answers from the shelf, Ersa shall send that one answer and make the request's answers unavailable while it is on its way, in the shelf and on the transcript's card if the user makes the session active meanwhile.
- **FLOW-APPROVE-PERMISSION-R19**: When Core refuses an answer, the shelf shall say why, in the user's terms, and offer the request's answers again.
- **FLOW-APPROVE-PERMISSION-R31**: When an answer was sent and no reply to it came, because the call timed out or the connection closed, the shelf and the transcript's card shall, while Ersa can reach Core, say that Ersa can't tell whether the answer reached the agent, not say it was refused, and offer the request's answers again, until the request is no longer pending or the user answers again.
- **FLOW-APPROVE-PERMISSION-R32**: When Ersa connects to Core anew, it shall stop holding as on its way an answer Core accepted before, so that the answers of a request still pending are offered again.
- **FLOW-APPROVE-PERMISSION-R33**: When an answer could not be sent to Core, the shelf shall, while Ersa can reach Core, say why and offer the request's answers again.
- **FLOW-APPROVE-PERMISSION-R20**: While Ersa can't reach Core, the shelf's answers shall be unavailable and the shelf shall say that Ersa is reconnecting.
- **FLOW-APPROVE-PERMISSION-R21**: While Ersa is reading the session's events for the shelf, the shelf shall say it is loading; when reading them fails, it shall say why and offer Retry.
- **FLOW-APPROVE-PERMISSION-R25**: When the shown request is of a kind Ersa doesn't know, or its event is no longer among the session's events Core holds, the shelf shall say that the session is waiting on a request Ersa can't show here, and offer no answers for it.
- **FLOW-APPROVE-PERMISSION-R29**: When ordering a session's pending requests, the shelf shall count a request it can't show (R25) as the oldest when the session's events it holds start after events Core let go of, and otherwise as newer than every request it can show.

Assistive technology

- ~~**FLOW-APPROVE-PERMISSION-R22**~~: retired 2026-12-04 (a chevron is named for a message when only messages wait), replaced by R44.
- ~~**FLOW-APPROVE-PERMISSION-R23**~~: retired 2026-12-04 (a shelf is named for what it shows, and a message is read in its own order), replaced by R45.
- **FLOW-APPROVE-PERMISSION-R44**: The chevron of a session that is not the active one shall be a button that states whether its shelf is open, named "Request from" and the session's title while the session has a pending request, and otherwise "Message from" and the session's title.
- **FLOW-APPROVE-PERMISSION-R45**: The shelf shall be a dialog that leaves the rest of the window usable, named "Request from" and the session's title while it shows a request, "Message from" and the session's title while it shows a message, and as its chevron is named (R44) while it shows neither, read in the order it is shown: what kind, what is asked or the message, its details, the session's readouts, then the answers.
- **FLOW-APPROVE-PERMISSION-R46**: When the shelf shows a message after a request or another message, Ersa shall tell assistive technology politely that a message is now shown and, when there is more than one, its place, "n of m".
- **FLOW-APPROVE-PERMISSION-R24**: When the shelf shows the next request after an answer, Ersa shall tell assistive technology politely what is now shown and its place, "n of m".

## Open questions

- Whether a shelf whose requests are all answered (R34, R35) should say that Ersa is reconnecting while Ersa can't reach Core, as R20 reads. Today it doesn't, since it offers nothing to answer; the tile's list can't catch up until Ersa reaches Core, so the shelf stays as it is meanwhile.
- Whether a turn's end closes a request of that turn still open. Claude Code withdraws its own when a turn is interrupted (`control_cancel_request`), so the case needs a backend that ends a turn while still asking; today only an answer, a withdrawal or the session's end closes a request, so such a request stays answerable while its tool card says it stopped (FLOW-READ-TRANSCRIPT-R16).
- Whether Ersa should take Claude Desktop's shape for a lasting answer: one short answer, with a note in the request that lists what it covers (`claude-desktop/permission-2026-11-14.txt`), in place of one answer per suggestion with the reach in its label (R12). The owner's call, since R12 was the owner's.
- How much of each backend's native permission vocabulary is surfaced versus normalized: a reason with Deny (`message`) and editing the input before allowing (`updated_input`) are not offered yet.
- Keyboard-only path: a shortcut that opens the oldest pending shelf across sessions, and moves to the next session's once one is done.
- Whether a request the shelf can't show should hold the shelf when requests behind it can be shown. Today the requests behind it are answered on the transcript's cards.
- Whether Core should carry each pending request's details on the tile, so that opening a shelf does not read the session's whole event history first.

## Changes

- 2026-12-04: for the Orchestration slice (ADR 0051, PRD-ERSA's open question on whether a message to the person and a question are one thing in the rail): the shelf also holds a session's messages to the person, behind its requests, with Reply and Done, the person's own answers, since the agent offers none for a message. R08 retired for R36 (the shelf closes once no request is pending and no message unread) and R37 (it moves on to an unread message); R38 opens it on a message; R39 to R43 say what a message shows and sends, R47 to R49 what arrives or is missing meanwhile; R22 and R23 retired for R44 and R45, which name a chevron and a shelf for a message when that is what they hold; R46 tells assistive technology. The tests that cited R08, R22 and R23 lose their citations, since none checks the new clauses. Calls the owner may overrule: one place, two kinds; a message behind the requests.

- 2026-12-03: planning pass for #584: the front matter cites ADR 0014, which superseded ADR 0012: permission requests arrive over Claude Code's control channel. No requirement IDs changed.
- 2026-11-20: from #372 inbox: the session's events can say a request is answered before the tile's list does, and nothing said what the open shelf shows meanwhile. It keeps what it last showed, a request's answers unavailable (FLOW-APPROVE-PERMISSION-R34, built without an ID), and one that has shown nothing says every request from the session is answered (R35), not closing at once: the user chose the chevron and is told why there is nothing to answer, and R08 closes the shelf a moment later. R08 reworded to say it is the tile's list that closes the shelf, as built; R34 and R35 added; no requirement retired. `RAIL.md` (The shelf) gives the note and the tone. Whether such a shelf says Ersa is reconnecting is an open question.
- 2026-11-19: from #377 inbox: an answer that was sent and got no reply is not a refusal, since Core may have applied it: the shelf and the transcript's card say Ersa can't tell and offer the answers again, as the composer does for a message (FLOW-APPROVE-PERMISSION-R31). An answer Core accepted that is still on its way is let go on a new connection (R32), and one that could not be sent says why (R33); both were built without an ID. The note leads with a caution glyph, as the composer's does (`RAIL.md`, The shelf). R31 to R33 added; no requirement retired.
- 2026-11-14: from #385 inbox: an open question on a request left open when its turn ends. No requirement IDs changed.
- 2026-11-14: triage of #291: a suggestion's label was cut to one line, so a lasting rule could be granted without its reach in view. The label is shown whole (R30 added), as Claude Desktop shows what its lasting answer covers; whether to take Desktop's one short answer and note is an open question.
- 2026-11-06: from #222 inbox: R09's n counts only requests whose details the shelf showed, so one answered elsewhere before it was shown takes one from m and adds none to n (R09 reworded).
- 2026-11-06: from #215 inbox: where a request the shelf can't show falls in the order (R29 added; R01 reworded to place such a request as R29 says).
- 2026-11-05: a question can be declined (R28 added), as Claude Code accepts (PROTO-CLAUDE-CODE-STREAM, Questions).
- 2026-11-05: owner review: the active session has no shelf (R26 added; R27 gives the transcript's permission card the request's own answers; R01 narrowed to other sessions; R18 no longer joins the shelf and the transcript's card); the shelf shows no workspace (R11, R15); the answers are the ones the request carries (R12 reworded); a question shows its header and option descriptions and takes the user's own words where it allows them (R15, R16). Claude Code's questions are projected and answered (PROTO-CLAUDE-CODE-STREAM, Questions).
- 2026-11-05: specified from the owner's decisions and the Rail mockup's shelf: opened only from the chevron, one at a time, over the transcript's edge, oldest request first with its place, focus in and back, what a permission request and a question show and send, one answer between the shelf and the transcript's card, and what assistive technology hears. Status ready; FLOW-APPROVE-PERMISSION-R01 to R25 added. Closing on the last answer puts focus on the tile rather than on the chevron the owner named, since the chevron goes once nothing is pending (R08). Closes the open questions on an "approve all" option (the request's own suggestions, never offered when it suppresses them) and on large details (they scroll, as the transcript's card's do).
- 2026-11-02: US spelling (ADR 0020, docs/design/CONTENT.md). Meaning unchanged; no requirement IDs changed.
- 2026-11-01: from #14 inbox: M0 answers in the transcript with Allow or Deny; which answer options the shelf offers is open.
- 2026-10-31: reframed around the shelf; the transcript is a drill-down, not the place to answer.
- 2026-10-31: created as draft.
