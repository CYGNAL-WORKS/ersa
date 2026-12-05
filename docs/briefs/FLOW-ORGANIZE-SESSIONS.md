---
id: FLOW-ORGANIZE-SESSIONS
type: flow
title: Arrange sessions in the rail
status: ready
references: [LAY-SHELL, PROTO-CORE-API]
adrs: [0026, 0033, 0041, 0044, 0045]
---

# Arrange sessions in the rail

## Outcome

The rail shows the user's sessions the way they want them: pinned ones first, then grouped and sorted as they chose, with archived sessions shown or hidden, and it is still that way after Ersa restarts.

## Trigger

The user opens a tile's menu (Pin, Mark as unread, Rename, Move to section) or the arrange menu beside New session (Group by, Sort by, Show, New section, Reset to defaults, View all; Resume a session, Developer pane and Settings, its last items until the title bar is built, are `LAY-SHELL`'s). `LAY-SHELL` (The rail) says where each control is and how it looks.

## Steps

1. On `LAY-SHELL`, the user chooses **Pin** in a tile's menu. The tile moves to the Pinned group at the top of the rail; its project and section are unchanged. **Unpin** returns it to its group.
2. The user chooses **Rename** in a tile's menu, or presses F2 on a tile with keyboard focus. The title becomes a field on the tile; Enter saves through the backend, as renaming in the transcript header does, and Escape restores it.
3. The user chooses **Move to section ▸** and one of: a section, "No section", or "New section…". "New section…" shows a new heading with an empty name field; Enter makes the section and moves the session into it, and Escape, or Enter on a blank name, makes nothing and leaves the session where it was. Moving a pinned session to a section unpins it, so the move shows; moving it to "No section" keeps the pin.
4. From the arrange menu the user chooses **Group by** Project, Section, Date or None; **Sort by** Date created, Last activity or Name; and **Show** Active, Archived or All. The rail regroups at once, each tile sliding to its new place.
5. **New section** in the arrange menu shows a new heading with a name field, as in step 3, and makes an empty section when named. A section heading's More menu holds Rename and Delete.
6. The user collapses a group's heading. It stays collapsed in that grouping, and only that one.
7. **Reset to defaults** returns the grouping, sort, filter and collapsed groups to their defaults. Pins and sections stay.
8. Ersa restarts. The rail shows the same arrangement, pins and sections.
9. The user chooses **View all**. The transcript area shows the sessions page: every session in one list, whatever the rail's grouping, filter or collapsed groups, with Active and Archived tabs, a search field and New session. Choosing a session makes it the active session and the page gives way to its transcript; choosing a tile or New session in the rail leaves the page too.

## Variations and errors

- **Groups by date** are Today, Yesterday, Previous 7 days and Older, by when the session was created, in the user's local time, so a session never changes group as it works; only the passing of days moves it. A session that follows its conversation to a newer record keeps the date the conversation began (FLOW-RESUME-SESSION-R44), and a fork moves to the date its original's record began once it has its own record. Yesterday is the calendar day before today, Previous 7 days the six before that (2 to 7 days back), and Older anything earlier; a session created later than now, by a clock set wrong, is in Today.
- **Sections in other groupings.** Sections are seen only when grouping by section. Choosing New section, from either menu, while grouping by something else switches the grouping to Section so the new heading is in view.
- **Deleting a section** puts its sessions in "No section" and asks nothing, since no session is lost. Keyboard focus goes to the heading that followed it, else the one before it, else New session (R33).
- **"No section"** shows only while it holds a tile, as a date group does (R32).
- **Sections that can't be read.** Grouped by section, the rail says it can't read the sections, with the reason, and shows the sessions as when grouped by none; while they are first read it says it is loading. A later read that fails keeps what the rail shows (R34, R35).
- **A name already taken, too long or holding a control character.** Making a section with exactly the name of another gives the existing section, as Claude Desktop's does (`claude-desktop/sections-2026-11-09.txt`): nothing new appears, and a session being moved goes there. Names that differ only in case are different sections. Renaming a section to exactly another's name is refused. A name has at most 200 characters, and runs of spacing in it become one space as in a session's title (PROTO-CORE-API, Sections); a name holding a control character other than spacing is refused. The name field says why it refused and keeps the name typed.
- **Saving fails.** When Core refuses or can't be reached, the change is undone in the rail and the rail says why. Nothing is kept only in the window.
- **A rename the backend refuses** (a blank or too-long title, or a record that is gone) keeps the field open with the reason. Rename is available on every session, a starting one included, and the new name shows at once; the backend keeps the user's name apart from the one it generates, and the user's wins.
- **Nothing to show.** Showing active sessions with every session archived, the rail says there are no active sessions. Changing what is shown never closes the active session, even when its tile leaves the rail. Starting a session while showing archived sessions only switches the rail to show active sessions, so the new tile is in view.
- **A project whose sessions are all pinned** has its tiles in the Pinned group; its heading follows `LAY-SHELL` (Projects), and a collapsed heading counts only the tiles under it.
- **Last activity** moves a tile only when its session's last activity gets later: at a turn's end, or when work done outside Ersa shows the next time the rail lists sessions (PROTO-CORE-API-R75). It never moves one while a reply streams or because the session's state changed. A session that stops keeps its place, though its record's time is a little earlier than its last turn's end; the record's time stands once the rail lists sessions anew, after a restart or a lost connection.
- **Unseen.** A session is unseen when it goes idle after working while not the active one, or when the user chooses Mark as unread; the mark goes when the user makes it active or chooses Mark as read. Ersa remembers which sessions were working while it can't reach Core, so a turn that ends meanwhile marks its session once Ersa is connected again; one that ends while Ersa is not running marks nothing (R37 to R39).

## Requirements

- **FLOW-ORGANIZE-SESSIONS-R01**: When the user pins a session, Ersa shall show its tile in a Pinned group that leads the rail in every grouping, and shall not change its project or section; unpinning shall return it to its group.
- **FLOW-ORGANIZE-SESSIONS-R02**: When the user renames a session from its tile, Ersa shall rename it through `session.set_title`, the same as renaming from the transcript header.
- **FLOW-ORGANIZE-SESSIONS-R03**: When the user moves a session to a section or to "No section", Ersa shall store its membership in Core, and a session shall belong to at most one section.
- **FLOW-ORGANIZE-SESSIONS-R04**: When grouping by section, Ersa shall show every section, empty or not, in the order they were made, then "No section" for sessions in none.
- **FLOW-ORGANIZE-SESSIONS-R05**: When the user deletes a section, Ersa shall put its sessions in "No section" and keep every session.
- ~~**FLOW-ORGANIZE-SESSIONS-R06**~~: retired 2026-11-09 (a section's name follows Claude Desktop's limits), replaced by R23.
- **FLOW-ORGANIZE-SESSIONS-R07**: When grouping by date, Ersa shall put each session in Today, Yesterday, Previous 7 days or Older by the local date it was created.
- **FLOW-ORGANIZE-SESSIONS-R08**: When grouping by project, Ersa shall group as `LAY-SHELL` (The rail) gives; when grouping by none, Ersa shall show one list with no headings after the Pinned group.
- **FLOW-ORGANIZE-SESSIONS-R09**: Ersa shall sort the tiles within each group by the chosen sort: date created newest first; last activity newest first, taking a session's creation for its last activity until it has one; or name in the user's locale order, with untitled sessions last; ties fall back to date created, newest first. The order holds whenever what it sorts by changes, so a tile moves when its name changes while sorting by name, whether the user renamed it or its backend titled it later.
- ~~**FLOW-ORGANIZE-SESSIONS-R10**~~: retired 2026-11-18 (Core's last activity also changes when a session stops and when work is done outside Ersa), replaced by R31.
- **FLOW-ORGANIZE-SESSIONS-R11**: When showing Active, Ersa shall leave archived sessions out of the rail; showing Archived, only archived sessions; showing All, both, each archived tile marked as archived.
- **FLOW-ORGANIZE-SESSIONS-R12**: When the user collapses or expands a group, Ersa shall keep that for the grouping in use, so the same group in another grouping is unaffected.
- **FLOW-ORGANIZE-SESSIONS-R13**: Pins, sections and their membership, the grouping, the sort, the filter and the collapsed groups shall survive a restart of Ersa and of Core.
- **FLOW-ORGANIZE-SESSIONS-R14**: When the user chooses Reset to defaults, Ersa shall group by project, sort by date created, show active sessions and expand every group, and shall keep pins and sections.
- **FLOW-ORGANIZE-SESSIONS-R16**: When the user opens the sessions page from the arrange menu, Ersa shall show the sessions page in the transcript area, listing every session that is archived or not according to its tab (Active first), whatever the rail's grouping, filter and collapsed groups, newest first by last activity, taking a session's creation for its last activity until it has one. While a first message is on its way, choosing it shall do nothing, since a start finishes on the screen it began on (FLOW-NEW-SESSION-R08).
- **FLOW-ORGANIZE-SESSIONS-R17**: While the user types in the sessions page's search field, Ersa shall list only the sessions whose title contains the text, ignoring case.
- **FLOW-ORGANIZE-SESSIONS-R18**: When the user chooses a session on the sessions page, Ersa shall make it the active session and show its transcript in place of the page.
- **FLOW-ORGANIZE-SESSIONS-R19**: While the sessions are being read, or when they cannot be read, the sessions page shall say so, with the reason when they cannot be read, and shall not say there are no sessions.
- **FLOW-ORGANIZE-SESSIONS-R20**: While the sessions page shows, Ersa shall hide the composer, the session controls and the transcript header, keep the active session active with its tile highlighted, and send nothing typed to it.
- **FLOW-ORGANIZE-SESSIONS-R21**: When a session starts while the rail shows archived sessions only, Ersa shall switch the rail to show active sessions, so the new session's tile is in view.
- **FLOW-ORGANIZE-SESSIONS-R15**: When Core refuses or fails a change to the arrangement, Ersa shall show the rail as Core has it and say why.
- **FLOW-ORGANIZE-SESSIONS-R22**: When the user moves a pinned session to a section, Ersa shall unpin it in the same change; moving it to "No section" shall keep the pin.
- **FLOW-ORGANIZE-SESSIONS-R23**: Ersa shall refuse a section name that is blank or longer than 200 characters; a new section named exactly as another shall be that section, and renaming a section to exactly another's name shall be refused; names that differ only in case shall be different sections.
- **FLOW-ORGANIZE-SESSIONS-R24**: A tile's menu shall offer Mark as unread on a session that is not unseen and Mark as read on one that is; Mark as unread shall be unavailable, with the reason, on the active session.
- **FLOW-ORGANIZE-SESSIONS-R25**: Whether a session is unseen, by Ersa's mark or the user's, shall survive a restart of Ersa and of Core.
- **FLOW-ORGANIZE-SESSIONS-R26**: The arrange menu's item that opens the sessions page shall read View all.
- **FLOW-ORGANIZE-SESSIONS-R27**: Ersa shall refuse a section name holding a control character other than spacing.
- **FLOW-ORGANIZE-SESSIONS-R28**: A menu opened at the pointer that is no larger than the window shall lie wholly inside the window.
- **FLOW-ORGANIZE-SESSIONS-R29**: A menu opened at the pointer shall have its top-left corner at the press where it fits there; on an axis where it does not, it shall open the other way from the press, and where it fits neither way it shall sit against the window's left or top edge.
- **FLOW-ORGANIZE-SESSIONS-R31**: When sorting by last activity, Ersa shall move a tile only when Core reports its session's first last activity, or a later one than the one shown, or a corrected date created for a session with no last activity yet.
- **FLOW-ORGANIZE-SESSIONS-R30**: A menu opened at the pointer shall be placed again when its size or the window's changes.
- **FLOW-ORGANIZE-SESSIONS-R32**: When grouping by section, Ersa shall show the "No section" heading only while it holds a tile.
- **FLOW-ORGANIZE-SESSIONS-R33**: When a section is deleted from its heading's menu, keyboard focus shall go to the section or "No section" heading that followed it when Delete was chosen, else to the one before it, else to New session.
- **FLOW-ORGANIZE-SESSIONS-R34**: When grouping by section and the sections cannot be read, Ersa shall say so with the reason and show the sessions as when grouping by none.
- **FLOW-ORGANIZE-SESSIONS-R35**: While the sections are first being read under grouping by section, the rail's tree shall say it is loading.
- **FLOW-ORGANIZE-SESSIONS-R36**: When the user chooses New section while grouping by anything but section, Ersa shall switch the grouping to Section.
- **FLOW-ORGANIZE-SESSIONS-R37**: When Core reports as idle, with nothing waiting on the user, a session it last reported as working, and the session is not the active one, Ersa shall mark it unseen.
- **FLOW-ORGANIZE-SESSIONS-R38**: Ersa shall keep which sessions were working while it cannot reach Core, so that R37 marks a session whose turn ended meanwhile once Ersa is connected again.
- **FLOW-ORGANIZE-SESSIONS-R39**: When the user makes an unseen session the active one, Ersa shall clear its mark.

## Out of scope

- Reordering tiles or sections by dragging.
- Sections nested in sections, or a session in more than one.
- Arranging sessions on a remote host's Core differently from the local one.

## Open questions

- Whether pinned sessions keep their own order, set by the user, rather than the chosen sort.

## Changes

- 2026-12-04: planning pass for #805's inbox: the date groups say that a session that follows its conversation to a newer record keeps the date the conversation began (FLOW-RESUME-SESSION-R44), and that a fork takes the date its original's record began, which for an original whose conversation went on under several records is later than the original's date created. No requirement IDs changed.
- 2026-11-29: for ADR 0045: the Trigger names Resume a session among the arrange menu's last items, which are `LAY-SHELL`'s; its rules are FLOW-RESUME-SESSION-R37. No requirement IDs changed.
- 2026-11-29: for ADR 0044 (the owner overruled the Outside Ersa tab): the sessions page has its two tabs again, Active and Archived. A backend's other sessions are reached from the new-session screen's Resume a session (FLOW-RESUME-SESSION-R34 to R36), not from this page. No requirement IDs changed.
- 2026-11-28: for ADR 0041 (the owner's decision of 2026-11-28 that Ersa lists only its own sessions): the sessions page has a third tab, Outside Ersa, whose rules are FLOW-RESUME-SESSION's (R29, R30). "Every session" in this brief is every session of Ersa's, as it always read once the rail holds nothing else; R16 to R20 stand as written for the Active and Archived tabs, and each tab says its own loading and failure. No requirement IDs changed.
- 2026-11-22: the Trigger names Developer pane beside Settings among the arrange menu's last items, which are `LAY-SHELL`'s. No requirement IDs changed.
- 2026-11-21: the Trigger names Settings as the arrange menu's last item until the title bar is built, which is `LAY-SHELL`'s. No requirement IDs changed.
- 2026-11-18: from #337 inbox: Core's last activity for a session changes at a turn's end, when a live session stops (to its record's time, a little earlier) and when work is done outside Ersa (PROTO-CORE-API-R75), so the rule is now the rail's own: a tile moves only for a session's first last activity or a later one, and a stop moves nothing. FLOW-ORGANIZE-SESSIONS-R10 retired; R31 added.
- 2026-11-18: from #324 inbox: Ersa's own unseen mark gets its requirements (FLOW-ORGANIZE-SESSIONS-R37, R39), and a turn that ends while Ersa can't reach Core marks its session once Ersa is connected again (R38), which closes that half of LAY-SHELL's open question: the mark says a session finished while the user was not looking, whether or not Ersa watched it end. No requirement retired.
- 2026-11-18: from #326 inbox: "No section" shows only while it holds a tile (FLOW-ORGANIZE-SESSIONS-R32); deleting a section from its heading passes keyboard focus on (R33); sections that can't be read, and sections being read, have their words (R34, R35). The switch to grouping by Section on New section, stated under Variations, gets an ID for the ticket that builds New section (R36). R31 is taken by #337's pass. No requirement retired.
- 2026-11-18: from #290 inbox: a menu opened at the pointer stays inside the window, opening the other way from the press where it has no room, as a desktop's menus do, and is placed again when it or the window changes size (FLOW-ORGANIZE-SESSIONS-R28 to R30 added). `RAIL.md` (Menus) holds the rule.
- 2026-11-15: from #413 inbox: a corrected date created reaches the rail on `session.tile` (PROTO-CORE-API-R105, R106), which is how R07, R09 and R10 hold without a reread of the list; until those are built it shows at the next read of the list. No requirement IDs changed.
- 2026-11-14: from the triage of #289: a section name holding a control character other than spacing is refused, as Core does (PROTO-CORE-API-R60), and the edge case says so. R27 added. The 2026-11-07 line named PROTO-CORE-API-R61, the rule on case, and now names R60 alone.
- 2026-11-09: owner's decisions from the audit against Claude Desktop: moving a pinned session to a section unpins it (R22); a section's name follows Desktop's limits (R06 retired for R23); Mark as unread, and an unseen mark that survives restarts (R24, R25); the menu item is View all, as in the web app (R26, and R16 reworded to name no label); last activity counts work done outside Ersa (R10 reworded, ADR 0033).
- 2026-11-09: from #272 inbox: a fork's creation time is its record's, so a fork moves to its original's date once it has a record. No requirement IDs changed.
- 2026-11-08: from #205 inbox: the order follows a name that changes while sorting by name (R09), and Core correcting the date created of a session with no activity yet can move its tile (R09 and R10 reworded, their IDs unchanged).
- 2026-11-08: from #208 inbox: All sessions does nothing while a first message is on its way (R16 reworded, its ID unchanged).
- 2026-11-08: from #267 inbox: the date groups' bounds: Previous 7 days is 2 to 7 calendar days back, and a session created in the future is in Today. No requirement IDs changed.
- 2026-11-07: from #255 inbox: a section's name follows a title's rules for spacing and control characters (PROTO-CORE-API-R60). No requirement IDs changed.
- 2026-11-07: owner's decision: Rename is available on every session, a starting one included (PROTO-CORE-API-R51). No requirement IDs changed.
- 2026-11-05: from #174 merge review: starting a session while the rail shows archived sessions only switches it to show active sessions (R21), so FLOW-NEW-SESSION-R13 always has a place for the tile.
- 2026-11-05: from #174 merge review: the menu item is All sessions, not View all, so it doesn't read like Show ▸ All; R16's order takes creation for a session with no activity yet (reworded before it shipped); R19 and R20 added for the page's loading and failed states and what it hides.
- 2026-11-05: owner: View all opens the sessions page, as the desktop harness's does. R16 to R18 added.
- 2026-11-05: owner, before this shipped: date groups go by creation, so a session never changes group as it works. R07 reworded; no test cites it.
- 2026-11-05: created from the owner's decisions of 2026-11-05: pins, sections, grouping, sorting, filtering, collapsed groups kept across restarts (ADR 0026). R01 to R15 added.
