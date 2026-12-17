---
id: ARCH-CORE
type: architecture
title: Ersa system architecture
status: ready
verified-by: review
references: [PROTO-CORE-API, PROTO-AGENT-EVENTS, PROTO-CLAUDE-CODE-STREAM, PROTO-ANTIGRAVITY-ACP, PROTO-COPILOT-SDK, PROTO-HARNESS-TOOLS]
adrs: [0004, 0006, 0007, 0009, 0011, 0014, 0028, 0031, 0037, 0038, 0042, 0043, 0049, 0051, 0052, 0055]
references: [PROTO-CORE-API, PROTO-AGENT-EVENTS, PROTO-CLAUDE-CODE-STREAM, PROTO-COPILOT-SDK, PROTO-HARNESS-TOOLS]
adrs: [0004, 0006, 0007, 0009, 0011, 0014, 0028, 0031, 0037, 0038, 0042, 0043, 0049, 0051, 0052, 0056]
---

# Ersa system architecture

## Context

Ersa is a desktop application made of two processes: a shell that owns the window, and a core that owns everything else. The core talks to vendor CLIs on the local machine and on remote hosts, to version control systems, and to pack sources, and it exposes a tool server that the agents themselves call.

```mermaid
flowchart LR
  user((User))
  subgraph shell [Shell process]
    ui[Interface]
  end
  subgraph core [Core process]
    api[Core API]
    sm[Session manager]
    proj[Projection]
    tools[Harness tools server]
  end
  claude[Claude Code CLI]
  copilot[Copilot CLI via SDK]
  records[(Backend session records)]
  remote[Remote host: Core + CLIs + VCS]
  vcs[VCS: git, Perforce]
  packs[Pack source]
  user --> ui
  ui <-->|PROTO-CORE-API, PROTO-AGENT-EVENTS| api
  sm <--> claude
  sm <--> copilot
  proj -.reads.-> records
  claude --> records
  copilot --> records
  api <-->|SSH tunnel| remote
  sm <--> vcs
  sm <--> packs
  claude -.control channel.-> tools
  copilot -.MCP.-> tools
```

## Parts

### Shell

The native window (Tauri 2). Owns the webview, window lifecycle, tray, and launching or attaching to the Core process. Has no business logic.

### Interface

The TypeScript application in the webview. Renders the rail, transcript, composer, and workbench from Core's protocols. Owns presentation state only. Speaks `PROTO-CORE-API` for requests (projects, hosts, workspaces, sessions, settings, files, diffs) and consumes `PROTO-AGENT-EVENTS` as a per-session stream. Never touches a process, a file, or the network directly. During development it can be pointed at a replay server instead of a live Core. All its motion comes from one motion module, the only place that defines keyframe animations or starts and waits on animations from script (ADR 0049, R26, R27).

### Core

A Rust library wrapped in a thin binary, running as its own process (ADR 0011). The same binary runs on remote hosts. Its modules:

- **Core API**: the request/response surface the Interface uses. Schema-defined; TypeScript types are generated from it.
- **Session manager**: the lifecycle of every session (created, starting, running, waiting on user, idle, disconnected, ended). Routes user input and permission decisions to adapters and backend output to the projection. Emits each session's lifecycle events itself and writes Core's operational records (process started, exited, failed to start, Core restarted) to the app log.
- **Admission**: the one place that decides every change to which projects, workspaces, sessions and sections exist and to what is under way on each (ADR 0037; Concurrency, below). The session manager and the workspace layer do the work; admission says whether it may begin and records it until it ends.
- **Projection**: a session's history is the backend's own session record (ADR 0042). When a session is opened (`PROTO-AGENT-EVENTS`, Opening a session), Core projects the record through the adapter into Ersa events, then appends events projected from the live stream, merged on the backend's message ids. Details only the live stream carries (text as it arrives, permission prompts, turn ends, cost, rate limits) are shown and not stored. Nothing projected is stored. The raw log, the lines exchanged with a live backend since Core opened it, is held in memory for the developer pane.
- **Adapter registry**: the adapters this build includes, which are the only backends Core knows (ADR 0031), and for each one the hosts it is installed on and its version and capabilities there.
- **Transport layer**: starts processes and carries their stdio on a host, and reads files there: local spawn, or SSH. It sets the variables a process is given and removes inherited ones it must not see, and every transport honors both. Adapters and the VCS layer run through it without knowing which one they got, so a remote host's session record and live-session registry are read on that host, as M4's remote sessions need.
- **Workspace and VCS**: creates and destroys isolated workspaces for a project behind a VCS interface, puts an archived session's workspace away and back, and sweeps what no session uses (FLOW-CLEAN-UP, ADR 0038). Git worktrees first; Perforce second. Executes through the transport so remote hosts work the same way.
- **Pack client**: fetches packs from a pack source, verifies and caches them, and has each installed backend's adapter render the neutral pack definition into that backend's native configuration.
- **Mode engine**: resolves a session's mode into the base instructions, allowed tools, and tool-server list handed to the adapter at start.
- **Harness tools server**: the MCP tools Ersa exposes to every session's backend (`PROTO-HARNESS-TOOLS`): starting sessions, the one it serves now (FLOW-CO-WORK), and later messages between sessions where the backend's own tools don't reach, session metadata, user-defined tools, and the interface-driving tools. For Claude Code it is served in-process over the control channel (ADR 0014). Permission requests do not go through it.
- **Persistence**: one local SQLite database per Core process, in Ersa's data folder for the person on that host and never in a project's folder (ADR 0043). It holds projects, hosts, workspaces with their lifecycle state, pack cache metadata, settings, and per session only pointers: host, project, workspace, backend, the backend's session id and mode, for a fork until it has a record of its own the original's backend session id and the last message it copied, plus the user's arrangement of it (pinned, section, archived, unseen) and the model, effort and permission mode Core last asked the backend for, with when (ADR 0042). A session is in the store because Ersa started it, forked it or the user brought it in; Core stores nothing about a backend-only session, and lists a folder's records only to offer them and to bring one in. It also holds the user's sections. A workspace's state survives a crash part way through creating or removing its worktree, so Core finds the half-made or half-removed worktree at startup. A session's title and creation time are not stored: the title is the backend's, and the creation time is that of the first entry in its session record, else of the app log's first fact for it. Before a migration deletes what no later Core can rebuild, Core keeps a whole copy of the store as it stood, beside it in the data folder (R23). The copy is the one exception to what this paragraph and Cross-cutting concerns say the store holds: it keeps what the store held then, which for a store from before ADR 0017 includes titles and raw log lines, and for one from before ADR 0041 the ids and marks of sessions Core has since forgotten. Nothing in Ersa reads, sends or removes a copy; it goes when the person deletes it or the data folder.
- **App log**: kept beside the database. Core writes its operational records to it and reads it back at startup. A session whose last fact is `process_started` is marked as interrupted by a Core restart. The last fact of a session that has ended is shown again at the end of its reopened view. The first fact's time is a session's creation time when the record cannot give one. Rotated app-log files keep each session's first and last facts.

### Adapters

One per backend, behind one interface: say how the backend is detected and what limits it sets, recognize its own recordings, render a pack into the backend's native configuration, start or resume a session on a transport with a configuration, send user input and permission decisions, receive the live stream, list the backend's sessions for a directory, read a session's record, stop. Adapters provide the projection from both the live stream and the session record to `PROTO-AGENT-EVENTS`.

- **Claude Code adapter**: drives the CLI in its streaming JSON mode, launched as an ordinary Claude Code session with the user's settings, with every behavior-affecting flag passed explicitly, reads the session record from the CLI's session files, reads capabilities from the CLI's initial message, and receives permission requests over the CLI's stdio control channel (`PROTO-CLAUDE-CODE-STREAM`, ADR 0014).
- **Antigravity adapter**: starts the CLI's Agent Client Protocol server, one process per session, and speaks that protocol to it: the server reports its models, modes and reasoning levels, sends permission requests, and lists and replays its sessions (`PROTO-ANTIGRAVITY-ACP`, ADR 0055).
- **Copilot adapter**, after Antigravity's: uses the official Copilot Rust SDK, including its session listing and history, and maps its types to Ersa events (`PROTO-COPILOT-SDK`, ADR 0009).

## Boundaries

- The Interface depends only on `PROTO-CORE-API` and `PROTO-AGENT-EVENTS`, through generated types.
- Core never renders. It emits events and answers requests.
- Adapters and the VCS layer depend on the transport interface, never on a concrete transport.
- Core and the Interface depend on the adapter interface, never on a particular adapter. The build registers each adapter in one place.
- Nothing in Core depends on Tauri.
- Harness tools can never operate permission controls, and interface-driving tools require visible per-invocation consent.
- Platform-specific code lives behind narrow modules (ADR 0006). Process trees are killed as a unit on Windows (job objects) so stopped sessions leave no orphans.

## Cross-cutting concerns

- **Persistence**: SQLite in Ersa's data folder. A session's history is never copied into it (a copy kept before a migration holds what an older store held, ARCH-CORE-R23); retention is the backend's, and a session whose record the backend removed stays listed with no history (FLOW-RESUME-SESSION-R27). One line from a backend is capped at 64 MiB; a process that writes past it is killed with its tree and the session ends with a `backend_exited` error. Bytes that are not valid UTF-8 are read with replacement characters. Schema migrations run at startup.
- **Concurrency**: every request runs on its own, and admission keeps them in order (ADR 0037). Admission holds one state: what exists, each workspace's state and what holds it, each session's stored row, run phase, exclusive operation and send slot and whether a fork of it is starting, the commands being held, whose turn it is to change each project's worktrees, and whether Core is closing. The state changes only through one function, which takes one input, decides it from one table and returns without waiting. An input is a command to begin something or a report from an operation already admitted, and the table answers each in every state: done, refused, or held until a later report. An operation is recorded in the state from the step that admits it until its end is reported, whichever way its task ends, and does its slow work outside admission; a change it stores is stored first and reported after. What is left to other devices is the outside world: time limits, calling off abandoned work, and one read at a time on a disk that may hang. The data path (a backend's lines through the pipeline and view to subscribers) is not admission's: each part of it has one writer. A session's view has several, a subscribe, a subscription let go, a start and a run's end, and whether one with no subscriber may go is read from admission: not while its session is being started again or its run is live (PROTO-AGENT-EVENTS-R27). That is a read of admission's state, like a run being live, and adds no device of its own. The table is tested by giving it inputs directly (ADR 0048). Every check explores small worlds completely, which together hold every input, and gives a world that holds every input random sequences from a seed; a daily run gives that world random sequences from new seeds for 30 minutes, and a run that fails, is cancelled or runs out of time opens an issue or comments on the one it opened (R20, R28, R24). Two kinds of input that no small world holds together must not read what the other changes, and tests check that against the table: a sign-in against each world's inputs on every check (R30), every other pair both ways in the daily run, in about 6 minutes (R29). By the owner's choice of 2026-12-07 (ADR 0048), reads across two sessions are checked only in two worlds, and the steps that led to a phase are not replayed after an input that answers a held command; those, and the rest R29 names, are found only by the random sequences. The commands admission holds wait in one shared order, which every held command reads, so two held commands of inputs no small world holds together are checked only by the random sequences. The cost grows with the number of parts of admission's state, not their product. What is not claimed is that every reachable combination of every input at once was checked: a defect that needs three or more parts, each read by the next, under way together is found only by a small world that holds them all, or by chance in the random sequences.
- **Errors**: every failure the user could act on appears as an event in the session's projection and, where relevant, as a rail state. Internal errors use structured tracing and are never swallowed.
- **Security**: no model credentials. Remote connections use the user's own SSH client and configuration. The harness tools server opens no socket or port and hands out no token: for Claude Code it is served to each session over that session's own control channel (ADR 0014), so the calling session is known by construction; how other backends reach it is `PROTO-HARNESS-TOOLS`'s open question.
- **Configuration**: user settings in the database; project-level configuration in the project's own files where the backend expects it (packs render there).
- **Observability**: structured tracing in Core and the app log of its operational records (which Core also reads back, see App log above); a developer pane in the Interface shows the raw log for the active session since Core opened it.

## Implementation decisions

The what; the why is in the linked ADRs.

- Rust 2024 edition, Tokio for async, serde for serialization, tracing for logs.
- Both Interface-facing protocols are defined by JSON Schema as the source of truth; Rust types implement them, conformance tests validate serialized output, TypeScript types are generated.
- Backend processes are managed through the transport interface with explicit stdin, stdout, stderr, exit, and kill. Stdin is flushed after every line. Read loops are cancellation-safe. Backends are never run in a pseudo-terminal.
- The terminal pane is a real hosted terminal: a pseudo-terminal (ConPTY on Windows, via a portable PTY library) running the user's shell in the workspace, rendered by a terminal emulator component in the Interface and carried over the same transport for remote hosts.
- SSH shells out to the user's `ssh` executable with one long-lived connection per host that multiplexes everything else, because Windows OpenSSH lacks connection sharing.
- Worktrees use short IDs in the project's worktrees folder, by default `.ersa/worktrees` in the project's own folder so the folder rules around the project reach them (ADR 0056), run a post-create hook (for dependency and build caches), and are removed one way by every caller, with retries (PROTO-CORE-API, Removing a folder).
- SQLite via a bundled driver.
- A replay server (a fake Core that serves recorded fixtures over the two protocols) is a first-class development tool used for interface work and tests.
- Interface in React 19 and TypeScript, with a development-only gallery view with screenshot tests (ADR 0049), and its motion from its own motion module on the platform's CSS and Web Animations, with no animation library (ADR 0049).

## Milestones

- **M0 Foundations**: Core binary with socket protocols; protocol brief for Claude Code's streaming mode written from the real CLI with recorded fixtures; Claude Code adapter with explicit flags and permission requests over the control channel; raw log and projection v1; replay server; shell window rendering raw events; Windows process-tree kill. Done when a prompt typed into a bare window gets a streamed reply, a permission request round-trips, and the session survives the window closing.
- **M1 Dogfood** (the author switches to it daily), in two parts. *The switch*, when the dogfood week starts: the daily build installed from `main` (ADR 0035); rail with projects, worktree workspaces, and session tiles (title, backend, activity, context ring, cost); shelf for permissions and questions answerable from the rail; transcript with formatted text, tool cards, diff cards; composer, with a running session's model, effort and permission mode changeable; session list and resume from the backend's session record; new sessions named by the backend; light and dark token sets. *During the week*: the developer pane. Done when the author has done all hands-on session work in it for a week and both parts are built. The author's orchestrator, and the sessions it starts, still run in the vendor's app, because no session in Ersa can start another yet; Orchestration closes that gap. Called done on 2026-12-04, on this test, after the author's week in the daily build.
- **Orchestration**, next after M1, the first piece of co-work (PRD-ERSA; FLOW-CO-WORK): a session in Ersa can list, message and start sessions, and images from tool results show in the transcript. For Claude Code, listing and messaging other Claude Code sessions are the CLI's own (read on 2026-12-04 from https://code.claude.com/docs/en/cross-session-messaging.md), and so are its questions, which Ersa shows in the rail; starting a session in an isolated workspace, and messages between backends, are Ersa's. A session's updates stay in the session, a started one's included, with no channel of their own to the person (ADR 0052). Done when a session in Ersa starts a second one in its own workspace and the second messages the first back, an image from a tool result shows in the transcript in both themes, and the author's orchestrator runs in Ersa.
- **Co-worker tests**, after Orchestration, each about a day, done by hand before any brief is written. A local editor co-worker: one session in its own workspace of a small engine project, with the engine's own MCP server connected, makes a visible change, captures a screenshot and reports it; done when the screenshot shows the change and the work took less of the person's time than doing it by hand. Try several, keep one: the same request to three sessions, the three screenshots compared, one kept and two let go; done when the person chooses quickly, and what got in the way says whether a screen for choosing is needed. Which engine and project is PRD-ERSA's open question.
- **Perforce trial**, after the co-worker tests: both isolation models (a workspace and client per session, or a shared workspace with changelists) measured against a real depot, before more is specified only in git's terms, and a co-worker's change shelved with a summary, then unshelved into a second workspace and carried on. Done when PRD-ERSA's open question on the Perforce isolation model is answered from the measurements, and the hand-on works without anyone typing a Perforce command.
- **M2 Workbench**, after co-work's pieces above: files, diff, terminal, and browser panes, which the vendor's app already has (read on 2026-12-04 from https://code.claude.com/docs/en/desktop.md); the planning pass that plans M2 decides whether any stays. Done when the author stops opening a separate tool to review agent changes.
- **M3 Second backend and modes**: the Antigravity adapter through the CLI's Agent Client Protocol server (ADR 0055), at parity with Claude Code, begun at the owner's request of 2026-12-15 beside the milestones above; it starts with the protocol brief written from recordings of the real CLI, which also finds where Core and the adapter interface are shaped by Claude Code. Modes as presets. Done when an Antigravity and a Claude Code session run side by side with the same interface. Copilot follows, via the SDK (ADR 0009) or through this protocol's client if it fits, which a record superseding ADR 0009 would then say.
- **M4 Remote and VCS**, remote co-workers: the SSH transport, built first and tested against a Linux host reached from Windows, such as WSL, with the adapter unchanged (R04); remote hosts in the rail, including Windows machines with an engine's editor and a desktop session, where a process started over SSH can't open a window on the desktop, so the host runs something in the person's logged-in session; remote worktrees, disconnect and backfill; Perforce workspace adapter, on the isolation model the Perforce trial chose. Done when a session on a Linux VM and a session in a Perforce project both behave like local git sessions, and a session on a second Windows machine opens the editor there and a screenshot it takes shows in its transcript.
- **M5 Packs**: neutral pack format, a renderer in each adapter, pack sources (directory, share, HTTP), apply and update. Done when a pack edited locally is published and picked up by a second machine.
- **M6 Harness tools**: user-defined tools and a minimal show-me (focus, highlight, explain); listing, messaging and starting sessions come in Orchestration. Done when a user can ask "how do I add a host" and watch it happen.

## Requirements

Verified by review at this level; testable requirements live in the protocol briefs.

- **ARCH-CORE-R01**: Core builds and its tests pass without Tauri or a display.
- **ARCH-CORE-R02**: The Interface communicates with Core exclusively through `PROTO-CORE-API` and `PROTO-AGENT-EVENTS`.
- **ARCH-CORE-R03**: Every projected event validates against the agent event schema.
- **ARCH-CORE-R04**: An adapter runs unchanged over the local and SSH transports.
- **ARCH-CORE-R05**: Workspace creation and removal for a remote host execute on that host.
- ~~**ARCH-CORE-R06**~~: retired 2026-11-01 (ADR 0017), replaced by R12.
- **ARCH-CORE-R07**: Core contains no Windows-only API outside platform modules.
- **ARCH-CORE-R08**: Core runs as a process separate from the shell, and sessions continue when the shell window closes.
- **ARCH-CORE-R09**: Each adapter ships conformance tests against recorded fixtures and declares a minimum and maximum tested backend version.
- **ARCH-CORE-R10**: No harness tool can operate a permission control.
- **ARCH-CORE-R11**: The Interface can run against the replay server with no live backend.
- **ARCH-CORE-R12**: A session's transcript, apart from details only the live stream carries, is reconstructible from the backend's own session record alone.
- **ARCH-CORE-R13**: Core builds and its own tests pass with no adapter present, and adding or removing a backend changes only that backend's adapter, its tests and its registration.
- **ARCH-CORE-R14**: Every change to which projects, workspaces, sessions and sections exist, to a workspace's state, to a session's stored row, run phase, operation or send slot, and to whether Core is closing shall be made by admission's one transition function, which shall not wait or perform I/O.
- **ARCH-CORE-R15**: Admission's table shall answer every input in every state explicitly, as done, refused or held, with no default case.
- **ARCH-CORE-R16**: An operation shall be recorded in admission's state from the step that admits it until its end is reported, and its end shall be reported however its task ends.
- **ARCH-CORE-R17**: Admission shall hold only commands, never an operation's reports.
- ~~**ARCH-CORE-R18**~~: retired 2026-11-16 (one world that holds every input is too large to explore on every check), replaced by R19 to R21.
- ~~**ARCH-CORE-R19**~~: retired 2026-11-30 (every session in admission's table is one Core holds, and no input forgets one), replaced by R22.
- **ARCH-CORE-R20**: Core's tests shall apply seeded random sequences of inputs to a world that holds every input of the table at once, with the checks R28 names, each sequence repeatable from its seed.
- ~~**ARCH-CORE-R21**~~: retired 2026-12-04 (no run explores every reachable state of a world that holds every input at once; ADR 0048), replaced by R24 and R25.
- ~~**ARCH-CORE-R22**~~: retired 2026-12-07, see ARCH-CORE-R28.
- **ARCH-CORE-R28**: Core's tests shall apply every input to every reachable state of small worlds of projects, workspaces, sessions and sections, directly to admission, where every input of the table is in at least one world, and shall check in each state that a session has at most one exclusive operation, that no session is admitted into a workspace that is not ready or is held, that no workspace is removed or held for removal with a session in it, that a session leaves admission's state only when its stored row is deleted or, for one never stored, when its creation ends, that no workspace goes from `error` to `ready`, that nothing starts once Core is closing, and that a refusal changes nothing.
- **ARCH-CORE-R30**: In every reachable state of every world of R28 that holds no sign-in, with sign-ins under way and with none, Core's tests shall check on every check that every input of that world gives the same answer, answers the same held commands and changes the rest of the state alike, leaving the sign-ins as they were.
- **ARCH-CORE-R24**: A scheduled run on `main`, at least daily, shall apply seeded random sequences of inputs to the world R20 names, with the checks R28 names, for a fixed time, from seeds chosen anew for each run rather than R20's; when a sequence breaks a check, the run shall fail and print the sequence's seed, from which R20's tests repeat it.
- ~~**ARCH-CORE-R25**~~: retired 2026-12-07, see ARCH-CORE-R29.
- **ARCH-CORE-R29**: For every two kinds of input other than a sign-in, a kind being one row of the table, that no world of R28 holds together on one session, on two sessions, or with at least one on none, Core's tests shall check against the table, each way round, that the rows of each read nothing the other changes: in every reachable state of a world that holds the one, with what the other changes in each phase its part of the state reaches on one session and with none of it, every input of that world shall give the same answer, answer the same held commands and change the rest of the state alike, leaving what the other changes as it was, and the steps that reached that phase, taken after it, shall answer alike and reach the same state unless the input answered a held command; reads across two sessions shall be checked only in the world of two sessions and their workspaces and in the world that brings a record in, and the order in which held commands wait, giving up a place in it, a left-out command while it is held, a phase that needs inputs of two parts the world leaves out, and an input on a session the state does not yet hold shall be left to R20's and R24's sequences.
- **ARCH-CORE-R23**: When Core starts on a store that is not new and a migration it is about to apply deletes what no later Core can rebuild, it shall first write a whole copy of the store as it stood, beside it in Ersa's data folder, named for the schema version the store stood at, replacing a copy of that name; it shall write one copy for the migrations of that start, none when every migration ahead deletes only what Core rebuilds, and none on a later start; it shall apply no migration when the copy cannot be written; and it shall never read, send or remove a copy.
- **ARCH-CORE-R26**: The Interface shall define keyframe animations, start animations from script, wait on an animation's or a transition's end, and transition anything other than a component's own paint (its color, background, border color, text decoration color, shadow, opacity, visibility, a gauge's stroke, or a transform that turns) only in its motion module, and a test over the Interface's source, its gallery and tests aside, shall fail when any of these appears elsewhere.
- **ARCH-CORE-R27**: With reduced motion on, every transition and animation in the Interface shall end as soon as it starts, nothing shall loop, and what a motion would have brought in, taken away, resized or moved shall take its end state at once.

## Out of scope

- Calling model APIs directly (ADR 0004).
- Driving any backend through a pseudo-terminal or parsing its console output.
- A plugin system for third-party adapters in the first milestones; adapters are in-tree.

## Open questions

- The remote design: the local Core driving a host through the SSH transport (ADR 0007, R04, R05), or a second Core on the host that the Interface reaches through a tunnel (ADR 0011), which also decides which Core's harness tools a remote session reaches.
- Perforce isolation model (see PRD-ERSA open questions).
- Which local-inference harness to support first.
- How a backend's own mark reaches the Interface once the vendors' brand terms are checked, since adding a backend changes only its adapter, its tests and its registration.

## Changes

- 2026-12-15: the owner's decision of 2026-12-15 (ADR 0055): Antigravity is the second backend, in the place Copilot held. Adapters lists the Antigravity adapter and puts Copilot's after it; M3 builds the Antigravity adapter and begins now, and the second-backend spike beside M2 is gone, since M3's own protocol brief does its work. No requirement IDs changed.
- 2026-12-15: owner's decision of 2026-12-15 (ADR 0056): new worktrees go in the project's worktrees folder, by default `.ersa/worktrees` in the project's own folder, where this said a configurable root outside the project tree, which no record explained. No requirement IDs changed.
- 2026-12-07: planning pass for #806 (PR #918), on the owner's choice of 2026-12-07 recorded in ADR 0048. R22 retired for R28, the same checks without its world-by-world bound on what a world leaves out ("no row of an input it keeps reads what that input changes"), which several worlds did not keep; the open question on it is closed. R25 retired for R29 and R30, worded as #918 checks them: R29, every two kinds of input other than a sign-in (a kind is one row of the table, held per session relation), both ways, daily, with the held-command exception the order they wait in and the cuts the owner allowed named; R30, a sign-in against each world's inputs, one way, on every check. R20, R24 and Concurrency name R28 for the checks R22 named. Tests re-cited: the world exploration tests, `every_input_is_in_a_world` and the held sign-in beside another kind to R28, each checking what it checked of R22; the sign-in leave-out tests and their coverage test to R30; the daily check to R29.
- 2026-12-05: the owner's decision of 2026-12-05 (ADR 0052): a session's updates stay in the session. Orchestration no longer builds a message to the person or turns on the CLI's tool for it, and its done-when drops the message answered in the rail; the harness tools server serves starting a session now (FLOW-CO-WORK) and no longer lists messages to the person; M6 no longer names them; M4's done-when has the remote session's screenshot show in its transcript, not messaged back. No requirement IDs changed.
- 2026-12-04: planning pass for #795 (ADR 0048). The scheduled exploration of a world that holds every input at once grew to about 500 million states and has not finished since 2026-11-25; the owner's first choice of 2026-12-03, leaving sign-ins out of it, measured 32,457,250 states and 65.8 minutes, and on those numbers he asked for simpler checks. The orchestrator decided the flat-cost shape on that direction; the owner sees it at the merge, since the pull request changes the scheduled workflow only he merges. The daily run gives every input random sequences from new seeds for 30 minutes (R24). A test checks that two inputs no small world holds together read nothing the other changes, outside the held commands, whose shared order only the random sequences check across worlds (R25): for sign-ins on #795's branch, for the other worlds in a ticket of their own, which may run its checks daily if they are too slow for every check. Concurrency says what is no longer claimed. ARCH-CORE-R21 retired; R24 and R25 added; R20 and R22 unchanged.
- 2026-12-04: the owner's co-work direction of 2026-12-04 (PRD-ERSA, ADR 0051), Milestones, in the order it agreed: "The orchestration slice grows a little. It adds messages to the person and images from tool results shown in the transcript"; then the local editor co-worker test and "the by-hand version of try several, keep one", "each takes about a day, before any brief is written"; then "Perforce, unchanged, plus the shelve-and-hand-on test"; M2's panes "drop below co-work", and a planning pass decides whether any stays; M4 "stays after the basics, reshaped", with Windows hosts that run an editor in a desktop session; the second-backend spike, M3 and M5 unchanged. Orchestration's done-when takes the direction's first tests, and Parts' harness tools server adds starting sessions; listing and messaging sessions and messaging the person are the backend's own where it has them, Claude Code's included, and Ersa shows them. No requirement IDs changed.
- 2026-12-04: merging ADR 0049's pass into #584's: the front matter cites ADR 0049 in place of ADR 0008, which it superseded, and Implementation decisions cites it for the gallery. No requirement IDs changed.
- 2026-12-04: M1 is called done on 2026-12-04 on its narrowed test, with the orchestrator gap recorded and Orchestration next. The call is the orchestrator's reading of two of the owner's answers that day, "A - agreed" on M1's finish line and "Friday session seems ok" after his run of the daily build from `main`, and the owner can overrule it. No requirement IDs changed.
- 2026-12-04: owner's decisions on #584 (2026-12-04), Milestones: M1's test counts hands-on session work, and the orchestrator that still runs in the vendor's app is recorded as the gap. Two pieces come between M1 and M2, Orchestration (a session lists, messages and starts sessions, out of M6) and a Perforce trial against a real depot, and M2 gains a second-backend spike, the Agent Client Protocol with Copilot first; ADR 0009 stands until a record chooses otherwise. Milestones keep their numbers. No requirement IDs changed.
- 2026-12-04: for ADR 0049 (how the interface animates; the owner's direction of 2026-12-04 left the call to planning): Interface says all its motion comes from one motion module. R26 added: keyframe animations, animations started or waited on from script, and any transition but a component's own paint live only in the module, and a test over the source fails on one elsewhere. R27 added: with reduced motion on every transition and animation ends as it starts, nothing loops, and everything takes its end state at once. No requirement retired.
- 2026-12-03: planning pass for #584: the front matter and Parts cite ADR 0042, which restates what ADR 0017, 0026, 0033, 0041, 0044 and 0045 decided, in their place; the remote design's two descriptions are named as an open question, undecided. No requirement IDs changed.
- 2026-12-03: planning pass for #584: ARCH-CORE described the harness tools server two ways, served over the control channel (ADR 0014) and on a local socket with a per-session token reached from remote hosts through a reverse tunnel (ADR 0012, superseded). Security and Implementation decisions now say what ADR 0014 decided: no socket, port, token or tunnel. The remote design's two descriptions and the Motion line are left for the owner (#593, #584). No requirement IDs changed.
- 2026-12-01: planning pass for #583 (PROTO-AGENT-EVENTS-R27): Concurrency says a view has several writers, and that whether one with no subscriber may go is read from admission's state, never while its session is being started again or its run is live. Telling a start from admission's other exclusive operations is the building ticket's to do through admission's table (R14, R15); R14 to R17 unchanged. No requirement IDs changed.
- 2026-11-30: from #707 inbox (pull request #775). Core has kept a copy of its store before migration 3 since that migration, and no brief said so; FLOW-RESUME-SESSION-R31's change deletes what no later Core can rebuild too. Decided here, one rule for every such migration (R23 added): on a start whose migrations include one that deletes what Core can't rebuild, Core first writes one whole copy of the store as it stood, beside it in the data folder, named for the schema version it stood at, and makes no change when it can't write it. A copy of the same name is replaced, and a store passes each version once, so copies are bounded by the migrations of that kind, two today, and do not pile up. Kept indefinitely: it is the only way back from a change that forgets, it is small, and the person can delete it. It holds project and workspace paths, section names, settings and session ids and marks, and for a store from before ADR 0017 titles and raw log lines, so Persistence (both statements) now names it as the one exception to what the store holds, and says nothing in Ersa reads, sends or removes it; it never leaves the data folder. No requirement retired.
- 2026-11-30: from #706 inbox, as the change of 2026-11-28 said a planning commit on that ticket's branch would: admission's table holds no session found in the backend's records, so every session in it is one Core holds and the checks cover them all. They also check what FLOW-RESUME-SESSION-R28 adds: no workspace is held for removal with a session in it, and no input forgets a session. R19 retired for R22, which names those checks. R20 and R21 now name R22 for the checks they apply; what each requires, how the table is explored, is unchanged, so they keep their IDs and the daily run keeps its own. Concurrency cites R20 to R22.
- 2026-11-29: for ADR 0044: Persistence uses the briefs' new word, backend-only session, where it said outside session (GLOSSARY). Meaning unchanged; no requirement IDs changed.
- 2026-11-28: the owner asked whether Ersa's list of sessions should live in the project's folder or in a folder of Ersa's own; it stays in Core's store in Ersa's data folder (ADR 0043), and Persistence says so, with the glossary's word for that folder. Under Cross-cutting, Persistence still said that Ersa no longer shows a session whose record the backend deleted, which FLOW-RESUME-SESSION-R27 replaced on 2026-11-28: such a session stays listed with no history. No requirement IDs changed.
- 2026-11-28: for ADR 0041 (the owner's decision of 2026-11-28 that Ersa lists only its own sessions): Persistence says why a session is in the store and that Core stores nothing about an outside session. R19 to R21 stand as written. R19 checks that no workspace is removed with a session Ersa started in it, and its tests still let one go with a session Ersa had only listed, which is what `main` does. The ticket that builds FLOW-RESUME-SESSION-R24 and R28 takes such sessions out of admission's table; from then every session in it is one Core holds, the check covers them all, and a planning commit on that ticket's branch says so here. No requirement IDs changed.
- 2026-11-22: owner's decision (Milestones): the SSH transport leaves M1, since Ersa has no good way to test it yet, and is M4's first piece, tested against a Linux host reached from Windows; M1's week builds the developer pane alone. What M4 will find in the transport and the adapter is in `docs/reference/lessons/remote-hosts.md`. No requirement IDs changed.
- 2026-11-21: (Parts, Implementation decisions) the workspace layer also puts workspaces away and back and sweeps leftovers (FLOW-CLEAN-UP, ADR 0038), and a worktree is removed one way by every caller (PROTO-CORE-API-R122), where this said stop-then-remove. No requirement IDs changed.
- 2026-11-20: (Concurrency) admission's state also holds whose turn it is to change each project's worktrees (PROTO-CORE-API-R118). No requirement IDs changed.
- 2026-11-16: from #446 inbox: a world that holds every input of admission's table has millions of states and takes minutes to explore in an optimized build, so it is not explored on every check. Every check explores smaller worlds that together hold every input and gives a world that holds them all seeded random sequences; a scheduled run explores that world completely, which keeps what ADR 0037 says of the table's tests. A smaller world leaves an input out only when no row it keeps reads what the input changes. ARCH-CORE-R18 retired; R19 to R21 added.
- 2026-11-15: Core's concurrency model stated (ADR 0037): admission decides every lifecycle change from one table. ARCH-CORE-R14 to R18 added; no requirement retired.
- 2026-11-13: owner's decision: M1 splits into the switch and the week; the developer pane and the SSH transport tested against WSL are built after the dogfood week starts, and the switch needs the daily build. No requirement IDs changed.
- 2026-11-08: from #272 inbox: the store keeps a fork's original and the last message it copied. No requirement IDs changed.
- 2026-11-09: adapters are compile-time crates behind one registry, the registered adapters are the only backends Core knows, and each adapter renders packs for its backend (ADR 0031). ARCH-CORE-R13 added.
- 2026-11-05: Persistence holds the user's arrangement of sessions and their sections (ADR 0026). No requirement IDs changed.
- 2026-11-02: US spelling (ADR 0020, docs/design/CONTENT.md). Meaning unchanged; no requirement IDs changed.
- 2026-11-01: from #35 inbox: Core keeps its SQLite database, holding projects, workspaces with lifecycle state that survives a crash mid-create or mid-remove, settings, and per-session pointers including mode; titles and creation times are not stored. The app log is read back at startup (interrupted sessions, last facts of ended sessions, creation times) and rotation keeps each session's first and last facts. No requirement IDs changed.
- 2026-11-01: from #34 inbox: the transport reads files on its host as well as running processes, so a remote session's record and live-session registry are read there. No requirement IDs changed.
- 2026-11-01: from #33 inbox: every transport removes inherited variables as well as setting them. No requirement IDs changed.
- 2026-11-01: aligned with ADR 0017 (supersedes ADR 0010): history is the backend's session record, projected on open and merged with the live stream; nothing projected is stored; per session Ersa stores only what finds it; Core's operational records go to the app log; the raw log is in memory for the developer pane; resume open question answered. ARCH-CORE-R06 retired, ARCH-CORE-R12 added.

- 2026-11-01: backend line cap and non-UTF-8 handling stated (from M0-T6). No requirement IDs changed.

- 2026-11-01: raw log includes Core lifecycle records; projection cache key spelled out. No requirement IDs changed.

- 2026-10-31: aligned with ADR 0014 (permissions over the Claude Code control channel, harness tools in-process) and ADR 0008 (React); raw log records both directions. No requirement IDs changed.
- 2026-10-31: revised after adversarial review: Core as its own process; two Interface protocols; raw log as truth with versioned projection; harness tools server and permission routing in M0; Copilot via official SDK; SSH transport in M1 with single multiplexed connection; replay server; backends never in a PTY, terminal pane is a real hosted terminal; Perforce in M4; worktree handling; show-me constraints.
- 2026-10-31: created.
