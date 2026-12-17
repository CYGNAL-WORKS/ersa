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
- **Ersa is built agentically.** Agents specify, implement, verify and review; the owner sets direction and makes the calls that are his (Decide the details). Verification is the bottleneck, so prefer a check a machine runs over a person reading a diff. When an agent gets something wrong, fix the harness (brief, skill, check, hook) as well as the code. A lesson goes in the harness, not in an agent's memory, which other agents never see; memory is for what does not belong in the repository.
- **Every line is a liability.** Code, briefs and skills are cheap to generate and expensive to keep, so the usual failure is organic growth: bolting more onto an interface without asking whether its shape still fits. Look for something to retire before you add. When drift already causes friction, propose the reshape (a follow-up or a ticket) instead of patching around it again. A pull request that adds surface and removes none says what it keeps and why. Size a check or a fix to risk someone has observed, and lead a recommendation with the cheapest option that covers it; an item that closes a gap nobody has hit is left out and named under **Calls**. The owner: "I just dont' want us fucking around with stuff that doesn't matter just for correctness." The harness should converge on rules in the most general language that works well enough for most models, so each lessons pass changes less than the last (`docs/agents/harness-lessons.md`).
- **Check assumptions before building; Docket reviews the diff.** Before building anything that rests on a reading of a brief or on how a peer behaves, write the plan, opening with what the work is for, what it won't touch and what done is, then its assumptions, and have the `assumption-checker` try to disprove them in a fresh context (`implement-ticket` step 2, which also says which small changes skip this). Then open the pull request: Docket runs the merge review on every head whose CI passed, and a clean head merges (ADR 0030).
- **Briefs are the source of truth for behavior.** They live in `docs/briefs/`. Code and tests derive from briefs and cite them by requirement ID. Briefs never cite files, functions, or code. Read `docs/agents/briefs.md` before writing or changing one.
- **Decisions live in `docs/adr/`.** Before proposing a change of direction, read the ADR index; record one with the `domain-modeling` skill.
- **Words live in `docs/GLOSSARY.md`.** Use its term everywhere: briefs, identifiers, UI copy. A new concept gets its term there before it is used.
- **Any session may change a brief; the kind of change decides how** (ADR 0054). Where the briefs and design pages are silent, the session that builds the behavior decides it and writes it there in the same pull request, with its test. Where the owner's request changes what they say, his words settle it: change it yourself and quote him in the brief's Changes line (ADR 0057). Otherwise an existing requirement that is wrong, a design several tickets share, and a new brief are settled by a planning pass, in a session that is not building them (`docs/briefs/INBOX.md` says how to ask for one). The owner's calls are his. Whoever writes something never approves it: the merge review checks every requirement a change adds. A ticket's pull request leaves the harness alone (this file, `REVIEW.md`, `.claude/`, `docs/agents/`, `scripts/hooks/`) and proposes changes to it under **Told at the start**.
- **Tickets are GitHub issues** (ADR 0016), cut from briefs with the `to-tickets` skill and built by implementing sessions with the `implement-ticket` skill (orchestration procedure: `docs/agents/orchestration.md`). A pull request that completes a ticket says `Fixes #n`. Working plans live in `.scratch/`, uncommitted.
- **Requirement IDs are stable.** Tests cite them with `verifies: <ID>`; only citations in test files count.

## Decide the details

A call is the owner's when it:

- departs from the goal, from a principle here or in `PRD-ERSA`, or from Claude Desktop where Ersa follows it;
- is costly to reverse: it loses or migrates people's data, or changes a shipped format;
- changes a decision he made, in an ADR or his own recorded words;
- spends his money, accounts or machine in a new way, or relaxes a gate he set (the dependency policy, a security alert, the merge review);
- needs his eyes or hands: an owner check, a merge on an owner-only path, a step no session or tool can take (find that out first).

His request decides only what its words say: a call on this list that you read into it is still his. Every other call is the session's, technical ones included, however large: decide it as Claude Desktop does, and where it is silent, as serves the people `PRD-ERSA` names best. Record it once, under the pull request's **Calls**: one line each, saying what it rested on (Claude Desktop, `PRD-ERSA` or judgment), marked `(may overrule)` where he might; one that changes a brief is also in that brief's Changes line. End the body with **Told at the start**: up to three lines on what you should have been told before you began, each naming the rule or document that should have told you, or none. A skill that says to ask the user means this test, unless the owner invoked it himself.

Bring him an owner's call in plain English first: what goes wrong, for whom, why it matters, what to decide, and what you recommend. Technical detail follows it. Carry on with what does not wait on his answer, and take no step that does until he answers.

## Design

Every session that touches the interface is responsible for its beauty, not a later polish pass. Before writing or changing interface code, read `docs/design/DESIGN.md`. The rules that apply to every change:

- Ersa looks and behaves like the agentic harnesses people already use, and is more beautiful than they are: calm and luminous, quiet neutral surfaces with soft tonal gradients and a faint wash on the canvas, one accent color used only where it means something, one focal accent glow per screen.
- Every color, size, radius, duration and transition comes from a token in `DESIGN.md`; a raw value in interface code is a defect. Motion is calm, never delays input, and honors reduced motion.
- Hover, focus, pressed, disabled, loading, empty, and error states each get a deliberate appearance; attention is an edge or a glyph, never a filled row.

## Content

Every word Ersa shows and every document here follows the rules `docs/design/CONTENT.md` gives its kind. Read it before writing interface copy or user-facing docs. Interface copy lives in the string catalog, never in a component.

## Stack

Rust core running as its own process; Tauri 2 shell; TypeScript interface speaking two schema-defined protocols to the core. Ersa drives each backend's CLI through its structured-event protocol, never holds a model API key and never parses terminal output. Windows first, with nothing in the core that would block macOS. The architecture is `docs/briefs/ARCH-CORE.md`; the reasons are in the ADRs.

Commands run on the owner's machine. Run each program directly by its path (a hook refuses the Windows shell's launchers, `npx` and online installs), and give a test run you start yourself at most four threads (`cargo test --locked -j 4 -- --test-threads=4`; `scripts/check.mjs` sets its own). When Windows blocks a tool, report it and do the rest rather than retry: each try puts a notice on his screen. What you run reaches the network only through git, `gh` and cargo's fetch of what `Cargo.lock` names, unless it is a run on his word. His real accounts run only on his word and within his limits: a scratch folder, the cheapest model, no sign-in step, and nothing of his own records, his running Ersa or its data. Keep out of Claude Desktop's folders (`%APPDATA%\Claude`, `%LOCALAPPDATA%\Claude` with its logs, `%LOCALAPPDATA%\Claude-Data`), apart from a notes folder the app adds to your session. Add to a pushed branch, never rewrite it (`merge-review.md`, Pushing). Check a path variable is non-empty before a command uses it, and leave a run that holds the machine for long, beyond the checks `implement-ticket` names, to CI.

## Writing for agents

Keep every document short enough to read in one sitting. Put detail behind a pointer whose wording says when to follow it. State what to do rather than what to avoid. Describe what is now: the history of a change belongs in the ADR or brief change log that made it, and a pull request body covers only what its own diff changes. Rules a session follows live here, in `docs/agents/` and in the skills; a README introduces its folder to a person and holds none. When a document grows past about two pages, split it.
