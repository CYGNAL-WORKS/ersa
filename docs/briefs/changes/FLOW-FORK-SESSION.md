# FLOW-FORK-SESSION: changes

- 2026-12-18: the front matter cites the ADRs in force: ADR 0042 for ADR 0017. No requirement IDs changed.
- 2026-11-21: for FLOW-CLEAN-UP: a fork of a session whose workspace is put away starts from what that workspace had checked out (PROTO-CORE-API-R123). No requirement IDs changed.
- 2026-11-13: from #353 inbox: a fork closed before its first message and resumed later is forked from its original again, so it holds the original's later turns; whether it can keep its fork point is an open question. No requirement IDs changed.
- 2026-11-13: from #302 inbox: the menu marks Fork unavailable only for what the session list already shows (a reply running, a request waiting, a message or fork on its way); a missing finished reply, a session open elsewhere and a backend that can't fork are said after the click, from Core's refusal reason, since `session.list` carrying fork availability would have Core read every record and probe other processes on each listing. The words per reason come with PROTO-CORE-API-R80. R03 and Step 1 reworded.
- 2026-11-09: owner's decision from the audit against the backend rule: the backend names a fork at launch and Core holds no title (R07 retired for R08); a fork's link to its original goes once it has its own record (R09).
- 2026-11-09: from #272 inbox, owner's decision: Ersa names a fork in its backend and stores no title for it, so the two cases where the backend's title is not the marked one are variations. R06 retired for R07.
- 2026-11-08: owner's decision: a fork does what Claude Desktop's does (`claude-desktop/fork-2026-11-08.txt`). A fork of a session in an isolated workspace gets its own workspace and branch, and a fork's title is marked ` (fork)`. FLOW-FORK-SESSION-R02 retired for R05; R06 added.
- 2026-11-08: from #272 inbox: a fork shows the original's title, unmarked, until its own record gives one, and can be renamed before its first message; the open question narrows to whether Ersa should mark the name. No requirement IDs changed.
- 2026-11-07: open question on how a fork is named. No requirement IDs changed.
- 2026-11-05: created from the owner's decisions of 2026-11-05: Fork starts a new session from the last finished reply, unavailable with the reason while a reply runs or before one has finished. R01 to R04 added.
