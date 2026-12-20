# 0053: Ideas are tried before they are specified, and process follows risk

- Status: accepted
- Date: 2026-12-15
- Supersedes: 0030, in part: its assumption check on a small change
- Related briefs: ARCH-CORE, PRD-ERSA

## Context

Agents now build faster than the owner can try what they build. From 2026-11-15 to 12-11, 300 pull requests merged; outside owner-only paths, half merged within 15 minutes of their last review. The loop checks that code matches its brief, and nothing checks that the brief was right before more is built on it. By 2026-12-11, 79 requirements that had reached `main` were retired, beside 655 that stand; some of them, such as two of the new-session screen's first (FLOW-NEW-SESSION-R28 and R29), went once the owner saw the screen. The week of 12-07 set out to prove the orchestration slice and start the co-worker tests, both by the owner's hand; its log records neither, while 54 of the 121 pull requests merged since 12-01 changed no product code.

The process also weighed the same on every change. Of 63 reviewed pull requests adding under 50 lines, 13 percent were ever blocked, against 57 to 72 percent of those adding 200 or more.

Both came out of comparing Ersa's way of working with Chris Parsons' articles (https://www.chrismdp.com/software-factories-can-handle-ux/ and https://www.chrismdp.com/feedback-is-the-new-bottleneck/, read 2026-12-15): prototype, freeze what was chosen, then write tickets. One person's account, but ARCH-CORE's co-worker tests, "done by hand before any brief is written", already chose the same for Ersa.

## Options considered

1. **Keep one process for everything.** Nothing to learn. Specifications keep getting ahead of use, and a ten-line fix carries a feature's planning.
2. **Drop briefs for new work.** Fast. It loses what briefs do well for Core, the protocols and behavior already settled.
3. **Keep the loop, and change when it starts and how much of it a change gets.** Briefs, tests and the merge review stay as they are. The pace of new work becomes the pace at which the owner can try it.

## Decision

Option 3 (owner's decision, 2026-12-15: "Yes, all six").

- **An idea nobody has used is explored before its brief is written**, as a throwaway version the owner uses. The brief is written from what he keeps, and none of the exploration's code is merged.
- **The next milestone waits for the owner to try the current one.** Its tickets are neither cut nor started until he says he has. Defects, upkeep and work he asks for carry on.
- **A small code change skips the written plan and the assumption check**, away from Core, the adapters, the protocols, the hooks and people's data. Its tests' proofs and the merge review stay whole.

## Consequences

New work waits on the owner's time, which is the point: whether an idea is right is the one judgment agents can't supply. An exploration's code is written twice. A small change can now rest on a wrong reading that only the review catches. Revisit the small-change rule if small changes are blocked much more often than 13 percent, and the milestone rule if sessions stand idle for want of work he would have approved.
