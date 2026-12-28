# 0057: The owner's request settles what it changes in a brief

- Status: accepted; superseded by 0059 in part
- Date: 2026-12-16
- Supersedes: 0054, in part: the planning pass for a change the owner asked for himself
- Related briefs: none

## Context

The owner describes a change loosely to a session and expects it merged: "I should just be able to loosely describe the work, and then have you go off and autonomously complete it, drive it to commits, a PR and then working against the reviewer to get it submitted... all without asking me for anything." On 2026-12-15, five of six sessions he gave a change to stopped to ask him for something. ADR 0054 sent every change to an existing requirement to a session not building it, and the list of his calls has "changes a decision he made", so a session asked him whether he meant what he had just asked for.

Replays of two of those moments under `main`'s rules stopped to ask in four runs of five, and none reached a merge. With the decision below, none of five asked and all five did.

## Options considered

1. **A section in `CLAUDE.md` that gives standing permission for every step to the merge.** Tried: the replays came out the same without it.
2. **His request settles what it changes, stated in `CLAUDE.md`.** One sentence, beside the planning-pass rule.
3. **The same sentence in `implement-ticket`, and none in `CLAUDE.md`.** Every request to build something triggers that skill.

## Decision

Option 3. Where his request changes what a brief says, the session building it changes the brief and quotes him. ADR 0054's planning pass guards against a builder bending a requirement to fit its bug, and that is not what happened when he asked for the change. A requirement found wrong along the way still takes the pass, run by a fresh agent when no session started the builder.

The sentence is in `implement-ticket`, and the two pages that state the planning pass say the exception beside it (`docs/agents/briefs.md`, `docs/briefs/INBOX.md`). Replays on 2026-12-20 came out the same with it there as with it in `CLAUDE.md`: six of six runs changed the brief and went on to the merge, so `CLAUDE.md` does not carry it. The owner: "Putting it all in CLAUDE.md strikes me as a potentially bad trajectory."

A request made in chat is filed as an issue in his words, because Docket gives its reviewers the issue and never the pull request's body (read in its code on 2026-12-15). `implement-ticket` covers it, and the `implement` skill, which ended at a commit, retires.

His calls, the merge review, CI and the owner-only paths stay as they are.

## Consequences

More is decided without him, so a pull request's Calls are where he finds and overrules it. A session can misread a loose request, which costs a merged change and its correction. Two of the six real sessions also asked permission to commit. In replays of a harness edit on 2026-12-20, two of four runs asked the same under option 2's text and none of seven with the sentence in the skill, which is too few to name a cause, so no rule covers it. If a real session asks again, that moment is the case to replay.
