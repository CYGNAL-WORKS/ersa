# Glossary

One term per concept. Use these words in briefs, identifiers, and UI copy. Add a term here before using a new concept anywhere else. A term that ends in a *Not:* list names the words it replaces; Vale's `Ersa.Terms` rule flags them everywhere it checks except this file, so list only words that never mean something else in Ersa's docs, including another product's concepts.

## Product

- **Ersa**: the application. Capitalized as a proper noun in prose, lowercase `ersa` as an identifier.
- **Person**: the human at Ersa's window, who starts sessions, works with them, and reads each one's updates in it (ADR 0052). Briefs written before the term say the user for the same human.
- **Co-work**: how Ersa means a person to work: at their own machine, with an agent or without one, while co-workers work beside them and report back in Ersa (ADR 0051).
- **Co-worker**: a session that works beside the person in its own workspace, using the project's real tools through their own MCP servers, and reports back to the person with what it found, an image or clip to look at, or a question. Any session can be one.
- **Backend**: a vendor agent product that Ersa drives, such as Claude Code or Antigravity, or a local-inference harness. The user installs it, and signs in to it through its own sign-in, which Ersa can start for them (ADR 0040). *Not: the AI.*
- **Sign-in**: a backend's own way of tying it to the person's account with its vendor, on the vendor's page in the person's browser. Ersa can start one and learns how it ended; what is exchanged stays between the person, the vendor and the backend, and Ersa never sees, stores or relays it (ADR 0040). The protocols' ids `log_in` and `authentication_failed` are older than the term and mean it.
- **Signed out**: said of a backend that is installed on a host and reports that it has neither a sign-in there nor anything given it in place of one, such as a key. The person signs in before it can run a session. It is the backend's own report each time Ersa asks, never something Ersa keeps.
- **Adapter**: the Ersa code that drives one backend through its structured-event protocol and provides the projection from that backend's live stream and session record to Ersa events. One adapter per backend.
- **Mode**: a named preset applied to a session at start: base instructions, allowed tools, and tool servers.
- **Pack**: a backend-neutral, versioned description of agents, skills, tool servers, and prompts, rendered into each backend's native format when applied to a project.
- **Pack source**: a location packs are fetched from: a directory, a shared drive, or an HTTP endpoint.

## Work

- **Project**: a repository or root folder the user has added to Ersa, on a particular host.
- **Trusted project**: a project whose own configuration (settings, hooks, MCP servers, permission rules) the user has agreed may run in its sessions. A project is trusted when the user adds it, after the trust question; the user can withdraw trust later, and an untrusted project's sessions run with the user's own configuration only.
- **Workspace**: a checkout belonging to a project where one or more sessions do their work: an isolated workspace (a git worktree is one kind; a Perforce workspace is another) or the project's root workspace.
- **Root workspace**: a project's own folder as a workspace. Every project has one. It is not isolated: its sessions share its files with each other and with the user. A session runs there when the user unchecks Worktree, or when the project's version control gives Ersa no isolated workspaces.
- **Base branch**: the branch a new isolated workspace is made from: the repository's default branch, which is the one `origin/HEAD` names, else main or master, else what the project's folder has checked out.
- **Scratch folder**: the folder inside a workspace where Ersa puts copies of attachments from outside it, ignored by version control.
- **Worktrees folder**: the folder where Ersa makes a project's new isolated workspaces: `.ersa/worktrees` in the project's own folder, or, when the user chose a place for workspaces, the project's folder there (ADR 0056). It is Ersa's and no part of the root workspace, though it sits in the project's folder, and Ersa writes nothing to keep it out of version control: the user or the project may.
- **Effort**: how much reasoning a backend spends per turn, in the backend's own levels. Chosen when a session starts.
- **Permission mode**: a backend's rule for which of the agent's actions ask the user first, in the backend's own names. Chosen when a session starts.
- **Session**: one conversation with one agent, in one workspace, on one host, that Ersa started, forked or the user brought in. An ordinary backend session: its history is the backend's session record, and Ersa stores only what finds it again (host, project, workspace, backend, and the backend's session id), its mode, the user's arrangement of it, and the values it last asked the backend for (ADR 0042). Its title is the backend's. A conversation the backend carried on under a new record is one session, on its current record (ADR 0042).
- **Backend-only session**: a conversation a backend recorded in the folder of one of the user's projects, or of one of its workspaces, that Ersa has no session for: one started in the backend's own tools, or one Ersa no longer holds. Ersa lists it only on the Resume list, once for each conversation, and stores nothing about it (ADR 0042). A word for the briefs: nothing a person reads names it. The protocol's `session.list_outside` and `outside_session` are older than the term and mean it.
- **Bring in**: what Ersa does with a backend-only session the user picks from the Resume list: it becomes a session in the workspace whose folder it ran in. Nothing is copied: the session record stays the backend's, whose own tools still find it. A word for the briefs and the protocol (`session.bring_in`): to a person the act is resuming a session.
- **Fork**: a new session that starts from a copy of another session's conversation up to its last finished reply, in a workspace of its own when the original is in an isolated one and in the same root workspace otherwise, and continues on its own. The session it was made from is unchanged.
- **Started session**: a session another session started through the harness tools server; that session is its **starting session**. Ersa keeps which session started it, and the rail shows it beneath its starting session, until the person detaches it, which makes it a session of its own with no starting session, or the starting session is deleted. A session the person started, forked or brought in has none.
- **Unsaved work**: what removing a folder or a branch would lose for good: files with uncommitted changes, untracked ones included, and commits that no other branch or remote holds. Ignored files are not unsaved work (ADR 0038). A folder that holds a repository of its own counts as holding unsaved work.
- **Repository of its own**: said of a workspace's folder that holds another repository: a submodule checked out in it, a submodule's repository that git keeps with its record of the folder once one was checked out there, or a nested repository that is not ignored. Ersa cannot check all that such a repository holds, nor put it back, so it never removes the folder unasked.
- **Put away**: said of an isolated workspace whose folder Ersa removed while keeping the workspace and its branch. Resuming a session there puts the folder back at the same path, checked out as it was.
- **Leftover**: an isolated workspace, folder or branch that Ersa made and no session uses.
- **Sweep**: Core's own pass, at start and about every hour, that archives inactive sessions when the user has set that, puts away the workspaces archived sessions no longer need, and removes leftover workspaces that hold nothing. It asks nothing and never removes unsaved work.
- **Archived session**: a session the user has archived: stopped, hidden from the rail unless the user shows archived sessions, and opened read-only until the user resumes or unarchives it. Its record stays, and its workspace is put away once it holds no unsaved work.
- **Dormant session**: a session whose backend has no adapter in this build. Ersa shows it nowhere and cannot run it, keeps what it stores about it, and shows it again once the adapter is back (ADR 0031). *Not: archived session, which the user archived.*
- **Session record**: the backend's own record of a session, which the backend resumes from and its own tools list. The history of a session, whether its turns were taken in Ersa or elsewhere. Retention is the backend's, except that deleting a session in Ersa deletes its record.
- **Earlier record**: a session record whose conversation the backend carried on under a newer record of the same folder, the conversation's **current record**. The backend's adapter reports, with each record it lists, that record's earlier records, read from the backend's own marks, never from a title or from two records sharing messages; a fork is not one, and a backend whose records never carry one another on has none. Ersa offers the conversation once, on its current record, and a session it holds moves there (ADR 0042). An earlier record stays the backend's, whose own tools still list it.
- **Live stream**: what a running backend sends Ersa as it happens. Carries details the session record omits (text as it arrives, permission prompts, turn ends, cost, rate limits), which are shown and not stored.
- **Host**: a machine where sessions can run. The local machine is a host; an SSH-reachable machine is another. A remote host runs its own Core.
- **Transport**: the mechanism Core uses to start and talk to processes on a host: local spawn or SSH.
- **Raw log**: the verbatim, ordered lines exchanged with a live session's backend since Core opened it, each tagged with its direction, held in memory for the developer pane and never stored. Not a source of truth.
- **Projection**: the versioned derivation of Ersa events from a session record and the live stream, merged on the backend's message ids. Made each time a session is opened, never stored. Transcript and rail state are projections.
- **View**: one projection of a session that Core holds for the session's subscribers, with its own identity and sequence numbers. When Core rebuilds a session's projection it is a new view.
- **Event**: one typed message in the agent event protocol, produced by projection and streamed to the Interface.
- **Turn**: one message to the agent and everything the agent does in answer to it, up to the next. Most turns start with the user's message; a turn can also start when a session resumes or from the system.
- **Attachment**: a file, image or folder that goes with a message. An image goes to the backend as an image; a file or folder goes as its path.
- **Permission request**: the agent asking the user to approve an action before it runs.
- **Question**: the agent asking the user to choose or answer something that is not a permission.
- **Replay capture**: what the replay server sent for one fixture, kept as a file the Interface's tests replay without running Core.
- **Replay server**: a stand-in Core that serves recorded fixtures over the Interface protocols, used for interface development and tests. It is read-only: it refuses every request that would create or change a session, project, workspace or setting.

## System

- **Shell**: the native window process that hosts the Interface and launches or attaches to Core.
- **Tray icon**: the Shell's icon in the system tray. Closing the window hides it there; the icon reopens the window and carries Quit.
- **Quit**: stopping Ersa entirely: the Shell asks Core to stop every session and exit, then exits itself. Closing the window is not quitting.
- **Interface**: the TypeScript application in the Shell's webview. *Not: frontend.*
- **Core**: the Rust process that owns sessions, adapters, transports, workspaces, packs, modes, the harness tools server, and persistence. Interface copy never names it (CONTENT.md); where a message has to refer to it, it is "Ersa's background process". *Not: daemon.*
- **Core API**: the request/response protocol between Interface and Core.
- **Admission**: the one place in Core that decides every change to which projects, workspaces, sessions and sections exist and to what is under way on each. It holds that state, and one table says, for each state and each input, whether the input is done, refused or held (ADR 0037).
- **Operation**: work on a session or workspace that takes time: a start, a stop, an archive, a delete, a removal, a send, a fork, putting a workspace away or back; and a sign-in Ersa started, which is on a backend on a host. Admission records it from when it is admitted until its end is reported.
- **Data folder**: the folder where one build of Ersa keeps what is its own for one person on one host, among it Core's database, the app log, the diagnostic log and the isolated workspaces made there before ADR 0056. It is never in a project's folder (ADR 0043). A development build's is Ersa's application data folder itself, the place the platform gives an application for its data (`%LOCALAPPDATA%\Ersa` on Windows); the daily build's is the `daily` folder inside that (ADR 0035).
- **App log**: Core's log of its own operational records (process started, exited, failed to start, Core restarted). Not part of any session record; Core reads it back at startup for each session's first and last facts.
- **Diagnostic log**: what Core writes for a person to read when something goes wrong: warnings and errors with their reasons, kept in a file in Ersa's data folder. Not the app log: Core never reads it back.
- **Harness tools server**: the MCP tools Core exposes to every session's backend: starting sessions, messages between sessions where the backend's own tools don't reach, session metadata, user-defined tools, and interface-driving tools. Never permission prompting.
- **Orchestrator**: an agent session that hands work to other sessions: it lists, messages and starts them.

## Interface

- **Title bar**: the strip across the top of Ersa's window: the Menu button at its leading edge, which opens Ersa's menu (File and View, holding Ersa's commands), and the window buttons (Minimize, Maximize or Restore, Close) at its trailing edge. Its empty part moves the window.
- **Rail**: the left column listing sessions as tiles in groups, by project unless the user arranges them otherwise. *Not: sidebar.*
- **Tile**: a session's entry in the rail: backend icon, title, state, context ring, and cost as reported by the backend.
- **Project heading**: a project's row in the rail, above the tiles of its sessions. It collapses and expands them.
- **Group**: a run of tiles in the rail under one heading. The user chooses how the rail groups: by project, section or date, or not at all; pinned sessions lead in their own group whichever is chosen.
- **Section**: a group the user makes and names to arrange sessions across projects. A session is in one section or in none; a section stays while empty.
- **Pinned session**: a session the user has pinned, so it leads the rail in the Pinned group whatever the grouping. Pinning changes neither its project nor its section.
- **Arrangement**: how the user has organized their sessions: which are pinned, in which section, archived and unseen, and how the rail groups, sorts and filters them and which groups are collapsed. Set from a tile's menu and the arrange menu, and kept across restarts.
- **Tile menu**: the menu of actions on one session, opened from its tile's More button, a right-click or the context-menu key.
- **Unseen session**: a session that went idle after working while it was not the active session, or that the user marked as unread, until the user makes it active or marks it as read.
- **Foot**: the bottom of the rail. Empty unless Ersa can't reach Core.
- **Shelf**: the panel that pulls out from a tile when the session needs the user (a permission request or a question), answerable without changing the active session. The chevron on the tile is its handle. *Not: drawer, flyout.*
- **Context ring**: the circular gauge showing the share of its context window a session has used, on its tile and in the session controls, where it reads a usage window instead when one is nearer its limit.
- **Usage window**: a span of time over which a backend counts an account's use against a limit, such as a plan's five-hour and weekly limits. The backend reports each window's share used and when it resets.
- **Transcript**: the main area rendering the active session's projection as a document with cards. *Not: chat history, chat log.*
- **Composer**: the input area beneath the transcript where the user writes to the agent. *Not: chat box, input box, prompt box.*
- **Session controls**: the row beneath the composer naming where and how a session runs: the host and project chips, the Worktree checkbox, then the model, effort and permission mode chips, with the context ring once the session reports a reading; and the backend button, the backend's icon standing apart above the composer's box. Set before the first message; shown during the session, where the model, effort and permission mode can still change.
- **Worktree checkbox**: the checkbox in the session controls, labeled Worktree, that gives a new session an isolated workspace of its own. Unchecked, the session runs in the root workspace. "Worktree" is the label; the thing it makes is an isolated workspace.
- **Sessions page**: what the transcript area shows after View all: every session in one list, active or archived, with search. Choosing one opens it.
- **Resume list**: what the transcript area shows after Resume a session is chosen in the title bar's File menu: the backend-only sessions of the user's projects, newest first, with search. Choosing one brings it in and opens it. The same act as resuming a session from the list in the backend's own apps.
- **Settings page**: the dialog over the window that Settings in the title bar's File menu opens: Ersa's settings, in sections. Storage is the first.
- **Clean up**: the list under Storage of what Ersa can remove and removes only once the user approves: the folders of sessions gone unused, the folders kept after archiving and the leftovers that hold unsaved work, branches no session uses, and folders Ersa can't identify.
- **New-session screen**: what the transcript area shows while no session is active: the composer and the session controls, ready for the first message, which starts the session.
- **Start row**: the row beneath a new session's first message, in the transcript area, that says which step the session's start is at, from the send until the session's transcript shows (FLOW-NEW-SESSION-R58).
- **Workbench**: the right-hand area holding panes.
- **Pane**: a purpose-built area in the workbench: Files, Diff, Terminal, Browser, Developer.
- **Terminal pane**: a full hosted terminal (a real shell in a pseudo-terminal) opened in the session's workspace, for the user. Backends are never driven through it; the agent's own commands appear as cards in the transcript.
- **Card**: a rich block rendered inline in the transcript for a single event, such as a tool call or a diff.
- **Tool group**: a run of consecutive tool calls folded into one row of the transcript that sums up what they did, opened to show each call's card.
- **Background task**: work the agent sets running on its own while its turn goes on or ends, such as a subagent started in the background. It reports to its session when it ends, and the transcript notes that it ended.
- **Working mark**: the animated mark at the foot of a turn, beside the elapsed time and tokens, shown while the agent works on that turn.
- **Theme**: light or dark. Follows the system unless the user chooses one. Every palette has both.
- **Palette**: a named, complete set of color tokens for both themes, such as Midnight, the default. The user chooses one; components name color roles, never a palette's values.
- **Motion module**: the one place in the theme where the Interface's motion is defined: every keyframe animation and named motion, and the three primitives that animate from script, presence (what React removes leaves where it was), size ease (a region eases to the size its contents decide) and reorder (elements slide to their new places). Components ask it for a motion by kind (ADR 0049).
- **String catalog**: the one place every string the Interface shows is kept, keyed by area and purpose, with named values and plural forms; components refer to keys. US English is its source locale. *Not: string table, resource file.*
- **Show me**: a guided-help mode in which the agent, with the user's visible consent, drives the interface to demonstrate something. It can never operate permission controls.

## Process

- **Brief**: a source-of-truth document describing behavior from the user's perspective. Types: product, flow, layout, component, protocol, architecture.
- **Requirement**: one testable statement inside a flow or protocol brief, carrying a stable ID such as `FLOW-NEW-SESSION-R03`.
- **ADR**: an architecture decision record. One decision per file, superseded rather than edited.
- **Inbox**: the committed file where a session building a ticket records what a brief or design page gets wrong, for a planning pass to settle before the branch merges.
- **Merge review**: the review Docket posts on a pull request's head once CI passes, and the only review a change gets. A clean merge review lets the pull request merge (ADR 0030).
- **Docket**: the review service on the owner's machine that runs the merge review on each pull request whose CI passed, gates the merge, and answers an implementing session's question about its pull request's state (ADR 0030).
- **Call**: a decision a session made that nothing written settled, listed under its pull request's Calls.
- **Assumption check**: what an implementing session runs on its plan before writing code: a fresh read-only agent tries to disprove each assumption the plan rests on.
- **Merge queue**: GitHub's queue that merges a pull request onto `main` and runs CI on that merge before `main` moves.
- **Manifest**: the generated index of briefs, their status, requirement coverage, and problems.
- **Exploration**: a throwaway version of an idea nobody has used yet, made for the owner to try before its brief is written. None of its code is merged (ADR 0053).
- **Daily build**: the Ersa the owner installs and uses every day: an unsigned installer built locally from `main`, running on its own endpoint label and data folder so development builds and live checks never touch it (ADR 0035). *Not: release, production build.*
- **Reviewer agent**: an agent the merge review runs on one diff for one concern (Spec, Code or Design) that reports only findings it confirmed.
- **Ticket**: an ephemeral unit of implementation work sized to one fresh agent context, derived from a brief.
- **Planning pass**: work that settles what is to be built, by a session that is not building it: a new brief, a breakdown into tickets, or a change to an existing requirement or to a design several tickets share (ADR 0054).
- **Planning session**: a session doing a planning pass. It says what the session is doing, not what it may edit.
- **Implementing session**: a session building a ticket. It adds to a brief what the brief is silent on, and sends what it finds wrong to the inbox.
