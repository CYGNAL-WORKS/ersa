---
id: CMP-TITLE-BAR
type: component
title: The title bar and its menus
status: ready
references: [LAY-SHELL, FLOW-CLOSE-AND-QUIT, FLOW-RESUME-SESSION, FLOW-READ-RAW-LOG]
adrs: [0045]
---

# The title bar and its menus

`LAY-SHELL` (The title bar) says where the title bar sits and what its menus hold; `docs/design/TITLE-BAR.md` says how it looks. This brief says how it behaves.

## Purpose

The title bar holds Ersa's commands in menus, where a person looks for them, and stands in for Windows' own title bar: it moves, maximizes, minimizes and closes the window. Claude Desktop has the same shape on Windows: a Menu button at the top-left that opens File, Edit, View, Go and Help, and Windows' buttons at the top-right (`claude-desktop/title-bar-menus-2026-12-10.txt`). Ersa's menus hold only the commands Ersa has, so they are File and View, and its window buttons are drawn by Ersa, since its shell can't ask Windows to draw them over its own bar.

## Behavior

- **The window.** Ersa's window has no system title bar. Dragging the title bar's empty part moves the window, and a double-click on it maximizes the window or restores it, as Windows' own title bar does. The window still resizes from every edge, the top included.
- **The window buttons.** Minimize, then Maximize (Restore while the window is maximized), then Close, at the trailing edge. Close does what closing the window does: it hides the window to the tray icon (FLOW-CLOSE-AND-QUIT-R01). A press on one, or on the title bar's empty part, leaves keyboard focus where it was and selects no text, as with Windows' own title bar. They are not in the tab order, as Windows' own are not: from the keyboard, Windows' own keys and the File menu's Close window do the same.
- **The menu.** Choosing the Menu button opens Ersa's menu beneath it: File and View, each opening its submenu. Choosing an item runs its command, as the same command does wherever else it sits: New session opens the new-session screen; Resume a session shows the Resume list (FLOW-RESUME-SESSION); Settings shows the settings page (`LAY-SHELL`); Developer pane opens or closes the workbench (FLOW-READ-RAW-LOG); Close window closes the window and Quit quits, as from the tray icon's menu (FLOW-CLOSE-AND-QUIT).
- **Unavailable items.** While Ersa can't reach the sessions, New session, Resume a session and Settings are unavailable and say why, as the rail's New session is. The Menu button, Developer pane, Close window, Quit and the window buttons stay available: they are how a person looks into a problem or leaves.
- **Keys.** Alt pressed and released with no other key and no pointer press between opens the menu with keyboard focus on File, as in Claude Desktop; while the menu is open, the same lone Alt closes it as Escape does, as Windows' menus do. Alt+F and Alt+V open File or View on its own, with focus on its first item it can take. Ctrl+N runs New session and Ctrl+, runs Settings from anywhere in the window, without opening the menu, as in Claude Desktop. None of these does anything while a dialog or the quit question is open, or while its item is unavailable.
- **Moving through the menu** is the arrange menu's (`docs/design/RAIL.md`, Menus): arrow keys, Right and Left for a submenu, Enter to choose, Escape to close the innermost menu. A pointer click on File or View, or on any of the arrange menu's submenu items, keeps its submenu open, as a desktop's menus do: a click must never close a submenu the pointer has just opened under it.
- **Focus.** Closing the menu without choosing an item returns keyboard focus to the Menu button when the menu opened from it, and otherwise to whatever held focus before Alt or Alt+F or Alt+V was pressed. Choosing an item leaves focus where its command puts it.

## Content

The Menu button shows a menu icon and no words. The menus' and items' names are `LAY-SHELL`'s. An item with a key shows it at its trailing edge, as the arrange menu does: New session shows Ctrl+N and Settings shows Ctrl+,. Developer pane is marked while the workbench is open.

## Accessibility

The Menu button is a button named "Menu" that says it opens a menu and whether the menu is open, and it is the first stop of the window's tab order. The menu and its submenus are menus of menu items, Developer pane a checkable one. The window buttons are named "Minimize", "Maximize" or "Restore", and "Close".

## Requirements

- **CMP-TITLE-BAR-R01**: Ersa's window shall have no system title bar; Ersa's title bar shall run across the top of the window and hold the Menu button at its leading edge and Minimize, Maximize or Restore, and Close at its trailing edge.
- **CMP-TITLE-BAR-R02**: When the user drags the title bar's empty part, Ersa shall move the window; when they double-click it, Ersa shall maximize the window, or restore it when it is maximized.
- **CMP-TITLE-BAR-R03**: Minimize shall minimize the window; Maximize shall maximize it and then read Restore, which restores it; Close shall hide the window as closing it does (FLOW-CLOSE-AND-QUIT-R01).
- **CMP-TITLE-BAR-R04**: When the user chooses the Menu button, Ersa shall open the menu beneath it holding File and View, each opening a submenu that holds the items `LAY-SHELL` (The title bar) lists, in that order and in its groups; Developer pane shall be marked while the workbench is open.
- **CMP-TITLE-BAR-R05**: When the user chooses an item of the title bar's menu, Ersa shall run that item's command as it runs from its other place: New session as the rail's New session, Resume a session as FLOW-RESUME-SESSION says, Settings by showing the settings page, Developer pane as FLOW-READ-RAW-LOG says, Close window as closing the window (FLOW-CLOSE-AND-QUIT-R01), and Quit as the tray icon's Quit (FLOW-CLOSE-AND-QUIT-R03, R04).
- **CMP-TITLE-BAR-R06**: While Ersa can't reach the sessions, New session, Resume a session and Settings shall be unavailable, each saying why, and the Menu button, Developer pane, Close window, Quit and the window buttons shall stay available.
- **CMP-TITLE-BAR-R07**: When the user presses and releases Alt with no other key, Ersa shall open the title bar's menu with keyboard focus on File; Alt+F and Alt+V shall open File or View alone with focus on its first available item; Ctrl+N shall run New session and Ctrl+, Settings without opening the menu. None shall act while a dialog is open or while its item is unavailable.
- **CMP-TITLE-BAR-R08**: When the title bar's menu closes with no item chosen, Ersa shall return keyboard focus to the Menu button if the menu opened from it, and otherwise to what held focus when the key that opened it was pressed.
- **CMP-TITLE-BAR-R09**: When the user presses a window button or the title bar's empty part, Ersa shall leave keyboard focus where it was and select no text.
- **CMP-TITLE-BAR-R10**: An Alt press and release with a pointer press between them shall not open the title bar's menu; a lone Alt while the menu is open shall close it as Escape does; and Alt, Alt+F, Alt+V, Ctrl+N and Ctrl+, shall do nothing while the quit question is open.
- **CMP-TITLE-BAR-R11**: A pointer click on an item that opens a submenu, in the title bar's menu or the arrange menu, shall leave its submenu open, whether or not the pointer had already opened it; Enter or Space on the item shall open or close it.

## Out of scope

- macOS. There the menus belong in the system's menu bar and the title bar keeps the system's three buttons at its leading edge, with no Menu button, as Claude Desktop's does; nothing here stands in the way.
- Edit, Go and Help menus, a control that hides the rail, zoom and full screen: Ersa has none of their commands yet. Each joins the menus as Claude Desktop places it when its command exists.

## Open questions

- Whether Maximize offers Windows 11's snap layouts under the pointer, as Windows' own button does.

## Built so far

All of it: the title bar and its window buttons (R01 to R03, R09), and the Menu button with File and View, each item running its command, the items that need the sessions waiting for them, Alt, Alt+F, Alt+V, Ctrl+N and Ctrl+, focus returning when the menu closes, and a pointer click keeping a submenu open (R04 to R08, R10, R11).

## Changes

- 2026-12-10: from #953 inbox, settled as #953 built it (judgment, as a desktop's menus behave): a pointer click on an item with a submenu leaves the submenu open, where it toggled it shut again once hovering had opened it, so File, View and every arrange submenu flickered shut under a mouse; Enter or Space still open or close it (`RAIL.md`, Menus). The rule is the arrange menu's too, since the title bar's menu is the same layer. CMP-TITLE-BAR-R11 added.
- 2026-12-10: from #952 inbox, settled as #952 built it (judgment, as Windows' menus behave): a lone Alt is one with no other key and no pointer press between its press and release, and a lone Alt while the menu is open closes it as Escape does; the keys also do nothing while the quit question is open, which is not a dialog. Planning for #952: Built so far covers the Menu button and its menus. CMP-TITLE-BAR-R10 added; R07 unchanged.
- 2026-12-10: planning for #951: Built so far added. No requirement IDs changed.
- 2026-12-10: from #951 inbox, three findings, each settled as #951 built it (judgment). (1) The window buttons' glyphs are Windows' caption glyphs' shapes drawn by Ersa in `hairline` strokes, not the system's icon font, which Windows 10 and the gallery's Linux build lack, so the glyph would be missing there (`TITLE-BAR.md`, `DESIGN.md` Iconography). (2) The title bar is a second lasting layer beside the workbench's resize edge, stacked by `stack-title-bar`, which shares the edge's lowest order since the two never meet (`DESIGN.md`, stack and Elevation & Depth). (3) A press on a window button or the bar's empty part takes no keyboard focus and selects no text, as on Windows' own title bar. CMP-TITLE-BAR-R09 added.
- 2026-12-10: created ready, for #547, by the owner's direction of 2026-11-21 that Ersa has a title bar like Claude Desktop's with a menu that opens Settings, and of 2026-11-29 that Ersa's commands live in the title bar's menus (ADR 0045). Laid out as Claude Desktop's is on Windows (`claude-desktop/title-bar-menus-2026-12-10.txt`). CMP-TITLE-BAR-R01 to R08 added.
