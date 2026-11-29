# Inbox

Findings from implementing sessions that need a planning pass: a brief, `CONTENT.md` or `DESIGN.md` that contradicts what the branch's code relies on, a decision the brief did not cover, a requirement that turned out untestable as written. Append one line per finding. Do not edit briefs from an implementing session. A harness or process proposal no code depends on is a follow-up in the pull request, not an entry.

Format: `- [ ] YYYY-MM-DD BRIEF-ID (or none): what was found and what was done meanwhile.` Every list item in this file is an open entry in that format, under Open; the manifest check fails on any other, since the merge gate would not hold for it.

A planning pass resolves each entry by updating a brief or ADR and then deletes the line. The merge gate holds a pull request while its inbox has any `- [ ]` line (ADR 0025); CI stays green.

## Open

- [ ] 2026-11-29 PROTO-CORE-API: R171 does not say what `session.bring_in` answers when a `session.delete` lands while it lists the folder. Until FLOW-RESUME-SESSION-R24 is built, `session.list` can store a found session for the record during that listing and a delete can then remove it and its record, so the record the listing held may be gone. Core does what `session.list` does when a delete overlaps its listing (it records nothing new): the bring-in stores nothing and answers `permission`, "a session was deleted while it was listed; list it again". This also refuses a bring-in when an unrelated session was deleted in those 5 seconds. Once R24 is built no session can hold the record during the listing, and the check can go.
