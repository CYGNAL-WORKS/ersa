# 0057: The owner's request runs to a merged pull request, and settles what it changes

- Status: accepted
- Date: 2026-12-15
- Supersedes: 0054, in part: the planning pass for a change the owner asked for himself
- Related briefs: none

## Context

The owner now works in Ersa, describing a change loosely to a session and expecting it merged. On 2026-12-15 six sessions he gave such a request to were read. Five stopped to ask him for a step the rules already gave them:

- **Commit, push, open the pull request.** Two asked, one of them twice. Claude Code's own instructions say to commit only when the user asks, and nothing in this repository said he had. `CLAUDE.md` mentioned the pull request only as what follows the assumption check.
- **Start a planning session.** Four asked, or stopped because only another session could change the brief, though the change was the one he had just asked for.
- **Install packages.** Two stopped for a missing install that CI would have made unnecessary.

Only sessions told to implement a numbered issue were given the whole job, by the `implement-ticket` skill. A request in chat matched no skill a session could start itself; the `implement` skill was the owner's to start, and ended at a commit. His words: "YOu should just be doing this stuff... are there missing rules?", and "I should just be able to loosely describe the work, and then have you go off and autonomously complete it, drive it to commits, a PR and then working against the reviewer to get it submitted... all without asking me for anything."

## Options considered

1. **A skill he starts for each request.** Explicit. He has to remember it, and a session he doesn't start it in still asks.
2. **A sentence that allows commits and pull requests.** The cheapest. It leaves the planning handoffs and the end at a commit.
3. **One path for every change, and his request as its authority.** `CLAUDE.md` gives the standing permission, `implement-ticket` turns a request in chat into an issue and builds it, and his words settle what they change.

## Decision

Option 3, on the owner's words above.

- A request for a change is permission for every step to its merge: branch, commit, push, pull request, review fixes, and the agents it takes.
- `implement-ticket` runs for every change. It files a request made in chat as an issue, in his words, because Docket gives its reviewers the issue and never the pull request's body (read in its code on 2026-12-15). The `implement` skill retires.
- Where his request changes what a brief says, the session building it changes the brief and quotes him. ADR 0054's planning pass guards against a builder bending a requirement to fit its bug, and that is not what happened when he asked for the change. A requirement found wrong along the way still takes the pass, run by a fresh agent when no orchestrator started the session.

His calls, the merge review, CI and the owner-only paths stay as they are. A request decides only what its words say: a session that reads a call of his into a loose request, such as an exception to the dependency policy, brings it to him.

## Consequences

He hears from a session when its change has merged or when something is his alone. More is decided without him, so a pull request's Calls are where he finds and overrules it. A session can misread a loose request and build the wrong thing, which costs a merged change and its correction; it can also quote him for more than he said, which the reviewer, who sees only the quote, can't catch. Revisit if he often undoes what a request produced: a one-line restatement before building is the cheapest next step.
