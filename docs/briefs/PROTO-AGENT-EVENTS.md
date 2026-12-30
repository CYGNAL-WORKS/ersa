---
id: PROTO-AGENT-EVENTS
type: protocol
title: Agent event protocol
status: ready
references: []
adrs: [0004, 0011, 0014, 0042]
---

# Agent event protocol

Ersa's own vocabulary for what happens in a session, independent of any backend. Every event is projected from the backend's session record or its live stream (ADR 0017), or emitted by Core for the session's lifecycle: adapters provide the projection function, Core applies it each time a session is opened and stores nothing projected, and the Interface renders events. Commands in the other direction (send a message, decide a permission, interrupt) are not events; they are `PROTO-CORE-API` requests.

The machine-readable form is `protocol/schema/agent-events.schema.json` at the repository root, maintained by the implementing ticket with conformance tests against the fixtures. This brief defines the vocabulary the schema must express.

## Parties

Core produces events (by projecting the session record and the live stream, and from its own knowledge of the backend process) and streams them to subscribed Interfaces as `PROTO-CORE-API` notifications. Adapters produce the projection but never talk to the Interface.

## Envelope

Every event is an object with:

- `v`: event schema version, an integer. Bumped when any event's meaning or shape changes. Nothing projected is stored, so a fix to an adapter's projection applies the next time a session is opened.
- `session_id`: Ersa's session identifier (not the backend's).
- `seq`: a monotonically increasing integer within the session's view (see Opening a session), assigned by Core, gap-free: the session record's events first, then the live stream's. A new view numbers from the start again. Used for resubscribing (`from_seq`) and ordering.
- `ts`: ISO 8601 time of the input the event came from: the time the session record gives the entry, or the time Core received the live line. An entry whose record gives no time takes the time of the event before it in the view, and the first of a view, 1970-01-01T00:00:00.000Z, so the Interface shows no time read from history. Never the clock at projection time, so projecting the same input again yields the same value.
- `source`: `{ backend, backend_version, input, message_id (optional) }`: which backend and version produced the event's input; `input` is `record` (the session record), `live` (the live stream) or `core` (Core's own lifecycle facts); `message_id` is the backend's id for the message the event came from, on which record and live input are merged.
- `event`: the typed payload; `event.type` discriminates.

## Event types

Names are `family.verb`. Fields listed are required unless marked optional.

### Session

- `session.started`: `backend`, `backend_version`, `model`, `cwd`, `capabilities` (string list), `backend_session_id` (optional). Projected from the backend's first announcement (Claude Code `system/init`).
- `session.state`: `state` one of `starting`, `running`, `waiting_user`, `idle`, `disconnected`, `ended`, `error`; `reason` (optional short string). Emitted by Core from what it knows of the backend process, and projected from live lines (a pending permission request means `waiting_user`). A fork's backend, or a resumed session's, reports nothing until its next message, so each goes from `starting` to `idle` when its backend process answers Core's first request (for Claude Code, `initialize`).
- `session.ended`: `reason` one of `user_stopped`, `backend_exited`, `error`; `exit_code` (optional). Emitted by Core.
- `session.notice`: `level` one of `info`, `warning`; `code` one of `backend_version_untested`, `session_open_elsewhere`, `session_open_check_failed`; `message`; `pid` (optional: with `session_open_elsewhere`, the process that has the session open). Something the user should know that is not an error, such as a backend newer than the newest version Ersa was tested against. Core emits `session_open_elsewhere` at `warning` when the adapter's live-session check finds another process with the session open, and `session_open_check_failed` at `info` when the backend keeps a register of its open sessions and the check could not read it. It asks before it starts the backend to resume a session, and before it appends a title to the record of a session it is not running. The first is a known risk that two processes write one record; the second is a doubt, not a known risk. A backend that keeps no register gives an adapter nothing to check: neither notice is sent, since the doubt would show at every resume and name nothing the person could act on. Its protocol brief says that it keeps none.

### Turn

- `turn.started`: `turn` (1-based index), `trigger` one of `user`, `resume`, `system`.
- `turn.completed`: `turn`, `outcome` one of `success`, `error`, `interrupted`, `max_turns`; `duration_ms`, `is_error`, `final_text` (optional). Projected from the live stream's turn end, and from a session record's mark of an interrupted turn, which carries no `turn` or `duration_ms`, since a record keeps neither.

### Task

- `task.ended`: `tool_use_id` (optional: the call that started the background task), `status` one of `completed`, `failed`, `stopped`. A background task the agent started has ended and reported to the session.

### User

- `user.message`: `text`, `origin` one of `human`, `peer_session`, `system`; `peer` (optional, for origin `peer_session`: `{ address, name, session_id (optional) }`, where `address` is the backend's address for the sending session, for Claude Code its messaging address, `name` the name the backend gives that session, and `session_id` Ersa's id for it, which Core adds when it knows it: R29); `attachments` (optional: in the order sent, each `{ kind: image, media_type, data }` with base64 `data`, or `{ kind: file | folder, path }` with the path as the agent was given it, relative to the workspace; PROTO-CORE-API, Turns and attachments). Projected from a user message in the session record, or emitted by Core when it sends one; a message written during a turn is emitted when the backend takes it in, which can be part way through the running turn (PROTO-CLAUDE-CODE-STREAM-R63).

### Assistant

- `assistant.text`: `block_id`, `text`, `final` (boolean). With partial streaming, several events share a `block_id` with growing `text` and `final: false`, then one with `final: true`. Without partial streaming, one event with `final: true`.
- `assistant.thinking`: `block_id`, `summary` (optional text), `final`. Present even when the backend withholds content, so the Interface can show that thinking happened.

### Tool

- `tool.requested`: `tool_use_id`, `name`, `display_name` (optional), `input` (object), `parent_tool_use_id` (optional, for subagent trees), `target` (optional: the one thing the call acts on, as the user would name it: a path, a command, a search, an address, a subagent's task), `target_kind` (present with `target`: `path`, `command`, `search`, `address` or `task`, so the Interface knows a path without guessing from its spelling), `edits` (optional: for a call that changes files, one `{ path, old_text (optional), new_text, every_occurrence (optional) }` per change in the order the call makes them, where `old_text` is the text replaced and is absent when the call writes the whole file, and `every_occurrence` is true when the change replaces that text everywhere it occurs in the file, not once). The adapter fills `target`, `target_kind` and `edits` from its backend's own tools, so the Interface never reads a backend's tool input to draw a card.
- `tool.result`: `tool_use_id`, `content` (string or structured), `is_error`, `duration_ms` (optional), `images` (optional: each image the result carries, in its order, `{ media_type, data }` with base64 `data`, as an attachment's image is; the adapter takes them out of `content`, which is then the result's other content, an empty string when it held only images).
- `tool.progress`: `tool_use_id`, `detail` (optional string). Projected from backend progress and task-summary lines.

### Permission

- `permission.requested`: `request_id`, `tool_use_id`, `tool_name`, `display_name` (optional), `description` (optional), `input` (object), `blocked_path` (optional), `suggestions` (array of `{ kind, label, payload }` where `kind` is `allow_rule`, `allow_directory`, or `set_mode` and `payload` is backend-specific and opaque to the Interface), `flags` (object of booleans: `default_to_no`, `suppress_always_allow`, `requires_user_interaction`, `classifier_approvable`), `reason` (optional: `{ kind, text }`).
- `permission.decided`: `request_id`, `behavior` one of `allow`, `deny`; `decided_by` one of `user`, `rule`, `backend`, `timeout`; `message` (optional); `applied_suggestions` (optional array of suggestion indices).
- `permission.denied_unanswered`: `tool_use_id`, `tool_name`, `message`. The backend denied because nobody could answer (observed when the control channel is not set up). Should not occur in a correctly configured session; its presence is a defect signal.

### Question

- `question.asked`: `request_id`, `questions` (array of `{ id, text, header (optional short label), options (optional array of { id, label, description (optional) }), multi_select (boolean), takes_text (boolean: the user may answer in their own words beside the options) }`). Each question's `id` is unique within the request.
- `question.answered`: `request_id`, `answers` (array of `{ id, value, own_words (boolean) }`, at most one per question, a question the backend's answer did not cover having none, where `value` is the user's own words when `own_words` is true, and otherwise a single option id, or an array of option ids for multi-select; empty when the user declined or the backend withdrew the question), `declined` (boolean: the user chose not to answer), `answered_by` one of `user`, `timeout`, `backend` (the backend withdrew the question, after an interrupt say).

### Usage

- `usage.updated`: `context_tokens` (optional: the tokens the backend's model holds for the session's own conversation at its latest accounting, cached context included; never a sum over calls or turns, and never a subagent's), `context_window` (optional: the context window of the model the session runs with), `cost_usd_total` (optional), `turns` (optional: the number of Ersa turns started in the session, not the backend's API round trips), `turn_output_tokens` (optional: the output tokens the backend has generated so far in the current turn, across all of its API calls in that turn; projected from live input only, so a turn read from the session record has none; it belongs to one turn, so the Interface drops the last known value at `turn.started`), `rate_limit` (optional: `{ status, resets_at (optional), detail (optional), windows (optional) }`, where `windows` lists the usage windows the backend counts the login against, in the backend's order, each `{ id, label (a name to show for it, which the adapter gives where the backend gives none), used (the share of the window used, from 0 to 1, which a backend may report above 1), resets_at (optional) }`; a report's list replaces the last one). Any field absent means "no new information"; the Interface keeps the last known value per field. Projected from the usage a backend reports while a turn runs and at its end, from its answer about its context, from rate-limit events, and from thinking-token estimates.

### Error

- `error`: `code` one of `authentication_failed`, `backend_exited`, `protocol`, `backend_error`, `transport`; `message`; `recoverable` (boolean); `action` (optional: `log_in`, `restart`, `reconnect`).

### Passthrough

- `backend.passthrough`: `backend`, `kind` (the backend's own type and subtype joined with `/`), `payload` (the raw object, or the verbatim line as a string when it is not valid JSON). Every raw log line that maps to no other event maps to exactly one of these. The Interface shows them nowhere: the developer pane lists the raw lines themselves (FLOW-READ-RAW-LOG).

## Projection rules

- A session's events have two inputs. The session record is its history; the adapter reads the entries that carry messages and titles and ignores the rest. The live stream is what a running backend emits; details only it carries (text as it arrives, permission prompts, turn ends, cost, rate limits) are shown and not stored, so the events they yield arise only from live input, but for the `turn.completed` a record's mark of an interrupted request yields (PROTO-CLAUDE-CODE-STREAM-R105).
- A record entry carrying a user's message projects to `user.message` with origin `human` unless the backend wrote it, in which case its origin is `system` and it is never a session's title. A backend's protocol brief may name entries the backend writes that project only to `backend.passthrough`, such as Claude Code's `[Image: source: …]` companion (PROTO-CLAUDE-CODE-STREAM-R34). For Claude Code an entry whose `origin.kind` is `peer` holds a message from another session and projects to origin `peer_session` (PROTO-CLAUDE-CODE-STREAM-R100), unless its origin marks it as a subagent's report (`handback`), which projects only to `backend.passthrough` (PROTO-CLAUDE-CODE-STREAM-R102); the CLI wrote it when the entry has `isMeta` or `isCompactSummary`, an `origin.kind` other than `human` or `peer`, or text in the CLI's own markup: slash-command and local-command tags, bash input, task notifications, and the interrupted-request marker. Of those, a slash command projects as the person's message in the form typed, a local command's output as the CLI's other record of it, the interrupted-request marker as `turn.completed`, and a task notification as `task.ended`, so that history shows them as Claude Desktop does (PROTO-CLAUDE-CODE-STREAM-R103 to R106).
- When a session is opened, Core projects its record, then appends events projected from the live stream. A message present in both, identified by the backend's message id, yields its events once. A resumed backend repeats none of the record on its stream (Claude Code: fixtures 2.1.316/28-resume-original and 2.1.316/29-resume-while-open), and Core does not read the record again while a view is live, so a view kept across a resume is the events it held, then the live ones.
- Core's lifecycle facts (process started, start failed, a fork's or a resumed session's process ready, process exited with its code and whether the user stopped it, Core restarted while the session was live, which ends it with reason `error`) reach the session only as the `session.state` and `session.ended` events Core emits; Core also writes them to the app log. They are never part of the session record.
- The raw log holds the live lines in both directions, each tagged: `backend` (what the backend emitted) and `host` (what Ersa wrote to it). Host lines project too (a user message to `user.message`, a permission answer to `permission.decided`, the answer to a question to `question.answered`), except where the backend says when it takes a message in: a message written to Claude Code during a turn projects from the CLI's echo of it (PROTO-CLAUDE-CODE-STREAM-R63).
- Every raw log line yields at least one event (possibly only `backend.passthrough`); no line is dropped.
- A raw line may yield several events (a Claude Code `result` yields `turn.completed` and `usage.updated`).
- Events never contain backend-specific field names outside `backend.passthrough.payload` and `permission.requested.suggestions[].payload`. Tool data is not backend protocol: `tool.requested.input`, `permission.requested.input`, and structured `tool.result.content` carry the tool's own arguments and output as the tool defines them.
- Projection is a pure function of its input and the adapter version; running it again over the same session record and raw log yields the same events with the same `seq`. The sender's `session_id` (R29) is no part of it: Core adds it as it publishes, from which sessions are live then.

## Opening a session

Opening a session is projecting it into a view: the events Core holds for the session's subscribers, with its own identity (`view` in `PROTO-CORE-API`'s `session.subscribe`) and its own sequence numbers.

- A session Core runs is projected when its backend starts, unless a view of it has a subscriber, and is not projected again while it is live. A view that has a subscriber when its session is resumed stays: the resumed run's events are appended to it, numbered on from its last `seq`. A kept view is not rebuilt, so entries another process wrote to the record since it was built show only in a view built later. Once a start again, by `session.resume` or by a send, has kept the session's view or projected a new one, that view stays whatever subscribers come and go, until the start fails or the run it began ends (R27): leaving a session while it starts, by opening another or by a second window letting go of it, never leaves the run with nothing to show it in, as closing the window never stops a session (ADR 0011).
- A session Core does not run is projected when it is first subscribed. It is projected afresh, as a new view, on a subscribe from `seq` 0 while it has no other subscribers and is not being started again, so turns taken elsewhere show, and when it is first opened after Core restarts.
- A view that has no subscribers and whose session is neither running nor being started again may be dropped; the next subscribe builds a new one. A start that fails with nobody subscribed lets its view go, as the end of a run nobody reads does.
- A `session.notice` Core emits is in no record, so it lives only in the view open when Core emits it, where it takes a `seq`. A view built later does not contain it; with no view open, Core traces it and no client sees it. This is the contract, not a gap: a notice tells what was true when it was emitted, such as another process having the session open, and replayed later it could tell the user something no longer true. Nothing projected is stored (ADR 0017).

## Sequencing

Within one run of a session's backend: `session.started` first; `turn.started` before any `assistant.*`, `tool.*`, or `permission.*` of that turn; `permission.decided` after its `permission.requested`; `tool.result` after its `tool.requested`; `turn.completed` after everything in the turn; `session.ended` last. A view kept across a resume holds one run after another, so a resumed run's `session.state`, `session.started` and `session.ended` follow the earlier run's `session.ended`. `usage.updated`, `session.state`, `task.ended`, `error`, and `backend.passthrough` may appear anywhere. These rules govern live input; events projected from a session record carry only the event types its entries yield.

## Errors and recovery

A projection failure on one raw line or record entry yields an `error` event with `code: protocol`, `recoverable: true`, plus a `backend.passthrough` of the offending line, and projection continues. Projection never aborts a session.

## Versioning

`v` on every event. The schema file carries the same version. The lifecycle events Core emits itself are part of the event schema's meaning, so any change to them bumps `v`. The Interface refuses to render a `v` it does not know and says that the window is older than Core and needs updating, since Core projects only at its own `v`.

## Conformance

Each adapter's crate projects every fixture of its own backend under `docs/briefs/protocol/fixtures/`, live stream and session record alike, and the result validates against the schema; a golden file per fixture records the expected event list and is reviewed when it changes.

## Requirements

- **PROTO-AGENT-EVENTS-R01**: Every event shall carry `v`, `session_id`, `seq`, `ts`, `source`, and `event`, and `seq` shall be gap-free and increasing within a session.
- **PROTO-AGENT-EVENTS-R02**: Every raw log line shall project to at least one event, with `backend.passthrough` as the fallback.
- **PROTO-AGENT-EVENTS-R03**: Projecting the same raw log twice with the same adapter version shall yield identical events.
- **PROTO-AGENT-EVENTS-R04**: A Claude Code `can_use_tool` control request shall project to one `permission.requested` carrying tool name, input, description, blocked path, suggestions, and flags.
- **PROTO-AGENT-EVENTS-R05**: A Claude Code `result` line shall project to one `turn.completed` and one `usage.updated` carrying total cost and token usage.
- ~~**PROTO-AGENT-EVENTS-R06**~~: retired 2026-11-13 (a session Claude Code started in its minimal mode is not signed out), replaced by R22.
- **PROTO-AGENT-EVENTS-R07**: With partial streaming enabled, `assistant.text` events for one block shall share a `block_id` and end with exactly one `final: true`.
- **PROTO-AGENT-EVENTS-R08**: No event outside `backend.passthrough.payload` and `permission.requested.suggestions[].payload` shall contain a backend-specific field name; tool-defined data in `tool.requested.input`, `permission.requested.input`, and `tool.result.content` is not backend protocol.
- **PROTO-AGENT-EVENTS-R09**: Every projected event shall validate against `protocol/schema/agent-events.schema.json`.
- **PROTO-AGENT-EVENTS-R10**: A projection failure on a line shall yield a recoverable `error` event and continue with the next line.
- **PROTO-AGENT-EVENTS-R11**: Projecting the same session record twice with the same adapter version shall yield identical events.
- **PROTO-AGENT-EVENTS-R12**: When a session is opened while its backend is live, a message present in both the session record and the live stream, identified by the backend's message id, shall yield its events once.
- **PROTO-AGENT-EVENTS-R13**: Core shall emit `session.state` and `session.ended` for the backend process's lifecycle from its own knowledge of the process, never from the session record, and shall write the same facts to the app log.
- **PROTO-AGENT-EVENTS-R14**: Before starting the backend to resume a session, Core shall emit a `session.notice` with code `session_open_elsewhere` and the process's `pid` when the adapter reports the session open in another process, and with code `session_open_check_failed` when the backend keeps a register of its open sessions and the adapter cannot tell from it; for a backend that keeps none it shall emit neither.
- **PROTO-AGENT-EVENTS-R15**: Before appending a title to the record of a session it is not running, Core shall emit a `session.notice` with code `session_open_elsewhere` and the process's `pid` when the adapter reports the session open in another process, and with code `session_open_check_failed` when the backend keeps a register of its open sessions and the adapter cannot tell from it, for a backend that keeps none neither, and shall rename the session in every case.
- **PROTO-AGENT-EVENTS-R16**: Core shall emit `session_open_elsewhere` notices at level `warning` and `session_open_check_failed` notices at level `info`.
- **PROTO-AGENT-EVENTS-R17**: While a turn runs, each Claude Code live line that reports output usage (a partial `message_delta`, or an `assistant` line) shall project to a `usage.updated` whose `turn_output_tokens` is the sum of the output tokens of every API message in the turn so far, counting each message id once at the highest count reported for it, so the sum never decreases within the turn. A synthetic `assistant` message (model `<synthetic>`, made without an API call) adds nothing to the count.
- **PROTO-AGENT-EVENTS-R18**: A Claude Code `can_use_tool` control request for its question tool shall project to one `question.asked`, and no `permission.requested`, carrying each question's text, header, options with their labels and descriptions, and multi-select, with `takes_text` true (PROTO-CLAUDE-CODE-STREAM, Questions).
- **PROTO-AGENT-EVENTS-R19**: The host's answer to a Claude Code question shall project to one `question.answered` with `answered_by` `user`, `declined` when it was a deny, and no `permission.decided`, matching each answer to its question by text and to options by label as PROTO-CLAUDE-CODE-STREAM (Questions) says; the CLI withdrawing a pending question, or the turn ending with it unanswered, shall project to `question.answered` with `answered_by` `backend` and no answers.
- **PROTO-AGENT-EVENTS-R20**: A `tool.requested` for a call that replaces text in a file or writes a whole file shall carry `edits`, one entry per change with the file's path, the text replaced (absent for a whole file written) and the new text; any other call shall carry none.
- **PROTO-AGENT-EVENTS-R21**: A `tool.requested` for a call the adapter knows to act on one path, command, search or address shall carry it as `target`; any other call shall carry none.
- **PROTO-AGENT-EVENTS-R22**: A Claude Code `authentication_failed` synthetic message shall project to one `error`, and no `assistant.text`: with `code: authentication_failed` and `action: log_in`, except in a live session the CLI started in its minimal mode, which PROTO-CLAUDE-CODE-STREAM-R53 governs; read from a session record, it always projects this way.
- **PROTO-AGENT-EVENTS-R23**: An entry of `edits` whose change replaces its text everywhere it occurs in the file shall carry `every_occurrence` true; any other entry shall carry no `every_occurrence`.
- **PROTO-AGENT-EVENTS-R24**: When Core resumes a session whose view has a subscriber, it shall keep that view and append the resumed run's events to it, numbered on from the view's last `seq`, without projecting the session record again.
- **PROTO-AGENT-EVENTS-R25**: A resumed session's `session.state` shall go from `starting` to `idle` when its backend process answers Core's first request.
- **PROTO-AGENT-EVENTS-R26**: A `tool.requested` that carries `target` shall carry `target_kind`, one of `path`, `command`, `search`, `address` or `task`, saying which the target is; one without `target` shall carry none.
- **PROTO-AGENT-EVENTS-R27**: From when a start again of a session, by `session.resume` or by a send, keeps the session's view or projects a new one, until that start fails or the run it began ends, the session shall have that view, which no subscriber's coming or going closes or replaces, so that every event of the run is in it and the session's tile follows the run; a start that fails with no subscriber shall let the view go.
- **PROTO-AGENT-EVENTS-R28**: A `tool.result` whose result carries images shall carry each of them in `images`, in the result's order, as `{ media_type, data }` with base64 `data`, and shall leave them out of `content`, which shall be an empty string when the result held only images.
- **PROTO-AGENT-EVENTS-R29**: When Core publishes a `user.message` whose `peer.address` is the address a live session's adapter has reported for it, Core shall set `peer.session_id` to that session's id, whether the message came from the live stream or was read from a record, and shall leave it out otherwise.

## Out of scope

- Commands from the Interface (see `PROTO-CORE-API`).
- Rendering decisions; this protocol says what happened, not how it looks.

## Open questions

- Whether a view kept across a resume is rebuilt when the record gained entries elsewhere since the view was built, so that turns taken in the backend's own tools show at once.
- Whether subagent trees get their own `session_id` or stay nested under `parent_tool_use_id`.
- How history shows a permission decision read from the session record, which keeps no permission prompt or request id, and which turn boundaries history shows without the turn ends the record omits, beyond an interrupted request's, which the record marks (PROTO-CLAUDE-CODE-STREAM-R105). Claude Code records the decision on the tool result with `decision`, `source` (such as `config` or `user_temporary`), `reasonType`, and `grantScope`; `permission.decided` needs a request id, so no event carries it yet.
- How the transcript shows a question once. Claude Code's question tool also projects, live and from the record, to `tool.requested` and `tool.result` (R18 rules out only `permission.requested`), and the record keeps no `question.asked`, so history has only the tool events; the interface work that shows a question in the transcript settles whether those tool events show beside the question card, live and in history.
