# The transcript

How the transcript looks, token by token: the agent's formatted text, tool cards, tool groups and diff cards. `FLOW-READ-TRANSCRIPT` says how they behave, `LAY-SHELL` where the transcript sits, and `DESIGN.md` holds the tokens, the spacing of turns, the user's bubble and the motion of streaming text. Read this before changing the transcript.

The owner approves this page, not each ticket built from it (owner, 2026-11-13). The Main board on the design canvas draws a working session: the agent's words with no bubble, and two tool cards, one done and one running. Everything else here follows Claude Desktop where the board is silent. Where the board, the built components or the gallery differ from this page, this page wins.

## The page

The transcript is one column, `size-measure` wide at most and centered, padded `space-lg` at the top and `space-xl` at the sides. Blocks and turns are spaced as `DESIGN.md` (Layout) says. Its last `space-xxxl` fades out behind the composer.

## Formatted text

The agent's words are Markdown, rendered as `ADR 0034` says, in `prose` and `ink`, with no bubble.

- **Paragraphs** sit `space-md` apart.
- **Headings** are rare and quiet: levels 1 and 2 at the `heading` token's size and weight, levels 3 to 6 at `prose` size and the `heading` weight, all in the `prose` face (`heading`'s face is for titles), `space-lg` above and `space-xs` below.
- **Bold** takes the `heading` weight; *italic* and ~~strikethrough~~ are as the face draws them.
- **Inline code** is `mono` in `ink`, on `surface-raised` with `radius-sm`, padded `space-xs` at the sides.
- **A code block** is `mono` in `ink` on `surface` with a `line` edge and `radius-md`. A head row, `size-control` high and padded `space-xs` by `space-md`, holds the block's language in `ui-small` and `ink-faint` at the leading edge (nothing when the block names none) and Copy at the trailing edge. The code is padded `space-md`, keeps its lines unwrapped and scrolls sideways when wider than the column. Code has no syntax colors.
- **Copy** is a quiet icon button, `size-control-sm` square, `radius-md`, a copy icon at `size-icon-sm` in `ink-faint`, with the tooltip and accessible name "Copy code". Under the pointer it takes `material-hover` and reads `ink`, pressed `material-pressed`, with keyboard focus an `ink` edge. Once copied, its icon is a check in `ink-muted` and its tooltip says "Copied" until the pointer leaves it or focus moves, when it turns back; each change crossfades over `motion-quick`. When the clipboard refuses the write, Copy stays as it was: it says "Copied" only once the code is on the clipboard.
- **Lists** indent `space-xl`, items `space-xs` apart, the bullet or number in `ink-muted`. A task item's box is drawn, checked or not, at `size-icon-sm` in `ink-muted`, and can't be changed.
- **A quotation** has a `line` hairline at its leading edge, padded `space-md` from it, its words in `ink-muted`.
- **A table** is `ui` in `ink`, its header row at the `heading` weight, rows divided by `line` hairlines, cells padded `space-xs` by `space-sm`. It scrolls sideways when wider than the column.
- **A rule** is a `line` hairline with `space-lg` above and below.
- **A link** is `accent`, underlined at `hairline`, so it never depends on color alone. Its tooltip gives its address. Under the pointer its underline turns `ink`; with keyboard focus it takes an `ink` edge with `radius-sm`.
- **What is not shown as itself**: raw HTML shows as the text it is, and an image shows as its alternative text, or as its address when it has none, styled as a link to the image's address (ADR 0034).

Streaming text fades in chunk by chunk as `DESIGN.md` (Motion) says. A construct still open mid-stream, such as a code block whose closing fence hasn't arrived, shows as what it is so far and closes in place, so nothing jumps when the rest arrives.

## Tool cards

A tool card is one row for one tool call, as on the Main board.

- **The row** is `material-tile` with a `line` edge, `radius-md`, padded `space-sm` by `space-md`, its parts `space-sm` apart, in `ui` and `ink`. From the leading edge: the state mark, the tool's name, its target in `mono`, then the detail at the trailing edge in `ui-small`, `ink-faint` and tabular figures.
- **The state mark** is `size-icon`. Running, it is the ring at `size-icon` turning once per `motion-loop-ring` with `motion-linear`, as on the board. Waiting for the user's permission, a glyph at `size-glyph` in `caution`. Done, a check in `ink-muted`. Failed, a glyph at `size-glyph` in `danger`. Stopped (a call with no result when its turn or session ended), a glyph at `size-glyph` in `ink-faint`. Each change crossfades over `motion-quick`.
- **The target** is the one thing the call acts on, as `PROTO-AGENT-EVENTS` carries it: a path, a command, a search, an address, a subagent's task. Its `target_kind` says which, so a command that begins with a path is never taken for one. A path inside the session's workspace folder is shown relative to it, whichever separators either uses. It is cut with an ellipsis where it would overflow: a path at its start, so the file's own name stays in view, anything else at its end.
- **The detail** is, while the call runs live, the backend's progress text when it gives one, else the elapsed time; once done, the call's duration: `tool.result`'s `duration_ms` when the backend gives one, else the time from its request to its result, as their events' `ts` give them. Times are written as `CONTENT.md` says (42s, 3m 5s) and show from 1s. Failed, it reads "Failed" in `danger`. Stopped, it reads "Stopped" in `ink-faint`.
- **Opening a card**: the row is a control with an edge (`DESIGN.md`, Pointer and press): under the pointer its edge turns `ink-faint` and its fill steps up to `surface-raised`, pressed it sinks to `canvas`, and with keyboard focus its edge turns `ink`. Choosing it opens the card below the row, growing over `motion-settle` with `motion-ease-out`, and a chevron at `size-icon-xs` in `ink-faint` after the detail turns to show it. Choosing it again closes it the same way.
- **The open card** holds the input and then the output, each under a label in `ui-small` and `ink-muted` ("Input", "Output", or "Error" for a failed call), `space-sm` apart, padded `space-sm` by `space-md`, divided from the row by a `line` hairline. The input is its fields, each name in `ui-small` and `ink-muted` above its value in `mono`. Under the output's label come first the images the result carries, then its text when there is any. The images wrap from the leading edge, `space-sm` apart, each shown as an image in a user's message is (`DESIGN.md`, Layout): as itself, at most `size-attachment-image` either way with its proportions kept, so it never widens the card, with a `line` edge and `radius-md`, its place sized before it draws. It is named by its tool, "Image from" and the tool's name (as "Image from Read"), for assistive technology, in its place when it fails to draw, and on the chip that stands in for an image the window can't show. The text is `mono` in `ink` on `surface` with `radius-sm`, padded `space-sm`, its lines kept and wrapping, scrolling past `size-card-max`. A part with nothing to show keeps its label and reads "No input" or "No output" under it in `ui-small` and `ink-faint`, with no box, so a failed call with no output still says Error; a result with images has output, so it never reads "No output". When a result arrives while the card is open, the open card eases to its new height over `motion-settle` with `motion-ease-out`, as opening does.
- **A subagent's calls** sit inside the card of the call that started them, in its open card above its output, as tool cards of their own, `space-xs` apart.

## Tool groups

A tool group folds a run of tool calls into one row, as Claude Desktop does (`FLOW-READ-TRANSCRIPT`, Variations, says what a run holds).

- **The row** is a tool card's row, with the summary in place of the name and target: in `ui` and `ink`, its phrases from the catalog joined by ", ", the first capitalized, as "Read 3 files, ran 2 commands", then the outcomes after ", " in `ink-muted`, as "1 failed". It is cut with an ellipsis at its end where it would overflow. The detail is the group's duration. The state mark is the check, or the failed glyph when a call in the group failed, else the stopped glyph when one stopped.
- **While a call runs or waits for the user**, the row shows that call's row in its place: its ring, name, target and detail, as its own card would. Each change of what the row shows crossfades over `motion-quick`, so the row never jumps as calls start and end.
- **Opening a group** works as opening a tool card, with its chevron. The open group holds its cards and thinking rows in order, `space-xs` apart, padded `space-sm` by `space-md`, divided from the row by a `line` hairline, as a subagent's calls sit in its card. Each card in it opens and closes on its own, and a diff card in it is open at first, as anywhere. A card that stood alone and open when a second call joined it is open in the group, though the group itself is closed at first.
- **While a call in it waits for the user's permission**, the group stays open and its row can't close it: assistive technology hears the row as unavailable, and it takes no look under the pointer or pressed, but it keeps its full tone, since what it says is what the user is asked about. Once the wait ends, the group eases back to as the user last left it.
- **Thinking after the last call** shows below the group, `space-md` from it. Its room opens as it comes and closes as the next call takes it into the group, over `motion-settle` with `motion-ease-out`, while it fades in or out, so what follows slides.
- **Keyboard focus** on the row stays there as calls join and end. When what holds focus goes from view without the user closing it (thinking taken into a closed group, a group closing as a wait ends), focus goes to the group's row.

## Diff cards

A diff card is a tool card whose call changes files: the same row, then the change, open from the start.

- **The row** reads as a tool card's, with the file's path as the target. In place of the duration its detail is the lines added and removed, "+12 −3", the added count in `positive` and the removed count in `danger`, each figure after its sign, so the counts never depend on color alone. A call's edits to one file make one diff for that file, applied in order. A call that changes several files has one diff per file under one row, which names the first file and how many more files, from a catalog pattern such as "{path} and {count} more".
- **The change** is `mono` on `surface`, under a `line` hairline, scrolling past `size-card-max` and sideways when a line is wider than the column. Each line leads with its sign in a gutter `space-lg` wide, in `ink`: "+" on `material-diff-added`, "−" on `material-diff-removed`, and a space for a line kept. An added or removed line's text is `ink`; a kept line's is `ink-muted`, with no fill. The tints carry the color; the signs, in `ink`, keep their contrast on them. A file written whole is all added lines. A diff with an edit that replaces every occurrence of its text leads with one line saying so, from the catalog, such as "Replaces every occurrence", in `ui-small` and `ink-muted` above the first line of the change. The diff has no line numbers: the call carries the text it replaces, not where it sits in the file.
- **The open card** holds the change in place of the input fields, since the change is the input, and no output for a call that succeeded. A failed call adds its error beneath the change, under "Error", as a tool card shows it. With several files, each file's path heads its diff, in the `mono` face at `ui-small` size and `ink-muted`, under a `line` hairline.
- **Closing** works as a tool card's; the chevron says it is open.
- **States**: while the call waits for the user's permission, the change is what the agent proposes, the state mark is the `caution` glyph, and the detail keeps the counts. The permission card beneath it is `FLOW-APPROVE-PERMISSION`'s and unchanged. A failed call keeps its change, with the detail reading "Failed" in `danger`, so the user sees what was not applied. A stopped call keeps its change too, with the detail reading "Stopped" in `ink-faint`.

## The permission card

An open permission request's title is in the `heading` face and weight at the `ui` size, as the titles of Ersa's own questions are, such as whether to trust a folder; the titles of every other card stay in `ui`.

## Notes

A line the transcript adds itself is a note: `ui-small` in `ink-muted`, with no card, such as how a turn ended when it didn't finish. A background task's end is one too (`FLOW-READ-TRANSCRIPT-R26`): how it ended, then the task's name, on one line, a long name cut with an ellipsis at its end.

## Thinking

A thinking block is a quiet row with no card: the state mark (the ring while thinking; once done, its `size-icon` place kept empty, so the words don't move) and "Thinking…" or "Thought" in `ui-small` and `ink-muted`. When the backend gives a summary, the row opens as a tool card does and shows it in `prose` and `ink-muted`.

With reduced motion on, nothing here moves or fades: cards open and close at once, streamed text appears whole, and the ring holds still at full tone.
