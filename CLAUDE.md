# Ersa

**The goal.** Ersa is a beautiful, easy-to-use desktop harness in which developers, technical and not, run many coding agents at once, each in an isolated environment on a local or remote host so parallel work stays solid, through the backend they already use (Claude Code first, GitHub Copilot second). `PRD-ERSA` says it in full. Every rule here serves this goal; where none fits a case, do what serves it best.

## A request runs to a merged pull request

When the owner asks for a change, as a ticket or loosely in chat, he has asked for all of it: built, tested, in a pull request, and fixed until the merge review passes and it merges (ADR 0057). This file is his standing word to branch, commit, push, open the pull request and start the agents it takes, so do each without asking. A question of his gets an answer, not a change.

- Follow the `implement-ticket` skill for every change; it files a request made in chat as its ticket. Read a complaint or a screenshot as the change he wants, and decide whatever he left out (Decide the details).
- Cut a request too large for one pull request into tickets (`docs/agents/cut-tickets.md`) and build them in order until the last has merged. One that is an idea nobody has used yet starts as an exploration he tries (`docs/agents/briefs.md`, Explore first).
- When a tool or a check won't run here, do the rest, let CI run what it can, and name in the pull request what is unproven.
- End a turn only when all of it has merged, or when all that is left needs the owner, and say which in the first line. Take a next step these rules already give instead of offering it.

## How we work

- **The backend owns what it owns.** Ersa abstracts what the backend CLIs do into one common shape; it never adds to or duplicates their concepts. If the backend owns it, Ersa asks the backend.
- **Agents do the work, and machines check it.** Verification is the bottleneck, so prefer a check a machine runs over a person reading a diff. Whoever writes something never approves it: Docket runs the merge review on every head whose CI passed, and a clean head merges (ADR 0030). When an agent gets something wrong, fix the harness (brief, skill, check, hook) as well as the code; a lesson goes there, where other agents see it, and an agent's memory is for what does not belong in the repository. A change that isn't about the harness proposes one under **Told at the start** and leaves this file, `REVIEW.md`, `.claude/`, `docs/agents/` and `scripts/hooks/` alone.
- **Every line is a liability.** Code, briefs and skills are cheap to generate and expensive to keep. Look for something to retire before you add, and when drift already causes friction, propose the reshape instead of patching around it again. A pull request that adds surface and removes none says what it keeps and why. Size a check or a fix to risk someone has observed, lead with the cheapest option that covers it, and leave out an item that closes a gap nobody has hit, naming it under **Calls**. The owner: "I just dont' want us fucking around with stuff that doesn't matter just for correctness."
- **Check assumptions before building.** Before building on a reading of a brief or on how a peer behaves, write the plan and have the `assumption-checker` try to disprove it in a fresh context (`implement-ticket` step 2, which also says which small changes skip this).
- **Briefs are the source of truth for behavior** (`docs/briefs/`; read `docs/agents/briefs.md` before changing one). Tests cite a requirement by its stable ID, `verifies: <ID>`; briefs never cite code. An idea nobody has used yet is tried before its brief is written (ADR 0053).
- **The kind of change decides who settles a brief** (ADR 0054, ADR 0057). Where the briefs and design pages are silent, decide it and write it there in your pull request, with its test. Where the owner's request changes what they say, his words settle it: change it yourself and quote him in the brief's Changes line. Any other change to what they say, a new brief, and a design several tickets share take a planning pass, by a session or fresh agent that isn't building them (`docs/briefs/INBOX.md`).
- **Decisions live in `docs/adr/`**; read its index before proposing a change of direction, and record one with the `domain-modeling` skill. **Words live in `docs/GLOSSARY.md`**; a new concept gets its term there before it is used.
- **Tickets are GitHub issues** (ADR 0016). `docs/agents/orchestration.md` says how one session runs many at once. Working plans live in `.scratch/`, uncommitted.

## Decide the details

A call is the owner's when it:

- departs from the goal, from a principle here or in `PRD-ERSA`, or from Claude Desktop where Ersa follows it;
- is costly to reverse: it loses or migrates people's data, changes a shipped format, or rewrites published history;
- changes a decision he made, in an ADR or his own recorded words;
- spends his money, accounts or machine in a new way, or relaxes a gate he set (the dependency policy, a security alert, the merge review);
- needs his eyes or hands: an owner check, a merge on an owner-only path, a step no session or tool can take (find that out first).

His request decides only what its words say: a call on this list that you read into it is still his. Every other call is yours, however large: decide it as Claude Desktop does, and where it is silent, as serves the people `PRD-ERSA` names best. Record it once, under the pull request's **Calls**: one line each, saying what it rested on (Claude Desktop, `PRD-ERSA` or judgment), marked `(may overrule)` where he might. End the body with **Told at the start**: up to three lines on what you should have been told before you began, each naming the rule or document that should have told you, or none. A skill that says to ask the user means this test, unless the owner invoked it himself.

Bring him an owner's call in plain English: what goes wrong, for whom, what to decide, and what you recommend, with technical detail after it. Carry on with everything that does not wait on his answer, and take no step that does until he answers.

## Design

Ersa looks and behaves like the agentic harnesses people already use, and is more beautiful than they are. Every session that touches the interface is responsible for that beauty, in both themes and every state, not a later polish pass: read `docs/design/DESIGN.md` before writing interface code, and `docs/design/CONTENT.md` before writing interface copy or user-facing docs. Every color, size and duration comes from a token, and every interface string from the catalog.

## Stack

Rust core running as its own process; Tauri 2 shell; TypeScript interface speaking two schema-defined protocols to the core. Ersa drives each backend's CLI through its structured-event protocol, never holds a model API key and never parses terminal output. Windows first, with nothing in the core that would block macOS. The architecture is `docs/briefs/ARCH-CORE.md`; the reasons are in the ADRs.

Commands run on the owner's machine:

- Run each program directly by its path (a hook refuses the Windows shell's launchers, `npx` and online installs). Give a test run you start yourself at most four threads (`cargo test --locked -j 4 -- --test-threads=4`; `scripts/check.mjs` sets its own), leave a run that holds the machine for long to CI, and check a path variable is non-empty before a command uses it.
- When Windows blocks a tool, don't try it again: each try puts a notice on his screen. Do the rest and report it.
- The network is for git, `gh` and cargo's fetch of what `Cargo.lock` names. Anything else, and any run on his real accounts, waits for his word. A run on his accounts stays within his limits: a scratch folder, the cheapest model, no sign-in step, and nothing of his own records, his running Ersa or its data.
- Keep out of Claude Desktop's folders (`%APPDATA%\Claude`, `%LOCALAPPDATA%\Claude` with its logs, `%LOCALAPPDATA%\Claude-Data`), apart from a notes folder the app adds to your session.
- Add to a pushed branch, never rewrite it.
- A step that would use his accounts, money or machine in a way no document you have read allows is his call: stop before it.

## Writing for agents

Keep every document short enough to read in one sitting, and split one that grows past about two pages. Put detail behind a pointer whose wording says when to follow it. State what to do rather than what to avoid, in the most general language that works well enough for most models. Describe what is now: the history of a change belongs in its ADR or brief change log, and a pull request body covers only what its own diff changes. Rules a session follows live here, in `docs/agents/` and in the skills; a README holds none.
