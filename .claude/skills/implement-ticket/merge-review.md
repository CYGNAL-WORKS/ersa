# Drive the pull request through the merge review

Step 5 of `implement-ticket`. Follow it from the moment the pull request is open until a row or a bullet below says to stop.

## Ask Docket for the state

Ask Docket for your pull request's state, never GitHub, with a 10-minute tool timeout:

```bash
curl -sS --max-time 600 "${DOCKET_URL:-http://127.0.0.1:4477}/repos/CYGNAL-WORKS/ersa/pulls/<n>?head=<sha of your last push>&wait=540"
```

Docket holds the request until your head reaches a state in the table below, or for up to 9 minutes, and answers with the pull request's state as JSON. Act only on an answer whose `head` starts with your sha: one that carries a `note` still describes your previous head. When two answers in a row carry a `note`, `git fetch` and compare: when `origin/<branch>` is not the commit you pushed, someone pushed to your branch. Then `git pull --no-rebase`, read what it changed, and ask with the new head. Any other answer, including a 404 for a pull request Docket has not synced yet, means ask again. A 401 means the key is missing or wrong: the cloud environment's network secret adds it to the request, never the command, so report that to the owner and stop. A 400 means the URL above is out of date, since Docket reviews more than one repository: report that to the owner and stop. When curl cannot connect, Docket is not running: report that to the owner and stop; never guess the state from GitHub.

| State | Do |
| --- | --- |
| `ci-failed` | Fix the checks it lists and push. CI runs on GitHub-hosted Linux and Windows runners: a test that assumes a platform's path form or locale fails on the other one. When the only failure is a test your change does not reach and it passes here, it failed by chance: add the run's link to that test's issue (`gh issue list --search "<test name>"`; file one labeled `needs-triage` when none exists), rerun the failed jobs once (`gh run list --branch <branch>` gives the run's id; `gh run rerun <id> --failed`, then `gh run watch <id>`), and ask Docket again. |
| `conflicts` | `git merge origin/main`, resolve, run the checks again and push. When the manifest check then reports a brief line the merge kept twice, keep the one the newest Changes line describes (`docs/briefs/changes/<ID>.md`). |
| `dequeued` | The merge queue's own run on the merge with `main` failed twice. Read that run on the pull request, fix what is yours and push. When it is a test your change does not reach, add the run's link to that test's issue, report and stop. |
| `findings` | Fix every high and medium finding, push, and wait again (below). |
| `merged` | Done. |
| `merging` | Ask again. When the same head is still `merging` 20 minutes after it first was, send the session that started you, if one did, one message naming the pull request, and keep asking. |
| `waits-on-owner` | When the `reason` is review rounds spent and the state lists findings, treat it as `findings` (see the last bullet of Fixing findings). Otherwise report the `reason` and stop. |
| `error`, twice in a row on the same head | Report the `reason` and stop. |

## Fixing findings

- Fix each with the smallest change that removes the defect and a test that fails without the fix, proven as step 3 says: the review blocks a fix no test reaches, which costs a round. When no test can reach it, say why in the pull request. Then search the change and its neighbors for the same shape, such as a twin test on the same gate or a second copy of the call, and fix each one in the same push. Fix low ones when trivial and list the rest as follow-ups in the pull request.
- A fix that needs a new mechanism (a cache, a background task, a protocol field, a state machine or reducer) becomes its own ticket unless the branch is unsafe to merge without it: new mechanisms bring their own defects. So does a reshape the review names that is larger than the ticket. A gap the brief does not cover, or a point it gets wrong, is yours to write in it (`docs/agents/briefs.md`, Changing a brief).
- State you are already patching is the exception. When a round finds a defect in the last round's fix, or a second order of the same two events, another flag opens a third: list every state and every event that can arrive in it as a table in the plan, test each row, and rebuild the fix from the table, removing the flags it replaces. When the fix infers a structure from what is drawn (text matched against text, a rendered tree), rebuild it on the source that defines that structure, such as the Markdown tree's positions: each round otherwise finds a shape the guess gets wrong. Between two of Core's operations the table exists: add an input and its rows to admission, never a lock, flag or guard (ADR 0037).
- A finding that an existing requirement must change is yours to fix in the brief (`docs/agents/briefs.md`, Changing a brief); when the owner's request settles it, quote him in the issue and the brief. A finding that your change to a requirement fits the brief to the code is fixed in the code: put the requirement back and build it. A finding on the harness is the owner's: fix and push the round's other findings first, then report it and stop.
- A finding marked as a follow-up goes in the pull request's follow-ups; it takes no round.
- After the fifth round (`round` in the state), keep fixing while each round finds new defects you can fix within the ticket. Stop and report when a finding needs a call `CLAUDE.md` (Decide the details) makes the owner's, or a round finds again a defect you already fixed.

## Pushing

- Never force-push: a re-review reads the commits since the last reviewed head. Bring `main` in with `git merge origin/main`. A tidy-up that would rewrite pushed commits goes on a new branch from `origin/main`, in a new pull request that replaces this one.
- While your head is `queued` or `reviewing`, push nothing: a new head cancels the running review, and the next one restates the same findings. Hold the commit (baselines, a merge of main) and push it with the fixes. A push that is not meant to be reviewed goes behind `gh pr ready --undo` first, since Docket skips a draft; `gh pr ready` does not rerun CI.
- A clean merge of `main` keeps the last review's verdict and starts no round. For a fresh round with nothing of yours to push (the issue or a brief changed under you), push an empty commit (`git commit --allow-empty`).
