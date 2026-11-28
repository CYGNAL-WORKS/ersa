# Inbox

Findings from implementing sessions that need a planning pass: a brief, `CONTENT.md` or `DESIGN.md` that contradicts what the branch's code relies on, a decision the brief did not cover, a requirement that turned out untestable as written. Append one line per finding. Do not edit briefs from an implementing session. A harness or process proposal no code depends on is a follow-up in the pull request, not an entry.

Format: `- [ ] YYYY-MM-DD BRIEF-ID (or none): what was found and what was done meanwhile.` Every list item in this file is an open entry in that format, under Open; the manifest check fails on any other, since the merge gate would not hold for it.

A planning pass resolves each entry by updating a brief or ADR and then deletes the line. The merge gate holds a pull request while its inbox has any `- [ ]` line (ADR 0025); CI stays green.

## Open

- [ ] 2026-11-28 FLOW-READ-TRANSCRIPT: R03 says to open an `http`, `https` or `mailto` link in the system's default handler, and is silent on a `mailto:` address that holds a `"` or a space (parsing keeps both in its path, unlike a web address's). The system puts the address on the mail app's command line, often in quotes, where either would end it and let the link add an argument of its own, such as one of the mail app's options. #694 opens such an address with them escaped as `%22` and `%20` (RFC 6068), which keeps what it means; web addresses reach the browser unchanged.

