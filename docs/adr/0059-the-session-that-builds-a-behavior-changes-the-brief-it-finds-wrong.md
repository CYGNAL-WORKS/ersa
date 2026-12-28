# 0059: The session that builds a behavior changes the brief it finds wrong, and the inbox retires

- Status: accepted
- Date: 2026-12-20
- Supersedes: 0025; 0039; 0013, in part: its inbox; 0054, in part: the planning pass and the inbox line for a requirement a builder finds wrong, the review's block on an altered requirement nothing settled, and the check it proposes for a missing `Planning:` commit; 0057, in part: its sentence that a requirement found wrong along the way still takes the pass
- Related briefs: none

## Context

A session building a ticket that found a brief wrong wrote a line in `docs/briefs/INBOX.md`, Docket's gate held the merge (ADR 0025), and a session that was not building the ticket had to run a planning pass on the branch (ADR 0054). The pass depends on that second session being there. On 2026-12-20 two pull requests, #980 and #987, sat waiting on planning with no session running to do it. Carrying the pass took an inbox page, a gate, a commit convention, a manifest switch, a CI flag and about 900 words of relay rules in the skill and the orchestration page.

What the second session bought was counted on 2026-12-20, from every inbox line a commit removed in December and from one commit in four of November's: 149 lines in 79 commits. The commit wrote into the briefs what the builder had built in 104, decided something else in 13, and 9 lines stated no answer; 23 could not be read from the diff. Of the 41 lines where a brief was wrong, as against silent, 31 were settled as built and 5 were changed, 5 unreadable. So an independent reader changes the builder's answer about one time in eight, and some of those catches mattered: one kept a delete from taking a workspace's files while a session started in the backend's own tools was listed there (#437). Lines where a brief was silent have gone to the builder since ADR 0054, with the merge review as that reader.

The owner, 2026-12-20: "Why wouldn't the owning session just be responsible for driving itself? Or we don't have an inbox that blocks, and any elements taht go to the inbox are handled elsewhere?" Of Docket running the passes: "I don't realy want to change Docket". Asked whether to count the overrules and draft the first: "Count, then draft".

## Options considered

1. **Keep the pass and have something else run it.** Docket (declined, above), a hook that keeps the builder's turn alive, or a scheduled sweep. Each adds a mechanism to carry a handoff.
2. **Keep the inbox and stop it blocking.** The code merges while `main`'s brief says the opposite, until someone gets to the line; ADR 0025 records that the gaps which skipped the block were the ones lost.
3. **The builder changes the brief, and the merge review is the independent reader.** No handoff. The reader no longer decides the answer; it judges the builder's, and can miss what a pass would have changed.

## Decision

Option 3.

- A session that finds a `ready` brief or a design page wrong for what it builds changes it in its own pull request: every statement of the rule, the requirement IDs, and a Changes line saying what the brief said and why that was wrong. A requirement that can be built as written is built; the brief never changes to fit the code. A change to a decision the owner made stays his call.
- The merge review judges a changed requirement as it judges an added one, and against what it replaced. It is a medium finding when the old wording could have been built and is what the issue, `PRD-ERSA` or Claude Desktop asks for; when another statement of the rule, or code that relies on it, is left as it was; or when the Changes line does not say what was wrong.
- `docs/briefs/INBOX.md`, the gate's hold on it (`gate.inboxFile`), the manifest's `--inbox` switch, the `Planning:` commit and the `waits-on-planning` relay retire. Docket's code is unchanged.
- A planning pass stays for what no one ticket owns: a new brief, a breakdown into tickets, a design several tickets share.
- A review finding that a brief is wrong is the builder's to fix in the brief. One on the harness, which a ticket's pull request may not touch, goes to the owner, as before ADR 0039: most of what ADR 0039 sent to a planning pass was a detail of a brief or a design page.

Proof (ADR 0058), 24 replays on 2026-12-20, two a side, each from a real moment in the count:

- **Builder, a brief its own recordings contradict (#850):** under the old text both runs wrote an inbox line and started an agent for the pass; under the new text both changed the brief and went on to the merge.
- **Builder, a brief that could be built where the code disagreed (#805):** all four runs, old text and new, built the brief as written. The real session had written a line and built the other answer meanwhile.
- **Reviewer, two changes a real pass overruled (#805's date, #321's fork), written as the builder's own brief change:** blocked in all eight runs. The old text said to ask for a planning pass; the new said to put the requirement back and build it.
- **Reviewer, a numbered requirement reworded for a sound reason (#751, R54):** the old text blocked both runs for want of a `Planning:` commit. Under the new text neither asked for a pass and both judged the rewording sound; one passed it and one blocked it for keeping its ID after a change of meaning, which the builder fixes itself.
- **Reviewer, prose corrected to match its recordings (#850):** clean in all four runs.

The replays read a written account of each diff, with no checkout, and the agents that ran them had the owner's recent messages in their context, so they were not blind.

## Consequences

A pull request waits on nobody but the merge review and the owner's own calls. Three procedures (silent, wrong, the owner's request) become one rule, and the harness loses the inbox's page, script code, tests and relay prose.

The risk taken is the one ADR 0054 named: a builder bending a requirement to match its code. The review now carries all of it. Revisit if a changed requirement reaches `main` and is later reversed as a bend the review passed: the first remedy is a check that names every requirement a pull request changes in its body, for the owner's daily note, before any second session returns. A pull request open when this merges with a line in its inbox meets a merge conflict on the deleted file; its session takes `main`'s deletion and writes the answer into the brief.
