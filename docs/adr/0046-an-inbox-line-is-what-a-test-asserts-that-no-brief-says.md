# 0046: An inbox line is what a test asserts that no brief says, and its planning pass runs when the line is written

- Status: superseded by 0054
- Date: 2026-11-30
- Related briefs: none

## Context

ADR 0025 holds a pull request at the merge gate while its inbox has an open entry, and asks to be revisited if entries hold pull requests up. They do: on 2026-11-25 five of seven interface pull requests waited at the gate after a clean review, and each wait cost a planning pass, a CI run and another review. ADR 0025 defines an entry as a gap "that the branch's code depends on", which a session judges and nothing checks. Read against eight entries of 2026-11-24 to 2026-11-30 (#614, #690, #695, #700, #729), six were behavior a test asserted that no brief said, and two were bookkeeping the ticket had named before the session started. Other entries of those days were doubts about a brief the session had built as written, or a problem with a ticket. So the cost came mostly from when the pass ran, after the review, and partly from entries that needed no hold.

## Options considered

1. **Keep ADR 0025 as it is.** Nothing to learn. Every entry still costs a second CI run and review, and what an entry is stays a judgment.
2. **A call made where a brief is silent goes in the pull request and holds nothing.** Proposed in #728. No wait at the gate. The owner declined it on 2026-11-30: the gate is what keeps code from merging ahead of its brief, and ADR 0025's context records that the gaps that skipped the block were the ones lost.
3. **Keep the gate, and make it cheaper.** Tie an entry to a test, so a session can tell one with a question; take bookkeeping known in advance out of the inbox and schedule it; run the pass when the entry is written, before the first review.

## Decision

Option 3, the owner's decision of 2026-11-30. This replaces the sentence of ADR 0025's decision that says what the inbox holds; the rest of ADR 0025 stands, and the gate still holds on every open entry.

- **An entry is what a test on the branch asserts that no brief or design page says, or the opposite of what one says**: something a person or a peer can tell apart. The session asks one question, "does a test of mine assert this, and does no brief say it?", and on yes always writes the entry. When it can't tell, it writes the entry. Anything else it decided is a note or a follow-up in the pull request and holds nothing. `docs/briefs/INBOX.md` holds the rule and its few exceptions.
- **Planning known in advance is scheduled, not an entry.** A brief's Built so far, and a brief change a Changes line promises for a ticket's branch, are named by the ticket. The session opens its pull request as a draft, which the merge review skips, and the orchestrator writes that planning on the branch then.
- **The pass runs when the entry is written.** A session that writes an entry before its pull request opens sends it to the orchestrator at once and keeps building on its own answer. The orchestrator runs the pass then, so the planning commit is on the branch before the first review.

## Consequences

Docket, the manifest check and CI are unchanged. A session no longer weighs whether its code "depends on" a gap; it reads its own tests, and the default when unsure is the entry, so the failure ADR 0025 records is not reopened. The Spec reviewer still reports a field, id or code a test asserts that no brief names. A doubt about a brief the session built as written no longer holds a merge: it is a follow-up, filed as an issue by the next harness lessons pass, so its fix comes later, as its own ticket. A pull request whose ticket names planning waits as a draft for the orchestrator before its first review, in place of waiting at the gate after it. Revisit if a behavior no brief says reaches `main` as a note, or if drafts wait on planning for longer than the gate did.
