# Inbox

Findings from implementing sessions that need a planning pass: a brief, `CONTENT.md` or `DESIGN.md` that contradicts what the branch's code relies on, a decision the brief did not cover, a requirement that turned out untestable as written. Append one line per finding. Do not edit briefs from an implementing session. A harness or process proposal no code depends on is a follow-up in the pull request, not an entry.

Format: `- [ ] YYYY-MM-DD BRIEF-ID (or none): what was found and what was done meanwhile.` Every list item in this file is an open entry in that format, under Open; the manifest check fails on any other, since the merge gate would not hold for it.

A planning pass resolves each entry by updating a brief or ADR and then deletes the line. The merge gate holds a pull request while its inbox has any `- [ ]` line (ADR 0025); CI stays green.

## Open


- [ ] 2026-11-28 FLOW-NEW-SESSION: no requirement says the active view stays as it is when sessions arrive in the rail with no session active, and the last sentence of Built so far, "With no session chosen, the window shows the newest", reads as applying whenever none is active, wider than FLOW-ARCHIVE-DELETE-SESSION's "At launch" variation; neither has a requirement ID, so the launch rule's tests cite none. Built meanwhile (#697): the window shows the newest only from the first session list after it starts, and afterwards the active view changes only when the user acts or a requirement names the change; the tests cite FLOW-NEW-SESSION-R27, the nearest requirement.
