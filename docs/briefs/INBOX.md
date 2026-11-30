# Inbox

Findings from implementing sessions that need a planning pass: a brief, `CONTENT.md` or `DESIGN.md` that contradicts what the branch's code relies on, a decision the brief did not cover, a requirement that turned out untestable as written. Append one line per finding. Do not edit briefs from an implementing session. A harness or process proposal no code depends on is a follow-up in the pull request, not an entry.

Format: `- [ ] YYYY-MM-DD BRIEF-ID (or none): what was found and what was done meanwhile.` Every list item in this file is an open entry in that format, under Open; the manifest check fails on any other, since the merge gate would not hold for it.

A planning pass resolves each entry by updating a brief or ADR and then deletes the line. The merge gate holds a pull request while its inbox has any `- [ ]` line (ADR 0025); CI stays green.

## Open


- [ ] 2026-11-30 none: `DESIGN.md` has no stacking token for the workbench's resize edge, and WORKBENCH.md's "a strip `space-sm` wide, centered on the line, takes the pointer" needs one, now that the raw log's list and its area are positioned and paint over the strip's inner half (#762). Meanwhile `stack-edge: 1` (below `stack-menu`) is in `tokens.pending.yaml`, and `.workbench-edge` uses it; a planning pass moves it into DESIGN.md's `stack` group, or says how the edge should stack instead.
