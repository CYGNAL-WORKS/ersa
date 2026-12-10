# The title bar

How the title bar, the Menu button, Ersa's menu and the window buttons look, token by token. `LAY-SHELL` (The title bar) says what the bar holds and what its menus list, `CMP-TITLE-BAR` how they behave, and `DESIGN.md` holds the tokens. Read this before changing any of them.

The bar follows Claude Desktop's on Windows (`claude-desktop/title-bar-menus-2026-12-10.txt`): a quiet strip with no words, the Menu button at its leading edge and the window buttons at its trailing edge, laid across the tops of the regions beneath rather than drawn as a band of its own. No board on the design canvas draws it beyond the mockup's Ersa menu at the top of the rail (`RAIL.md`), so this page is the reference. The owner reviews it in the gallery and the live window, in both themes.

## The bar

- **The strip** is `size-title-bar` high across the window's whole width. It has no fill and no rule of its own: the rail, the transcript area and the workbench each run to the window's top edge, and the bar is their top. Over the rail it lies on `material-rail`, over the transcript area on the canvas, over the workbench on its `surface`, and the `line` hairlines between them run up through it to the top edge. Their content starts beneath it: New session, the transcript header and the workbench's head keep their places, `size-title-bar` lower. The workbench's resize edge starts beneath the bar, so nothing in the bar but its buttons takes the pointer. The bar stacks above the regions whose tops it lies over by `stack-title-bar`, and under every transient layer, so an open menu or the shelf still covers it.
- **Moving the window.** Every part of the bar that is not a button moves the window and shows the ordinary pointer, never a hand or a move cursor. A press there selects no text and takes no keyboard focus.

## The Menu button

- An icon button, `size-control` square, with Lucide's menu icon at `size-icon-sm` in `ink-muted`, centered on the bar's height. Its leading edge lines up with New session's, `space-sm` in from the window's edge, so the two sit one above the other.
- It is a control without an edge (`DESIGN.md`, Pointer and press): under the pointer it reads `ink` on `material-hover`, pressed `material-pressed`, and while its menu is open `ink` on `material-pressed`, as the arrange button does. With keyboard focus its edge reads `ink`. Its tooltip and accessible name are "Menu"; the tooltip shows under the pointer and with keyboard focus, and not while the menu is open.
- Fills change over `motion-quick` with `motion-ease-out`. The button is never unavailable.

## The menu

Ersa's menu is the rail's floating layer (`RAIL.md`, Menus): `surface`, a `line` edge, `radius-lg`, `shadow-transient`, padded `space-xs`, as wide as its widest item, stacked by `stack-menu` above everything beneath it, fading over `motion-quick`. It opens below the Menu button, its leading edge aligned with the button's and `space-xs` below the bar.

- **The first level** holds File and View, each an item with a submenu: its label, then a chevron at `size-icon-sm` in `ink-faint` at the trailing edge, and no current choice. Each opens its submenu beside the menu, top edges aligned, and takes `material-pressed` while it is open.
- **File and View** are lists of commands, not of choices, so neither leaves the column for a check before its labels that a choice's submenu does. Each item is the rail's menu item: its label in `ui`, and its key at its trailing edge in `ui-small` in `ink-muted` (Ctrl+N beside New session, Ctrl+, beside Settings). Developer pane shows the check of an item that is on, at its trailing edge, while the workbench is open.
- **Groups** are parted by the rail's `hairline` `line` rule: in File, New session and Resume a session, then Settings, then Close window and Quit. Quit reads as any item does, not in the danger tone: it asks first when it would stop a session (FLOW-CLOSE-AND-QUIT).
- **An unavailable item** is the rail's: `ink-faint` throughout, its key included, unchanged under the pointer, with its reason beneath its label in `ui-small` in `ink-muted`.

## The window buttons

Ersa draws Windows' three buttons itself and gives them Windows' shape, so the window looks like every other window's at its corner.

- Minimize, Maximize or Restore, and Close sit side by side at the bar's trailing edge, flush with the window's top and trailing edges, each `size-title-bar-button` wide and the bar's full height, with no radius and no gap.
- **The glyphs** are the shapes of Windows' own caption glyphs, which Ersa draws itself rather than taking them from the system's icon font, which Windows 10 and the gallery's Linux build lack: Minimize's line, Maximize's square, Restore's two offset squares and Close's cross, in `hairline` strokes at `size-icon-xs`, in `ink`; while the window is not the active window, `ink-faint`. Maximize's glyph turns to Restore's while the window is maximized.
- **Under the pointer** Minimize and Maximize take `material-hover`, and pressed `material-pressed`. Close under the pointer and pressed fills `danger` with its glyph in `canvas`, as Windows' own Close turns red: the one place a danger fill appears, because it is Windows' signal and not Ersa's. Fills change over `motion-instant` with `motion-ease-out`, as quick as Windows' own.
- A press on one takes no keyboard focus, as on Windows' own: focus stays where it was, so a window button never shows a focus edge.
- Their accessible names are "Minimize", "Maximize" or "Restore", and "Close". They show Windows' own tooltips' words as tooltips.

## Both themes

Every part takes its color from a role, so the bar is right in both themes with no rule of its own: in the dark theme the rail's material and the canvas run darker under it and the glyphs lighter, and Close still fills with the theme's `danger`. The bar adds no glow: the screen's one focal glow stays where it is.

With reduced motion on, fills change at once and the menu appears and goes at once.
