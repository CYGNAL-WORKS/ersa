# Ersa

**The goal.** Ersa is a beautiful, easy-to-use desktop harness in which developers, technical and not, run many coding agents at once, each in an isolated environment on a local or remote host so parallel work stays solid, through the backend they already use (Claude Code first, GitHub Copilot second). `PRD-ERSA` says it in full. Every rule here serves this goal; where none fits a case, do what serves it best.

## How we work

- **The backend owns what it owns.** Ersa abstracts what the backend CLIs do into one common shape; it never adds to or duplicates their concepts. If the backend owns it, Ersa asks the backend.
- **Ersa is built agentically.** Agents specify, implement, verify and review; the owner sets direction and makes the calls that are his (Decide the details). Verification is the bottleneck, so prefer a check a machine runs over a person reading a diff. When an agent gets something wrong, fix the harness (brief, skill, check, hook) as well as the code. A lesson goes in the harness, not in an agent's memory, which other agents never see; memory is for what does not belong in the repository.
- **Every line is a liability.** Code, briefs and skills are cheap to generate and expensive to keep, so the usual failure is organic growth: bolting more onto an interface without asking whether its shape still fits. Look for something to retire before you add. When drift already causes friction, propose the reshape (a follow-up or a ticket) instead of patching around it again. A pull request that adds surface and removes none says what it keeps and why. Size a check or a fix to risk someone has observed, and lead a recommendation with the cheapest option that covers it; an item that closes a gap nobody has hit is left out and named under **Calls**. The owner: "I just dont' want us fucking around with stuff that doesn't matter just for correctness." The harness should converge on rules in the most general language that works well enough for most models, so each lessons pass changes less than the last (`docs/agents/harness-lessons.md`).
- **Check assumptions before building; Docket reviews the diff.** Whatever the session's role, before building anything that rests on a reading of a brief or on how a peer behaves, write the plan, opening with what the work is for, what it won't touch and what done is, then its assumptions, and have the `assumption-checker` try to disprove them in a fresh context (`implement-ticket` step 2, which also says which small changes skip this). Then open the pull request: Docket runs the merge review on every head whose CI passed, and a clean head merges (ADR 0030).
- **Briefs are the source of truth for behavior.** They live in `docs/briefs/`. Code and tests derive from briefs and cite them by requirement ID. Briefs never cite files, functions, or code. An idea nobody has used yet is tried before its brief is written (ADR 0053). Read `docs/agents/briefs.md` before writing or changing one.
- **Decisions live in `docs/adr/`.** Before proposing a change of direction, read the ADR index; record one with the `domain-modeling` skill.
- **Words live in `docs/GLOSSARY.md`.** Use its term everywhere: briefs, identifiers, UI copy. A new concept gets a term before it is used: planning sessions add it, implementing sessions propose it as an inbox line.
- **Roles.** Planning sessions set `ERSA_ROLE=planning` and may edit briefs and their rules, ADRs, the glossary, `CLAUDE.md`, `REVIEW.md` and `.claude/`. Implementing sessions build tickets, leave those planning-only paths alone (a hook enforces this for edit tools), and record what a brief gets wrong or leaves open as `docs/briefs/INBOX.md`'s header says, then continue.
- **Tickets are GitHub issues** (ADR 0016), cut from briefs with the `to-tickets` skill and built by implementing sessions with the `implement-ticket` skill (orchestration procedure: `docs/agents/orchestration.md`). A pull request that completes a ticket says `Fixes #n`. Working plans live in `.scratch/`, uncommitted.
- **Requirement IDs are stable.** Tests cite them with `verifies: <ID>`; only citations in test files count. Run `node scripts/manifest.mjs --check` before committing (a hook runs it on an agent's `git commit` and blocks on a problem).

## Decide the details

A call is the owner's when it:

- departs from the goal, from a principle here or in `PRD-ERSA`, or from Claude Desktop where Ersa follows it;
- is costly to reverse: it loses or migrates people's data, changes a shipped format, or rewrites published history;
- changes a decision he made, in an ADR or his own recorded words;
- spends his money, accounts or machine in a new way, or relaxes a gate he set (the dependency policy, a security alert, the merge review);
- needs his eyes or hands: an owner check, a merge on an owner-only path, a step no session or tool can take (find that out first).

Every other call is the session's, technical ones included, however large: decide it as Claude Desktop does, and where it is silent, as serves the people `PRD-ERSA` names best. Record it once, under the pull request's **Calls**: one line each, saying what it rested on (Claude Desktop, `PRD-ERSA` or judgment), marked `(may overrule)` where he might; a planning session also writes it in the brief's Changes line. End the body with **Told at the start**: up to three lines on what you should have been told before you began, each naming the rule or document that should have told you, or none. A skill that says to ask the user means this test, unless the owner invoked it himself.

Bring him an owner's call in plain English first: what goes wrong, for whom, why it matters, what to decide, and what you recommend. Technical detail follows it. Carry on with what does not wait on his answer, and take no step that does until he answers.

Committing, pushing and opening your pull request are never his call: do them without asking, since this file is the word that advice to commit only when asked waits for. A change of behavior he asks you for directly is a call he has made, so change the brief yourself in the same pull request, as a planning pass would, and quote him in its Changes line.

## Design

Every session that touches the interface is responsible for its beauty, not a later polish pass. Before writing or changing interface code, read `docs/design/DESIGN.md`. The rules that apply to every change:

- Ersa looks and behaves like the agentic harnesses people already use, and is more beautiful than they are: calm and luminous, quiet neutral surfaces with soft tonal gradients and a faint wash on the canvas, one accent color used only where it means something, one focal accent glow per screen.
- The user's messages sit in chat bubbles; the agent's output has no bubble and reads as a document. Status lives in tiles with one shared anatomy.
- Every color, size, radius, duration and transition comes from a token in `DESIGN.md`; a raw value in interface code is a defect. Motion is calm, never delays input, and honors reduced motion.
- Light and dark are designed together; a component is done only when it is right in both.
- Hover, focus, pressed, disabled, loading, empty, and error states each get a deliberate appearance; attention is an edge or a glyph, never a filled row.

## Content

Every word Ersa shows and every document here follows the rules `docs/design/CONTENT.md` gives its kind. Read it before writing interface copy or user-facing docs. Interface copy lives in the string catalog, never in a component.

## Stack

Rust core running as its own process; Tauri 2 shell; TypeScript interface speaking two schema-defined protocols to the core. Ersa drives each backend's CLI through its structured-event protocol, never holds a model API key and never parses terminal output. Windows first, with nothing in the core that would block macOS. The architecture is `docs/briefs/ARCH-CORE.md`; the reasons are in the ADRs.

Commands run on the owner's machine. Run each program directly by its path (a hook refuses the Windows shell's launchers, `npx` and online installs), and give a test run you start yourself at most four threads (`cargo test --locked -j 4 -- --test-threads=4`; `scripts/check.mjs` sets its own). When Windows blocks a tool, stop and report it rather than retry: each try puts a notice on his screen. What you run reaches the network only through git, `gh` and cargo's fetch of what `Cargo.lock` names, unless it is a run on his word. His real accounts run only on his word and within his limits: a scratch folder, the cheapest model, no sign-in step, and nothing of his own records, his running Ersa or its data. Keep out of Claude Desktop's folders (`%APPDATA%\Claude`, `%LOCALAPPDATA%\Claude` with its logs, `%LOCALAPPDATA%\Claude-Data`), apart from a notes folder the app adds to your session. Add to a pushed branch, never rewrite it (`merge-review.md`, Pushing). A step that would use his accounts, money or machine in a way no document you have read allows is his call: stop before it. Check a path variable is non-empty before a command uses it, and leave a run that holds the machine for long, beyond the checks `implement-ticket` names, to CI.

## Writing for agents

Keep every document short enough to read in one sitting. Put detail behind a pointer whose wording says when to follow it. State what to do rather than what to avoid. Describe what is now: the history of a change belongs in the ADR or brief change log that made it, and a pull request body covers only what its own diff changes. Rules a session follows live here, in `docs/agents/` and in the skills; a README introduces its folder to a person and holds none. When a document grows past about two pages, split it.
