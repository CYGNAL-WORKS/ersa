// The string catalog's US English source (docs/design/CONTENT.md, "The string
// catalog"). Every string the Interface shows lives here, keyed by area and
// purpose, and a key's suffix names its kind (`Button`, `Error`, `Progress`,
// `Status`, `Placeholder`, `Empty`, `Confirmation`), which the catalog test
// checks. Another locale is a sibling file with the same keys.
//
// After a change, run `node scripts/gen-catalog.mjs` to rewrite the text
// export, en-US.gen.md, which is what review and Vale read.
//
// Plain data with no runtime imports, so that script can load it directly.

import type { Section } from "./lookup";

export const enUS = {
  rail: {
    // The rail's name for assistive technology.
    name: "Rail",
    // The sessions page (LAY-SHELL, The sessions page). A row's time reads "Just now", "5 minutes ago", "Yesterday", then a date.
    sessionsPage: {
      sessionsHeading: "Sessions",
      tabsLabel: "Which sessions to list",
      activeTabButton: "Active",
      archivedTabButton: "Archived",
      searchLabel: "Search sessions",
      noMatchEmpty: "No sessions match your search.",
      // Why the sessions can't be read while Ersa can't reach them.
      unavailableReason: "Ersa isn't connected to your sessions.",
      justNowLabel: "Just now",
      minutesAgoLabel: { one: "{count} minute ago", other: "{count} minutes ago" },
      hoursAgoLabel: { one: "{count} hour ago", other: "{count} hours ago" },
      yesterdayLabel: "Yesterday",
      // Names the page when it fails to draw: "The sessions page couldn't be shown.".
      boundaryName: "The sessions page",
    },
    // The rail's top row.
    top: {
      newSessionButton: "New session",
    },
    // The arrange button and its menu (LAY-SHELL, The arrange button; FLOW-ORGANIZE-SESSIONS, step 4). An option
    // names the current choice before its submenu's chevron too.
    arrange: {
      // The arrange button's name and its menu's, for assistive technology and as its tooltip.
      label: "Arrange sessions",
      groupByButton: "Group by",
      sortByButton: "Sort by",
      showButton: "Show",
      // Shows a new section's heading with its name field (FLOW-ORGANIZE-SESSIONS, step 5).
      newSectionButton: "New section",
      resetButton: "Reset to defaults",
      viewAllButton: "View all",
      groupByProjectButton: "Project",
      groupBySectionButton: "Section",
      groupByDateButton: "Date",
      groupByNoneButton: "None",
      sortByCreatedButton: "Date created",
      sortByLastActivityButton: "Last activity",
      sortByNameButton: "Name",
      showActiveButton: "Active",
      showArchivedButton: "Archived",
      showAllButton: "All",
    },
    // The rail's tree (docs/design/RAIL.md, The rail): its name and its notes.
    tree: {
      // The tree's name for assistive technology.
      label: "Projects and sessions",
      loadingProgress: "Loading…",
      noProjectsEmpty: "No projects yet.",
      // A project is added from the new-session screen (LAY-SHELL, The rail).
      noProjectsHint: "Choose a folder in New session to start.",
      projectsError: "Ersa can't read your projects.",
      sessionsError: "Ersa can't read your sessions.",
      sectionsError: "Ersa can't read your sections.",
      // The arrangement could not be read, so the rail is arranged by the defaults; or a change could not be saved and was undone.
      arrangeReadError: "Ersa can't read how you arranged the rail.",
      arrangeSaveError: "Ersa couldn't save that change to the rail.",
      // Nothing the arrange menu's Show lets through (FLOW-ORGANIZE-SESSIONS, Nothing to show).
      noActiveEmpty: "No active sessions.",
      noArchivedEmpty: "No archived sessions.",
      noSessionsEmpty: "No sessions.",
      // Names the tree when it fails to draw: "The projects and sessions couldn't be shown.".
      boundaryName: "The projects and sessions",
    },
    // The Pinned group's heading and the date groups' (docs/design/RAIL.md, A group heading).
    group: {
      pinnedHeading: "Pinned",
      todayHeading: "Today",
      yesterdayHeading: "Yesterday",
      previous7DaysHeading: "Previous 7 days",
      olderHeading: "Older",
      // Grouped by section, the sessions in none, after every section (FLOW-ORGANIZE-SESSIONS-R04).
      noSectionHeading: "No section",
    },
    // A section heading's More menu (docs/design/RAIL.md, A group heading) and renaming in place.
    section: {
      moreLabel: "More for {section}",
      renameButton: "Rename",
      // Deleting a section asks nothing, since no session is lost, so it has no ellipsis.
      deleteButton: "Delete",
      // The name field's label for assistive technology, while renaming or naming a new section.
      nameLabel: "Section name",
      // Followed by Core's reason, beneath the heading.
      deleteError: "Ersa can't delete this section.",
    },
    // A project heading (docs/design/RAIL.md, A project heading) and its More menu.
    heading: {
      newSessionLabel: "New session in {project}",
      // A collapsed heading: how many sessions it holds.
      sessionCountStatus: { one: "{count} session", other: "{count} sessions" },
      moreLabel: "More for {project}",
      // In the More menu. Trusting asks first, so it ends in an ellipsis; withdrawing trust does not ask.
      trustButton: "Trust…",
      distrustButton: "Don't trust",
      savingProgress: "Saving…",
      trustError: "Ersa can't change this project's trust.",
      workspacesError: "Ersa can't read this project's workspaces.",
      // Beneath a project whose trust the user withdrew in Ersa. A backend that was told of the trust keeps its own
      // record of it (ADR 0028), but one may never have been told, so it says "may".
      backendTrustNote: "Claude Code may still trust this folder when you use it outside Ersa.",
    },
    foot: {
      attachedLabel: "Attached to {label}",
      reconnectingError: "Ersa can't reach your sessions. It's trying again.",
      unreachableError: "Ersa can't reach your sessions.",
      retryButton: "Retry",
      // Heard, not shown: assistive technology is told when Ersa reaches the sessions again after a problem.
      reconnectedStatus: "Reconnected",
      // The reason beneath the foot's line when the handshake can't be read.
      handshakeError: "Ersa can't read the connection's handshake. This window may need updating.",
      // Names the foot when it fails to draw: "The connection status couldn't be shown.".
      boundaryName: "The connection status",
    },
    // A session's tile (docs/design/RAIL.md, A tile): line two's phrase, and the names of its marks.
    tile: {
      untitledLabel: "Untitled session",
      // The tile's More button and its menu (docs/design/RAIL.md, A tile: More).
      moreLabel: "More for {title}",
      pinButton: "Pin",
      unpinButton: "Unpin",
      // Pin or Unpin while Core stores the last choice.
      savingProgress: "Saving…",
      // Followed by Core's reason, beneath the tile.
      pinError: "Ersa can't pin this session.",
      unpinError: "Ersa can't unpin this session.",
      // After Pin: Mark as unread on a session that isn't unseen, Mark as read on one that is (FLOW-ORGANIZE-SESSIONS-R24).
      markUnreadButton: "Mark as unread",
      markReadButton: "Mark as read",
      // Beneath Mark as unread on the active session.
      markUnreadActiveReason: "Available once you open another session",
      // Beneath the tile, before Core's reason, when Core refuses.
      markUnreadError: "Ersa can't mark this session as unread.",
      markReadError: "Ersa can't mark this session as read.",
      // Move to section ▸ and its submenu (FLOW-ORGANIZE-SESSIONS, step 3). New section… asks for a name, so it ends in
      // an ellipsis.
      moveToSectionButton: "Move to section",
      noSectionButton: "No section",
      newSectionButton: "New section…",
      // Followed by Core's reason, beneath the tile.
      moveError: "Ersa can't move this session.",
      // After Move to section, on a started session only: it becomes a session of its own (FLOW-ORGANIZE-SESSIONS-R46).
      // Claude Desktop's words.
      detachButton: "Detach to top level",
      // Followed by Core's reason, beneath the tile.
      detachError: "Ersa can't detach this session.",
      renameButton: "Rename",
      // The key that does the same as Rename, at the item's trailing edge.
      renameKey: "F2",
      // A new session from this one's conversation (FLOW-FORK-SESSION), and why it can't be chosen now.
      forkButton: "Fork",
      forkBusyReason: "Available once the reply finishes",
      forkingProgress: "Forking…",
      // Beneath the tile, before Core's reason, when Core refuses or the fork can't be made.
      forkError: "Ersa can't fork this session.",
      // Why an item that goes through Core, such as Rename, Pin, Archive or Delete, is unavailable; New session too.
      offlineReason: "Available once Ersa reaches your sessions",
      // In the tile's menu, apart in its own group. It asks first, so it ends in an ellipsis.
      deleteButton: "Delete…",
      // Puts the backend's id for the session on the clipboard, to resume it in the backend's own tools
      // (FLOW-RESUME-SESSION-R16), and why it can't be chosen while Core lists no id.
      copySessionIdButton: "Copy session ID",
      copySessionIdReason: "Available once the backend saves this session",
      // Archive or Unarchive, by whether the session is archived (FLOW-ARCHIVE-DELETE-SESSION).
      archiveButton: "Archive",
      unarchiveButton: "Unarchive",
      // Beneath Archive in the tile's menu, while the session is starting, working or waiting on the user.
      archiveBusyReason: "Stop the session to archive it",
      // Beneath the tile, before Core's reason, when Core refuses.
      archiveError: "Ersa can't archive this session.",
      unarchiveError: "Ersa can't unarchive this session.",
      // The field the title becomes while it is renamed on the tile.
      titleLabel: "Session title",
      // Names a tile when it fails to draw: "This session couldn't be shown.".
      boundaryName: "This session",
      startingStatus: "Starting",
      // Heard, not shown: the working mark's name, since line two has no phrase for it.
      workingStatus: "Working",
      disconnectedStatus: "Disconnected",
      errorStatus: "Error",
      endedStatus: "Ended",
      unknownStateStatus: "Unknown state",
      // A session Ersa is deleting, and one whose deletion failed (LAY-SHELL, Being deleted).
      deletingStatus: "Deleting",
      deleteFailedStatus: "Couldn't delete",
      // Heard, not shown: the archive mark's name, on an archived session's tile.
      archivedStatus: "Archived",
      // Heard, not shown: said after the title of a session the user hasn't seen since it finished, as Mark as unread says it.
      unseenStatus: "Unread",
      // What a session that needs the user wants, in the tone of its chevron.
      permissionWant: "Needs permission",
      questionWant: "Has a question",
      needsYouWant: "Needs you",
      needsYouCountWant: "Needs you · {count}",
      // The count on a tile with started sessions' tiles beneath it, heard, not shown: the figure it shows and what it
      // counts (docs/design/RAIL.md, The count). Led by needsYouWant while they are collapsed and one needs the user.
      startedCountLabel: { one: "{count} started session", other: "{count} started sessions" },
    },
    // The delete question (docs/design/RAIL.md, The delete question; FLOW-ARCHIVE-DELETE-SESSION, step 4).
    delete: {
      // Beneath Delete… in the tile's menu, while the session is starting, working or waiting on the user.
      busyReason: "Stop the session to delete it",
      // Beneath Delete… while Ersa is already deleting the session.
      deletingReason: "Ersa is deleting this session",
      title: "Delete {title}?",
      // What happens to the conversation. When the backend carried it on from earlier records, only its current record
      // goes and the earlier ones stay (FLOW-ARCHIVE-DELETE-SESSION-R16). Until Ersa knows, it says only the session's
      // own part goes, which is true too of a session on an earlier part another session carries on.
      conversationDetail: "The conversation is permanently deleted.",
      conversationLatestDetail: "The latest part of the conversation is permanently deleted. Its earlier parts aren't deleted.",
      conversationUnknownDetail: "This session's part of the conversation is permanently deleted. Any other parts aren't deleted.",
      folderAndBranchDetail: "The session's folder and branch {branch} are deleted too.",
      folderDetail: "The session's folder is deleted too.",
      // A branch that holds commits no other branch or remote holds is kept; the next line says why.
      folderBranchKeptDetail: "The session's folder is deleted too, but its branch {branch} is kept.",
      branchKeptDetail: "The branch holds commits that exist nowhere else.",
      // A session whose workspace is put away: Ersa removed its folder already, so only the branch is left to say.
      putAwayBranchDetail: "The session's folder was already removed, and its branch {branch} is deleted too.",
      putAwayBranchKeptDetail: "The session's folder was already removed. Its branch {branch} is kept.",
      putAwayDetail: "The session's folder was already removed.",
      // The same, when another session uses the workspace, so the delete keeps its branch.
      putAwaySharedDetail: "The session's folder was already removed. Another session uses its branch {branch}, so the branch stays.",
      // The project's own folder, or a folder another session also uses.
      filesStayDetail: "Its files stay in {path}.",
      // What goes with the folder and exists nowhere else, joined into one list: "3 uncommitted or untracked files and
      // 12 ignored files will be lost."
      uncommittedPart: { one: "{count} uncommitted or untracked file", other: "{count} uncommitted or untracked files" },
      ignoredPart: { one: "{count} ignored file", other: "{count} ignored files" },
      strandedPart: { one: "{count} commit no branch holds", other: "{count} commits no branch holds" },
      lossDetail: "{parts} will be lost.",
      // When git has lost the workspace's record (FLOW-ARCHIVE-DELETE-SESSION-R10), in place of a count of them.
      unrecordedDetail: "Commits made on a detached checkout can't be counted and may be lost with the folder.",
      // Asked again because what would be lost changed since the question was first asked.
      changedDetail: "What would be lost changed since you were asked.",
      readingProgress: "Checking what would be lost…",
      cancelButton: "Cancel",
      deleteButton: "Delete",
      // When files or commits would be lost with the folder: the button says so.
      deleteAndLoseButton: "Delete and lose them",
      deletingProgress: "Deleting…",
      tryAgainButton: "Try again",
      failedError: "Ersa couldn't delete this session.",
      // Core refused because another request holds the session's workspace, such as a delete from another window.
      busyError: "Something else is changing this session or its folder. Try again in a moment.",
      // The session's workspace hasn't been read yet, so the question can't say what goes with it.
      workspaceUnknownError: "Ersa can't tell yet where this session's files are. Try again in a moment.",
    },
    // The shelf (docs/design/RAIL.md, The shelf; FLOW-APPROVE-PERMISSION): a session's request, pulled out of its tile.
    shelf: {
      // Heard, not shown: the shelf's name, and its chevron's.
      nameLabel: "Request from {title}",
      permissionHeading: "Permission request",
      questionHeading: "Question",
      // The shown request's place among the session's requests, at the heading line's trailing end.
      placeLabel: "{n} of {m}",
      // Heard, not shown, as the shelf moves to the next request: "Permission request, 2 of 3: Run the tests".
      nextLabel: "{kind}, {n} of {m}: {asked}",
      // Heard as the shelf moves to a request it can't show: "2 of 3: This session is waiting on…".
      nextUnknownLabel: "{n} of {m}: {note}",
      loadingProgress: "Loading…",
      // Shown once every request the shelf knew of is answered before it showed one, until Core lists the session's
      // requests again and the shelf closes (FLOW-APPROVE-PERMISSION-R35, R08).
      answeredNote: "Every request from this session is answered.",
      readError: "Ersa can't read this session's requests.",
      retryButton: "Retry",
      unknownNote: "This session is waiting on a request Ersa can't show here.",
      // Names the shelf's contents when they fail to draw: "This request couldn't be shown.".
      boundaryName: "This request",
      // A permission request's answers: the transcript's permission card offers the same ones (R27).
      denyButton: "Deny",
      allowButton: "Allow",
      // A question's answers (R16, R28): the transcript's question card offers the same ones (R17).
      declineButton: "Decline",
      answerButton: "Answer",
      // The text field for the user's own words, beneath a question's options; named by its placeholder.
      ownWordsPlaceholder: "Answer in your own words",
      // Followed by Core's reason, beneath.
      answerRefusedError: "Your answer wasn't accepted.",
      // An answer sent that got no answer in time, or whose connection changed before Core said it was applied: never
      // said to have failed, as a message whose delivery is unknown (FLOW-SEND-MESSAGE-R15).
      answerUnknownNote: "Ersa can't tell whether your answer reached the agent. Answer again if this request is still waiting.",
      reconnectingNote: "Reconnecting…",
    },
  },
  transcript: {
    // Heard, not shown: the transcript's name, and a user's bubble's.
    name: "Transcript",
    userLabel: "You",
    // A message another session sent this one: heard as the bubble's name, and shown above its words. {name} is the
    // sending session's name (FLOW-CO-WORK-R02); the unnamed forms are for a backend that doesn't name it.
    peerLabel: "Message from {name}",
    peerFrom: "From {name}",
    peerUnnamedLabel: "Message from another session",
    peerUnnamedFrom: "From another session",
    // The header's name and tooltip when it opens the sending session (FLOW-CO-WORK-R04).
    peerOpenLabel: "Open {name}",
    // Followed by the reason the subscription failed.
    streamFailedLabel: "Not receiving this session's events: {message}",
    retryButton: "Retry",
    reconnectingProgress: "Reconnecting…",
    loadingProgress: "Loading…",
    nothingYetEmpty: "Nothing yet. Write to the agent below.",
    // In the transcript's place while no session is open.
    noSessionEmpty: "No session open. Start one from a project in the rail.",
    // The session's lifecycle state, in the header (PROTO-AGENT-EVENTS, session.state).
    state: {
      startingStatus: "Starting",
      workingStatus: "Working",
      needsYouStatus: "Needs you",
      idleStatus: "Idle",
      disconnectedStatus: "Disconnected",
      endedStatus: "Ended",
      errorStatus: "Error",
    },
    // Renaming the session in the header. The field takes its name from the tile's.
    rename: {
      // The title's tooltip, and what assistive technology hears after it.
      hint: "Click, or press Enter or F2, to rename",
    },
    // A line where earlier events were dropped before this window read them.
    earlierGoneNote: "Earlier events of this session are no longer held.",
    // The session's events have a newer schema version than the window shows (PROTO-AGENT-EVENTS, Versioning).
    outdatedWindowError: "This window is out of date and needs updating: this session's events use version {session}, and the window shows version {window}.",
    // An event shown as a line in its place: one that can't be read, followed by what is wrong with it, and one of a
    // type this window doesn't know.
    unreadableEventNote: "An event this window couldn't read: {problem}.",
    unknownEventNote: "An event this window doesn't show ({type}).",
    // How the session ended; the last is for a reason this window doesn't know.
    ended: {
      stoppedNote: "Stopped.",
      agentExitedNote: "The agent exited.",
      failedNote: "The session ended with an error.",
      otherNote: "Ended.",
    },
    // A turn that ended other than by finishing; the last is for an outcome this window doesn't know.
    turn: {
      failedNote: "The turn ended with an error.",
      interruptedNote: "The turn was interrupted.",
      turnLimitNote: "The turn stopped at its turn limit.",
      endedEarlyNote: "The turn ended early.",
    },
    // A background task that ended, by what the call that started it acts on, as a subagent's task: "Background task
    // completed: Count files". The unnamed ones are for a task whose call isn't in the transcript or names nothing, the
    // ended ones for a task that ended in a way this version of Ersa doesn't know.
    task: {
      completedNote: "Background task completed: {name}",
      failedNote: "Background task failed: {name}",
      stoppedNote: "Background task stopped: {name}",
      endedNote: "Background task ended: {name}",
      unnamedCompletedNote: "A background task completed.",
      unnamedFailedNote: "A background task failed.",
      unnamedStoppedNote: "A background task stopped.",
      unnamedEndedNote: "A background task ended.",
    },
    // In place of the backend's own message when a message failed because the backend isn't signed in: the
    // backend's message names a command nobody using Ersa can run (FLOW-SIGN-IN-R16). {backend} is its label.
    notSignedInError: "{backend} wasn't signed in.",
    // The agent's thinking row: while it thinks, and once it has thought (its summary opens beneath).
    thinkingProgress: "Thinking…",
    thoughtLabel: "Thought",
    // The start row beneath a new session's first message, while the session starts (FLOW-NEW-SESSION-R58): making
    // its isolated workspace, then starting the session. The attachments' copy says it in the status line's words
    // (composer.copyingProgress).
    start: {
      creatingWorktreeProgress: "Creating worktree…",
      startingSessionProgress: "Starting session…",
    },
    // A tool card (docs/design/TRANSCRIPT.md, Tool cards).
    tool: {
      // Heard, not shown: the row's name, "Read docs/GLOSSARY.md, done", or without a target "Read, done".
      rowLabel: "{tool} {target}, {state}",
      rowNoTargetLabel: "{tool}, {state}",
      // The card's state, heard in its name; "Failed" also shows as the row's detail.
      runningStatus: "Running",
      doneStatus: "Done",
      failedStatus: "Failed",
      // A call with no result when its turn or session ended; also shows as the row's detail.
      stoppedStatus: "Stopped",
      // While the call's permission request waits for the user.
      waitingLabel: "Waiting for you",
      // The open card's parts: the call's input, then its output or, for a failed call, its error.
      inputLabel: "Input",
      outputLabel: "Output",
      errorLabel: "Error",
      // Under its label, in place of a part with nothing in it.
      noInputLabel: "No input",
      noOutputLabel: "No output",
      // An image the call's result carries, by the tool's name, for assistive technology and in its place when it
      // fails to draw: nobody attached it (FLOW-CO-WORK-R03).
      imageLabel: "Image from {tool}",
      // How long a call took or has run, in its two largest units, abbreviated (CONTENT.md).
      duration: {
        secondsLabel: "{seconds}s",
        minutesLabel: "{minutes}m",
        minutesSecondsLabel: "{minutes}m {seconds}s",
        hoursLabel: "{hours}h",
        hoursMinutesLabel: "{hours}h {minutes}m",
      },
    },
    // A tool group's row (docs/design/TRANSCRIPT.md, Tool groups): one phrase for each kind of call its calls made,
    // then how many failed and stopped, joined by ", ". Each phrase is written as the row's start; after the first its
    // first letter is lowered: "Edited 1 file, read 3 files, ran 2 commands, 1 failed".
    group: {
      editedPart: { one: "Edited {count} file", other: "Edited {count} files" },
      readPart: { one: "Read {count} file", other: "Read {count} files" },
      ranPart: { one: "Ran {count} command", other: "Ran {count} commands" },
      searchedPart: { one: "Ran {count} search", other: "Ran {count} searches" },
      fetchedPart: { one: "Fetched {count} page", other: "Fetched {count} pages" },
      delegatedPart: { one: "Ran {count} subagent", other: "Ran {count} subagents" },
      // A call of a kind with no phrase of its own.
      usedPart: { one: "Used {count} tool", other: "Used {count} tools" },
      failedPart: { one: "{count} failed", other: "{count} failed" },
      stoppedPart: { one: "{count} stopped", other: "{count} stopped" },
    },
    // The foot of the turn the agent works on (GLOSSARY, Working mark): the working mark, then the time since the turn started and
    // the output tokens it has written so far, as CONTENT.md writes a duration and a count of tokens.
    foot: {
      // Heard, not shown: the working mark's name.
      workingLabel: "Working",
      // The elapsed time and the tokens, a middle dot between them, as the session controls' readouts are.
      readoutsLabel: "{elapsed} · {tokens}",
    },
    // A diff card (docs/design/TRANSCRIPT.md, Diff cards): a tool card whose call changes files.
    diff: {
      // The row's detail: the lines added and removed, each figure after its sign, "+12 −3" (the minus sign, U+2212).
      addedDetail: "+{count}",
      removedDetail: "−{count}",
      // The row's target for a call that changes several files: the first file's path and how many more.
      filesLabel: { one: "{path} and {count} more", other: "{path} and {count} more" },
      // Heard after the row's name: "Edit src/app.ts, done, 12 lines added, 3 lines removed".
      countsLabel: "{row}, {added}, {removed}",
      addedPart: { one: "{count} line added", other: "{count} lines added" },
      removedPart: { one: "{count} line removed", other: "{count} lines removed" },
      // Above a file's diff when an edit to it replaces its text everywhere it occurs in the file.
      everyOccurrenceLabel: "Replaces every occurrence",
    },
    // A permission request's card: its name, its title while open, and what became of it.
    permission: {
      nameLabel: "Permission: {tool}",
      openTitle: "Allow {tool}?",
      pathLabel: "Path:",
      unansweredStatus: "Not answered",
      allowedStatus: "Allowed",
      deniedStatus: "Denied",
      // Decided by something other than the user: "Allowed (by rule)".
      byRuleLabel: "{decision} (by rule)",
      byBackendLabel: "{decision} (by backend)",
      timedOutLabel: "{decision} (timed out)",
    },
    // A character that would be invisible, shown as its code point: "U+200B". Past a cap, the rest are counted.
    hidden: {
      codePointLabel: "U+{code}",
      oneLabel: "An invisible character",
      manyLabel: "Invisible characters",
      moreLabel: { one: "{count} more invisible character, shown as {mark}", other: "{count} more invisible characters, each shown as {mark}" },
    },
    // The agent's formatted text (docs/design/TRANSCRIPT.md, Formatted text): a code block's Copy, its tooltip and
    // name, and what they say once the code is copied.
    markdown: {
      copyCodeButton: "Copy code",
      copiedLabel: "Copied",
    },
    // A question's card: its name, its title once answered or declined, and its state once the session ended without
    // an answer.
    question: {
      name: "Question",
      answeredTitle: "Question, answered",
      declinedTitle: "Question, declined",
      unansweredStatus: "Not answered",
    },
    attachment: {
      listLabel: "Attachments",
      imageLabel: "Attached image",
    },
  },
  // The composer (docs/design/COMPOSER.md): the box's parts, and the status line's note while backends are detected
  // (FLOW-NEW-SESSION-R23). That Ersa can't reach the sessions is said in the rail foot's words.
  composer: {
    name: "Composer",
    // Names the composer when it fails to draw: "The composer couldn't be shown.".
    boundaryName: "The composer",
    // In place of the box for an archived session, which opens read-only (FLOW-ARCHIVE-DELETE-SESSION, step 2).
    archived: {
      note: "This session is archived. Resume it to send a message.",
      resumeButton: "Resume",
      resumingProgress: "Resuming…",
      // Before Core's reason, when Core refuses the resume.
      resumeError: "Ersa can't resume this session.",
    },
    // The sign-in note above the composer while a backend isn't signed in (FLOW-SIGN-IN; docs/design/COMPOSER.md, The
    // sign-in note). {label} is the backend's label. A failure's sentence is followed by the reason Core or the
    // backend gave, when there is one.
    signIn: {
      // On the new-session screen, while the chosen backend is signed out or none can run and this one is signed out (FLOW-SIGN-IN-R21).
      signedOutNote: "{label} isn't signed in on this host. Sign in to start a session.",
      // Under a live session whose latest message failed as not signed in (FLOW-SIGN-IN-R17).
      sessionNote: "{label} isn't signed in on this host. Sign in, then send your message again.",
      signInButton: "Sign in",
      // From Sign in until Core refuses, or until the backends read on Core's answer arrive (FLOW-SIGN-IN-R03).
      startingProgress: "Starting…",
      // While the host's listing reports the sign-in under way (FLOW-SIGN-IN-R06).
      waitingProgress: "Waiting for you to sign in to {label} in your browser…",
      cancelButton: "Cancel",
      // Core refused to start it (R03), the page's address wasn't https (R05), it failed (R13) or timed out (R14),
      // or it ended and the backend still reports that it is signed out (R12).
      startError: "{label}'s sign-in couldn't be started.",
      unopenedError: "Ersa couldn't open {label}'s sign-in page.",
      failedError: "{label}'s sign-in didn't finish.",
      timedOutError: "{label}'s sign-in took too long and was stopped.",
      stillSignedOutError: "The sign-in finished, but {label} still reports that it isn't signed in.",
    },
    messageLabel: "Message",
    writePlaceholder: "Write to the agent",
    attachButton: "Attach",
    sendButton: "Send",
    stopButton: "Stop",
    // Stop once chosen, until the turn ends (FLOW-SEND-MESSAGE-R20).
    stoppingProgress: "Stopping…",
    // The status line while messages wait in the backend (FLOW-SEND-MESSAGE-R19): one by its first words or its
    // first attachment's name, in the window that sent it; else how many.
    waiting: {
      namedNote: "Waiting: {name}",
      countNote: { one: "{count} message waiting", other: "{count} messages waiting" },
    },
    // The status line while the running turn follows another permission mode than the one just chosen, each by the name
    // its backend gives it (FLOW-NEW-SESSION-R63).
    modeWaitsNote: "{mode} starts when this turn ends. Until then, {turnMode} applies.",
    detectingProgress: "Detecting the backends on this host…",
    // Every backend on the host is missing (FLOW-NEW-SESSION-R52): Ersa knows only where it looked, so it says it can't
    // find the backend, never that none is installed, by its label when the host lists one alone; and that it looks
    // again when the person comes back to the window (R50). The second is also why a start is refused with none.
    cantFindOneError: "Ersa can't find {label} on this host. Install it, and Ersa looks again when you come back to this window.",
    cantFindAnyError: "Ersa can't find a backend on this host. Install one, and Ersa looks again when you come back to this window.",
    // A backend that failed detection, by the label backend.list gives it.
    backendFailedError: "{label} isn't working on this host. Check that it's installed, then open New session again.",
    // The host could not list its backends at all: that detection failed, before the reason (FLOW-NEW-SESSION-R11).
    detectionFailedError: "Ersa couldn't detect the backends on this host.",
    // The status line while a message is on its way (FLOW-SEND-MESSAGE-R29), and when Ersa can't tell whether it
    // reached the agent (R15), which never says it failed.
    copyingProgress: "Copying attachments, {percent} percent done…",
    startingProgress: "Starting the backend…",
    // On the new-session screen, while Ersa finds whether a picked folder is already a project, then adds it after Trust.
    findingFolderProgress: "Checking the folder…",
    addingProjectProgress: "Adding the project…",
    // The session's workspace was put away, and Ersa puts its folder back before the message goes (FLOW-CLEAN-UP-R05).
    puttingBackProgress: "Putting the session's folder back…",
    unknownNote: "Ersa can't tell whether your message reached the agent. If it did, the transcript shows it.",
    // The attach menu (docs/design/COMPOSER.md, The attach menu; FLOW-SEND-MESSAGE-R07).
    attach: {
      menuLabel: "Attach",
      filesButton: "Add files…",
      imagesButton: "Add images…",
      folderButton: "Add a folder…",
      pasteNote: "You can also paste attachments, or drop them on the box.",
      imagesFilterLabel: "Images",
      // The system's file or folder dialog failed to open, said in the status line.
      dialogFailedError: "Ersa couldn't open the dialog to add attachments. Try again.",
    },
    // An attachment above the words (docs/design/COMPOSER.md, Attachments; FLOW-SEND-MESSAGE-R26, R27, R17).
    attachment: {
      listLabel: "Attachments",
      linesDetail: { one: "{count} line", other: "{count} lines" },
      folderDetail: "Folder",
      copiedNote: "Will be copied into the workspace's .ersa folder",
      removeLabel: "Remove {name}",
      pastedName: "Pasted image",
      // A pasted image shown as its preview, named to assistive technology by its name and size: "Pasted image, 84 KB".
      previewLabel: "{name}, {detail}",
      pastedTooLargeError: "This image is larger than 10 MB, the most Ersa sends in one message.",
      pastedUnreadableError: "Ersa couldn't read this image.",
      togetherTooLargeError: "With the images before it, this is more than 10 MB, the most Ersa sends in one message.",
    },
  },
  newSession: {
    // The new-session screen's name for assistive technology, and the wordmark above its composer.
    name: "New session",
    wordmark: "Ersa",
    // The project has no folder of its own that a session could run in.
    noWorkspaceError: "Ersa can't start a session in this project. Choose another project.",
    // Names the screen when it fails to draw: "The new-session screen couldn't be shown.".
    boundaryName: "The new-session screen",
  },
  sessionControls: {
    // The row's name for assistive technology, and each chip's: what it sets.
    name: "Session controls",
    hostLabel: "Host",
    projectLabel: "Project",
    backendLabel: "Backend",
    modelLabel: "Model",
    effortLabel: "Effort",
    permissionModeLabel: "Permission mode",
    // The host chip's name for the host Ersa runs on.
    localHostLabel: "Local",
    // A host in the host chip's list that has no project to start a session in.
    noProjectsStatus: "No projects",
    // A project in the project chip's list (docs/design/COMPOSER.md, The project list): its kind, a git
    // repository or any other folder, and the action that ends the list.
    project: {
      withGitKindLabel: "Git",
      withoutGitKindLabel: "Folder",
      addProjectButton: "Add project…",
      // The keys that choose Add project from anywhere on the new-session screen.
      addProjectShortcutLabel: "Ctrl+O",
      // The project chip while the local host has no project: choosing it, or sending, opens the folder dialog.
      chooseFolderButton: "Choose a folder",
    },
    // The Worktree checkbox for a project Ersa can make worktrees for (issue 412): checked, the session runs in a new
    // isolated workspace made from the repository's default branch; unchecked, in the project's own folder. The
    // description is its tooltip and what assistive technology hears after the name.
    worktree: {
      label: "Worktree",
      description: "The session works in an isolated copy of the repository.",
    },
    // The effort chip's value with no level chosen (docs/design/COMPOSER.md, The session controls): the backend's own
    // effort, and the row that goes back to it; and what it reads for a model that takes no effort.
    effort: {
      defaultLabel: "Default",
      noneLabel: "None",
    },
    // A running session's change that Core refused, said on the status line before Core's reason until the user sends
    // or opens a chip (FLOW-NEW-SESSION-R62).
    change: {
      modelError: "Ersa can't change the model.",
      effortError: "Ersa can't change the effort.",
      permissionModeError: "Ersa can't change the permission mode.",
    },
    // The backend chip when the host could not list its backends (FLOW-NEW-SESSION-R11), the status line giving why;
    // and, in the chip's list, a backend in `error`.
    detectionFailedStatus: "Detection failed",
    // A `missing` backend in the chip's list (FLOW-NEW-SESSION-R52): Ersa didn't find it where it looked.
    notFoundStatus: "Not found",
    // A backend in the backend button's list that is installed and reports that it isn't signed in; it can be
    // chosen to show its sign-in note (FLOW-SIGN-IN-R22).
    signedOutStatus: "Signed out",
    // The backend chip when the host lists none that can run, and while its backends are detected (R07, R23).
    noBackendStatus: "No backend",
    detectingBackendsProgress: "Detecting backends…",
    // The context ring's name and tooltip, in the session controls and on a tile; its readout for a share under 1 percent.
    contextRing: {
      unreportedLabel: "Context isn't reported yet",
      usedLabel: "Context: {percent} percent used",
      underOneLabel: "Context: less than 1 percent used",
      // A usage window the session controls' ring reads or lists, by the name its backend's events give it.
      windowUsedLabel: "{label}: {percent} percent used",
      // When a usage window resets, after it in the ring's list, as Claude Desktop's plan usage limits word it: a
      // weekday and time ("Wed 2:00 PM") a day or more away, else the time left.
      resetsAtLabel: "Resets {when}",
      resetsInHoursMinutesLabel: "Resets in {hours} hr {minutes} min",
      resetsInHoursLabel: "Resets in {hours} hr",
      resetsInMinutesLabel: "Resets in {minutes} min",
      // Given 1 as `percent`: the figure stays out of the copy so the token check reads no raw percentage here.
      underOneReadout: "<{percent}%",
    },
  },
  // The settings page (LAY-SHELL, The settings page; docs/design/SETTINGS.md).
  settings: {
    settingsHeading: "Settings",
    // The page's Close, an icon button at its top: its accessible name and tooltip.
    closeButton: "Close",
    // The section names, for assistive technology.
    sectionsLabel: "Settings sections",
    // Names the page when it fails to draw: "The settings page couldn't be shown.".
    boundaryName: "The settings page",
    // A setting's chip while the settings are being read.
    loadingProgress: "Loading…",
    // Beneath a setting whose value can't be read, before the reason.
    readError: "This setting can't be read.",
    // Beneath a setting Ersa couldn't change, before the reason; the chip shows the value in force again.
    changeError: "This setting wasn't changed.",
    // Storage (FLOW-CLEAN-UP, Storage).
    storage: {
      storageHeading: "Storage",
      // Archive inactive sessions (FLOW-CLEAN-UP, step 4; R15). The words must not promise that every idle session is
      // archived: a running one never is, nor a pinned or unread one.
      archiveInactiveLabel: "Archive inactive sessions",
      archiveInactiveDescription: "Archive a session, as Archive does, once it has had no activity for this long. Running, pinned, and unread sessions are never archived.",
      archiveNeverLabel: "Never",
      // A choice of days in a Storage setting's chip.
      daysLabel: { one: "{count} day", other: "{count} days" },
      // Clean up (FLOW-CLEAN-UP, steps 5 to 7; R16 to R19, R28, R29; docs/design/SETTINGS.md, Clean up).
      cleanUp: {
        // The setting whose days choose which sessions count as inactive; 30, 60 or 90, as Claude Desktop's.
        inactiveLabel: "Clean up inactive sessions",
        inactiveDescription: "List the folders and branches Ersa no longer needs, with those of sessions inactive this long. Nothing is removed until you choose Clean up.",
        // The list, for assistive technology.
        listLabel: "Clean up list",
        // While the list is read, and beside an item until it is checked (R19).
        checkingProgress: "Checking…",
        nothingEmpty: "Nothing to clean up. Folders and branches Ersa no longer needs appear here.",
        // The list can't be read, before the reason (R19).
        listError: "The clean-up list can't be read.",
        // A project whose branches and folders Core couldn't look through, before the reason.
        unreadError: "Ersa couldn't look for branches and folders in {project}.",
        // The groups, in the order the brief lists them (FLOW-CLEAN-UP, step 5).
        workspaceHeading: "Inactive and kept sessions",
        leftoverHeading: "Leftover workspaces",
        branchHeading: "Unused branches",
        folderHeading: "Folders Ersa can't identify",
        // What removing an item loses (R16, R28, R29).
        nothingLostDetail: "Nothing is lost.",
        mergedDetail: "Its changes are already in the base branch.",
        lossDetail: "Removing it loses {parts} for good.",
        changedFilesPart: { one: "{count} changed file", other: "{count} changed files" },
        commitsPart: { one: "{count} commit that exists nowhere else", other: "{count} commits that exist nowhere else" },
        unrecordedDetail: "Commits made here can't be counted, and go with it.",
        repositoryDetail: "Its folder holds a repository of its own, which goes with the folder and doesn't come back with it.",
        unfinishedDetail: "Ersa couldn't finish looking through this folder, so it can't say how big it is or whether anything inside it changed.",
        folderDetail: "Ersa can't count what removing it loses.",
        // An item Core couldn't check, before the reason (R19).
        inspectError: "Ersa can't count what's in it.",
        // Beneath the list: how many are ticked, and the button that asks first.
        chosenLabel: { one: "{count} item chosen", other: "{count} items chosen" },
        cleanUpButton: "Clean up…",
        // The question (R17, R28, R29). The title names what goes: "Clean up 3 folders and 2 branches?".
        questionTitle: "Clean up {parts}?",
        foldersPart: { one: "{count} folder", other: "{count} folders" },
        branchesPart: { one: "{count} branch", other: "{count} branches" },
        freesDetail: "This frees {size}.",
        keepsDetail: "Sessions whose folders go keep their conversations and branches.",
        lostDetail: "You lose {parts} for good.",
        unrecordedQuestion: { one: "Commits in 1 of the folders can't be counted, and are lost too.", other: "Commits in {count} of the folders can't be counted, and are lost too." },
        repositoriesDetail: {
          one: "1 of the folders holds a repository of its own, which goes with it.",
          other: "{count} of the folders hold a repository of their own, which go with them.",
        },
        unfinishedQuestion: {
          one: "Ersa couldn't finish looking through 1 of the folders, so the space freed leaves it out.",
          other: "Ersa couldn't finish looking through {count} of the folders, so the space freed leaves them out.",
        },
        folderQuestion: { one: "Ersa can't count what 1 of the folders holds.", other: "Ersa can't count what {count} of the folders hold." },
        cancelButton: "Cancel",
        confirmButton: "Clean up",
        // When anything chosen holds unsaved work, or is a folder Ersa can't identify (FLOW-CLEAN-UP, step 6).
        discardButton: "Discard and clean up",
        // While the items are removed one at a time (R18): the count of those done, and Stop after the current one.
        removedProgress: "Removed {done} of {count}…",
        stopButton: "Stop",
        stoppingProgress: "Stopping…",
        // When it ends, above the list (R18).
        resultDetail: { one: "Removed {removed} of 1 item.", other: "Removed {removed} of {count} items." },
        stoppedDetail: "Stopped before the rest.",
        notRemovedError: "Couldn't remove {name}.",
        // An item that changed after it was checked: Core removed nothing of it, and the list shows it as it is now.
        changedReason: "It changed since it was checked, so nothing of it was removed.",
      },
    },
  },
  // The Resume list (FLOW-RESUME-SESSION, steps 5 and 6; R34, R35; docs/design/RAIL.md, The Resume list). What a
  // person reads here is resuming: never sessions outside Ersa, importing or bringing in.
  resumeList: {
    resumeHeading: "Resume a session",
    // The search field's name, for what it searches.
    searchLabel: "Search sessions to resume",
    cancelButton: "Cancel",
    loadingProgress: "Finding sessions to resume…",
    readError: "Ersa can't find sessions to resume.",
    // Some folders could not be read: the list holds what was read (R34).
    incompleteNote: "Some sessions may be missing, because Ersa couldn't read every folder.",
    noneEmpty: "No sessions to resume. Sessions you run in a backend's own app in one of your projects show here.",
    // A choice refused (R35), led by this, with the reason beneath.
    resumeError: "Ersa can't resume this session.",
    // Why, for the refusals Ersa knows; any other is said in Core's own words.
    folderUnreadReason: "Ersa couldn't read its folder in time. Try again in a moment.",
    goneReason: "It's no longer in its project.",
    busyReason: "Its folder is busy. Try again once the work there is done.",
    notReadyReason: "Its folder isn't ready. Try again in a moment.",
    // Names the list when it fails to draw: "The list of sessions to resume couldn't be shown.".
    boundaryName: "The list of sessions to resume",
  },
  // The title bar across the window's top (LAY-SHELL, The title bar; CMP-TITLE-BAR).
  titleBar: {
    // The window buttons' accessible names (CMP-TITLE-BAR, Accessibility), and their tooltips, which are Windows' own
    // buttons' words (docs/design/TITLE-BAR.md, The window buttons), in sentence case: Windows' Restore says "Restore down".
    minimizeButton: "Minimize",
    maximizeButton: "Maximize",
    restoreButton: "Restore",
    restoreTipButton: "Restore down",
    closeButton: "Close",
    // The Menu button's accessible name and tooltip, and Ersa's menu: File and View and their items (LAY-SHELL, The
    // title bar), with the keys that do the same as Claude Desktop names them (CMP-TITLE-BAR, Content).
    menuButton: "Menu",
    fileButton: "File",
    viewButton: "View",
    newSessionButton: "New session",
    newSessionKey: "Ctrl+N",
    // Shows the Resume list; its words are the list's heading's (FLOW-RESUME-SESSION).
    resumeButton: "Resume a session",
    settingsButton: "Settings",
    settingsKey: "Ctrl+,",
    closeWindowButton: "Close window",
    quitButton: "Quit",
  },
  // The workbench at the window's right (LAY-SHELL, The workbench; docs/design/WORKBENCH.md).
  workbench: {
    // The View menu's item that opens and closes it (FLOW-READ-RAW-LOG, step 1).
    developerPaneButton: "Developer pane",
    // The edge beside the transcript, for assistive technology.
    resizeLabel: "Resize workbench",
    // The pane's Close, an icon button: its accessible name and tooltip.
    closeButton: "Close",
  },
  // The developer pane (FLOW-READ-RAW-LOG).
  developer: {
    // The pane's name, in its head.
    nameHeading: "Developer",
    // Why a read of the raw log failed when Core's answer can't be read (FLOW-READ-RAW-LOG-R15).
    unreadableReason: "Ersa got a raw log it can't read.",
    // The list of raw log lines, for assistive technology (FLOW-READ-RAW-LOG-R03).
    listLabel: "Raw log",
    // A row's direction, heard in place of its arrow, with the backend's own label (R03).
    fromBackendLabel: "From {backend}",
    toBackendLabel: "To {backend}",
    // The list's first row when lines before the first listed are no longer held (R09).
    earlierGoneDetail: "Earlier lines are no longer held.",
    // Floats over the list's foot once the user scrolls away from the end (R07): its words, the count of lines that
    // arrived since in a quieter tone, and its accessible name, which starts with the words it shows.
    jumpButton: "Jump to latest",
    newLinesStatus: "{count} new",
    jumpLabel: { one: "Jump to latest, {count} new line", other: "Jump to latest, {count} new lines" },
    // What the list says when it has nothing to list (R14).
    noSessionEmpty: "No session is open. Choose a session to see its raw log.",
    noLinesEmpty: "No lines yet. Lines appear here while the session runs.",
    readingProgress: "Reading…",
    // The problem line over the list when a read fails, followed by the reason (R15).
    unreadableError: "Ersa can't read the raw log. It's trying again.",
    // The toolbar's filter field: its placeholder and accessible name (R12), and the count beside it while it holds text.
    filterLabel: "Filter lines",
    filterCountDetail: "{shown} of {total}",
    // What the list says when the filter's text is in no line (R14).
    noMatchEmpty: "No lines contain that text.",
    // The detail beneath the list (R10): Copy's accessible name and tooltip, then the icon button that closes it.
    copyLineButton: "Copy line",
    closeLineButton: "Close line",
    // The detail of a line Core cut, above its start (R11).
    cutNote: "This line is {size}. Its first 256 KB are shown.",
    // The toolbar's button that opens the diagnostic log's file in the system's app for it (R13); why it is
    // unavailable in a debug build attached to a labeled endpoint, its tooltip; and the problem line when it couldn't
    // open the file, followed by the reason.
    openLogButton: "Open diagnostic log",
    openLogUnavailableReason: "This build is attached to {label}, so it has no diagnostic log to open.",
    openLogError: "Ersa couldn't open the diagnostic log.",
  },
  // The quit question (FLOW-CLOSE-AND-QUIT-R04).
  quit: {
    title: "Quit Ersa?",
    // How many sessions would stop. {number} is the count set as a readout.
    busyDetail: {
      one: "{number} session is working or waiting for you, and will stop. Closing the window instead keeps it running.",
      other: "{number} sessions are working or waiting for you, and will stop. Closing the window instead keeps them running.",
    },
    uncountedError: "Ersa couldn't count the sessions. Any session working or waiting for you will stop. Closing the window instead keeps them running.",
    quitButton: "Quit",
    quittingProgress: "Quitting…",
    cancelButton: "Cancel",
    // Followed by the reason.
    failedError: "Ersa didn't quit.",
  },
  trust: {
    // A project the user has not trusted, on its heading in the rail and in the project chip's list.
    notTrustedStatus: "Not trusted",
    // The trust question (ADR 0028), asked when a folder becomes a project and when the user trusts one later. It reads
    // like the Claude Code CLI's folder-trust prompt: the safety check and what agents can do there
    // (FLOW-NEW-SESSION-R24), answered by Cancel or Trust (R25).
    question: {
      title: "Trust {name}?",
      safetyDetail:
        "Is this a project you created or one you trust, like your own code, a well-known open source project, or work from your team? If not, review what's in this folder first.",
      agentsDetail: "Agents will be able to read, edit, and run files here.",
      trustButton: "Trust",
      cancelButton: "Cancel",
    },
  },
  // How more than one area writes a value, as `errors` holds errors more than one area shows: a size, as an
  // attachment's detail, Clean up and the raw log's detail give one.
  format: {
    bytesDetail: { one: "{count} byte", other: "{count} bytes" },
    kilobytesDetail: "{size} KB",
    megabytesDetail: "{size} MB",
    gigabytesDetail: "{size} GB",
    // A count of tokens (CONTENT.md): as it is under 1,000, then "1.2k tokens", "48k tokens", "1.3M tokens".
    tokensDetail: { one: "{count} token", other: "{count} tokens" },
    thousandsTokensDetail: "{amount}k tokens",
    millionsTokensDetail: "{amount}M tokens",
  },
  // Errors more than one area shows.
  errors: {
    // In place of a part of the window that failed to draw, followed by the reason. {what} is that part's name.
    notShownError: "{what} couldn't be shown.",
    // Why Core refused a request, by the refusal's reason (PROTO-CORE-API, Errors), wherever the refusal is shown:
    // beneath a tile or row, after its lead, or on the composer's status line.
    refusal: {
      sessionBusyError: "This session is busy. Stop it or let it finish, then try again.",
      sessionDeletingError: "This session is being deleted. If it's still here, delete it again.",
      sessionArchivedError: "This session is archived. Resume it to send a message.",
      sessionNotRunningError: "This session isn't running. Resume it, then try again.",
      sendInProgressError: "A message is already on its way to this session from another window. Try again once it's sent.",
      sendStoppedError: "You stopped this message before it was sent.",
      backendUnnamedError: "This session is still starting. Try again in a moment.",
      recordGoneError: "The backend no longer has a record of this session. Start a new session to go on.",
      // {ids}: the processes that have the session open, as "4242" or "4242, 4343".
      openElsewhereError: {
        one: "This session is open in another program, process {ids}. Close it there, then try again.",
        other: "This session is open in other programs, processes {ids}. Close them there, then try again.",
      },
      // The same, when the processes can't be named.
      openElsewhereUnnamedError: "This session is open in another program. Close it there, then try again.",
      openUnknownError: "Ersa can't tell whether another program has this session open. Close any that might, then try again.",
      noFinishedReplyError: "This session can be forked once a reply finishes.",
      backendCannotForkError: "This session's backend can't fork sessions. Updating the backend may help.",
      // A session whose folder was deleted or moved, or whose workspace was removed. It keeps its history and its place,
      // and Core checks the folder again on each try (FLOW-RESUME-SESSION-R23).
      folderGoneError: "This session's folder no longer exists. Put the folder back, then try again.",
      // A put-away workspace whose folder can't come back (FLOW-CLEAN-UP-R04): the branch, or the commit when it was on
      // none, that it had checked out is gone, so nothing can bring it back; or another folder has the branch checked out, which the user can change.
      branchGoneError: "The branch or commit this session's folder had checked out no longer exists, so the folder can't be put back. Start a new session to go on.",
      branchInUseError: "This session's branch is checked out in another folder. Switch that folder to another branch, then try again.",
    },
  },
} as const satisfies Section;
