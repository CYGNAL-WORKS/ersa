# Briefs

How a brief is written and changed. Read this before writing or changing one. A brief is the source of truth for one capability of Ersa, written from the user's perspective. Code and tests derive from briefs and cite them. Briefs never cite code. The rules here implement ADR 0013.

## Types

| Type | Describes | ID prefix | Requirement IDs |
|------|-----------|-----------|-----------------|
| product | what Ersa is, for whom, and the principles that resolve trade-offs | `PRD-` | verified by review |
| flow | what a user does across screens and systems to reach an outcome | `FLOW-` | yes, tested |
| layout | which elements a screen or region contains and how they relate | `LAY-` | yes, tested; none while `draft` (ADR 0013) |
| component | one behavior-heavy interface piece: purpose, behavior, accessibility | `CMP-` | yes, tested; none while `draft` (ADR 0013) |
| protocol | how two parts of the system talk: messages, schemas, sequencing | `PROTO-` | yes, tested |
| architecture | how the system is built: parts, boundaries, responsibilities | `ARCH-` | verified by review |

Component briefs exist only for components with non-trivial behavior (the shelf, the composer, the tile). Appearance, states, variants, and tokens are owned by the component gallery and `docs/design/DESIGN.md`, not by briefs.

## Explore first

An idea nobody has used yet, in Ersa or in an app Ersa follows, is tried before its brief leaves `draft` (ADR 0053). A session builds the smallest throwaway version the owner can use, or sets the idea up by hand where that is enough, on a branch `explore/<slug>`: no brief, requirement IDs, tests or pull request, and within `CLAUDE.md` (Stack) as always. The owner uses it and says what he keeps. The planning pass writes the brief from his words, the brief's tickets build it fresh, and the branch is deleted once the brief is on `main`. What a vendor's app or CLI already does needs a recording (Evidence), not an exploration.

## Referencing

A brief references other briefs by ID in its front matter and in prose. Two rules, both checked by the manifest: no reference cycles, and no restating. If a flow needs to say what the composer looks like, it references `LAY-COMPOSER`; it does not describe it.

## Identity

- Brief IDs are the type prefix plus a short uppercase slug: `LAY-SHELL`, `FLOW-NEW-SESSION`.
- The file is `docs/briefs/<ID>.md`. Recorded protocol fixtures live in `docs/briefs/protocol/fixtures/`. JSON Schemas that implement a protocol brief live at the repository root under `protocol/schema/` and are maintained by implementing tickets with conformance tests; the brief defines the vocabulary, the schema is its machine-readable form.
- Requirement IDs are the brief ID plus `-R` and a two-digit-or-more number: `FLOW-NEW-SESSION-R03`. Allocated in order, never reused. The manifest reports duplicates, and CI (`scripts/open-ids.mjs`) one an earlier open pull request also takes.

## Front matter

```yaml
---
id: FLOW-NEW-SESSION
type: flow
title: Start a new session
status: draft
references: [LAY-SHELL]
adrs: [0011]
---
```

Product and architecture briefs add `verified-by: review`.

`status` is one of:

- `draft`: a paragraph of intent and a list of open questions. Not yet buildable.
- `ready`: fully written, requirements allocated, next to be built.
- `built`: implemented and verified. Changes from here are deliberate.
- `deprecated`: no longer true; kept for its IDs. Says what replaced it.

## Requirements

One testable statement per requirement, written in the form "When X, Ersa shall Y" or "Ersa shall Y" where no trigger applies, as a list item with its ID in bold:

```markdown
- **FLOW-NEW-SESSION-R01**: When the user starts a session for a git project, Ersa shall create a new worktree for it before the backend starts.
```

- The ID in a line's leading bold defines the requirement. An ID written in full anywhere else, in a requirement or in prose, refers to one.
- Rewording that preserves meaning keeps the ID.
- A change of meaning retires the old ID and allocates a new one. Mark the retired line with strikethrough and say what replaced it: `- ~~**FLOW-NEW-SESSION-R02**~~: retired 2026-11-02, see FLOW-NEW-SESSION-R07.` The struck line keeps the number reserved. An ID that never reached `main` reserves nothing: delete its line instead.
- A test cites a requirement with the literal text `verifies: FLOW-NEW-SESSION-R01` in its name or a comment. Only citations in test files count (paths containing `tests/` or `__tests__/`, or names ending in `.test.*`, `.spec.*`, or `_test.rs`); for a requirement cited only elsewhere, the manifest names the file.
- A commit that implements requirements ends with an `Implements:` trailer listing their IDs.

## Changing a brief

- A `draft` brief may be rewritten freely.
- **Where a `ready` or `built` brief is silent**, the session building the behavior adds the requirement: the next free ID, what Ersa should do rather than what the code happens to do, a Changes line, and a test that cites it, all in its own pull request. It first searches the briefs, the design pages and the ADR index: a rule that is already there, or that the new one would contradict, is not silence.
- **Changing what an existing requirement means**, or retiring one, takes a planning pass, unless the owner's own request changes it: then the session building it makes the change in its pull request and quotes him in the Changes line (ADR 0057). In a planning pass, a session or fresh agent that is not building the code settles it in a commit whose subject starts `Planning:`, and lists the requirement IDs added, retired, or reworded. In the same change, each test that cites a retired ID is cited to the new ID only when it checks every clause and every value of the new wording. Otherwise it loses its citation, so the new ID shows as unverified until its ticket builds it. A test that checks only part of the new wording would mark the rest verified, so it loses its citation too.
- A planning pass searches the briefs and design pages for each rule it changes and changes every statement of that rule in the same commit, then has the `assumption-checker` agent try to disprove its plan before pushing, as `implement-ticket` step 2 does. A rule a test could check carries a requirement ID, never only prose or a Changes line.
- A `## Built so far` section is one paragraph on one line, and says only what `main` has or what the pull request it rides on builds: the ticket's session writes it on its branch, so it lands with the code, never in a pull request that merges ahead of the code it describes. The manifest fails a brief whose Built so far holds two lines, which is what a union merge of two commits that each rewrote it leaves.
- Each brief ends with a `## Changes` section, newest first, one line per change. Briefs merge with git's union driver (`.gitattributes`), so two branches that each add a Changes line or a requirement merge by keeping both lines; after such a merge, read the section and run the manifest check, which reports a requirement defined twice, a section that appears twice, and a bullet label (bold, or a method name in code) repeated under one section name. A rewritten bullet or paragraph survives such a merge as both its old and new wording, and the check sees only bullets whose label stayed the same; keep the version the brief's newest change says.

## Evidence

- A statement in a brief or decision record about what a vendor's product does or won't do names its source and the date it was read. A planning pass reads that source again before relying on the statement.
- A section that mirrors a behavior of a vendor's CLI or app (a prompt's words, a dialog's answers and their order) cites the recording or screenshot under `docs/briefs/protocol/fixtures/` that shows it, and says no more than the vendor does. The recording comes first: the manifest fails a brief that cites a fixture nobody recorded. Ersa looks like the harnesses people already use; a brief that invents words for a behavior the vendor already has is redone when the owner sees it.
- What one of the vendor's own hosts does (Claude Desktop, the Claude Code extension for VS Code) is evidence too, once it is written down as a fixture in plain words: dated, naming the version and how it was read, holding no code, and ending with a "Not observed" line. A brief cites that file as it cites a recording, and says where Ersa differs from the host. What a reading of a vendor's program shows about its insides, such as why the CLI behaves as it does, is a lead for what to record next: no brief cites it, and no requirement rests on it.
- Before writing or rewriting a brief for an area, read the matching file under `docs/reference/lessons/` (its README lists them). A lesson is evidence to recheck, not a requirement: confirm it on Ersa's tested range, and record the fact in the brief or a fixture.

## Manifest

`node scripts/manifest.mjs --check` checks these rules and regenerates `docs/MANIFEST.md` and the ADR index; with `--inbox`, as CI runs it on the merge queue and on `main`, an open inbox entry fails it too (ADR 0025).
