# 0054: Any session may change a brief, and the kind of change decides how

- Status: accepted; superseded by 0057 and 0059 in part; its Built so far retired by the owner on 2026-12-18, since the manifest says what is verified
- Date: 2026-12-15
- Supersedes: 0046; 0013, in part: its guard on the briefs, and every gap going to a planning pass; 0039, in part: its planning-only paths
- Related briefs: none

## Context

ADR 0013 split sessions into two roles. A planning session could edit briefs, ADRs, the glossary and the harness; an implementing session could not, and a hook refused its edits. A builder that found a brief silent wrote an inbox line, sent it to the orchestrator and waited for another session to write the sentence. ADR 0046 made that wait start earlier and scheduled the bookkeeping, but every gap still took a second session. Of 206 pull requests that changed code and merged between 2026-11-15 and 12-11, 66 carried a separate planning commit. Those were open a median of 1.4 hours, the other 140 a median of 0.9; harder tickets may explain part of the difference.

The split guards two things worth keeping: no code merges ahead of its brief (ADR 0025), and no builder bends the specification to fit its bug. Only the second needs another session, and only where the brief already says something.

## Options considered

1. **Keep the roles.** A hook is certain. Every gap costs a handoff, however small.
2. **Drop planning altogether.** One session does everything. Existing requirements, which other code rests on, change at a builder's convenience, and nobody works out how tickets fit together.
3. **Drop the roles and keep the separation where it earns its cost.** A builder fills a silence; another session changes what is already said. The merge review checks both, and can miss what a hook would have stopped.

## Decision

Option 3 (owner's decision, 2026-12-15, on "Should I open a pull request that removes the two roles and puts these rules in their place?": "Yes, open it").

- **Silent:** where the briefs and design pages say nothing, the session that builds the behavior writes the requirement, its test, and any token or term it needs, in its own pull request. It also writes the brief's Built so far and the planning its ticket names, so no pull request waits as a draft for them.
- **Already said:** changing what an existing requirement means, or retiring one, takes a planning pass: a session that is not building the code settles it, in a commit whose subject starts `Planning:`. So do a new brief, a breakdown into tickets, and a design several tickets share. A builder asks with an inbox line, and ADR 0025's gate holds the merge until it is settled.
- **The owner's:** his calls stay as `CLAUDE.md` (Decide the details) lists them, and the harness stays on owner-only paths.
- **Whoever writes something never approves it.** The spec reviewer checks every requirement a change adds, and blocks one that alters an existing requirement nothing settled.
- The role script, the hook that guarded the briefs, and the file of tokens waiting for a planning commit are removed.

## Consequences

Most gaps cost nothing beyond the sentence that fills them. More sessions take requirement IDs at once, so two pull requests can take the same one more often; `scripts/open-ids.mjs` fails the later one in CI. A builder's added requirement can be poorly worded or too narrow, and only the review stands behind it.

The risk accepted here is a builder quietly changing a requirement to match its bug. If the review misses that once or twice, add a check that fails a pull request which changes an existing requirement with no `Planning:` commit. Revisit, too, if requirements builders add are often reworked by later passes.
