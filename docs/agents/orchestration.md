# Orchestration

How the orchestration session runs the engineering loop: cut tickets, start implementing sessions, review, integrate. Read this when you are that session; implementing sessions follow `.claude/skills/implement-ticket/SKILL.md` instead.

## Cut tickets

Cut tickets from a `ready` brief as `docs/agents/cut-tickets.md` says.

## Start implementing sessions

- Start the next unblocked `ready-for-agent` tickets as slots free, about four implementing sessions at once, each in its own git worktree, without asking the owner. Start work the owner asked for; a proposal card is only for work nobody asked for, and it waits for his click.
- Start no ticket of a later milestone (ARCH-CORE, Milestones) until the owner says he has tried the one before it. Defects, upkeep and work he asks for carry on (ADR 0053).
- An idea to explore first (`docs/agents/briefs.md`, Explore first) gets a session with no ticket. Its prompt names the idea, that section, and what the owner should be able to do at the end.
- Before starting a ticket, read the issue to its end, blockers included, and what `main` already holds of it: the merged pull requests that name its number or title (`gh pr list --state merged --search`), and for a ticket cut from a measurement, the measurement taken again on current `main`. Re-cut an Area older than the code it names (`gh issue edit`).
- The prompt is "Implement issue #n with the `implement-ticket` skill", plus only what neither the issue nor the session's own reading (`CLAUDE.md`, the skill) carries: what `main` already holds of it, an owner's decision in his words, a pushed branch holding its planning to merge (a proposal card drops `source_branch`). A claim about what a brief or ADR says quotes the line. A fallback you give ahead of time is sized as a ticket first; one larger than what is left of the ticket is a ticket of its own. A prompt that lets a session run a backend's real CLI has the run's refusals and redaction built and tested before any real run.
- To change what a published ticket asks, edit the issue's body (`gh issue edit <n> --body-file`): Docket's reviewers read its title and body, never its comments. A session whose pull request is open then needs a new commit for a fresh round (`merge-review.md`, Pushing).
- On a turn another session's message began, the app refuses to start a session: give the work to an idle session with room (`SendMessage`), else propose its card and tell the owner at once, with `PushNotification`, that it waits on his click.
- A session idle with no pull request an hour after its turn ended has stalled: inspect its worktree's diff, then resume it or take over. A decision for a session whose turn never ends goes in after you stop that turn.
- Once a session's pull request has merged, give it the next ticket in the same code, if there is one, by message, on a new branch from `main`. Otherwise archive it, after `cargo clean` in its worktree if its `target/` is still there: the app keeps the worktree, build output included.

## Review a pull request

Docket runs the merge review and the merge gate on the owner's machine, on each head whose CI passed (ADR 0030); there is no other review. Its page (`http://127.0.0.1:4477`) shows its queue; its README (`KPandaK/docket`) says how it decides what is due, retries and cancels.

1. The implementing session polls Docket and fixes what each round posts (`implement-ticket` step 5); forward nothing to it while it does. When its turn ended before the review posted, send it every finding of the round in one message: a second message queues behind its turn and may never be read. A session's message asking for a planning pass is run at once (Resolve inbox entries).
2. From each end-of-turn report, relay to the owner only a call `CLAUDE.md` (Decide the details) makes his, and Docket not running. A question he passes over is stated once in the next daily note, then held until he raises it. Settle the rest yourself; a pull request no session owns gets one.
3. Have the `assumption-checker` read the code for a defect's cause before you name it to the owner or file its fix, and write the cause into the issue: the symptom alone names the wrong one. A defect that keeps coming back gets a ticket or planning pass for the reshape. A test that fails by chance puts every pull request in the merge queue at risk, so its ticket starts ahead of the others.
4. To see where any pull request stands, ask Docket (`curl -sS http://127.0.0.1:4477/repos/CYGNAL-WORKS/ersa/pulls/<n>`), never GitHub. Give each `gh` call a limit (`timeout 60 gh …`), since one can hang, and keep a loop over issues or pull requests short.
5. Past five fix rounds (`review.maxRounds`), Docket marks the pull request as waiting on the owner, but the session keeps fixing while each round finds new defects. Merging with a blocking finding open stays the owner's call.

## Resolve inbox entries

A planning pass for a ticket is a commit on its branch. Settle each entry or finding as `CLAUDE.md` (Decide the details) says, after searching the ADR index and `docs/design/` for a decision that already settles it, and record the call in the brief's Changes line. A call of yours that changes what a pushed pass says goes to the planning session in the same turn as to the implementing session. One pass at a time on a brief: a second waits for the first to push, or goes to the session running it. A planning session the app no longer finds is gone: give its pass, the same turn, to an idle session with room, else start or propose one.

Run a pass at once in each of three cases (ADR 0046):

- **An inbox line its session sends when it writes it**, before its pull request opens. When the pull request has opened by then, hold the commit until its session stops on it: a session at work reads no message, and a push cancels a running review.
- **A ticket's planning**, when its session opens the pull request as a draft: what the issue's Planning on this branch names, or without that section, the Built so far of each brief it names and any the session's message names. With nothing to write, tell the session, and it marks the draft ready. Built so far rides the ticket's branch (`docs/agents/briefs.md`). Close the pull request's open inbox lines in the same pass.
- **A pull request that waits on planning**: an inbox line written after it opened (ADR 0025), or a finding only a planning pass can act on (ADR 0039).

A separate planning pull request costs a review, a queue merge and a merge of main, so it is only for a shape two in-flight tickets share; whoever opens one drives it to merge as `implement-ticket` steps 4 to 6 do. For a pass on a ticket's branch, use a detached worktree:

1. `git worktree add --detach ../ersa-plan origin/<branch>`, then `node scripts/role.mjs planning` inside it, and `git merge origin/main` if the branch is behind. Briefs, `docs/MANIFEST.md` and the ADR index merge with the union driver, which keeps both sides: read the merged section once, then regenerate the manifest.
2. Update the briefs as `docs/agents/briefs.md` says and delete the resolved inbox lines. When the pass adds or retires a requirement ID the ticket builds, edit the issue's Requirements list in the same step: the spec check runs on the IDs the issue lists. Run `node scripts/manifest.mjs --check`, `node scripts/open-ids.mjs` and `node scripts/manifest.mjs --verifies <the issue's list>`, and commit.
3. When an ID fails `--verifies`, mark the pull request a draft (`gh pr ready <n> --undo`) so Docket reviews no head still missing it; Docket shows a draft as waiting on the owner, which is not his call. Then `git push origin HEAD:<branch>`.
4. Tell the implementing session the pass is pushed, naming each requirement it added or changed (`implement-ticket` step 6), and remove the worktree.

## Merge

- Docket enqueues a clean head when the gate passes: CI green, no open inbox entry, nothing pushed after the review but clean merges of `main`. The queue tests the merge and merges with a merge commit, so `Implements:` trailers stay (ADR 0030); a branch behind main needs no merge first. A head the queue removes needs a push, and CI and the review run again.
- A clean pull request that changes an owner-only path (`gate.ownerPaths` in `.claude/review.json`) is labeled for the owner, who merges it. A bot's dependency bump gets no review; a patch or minor one whose checks pass is not the owner's unless its version's leftmost non-zero part changes, as 0.61 to 0.62 does (ADR 0050). Docket labels every bump for him until it tells them apart, so queue such a bump yourself once Docket has marked it (`gh pr merge <n> --merge --auto`). A pull request labeled `hold` is reviewed and never enqueued, but the label does not take out a head already enqueued: ask Docket for the state before you report one held, and tell the owner at once when it is queued.
- A pull request at `merging` for 20 minutes may never have entered the queue. Read its entry: `gh api graphql -f query='{repository(owner:"CYGNAL-WORKS",name:"ersa"){pullRequest(number:<n>){id mergeQueueEntry{position}}}}'`. With no entry, a passed `Merge review` status on its head, and neither `hold` nor an owner's label, enqueue it: `gh api graphql -f query='mutation{enqueuePullRequest(input:{pullRequestId:"<id>"}){clientMutationId}}'`.
- After a merge, `git pull` in the integration checkout, and keep what it gives the owner to try or overrule for the daily note (Each day).
- When a batch's last ticket merges, run the live checks on `main` (`docs/agents/live-checks.md`) and file what fails. Then cut a retirement ticket for the surface the batch replaced, found by reading the batch's briefs' Built so far against the interface.

## Each day

- Send the owner one note, and none on a day with nothing for him: first, the decisions that are his; then up to three things to try in the daily build and what should happen, the current milestone's check first, then whatever crosses into Windows or the real CLI, which the tests fake; last, the merged calls marked `(may overrule)` and a count of the others. A call of his that blocks work goes at once.
- Read the scheduled runs (`gh run list --event schedule --limit 6`). A failed or cancelled run is a defect on `main`, never a chance failure: for Admission, read the issue it filed or commented on and start its ticket that day; a red Dependencies run is handled as `docs/dependencies.md` (When the daily scan goes red) says.
- Delete every archived session whose pull request merged (`delete_session`). Keep an archived session with no merged pull request until its worktree and branch are checked for work nothing records.

## Train the harness

Keep the week's log in the main checkout's `.scratch/plan-week-<Monday's date>.md`: stamp each entry with the time `date -u` prints; quote the owner verbatim on a line marked OWNER; mark LESSON what cost a session time without a review finding. Start a lessons pass in a planning session when the owner asks, or once a week before the next week's plan when no pass's pull request is open (`gh pr list --author @me --search "Harness: lessons from in:title"`), following `docs/agents/harness-lessons.md`. A pass generalizes: a lesson rewords the rule that should have covered it, or moves into a check, before it adds a sentence.
