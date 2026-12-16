---
id: PRD-ERSA
type: product
title: Ersa
status: ready
verified-by: review
references: [FLOW-NEW-SESSION, FLOW-SIGN-IN, FLOW-APPROVE-PERMISSION, FLOW-RESUME-SESSION, FLOW-REMOTE-SESSION, FLOW-APPLY-PACK, FLOW-SHOW-ME]
adrs: [0002, 0004, 0006, 0007, 0009, 0011, 0014, 0019, 0038, 0040, 0042, 0047, 0051, 0052, 0053]
---

# Ersa

Ersa is a beautiful, easy-to-use harness for orchestrating many coding agents at once, on more than one backend, for technical and non-technical developers alike, with each agent in an isolated environment so that parallel work stays solid.

## Problem

Running several coding agents at once is now normal, and the vendors' own desktop apps handle it well: parallel sessions, isolated checkouts, remote machines, side panes for files, diffs, a terminal and a browser, the person's own tools added to the agent, and sessions that message each other. Other desktop apps already run several vendors' agents side by side. All of them assume a programmer working in git.

Game development is not that. Its projects mostly live in Perforce, where no agent app isolates a session, and its teams include designers, artists and others who direct the work and should never need to know git, a terminal or a CLI's vocabulary. The vendor's app doesn't bend to a game developer's own setup: trying something new means giving up the workspace built around the project. The open apps that run many vendors' agents bend further but are generic, shaped for no one's work in particular. A game team that wants to work with agents today gets a programmer's tool on git, or a blank one, when what it wants is a harness like the vendor's app, shaped for game development and holding its own tools.

Ersa is for that team:

1. **Isolation whatever the version control.** Each session works in its own workspace, in git or Perforce, so agents never work over each other and nobody has to know how.
2. **Plain for everyone.** What a person does in Ersa reads in plain words, so a designer can start, steer and review an agent's work beside the programmers.
3. **The vendors' own agents, the person's own sign-in.** Each session is an ordinary session of the vendor's own CLI, found again in the vendor's own tools, and changing or mixing vendors does not change the window.
4. **One harness across them.** Tools about Ersa itself (other sessions, the interface, showing the person how) and the team's own tools reach every session, whichever vendor runs it.

Ersa's ambition is **co-work** (ADR 0051). Today's apps, Ersa's first milestone among them, make it easier to supervise agents. Co-work makes the person's judgment the fast part of the loop instead: the person works at their own machine, with an agent or without one, while co-workers beside them, each in its own isolated workspace, use the game's real tools (the editor, the debugger, the running game) through the engines' and vendors' own MCP servers, and report back in Ersa as colleagues do: what they found, a screenshot or clip to look at, a question. The vendors' apps isolate sessions only in git, and no app isolates one in Perforce, so none offers this.

What the vendors' apps and the multi-vendor apps do was read on 2026-12-03 from https://code.claude.com/docs/en/desktop.md, https://code.claude.com/docs/en/plugins/mods/overview, https://code.claude.com/docs/en/cross-session-messaging.md, https://code.claude.com/docs/en/worktrees.md and https://agentclientprotocol.com/get-started/clients; read them again before relying on this section.

Alongside those, the everyday problem that started this: with ten sessions open you need one glance to know which ones are waiting on you, what each has consumed, and what it is doing, without opening each one.

## Who it is for

- A developer running two to ten agent sessions in parallel, across repositories and machines, who wants one window and one glance.
- A game developer whose projects live in Perforce, who gets none of the isolation or workflow the vendor apps give git users.
- A developer or team who wants their own tools available to every agent session, and who wants the option of switching or mixing vendors, including local inference, without changing tools.
- A team lead who wants to share a curated set of agents, skills, and tools with the team without a git tutorial.
- A designer, artist or other non-technical member of a game team who directs agents beside the programmers, and should never need to know git, a terminal or a CLI's vocabulary to do it.

## Solution

Ersa is a desktop application that hosts many agent sessions in one window, and one session can hand work to others: it can list, message and start them. Each session drives a vendor's own CLI (Claude Code first, Antigravity second, GitHub Copilot, others and local inference later) through that CLI's structured-event interface, using the person's own sign-in with that vendor. Each session runs in an isolated workspace on a local or remote host; isolation is provided by a pluggable version-control layer, git worktrees first and Perforce next.

Co-work is built from these pieces, in this order. Sessions list, message and start sessions: for Claude Code, listing and messaging other Claude Code sessions are the CLI's own (read on 2026-12-04 from https://code.claude.com/docs/en/cross-session-messaging.md); starting a session in an isolated workspace is Ersa's because workspaces are Ersa's; and Ersa supplies listing and messaging across backends, and all three for a backend without them. A session's updates and questions are posted in that session, a session another started included, and the rail's marks say when one wants the person (ADR 0052). Images and video a tool returns show in the transcript, with no pane of their own and no live view. The person can send one request to several co-workers, keep one result and let the rest go, which Ersa removes only as ADR 0038 allows. Work passes between a person and a co-worker, or between two people, as a shelved Perforce changelist with a plain summary; the conversation stays with the backend. Later, co-workers run on the studio's other Windows machines, with the editor open on their desktops.

The window has four regions. The rail lists projects and, under each, its sessions; each session is a rich tile showing title, backend, activity state, a context ring, and cost as the backend reports it, and a tile pulls out a shelf when the session needs the user (a permission, a question) so it can be answered without leaving the current session. The transcript renders the active session as a document with cards for tool calls and diffs. The composer is where the user writes. The workbench holds purpose-built panes: files, diff, a full hosted terminal in the workspace, browser; whether each stays is decided when M2 is planned.

Ersa exposes its own tool server to every session, so agents can start sessions, message other sessions where the backend's own tools can't, read session state, and, with consent, show the person how to do something in the interface. Users can add their own tools to that server. Packs are a neutral description of agents, skills, tool servers, and prompts, rendered into each backend's native format and fetched from a simple versioned source. Modes are named presets (base instructions, allowed tools, tool servers) chosen per session. Later, a team decides in Ersa who can do what; that is planned, not yet specified.

## Principles

- **A wrapper that extends.** Ersa wraps the vendor CLIs and adds what they lack; it never rebuilds what they already do.
- **Plain for everyone.** Agentic game development is the target, and non-technical people work in Ersa beside programmers. What a person needs to do never asks them to understand the machinery underneath.
- **The user's existing tools, the user's existing auth.** Ersa drives CLIs the user already has. It never asks for or stores a model API key. A backend that isn't signed in yet is signed in through its own sign-in, which Ersa starts and never takes part in (ADR 0040).
- **Structured events, never console scraping.** Every backend is driven through a machine-readable protocol. If a backend has none, it is not supported.
- **Many sessions, one glance.** Anything that needs the user is visible and actionable from the rail without opening the session.
- **Isolation by default, whatever the VCS.** A session cannot accidentally work in another session's checkout, in git or otherwise.
- **Local and remote feel the same.** A remote session has the same tiles, panes, and shelf as a local one; only latency differs.
- **The harness is yours.** Ersa's own tools are extensible by the user, and nothing about a backend is hard-wired into the interface.
- **Beautiful and calm.** The interface feels like the agentic harnesses people already use, and is more beautiful than they are. See `docs/design/DESIGN.md`.
- **Dogfood first.** The first usable version is the one its author switches to daily.

## Flows

- `FLOW-NEW-SESSION`: add a project, create a workspace, start a session with a chosen backend and mode.
- `FLOW-SIGN-IN`: sign in to a backend that is installed and signed out, without a terminal.
- `FLOW-APPROVE-PERMISSION`: a session needs the user; answer it from the rail shelf without switching sessions.
- `FLOW-RESUME-SESSION`: close Ersa, reopen it, and continue every session where it left off.
- `FLOW-REMOTE-SESSION`: add a remote host, create a workspace there, run a session on it.
- `FLOW-APPLY-PACK`: subscribe to a pack source, apply a pack to a project, receive an update.
- `FLOW-SHOW-ME`: ask how to do something and have the agent demonstrate it in the interface.

## Requirements

Verified by review at this level; testable requirements live in the flow and protocol briefs.

- **PRD-ERSA-R01**: Ersa runs sessions through the user's installed vendor CLIs and never prompts for, stores, or transmits a model API key.
- **PRD-ERSA-R02**: Every backend is driven through a structured-event protocol; Ersa does not parse terminal output.
- **PRD-ERSA-R03**: The user can run at least ten concurrent sessions across multiple projects and hosts in one window.
- **PRD-ERSA-R04**: Every session runs in a workspace isolated from every other session's workspace.
- **PRD-ERSA-R05**: Workspace isolation is pluggable by version control system; git worktrees are the first implementation and Perforce the second.
- **PRD-ERSA-R06**: A session that needs the user (permission, question, error) is visible in the rail and can be answered from the rail without making it the active session.
- **PRD-ERSA-R07**: Each session's rail tile shows its title, backend, activity state, context consumed, and cost as reported by the backend.
- **PRD-ERSA-R08**: The transcript renders agent output as formatted text, with tool calls, diffs, and permission requests as distinct cards.
- **PRD-ERSA-R09**: All sessions survive an application restart and resume with their full transcript.
- **PRD-ERSA-R10**: A session can run on a remote host with the same features as a local session.
- **PRD-ERSA-R11**: Backends are pluggable; adding a backend, including a local-inference backend, does not change the interface.
- **PRD-ERSA-R12**: Ersa exposes a tool server to every session, and the user can add their own tools to it.
- **PRD-ERSA-R13**: A pack is a backend-neutral description rendered into each backend's native format; it can be fetched from a pack source, applied to a project, and updated.
- **PRD-ERSA-R14**: The user can choose a mode per session; a mode is a named preset of base instructions, allowed tools, and tool servers.
- **PRD-ERSA-R15**: Light and dark themes are both complete and switchable at runtime.
- **PRD-ERSA-R16**: With the user's visible consent, the agent can drive the interface to demonstrate a task, and can never operate permission controls.
- **PRD-ERSA-R17**: Nothing a person must do in Ersa asks them to know git or a terminal; Ersa's interface copy follows `docs/design/CONTENT.md` and comes from the string catalog.
- **PRD-ERSA-R18**: A session can start another session in its own isolated workspace, and can list and message other sessions, whichever backend runs them.
- ~~**PRD-ERSA-R19**~~: retired 2026-12-05 (a session's updates stay in the session, with no channel of their own to the person, ADR 0052).
- ~~**PRD-ERSA-R20**~~: retired 2026-12-05 (there are no messages to the person to show an image in), replaced by R21.
- **PRD-ERSA-R21**: An image or video a tool returns to a session shows in the transcript.

## Out of scope

- Calling model APIs directly.
- Driving any backend through a pseudo-terminal or by parsing console output.
- Being a code editor. The workbench shows files and diffs; it does not replace an editor.
- Hosting the pack source as a service. A pack source is a directory, share, or HTTP endpoint the user already has.
- A separate content-oriented mode or persona. Non-technical people use the same screens, written plainly (PRD-ERSA-R17).
- Mobile or web clients, a web dashboard, and a hosted team server (ADR 0051).
- Ersa's own agent, or choosing a model per task: the backend owns the agent and its model (ADR 0004, ADR 0051).
- Living inside an engine's editor, or automating an editor with Ersa's own code: the editors' own MCP servers reach sessions through Ersa (ADR 0051).
- A live view of a co-worker's screen: images and video come back through the tools (ADR 0051).
- One lead conversation that runs the other agents, and a way of working shipped as a pack (ADR 0051).
- An agent that watches what the person does and offers advice: parked, with nothing planned (ADR 0051).
- Notifying a person who is away, by an operating-system notice or a chat service: parked as its own idea, in no milestone (ADR 0052).
- macOS and Linux for the first dogfood milestone (the core must not preclude them).

## Open questions

- Which local-inference harness to target first as proof that backends are pluggable beyond the two vendors.
- How much of each vendor's native permission vocabulary to surface versus normalize.
- Whether modes are per session, per workspace, or per project by default.
- Which engine and which project the first co-worker test runs on. The owner's, when the test is planned.
- Whether choosing one of several co-workers' results needs a screen of its own, or the transcript is enough. Trying it by hand first decides.
- Perforce isolation model: per-session workspace with its own client spec, or shared workspace with changelists. Answered by measuring both against a real depot, the second piece after M1.

## Changes

- 2026-12-15: the owner's decision of 2026-12-15 (ADR 0053, his words there): Antigravity is the second backend, in the place Copilot held, and Copilot comes later. The Solution's order of backends says so. No requirement IDs changed.
- 2026-12-05: the owner's decision of 2026-12-05 (ADR 0052, his words there): a session's updates stay in the session, with no channel of their own to the person. The Solution no longer has a session message the person or Ersa turn on the CLI's tool for it, and the tool server no longer messages the person; PRD-ERSA-R19 retired with no replacement, and R20 retired for R21, which shows a tool's image or video in the transcript only. The open question on whether a message to the person and a question are one thing in the rail goes with it. Notifying a person who is away is parked in Out of scope. PRD-ERSA-R21 added.
- 2026-12-04: the owner's co-work direction of 2026-12-04, with one call made here under the rule that the backend owns what it owns: for Claude Code a message to the person is the CLI's own tool for messaging the user, and its questions are its own, which Ersa shows in the rail rather than adding a tool of its own; Ersa supplies one only for a backend without it. The direction: agreed with a side session asked "how could Ersa be 10x more ambitious?": the Problem names co-work as Ersa's ambition ("You work at your own machine, with an agent or without one. Beside you, sessions run in their own isolated workspaces, using the game's real tools"), the Solution names its pieces in the agreed order, and Out of scope records what was refused or dropped (ADR 0051), merging the web clients line into it. The watcher is parked and the first test's engine and project are open questions. PRD-ERSA-R18 to R20 added; no requirement retired.
- 2026-12-04: owner's decisions on #584 (2026-12-04). The Problem is rewritten against what the vendors' apps and the open multi-vendor apps do, read on 2026-12-03: two of its three claims no longer held (the vendors' apps can be extended; other apps already change vendors), so it leads with game teams on Perforce with non-technical members, a harness shaped for their work, as the owner put it, where the vendor's app won't bend to their setup and the open apps are generic. The opening states the owner's goal. The Solution says a session can hand work to others, and that deciding who can do what is planned for later. The non-technical user is in scope now, as a rule for every screen as it is built (PRD-ERSA-R17 added, carried by `docs/design/CONTENT.md`'s Voice and the string catalog); the content-oriented mode stays out of scope as a separate mode. The Perforce open question names how it will be answered. #584's item 6, the rule that a statement of what a vendor does carries its source and the date read, is placed by #811 in the briefs' rules, since by the owner's answer rules do not live in READMEs; this pass applies it, in the Problem's sources and ADR 0047's, each with the date read. No requirement retired.
- 2026-12-03: planning pass for #584: the front matter cites the records in force, ADR 0014 for ADR 0012 and ADR 0042 for ADR 0017, both superseded; ADR 0042 restates what ADR 0017 decided. No requirement IDs changed.
- 2026-11-25: owner's decision of 2026-11-25 that a person signs in to a backend through Ersa (ADR 0040): the principle on the user's existing auth says so, the Solution speaks of the person's own sign-in where it said the login the user already has, and FLOW-SIGN-IN joins the flows. PRD-ERSA-R01 is unchanged: Ersa still never prompts for, stores or transmits a key. No requirement IDs changed.
- 2026-11-12: owner's direction: Ersa is a wrapper around the vendor CLIs that extends them, aimed at agentic game development, with designers, artists and other non-technical people among its users. Two principles and one user added. No requirement IDs changed.
- 2026-11-05: the rail lists projects and their sessions; workspaces are not a level in it (LAY-SHELL). No requirement IDs changed.
- 2026-11-02: the "Beautiful and calm" principle follows ADR 0019's visual direction, and ADR 0019 joins the front matter. No requirement IDs changed.
- 2026-11-02: US spelling (ADR 0020, docs/design/CONTENT.md). Meaning unchanged; no requirement IDs changed.
- 2026-11-01: ADR 0017 replaces ADR 0010 in the front matter. No requirement IDs changed.
- 2026-10-31: rewritten after adversarial review: problem statement centered on the three real differentiators (extensible harness, vendor-agnostic, non-git VCS); shelf-based attention from the rail; rail tile contents specified; structured-events principle; packs as neutral definition; content mode deferred.
- 2026-10-31: created.
