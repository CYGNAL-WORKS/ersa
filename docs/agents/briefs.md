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

Component briefs exist only for components with non-trivial behavior (the shelf, the composer, the tile). Appearance, states, variants, and tokens are owned by the component gallery and the design pages under `docs/design/`, not by briefs (Referencing says where a behavior goes).

## Explore first

An idea nobody has used yet, in Ersa or in an app Ersa follows, is tried before its brief leaves `draft` (ADR 0053). A session builds the smallest throwaway version the owner can use, or sets the idea up by hand where that is enough, on a branch `explore/<slug>`: no brief, requirement IDs, tests or pull request. The owner uses it and says what he keeps. The planning pass writes the brief from his words, the brief's tickets build it fresh, and the branch is deleted once the brief is on `main`. What a vendor's app or CLI already does needs a recording (Evidence), not an exploration.

## Referencing

A brief references other briefs by ID in its front matter and in prose. The manifest fails a reference cycle.

A behavior a test asserts is stated in one place, and every other page points to it. How one region of the interface looks and responds to the person in it (its states, where focus goes, what a key does, the order of what it shows) is stated in that region's design page under `docs/design/`. Anything that reaches past the region (Core, a backend, another region, what is stored or sent) is a requirement in a brief. If a flow needs to say what the composer looks like, it points to `docs/design/COMPOSER.md`; it does not describe it. Where a brief and a design page both state a rule today, the requirement stays, and the design page's copy gives way to a pointer when a ticket next touches it.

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
- `ready`: fully written, requirements allocated. `docs/MANIFEST.md` shows how many of them a test verifies.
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

## Changing a brief

- A `draft` brief may be rewritten freely.
- **Where a `ready` brief is silent**, the session building the behavior adds the requirement: the next free ID, what Ersa should do rather than what the code happens to do, a Changes line, and a test that cites it, all in its own pull request. It first searches the briefs, the design pages and the ADR index: a rule that is already there, or that the new one would contradict, is not silence.
- **Where a `ready` brief or a design page is wrong** for what you are building (your test asserts the opposite, a requirement can't be built or asserted as written, or two of them conflict), the session building it changes it in its own pull request (ADR 0059). It changes what Ersa should do, never the brief to fit what the code happens to do: a requirement that can be built as written is built, and a doubt about it is a follow-up in the pull request. The Changes line says what the brief said, why that was wrong and what it says now, and quotes the owner when his request is what changes it (ADR 0057); the pull request names the change under **Calls**, with the requirement IDs added, retired or reworded. A change to a decision the owner made, in an ADR or a line that quotes him, is his call (`CLAUDE.md`, Decide the details). In the same change, each test that cites a retired ID is cited to the new ID only when it checks every clause and every value of the new wording. Otherwise it loses its citation, so the new ID shows as unverified until its ticket builds it. A test that checks only part of the new wording would mark the rest verified, so it loses its citation too.
- Whoever changes a rule searches the briefs and design pages for it and changes every statement of it in the same commit. A rule a test could check carries a requirement ID or sits in a design page (Referencing), never only in a brief's prose or a Changes line.
- **A new brief, a breakdown into tickets, and a design several tickets share** take a planning pass: a session that is not building them settles them, and has the `assumption-checker` agent try to disprove its plan before pushing, as `implement-ticket` step 2 does.
- A brief's changes are in `docs/briefs/changes/<ID>.md`, one file per brief, newest first, one line per change (a Changes line). They sit outside the brief so a session that opens it does not load its history: search the changes file for a requirement ID, a ticket or an ADR rather than reading it through. Briefs and their changes files merge with git's union driver (`.gitattributes`), so two branches that each add a Changes line or a requirement merge by keeping both lines; after such a merge, read what it joined and run the manifest check, which reports a requirement defined twice, a section that appears twice, a bullet label (bold, or a method name in code) repeated under one section name, and a `## Changes` section that the merge of an older branch put back in a brief, naming the lines to move. A rewritten bullet or paragraph survives such a merge as both its old and new wording, and the check sees only bullets whose label stayed the same; keep the version the brief's newest Changes line says.

## Evidence

- A statement in a brief or decision record about what a vendor's product does or won't do names its source and the date it was read. Whoever relies on the statement reads that source again first.
- A section that mirrors a behavior of a vendor's CLI or app (a prompt's words, a dialog's answers and their order) cites the recording or screenshot under `docs/briefs/protocol/fixtures/` that shows it, and says no more than the vendor does. The recording comes first: the manifest fails a brief that cites a fixture nobody recorded. Ersa looks like the harnesses people already use; a brief that invents words for a behavior the vendor already has is redone when the owner sees it.
- What one of the vendor's own hosts does (Claude Desktop, the Claude Code extension for VS Code) is evidence too, once it is written down as a fixture in plain words: dated, naming the version and how it was read, holding no code, and ending with a "Not observed" line. A brief cites that file as it cites a recording, and says where Ersa differs from the host. What a reading of a vendor's program shows about its insides, such as why the CLI behaves as it does, is a lead for what to record next: no brief cites it, and no requirement rests on it.
- Before writing or rewriting a brief for an area, read the matching file under `docs/reference/lessons/` (its README lists them). A lesson is evidence to recheck, not a requirement: confirm it on Ersa's tested range, and record the fact in the brief or a fixture.

## Manifest

`node scripts/manifest.mjs --check` checks these rules and regenerates `docs/MANIFEST.md` and the ADR index. It fails a brief whose `adrs:` list names a superseded record, and names the one in force: a pull request that supersedes an ADR updates the briefs that cite it.
