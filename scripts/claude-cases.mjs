// The Claude Code fixture set: every case scripts/record-claude-all.mjs
// records against the installed CLI, in order, and every committed
// recording no case records again, with why.
//
// A case is { name, recorder, args, from }:
//   name      the fixture's name without its number (a --pair run writes
//             <name>-a and <name>-b; a sign-in ending writes
//             sign-in-<ending> and the files beside it)
//   recorder  session, sign-in or structure: scripts/record-claude-<recorder>.mjs
//   args      the recorder's arguments after the name. {cwd:<case>} and
//             {id:<case>} are an earlier case's scratch folder and session
//             id, which that case keeps for the later ones; {worktree:<case>}
//             is a new git worktree of that folder.
//   from      the committed recording it records again, or `new:` and why.
// Messages are the recorded ones, word for word (each recording's meta file).

// The 8x8 pictures the attachment cases sent (2.1.316/07-attachments, 54-...).
const RED_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO4o6GBFTEMLQkAe3tLAfuiUfAAAAAASUVORK5CYII=";
const BLUE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEElEQVR4nGNgYPiPAw0pCQCpcD/BFMrqcwAAAABJRU5ErkJggg==";
const image = (data) => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
const text = (t) => ({ type: "text", text: t });
const content = (blocks) => `content:${JSON.stringify(blocks)}`;
const control = (request) => `control:${JSON.stringify(request)}`;
const rename = (title) => control({ subtype: "rename_session", title, source: "host", session_id: "$SESSION_ID" });

const ESSAY = "Write an essay of about 400 words on the history of lighthouses. Do not use any tools.";
const READ_THREE_TIMES = "Use the Read tool to read README.md. After that, read it again with the Read tool. After that, read it a third time with the Read tool. Do these one at a time, one tool call per reply, then say done.";
const TWO_TOOLS = (ms) => `In one message, make two tool calls in parallel: first a Bash call that runs exactly this command: node -e "setTimeout(() => {}, ${ms})", and second a Read of README.md. Then reply with the single word: done`;
const session = (name, from, ...args) => ({ name, recorder: "session", args, from });

export const CASES = [
  // A session, then a resume of it in its folder.
  session("session-tools", "2.1.316/00-session-tools", "Reply with exactly one word: hello", "Use the Bash tool to run exactly this command: echo probe > probe.txt. Then reply with just: done", "Use the Read tool to read README.md, then reply with its first word only."),
  session("session-resume", "2.1.316/01-session-resume", "--cwd", "{cwd:session-tools}", "--resume", "{id:session-tools}", "/rename Probe session", "What word did you write to probe.txt? Reply with just that word."),
  session("parallel-tools", "2.1.316/02-parallel-tools", "In one message, make two Read tool calls in parallel: one for README.md and one for NOTES.md. Then reply with the first word of each file, separated by a space."),
  session("parallel-tools-second-finishes-first", "new: two tools in one message, the second finishing first (#751, from #838 and #753)", TWO_TOOLS(5000)),
  session("parallel-tools-interrupt-between-results", "new: two tools in one message, interrupted between their results (#751, from #838 and #753)", `nowait:${TWO_TOOLS(20000)}`, 'until:"type":"tool_result"', control({ subtype: "interrupt" })),
  session("local-command", "2.1.316/03-local-command", "/rename Local probe"),
  session("session-rename", "2.1.316/03-session-rename", "Reply with the single word: ok", rename("Renamed live by Ersa"), "Reply with the single word: done"),
  session("workspace-trust", "2.1.316/03-workspace-trust", "--trust"),
  session("invocation-without-print", "2.1.316/06-invocation-without-print", "Reply with the single word OK."),
  session("attachments", "2.1.316/07-attachments",
    content([text("What colour is the attached image? Then say which attachment paths you were given. Do not open or read them, and do not use any tools."), image(RED_PNG), text("<ersa-attachments>\nfile: notes/todo.md\nfolder: src\n</ersa-attachments>")]),
    content([text("<ersa-attachments>\nfile: README.md\n</ersa-attachments>")])),
  session("interrupt-during-text", "new: 2.1.316/07-stream-interrupt's case with Ersa's command line", `nowait:Write a long, detailed essay of about 1500 words on the history of lighthouses. Do not use any tools.`, "until:text_delta", control({ subtype: "interrupt" })),
  session("session-id-rename", "2.1.316/09-session-id-rename", "--session-id", rename("Named before the first message"), "Reply with the single word: ok"),
  // An original and its forks, in its folder; the last two cut it first.
  session("fork-original", "2.1.316/13-fork-original", "--session-id", "Read README.md with the Read tool, then reply with the single word: done"),
  session("fork-session", "2.1.316/14-fork-session", "--cwd", "{cwd:fork-original}", "--resume", "{id:fork-original}", "--fork-session", "Reply with the single word: forked"),
  session("fork-named-no-message", "2.1.316/15-fork-named-no-message", "--cwd", "{cwd:fork-original}", "--resume", "{id:fork-original}", "--fork-session", "--session-id", rename("Named fork")),
  session("fork-named-before-first-message", "2.1.316/16-fork-named-before-first-message", "--cwd", "{cwd:fork-original}", "--resume", "{id:fork-original}", "--fork-session", "--session-id", rename("Named fork"), "Reply with the single word: named"),
  session("fork-record-ends-at-tool-use", "2.1.316/17-fork-record-ends-at-tool-use", "--cwd", "{cwd:fork-original}", "--resume", "{id:fork-original}", "--fork-session", "--cut-original", "tool-use", "Reply with the single word: cut"),
  session("fork-record-ends-at-prompt", "2.1.316/18-fork-record-ends-at-prompt", "--cwd", "{cwd:fork-original}", "--resume", "{id:fork-original}", "--fork-session", "--cut-original", "prompt", "Reply with the single word: prompt"),
  // A titled original, then a fork of it.
  session("fork-of-titled-original", "new: the original 2.1.316/19-fork-of-titled forked, which no recording kept", "--session-id", rename("Titled original"), "Reply with the single word: titled"),
  session("fork-of-titled", "2.1.316/19-fork-of-titled", "--cwd", "{cwd:fork-of-titled-original}", "--resume", "{id:fork-of-titled-original}", "--fork-session", "Reply with the single word: forked"),
  // An original, then a fork of it into a git worktree of its folder.
  session("fork-of-worktree-original", "2.1.316/20-fork-of-worktree-original", "--session-id", rename("Titled original"), "Reply with the single word: titled"),
  session("fork-into-worktree-renamed", "2.1.316/21-fork-into-worktree-renamed", "--cwd", "{worktree:fork-of-worktree-original}", "--resume", "{id:fork-of-worktree-original}", "--fork-session", "--original-cwd", "{cwd:fork-of-worktree-original}", "--session-id", rename("Titled original (fork)"), "Reply with the single word: renamed"),
  session("message-during-turn", "2.1.316/22-message-during-turn", `nowait:${ESSAY}`, "until:text_delta", "nowait:Now reply with the single word: second"),
  session("mode-change-while-waiting", "2.1.316/23-mode-change-while-waiting", `nowait:${ESSAY}`, "until:text_delta", "nowait:Now reply with the single word: second", control({ subtype: "set_permission_mode", mode: "acceptEdits" })),
  session("interrupt-with-waiting", "2.1.316/24-interrupt-with-waiting", `nowait:${ESSAY}`, "until:text_delta", "nowait:Now reply with the single word: second", control({ subtype: "interrupt" })),
  session("controls-between-turns", "2.1.316/25-controls-between-turns", "Reply with the single word: first", control({ subtype: "set_model", model: "haiku" }), control({ subtype: "set_permission_mode", mode: "acceptEdits" }), control({ subtype: "apply_flag_settings", settings: { effortLevel: "low" } }), "Reply with the single word: second"),
  session("controls-during-turn", "2.1.316/26-controls-during-turn", "nowait:Use the Read tool to read README.md. After that, use the Edit tool to append the line 'Edited.' to NOTES.md. After that, read NOTES.md again with the Read tool. Do these one at a time, one tool call per reply, then say done.", 'until:"type":"tool_use"', control({ subtype: "set_model", model: "haiku" }), control({ subtype: "set_permission_mode", mode: "acceptEdits" }), control({ subtype: "apply_flag_settings", settings: { effortLevel: "low" } }), "Reply with the single word: second"),
  session("compact-between-turns", "2.1.316/27-compact-between-turns", "Reply with the single word: first", "/compact", "Reply with the single word: second"),
  // A session, then a resume of it ("while open": while Ersa shows it).
  session("resume-original", "2.1.316/28-resume-original", "--session-id", "Reply with only the word one."),
  session("resume-while-open", "2.1.316/29-resume-while-open", "--cwd", "{cwd:resume-original}", "--resume", "{id:resume-original}", "Reply with only the word two."),
  session("tool-edit", "2.1.316/28-tool-edit", "Use the Edit tool once to replace the text 'Notes for the scratch repository.' with 'Notes, edited.' in NOTES.md. Make exactly that one tool call, then say done."),
  session("tool-write", "2.1.316/29-tool-write", "Use the Write tool once to create a new file hello.txt containing the two lines 'Hello' and 'World'. Make exactly that one tool call, then say done."),
  session("tool-notebook-edit", "2.1.316/30-tool-notebook-edit", "Use the Write tool to create nb.ipynb as a minimal valid Jupyter notebook (nbformat 4) with one code cell whose id is 'c1' and source is print(1). Then use the NotebookEdit tool once to replace that cell's source with print(2). Then say done."),
  session("tool-grep", "2.1.316/31-tool-grep", "Use the Grep tool once to search for the pattern 'scratch' in this repository. Make exactly that one tool call, then say done."),
  session("tool-glob", "2.1.316/32-tool-glob", "Use the Glob tool once with the pattern '*.md'. Make exactly that one tool call, then say done."),
  session("tool-web-search", "2.1.316/33-tool-web-search", "Use the WebSearch tool once to search for 'Tauri 2 release notes'. Make exactly that one tool call, then reply with one short sentence."),
  session("tool-agent", "2.1.316/34-tool-agent", "Use the Task tool once to start a subagent with the description 'Count files' and the prompt 'Use the Glob tool with the pattern * and reply with how many files you found.' Then reply with its answer."),
  session("tool-powershell", "2.1.316/35-tool-powershell", "Use the PowerShell tool once to run the command: Get-ChildItem -Name. Make exactly that one tool call, then say done."),
  session("tool-edit-replace-all", "2.1.316/36-tool-edit-replace-all", "Use the Edit tool once, with replace_all set to true, to replace every occurrence of the word 'scratch' with 'draft' in NOTES.md. Make exactly that one tool call, then say done."),
  session("bare-mode", "2.1.316/37-bare-mode", "--bare", "Reply with the single word OK."),
  session("signed-out-no-auto-memory", "2.1.316/38-signed-out-no-auto-memory", "--signed-out", "--settings", '{"autoMemoryEnabled":false}', "Reply with the single word OK."),
  session("session-title", "2.1.316/43-session-title", "--session-id", "nowait:Why is the sky blue? Answer in one sentence.", control({ subtype: "generate_session_title", description: "Why is the sky blue? Answer in one sentence.", persist: true }), "And why are sunsets red? One sentence."),
  // Context usage, then on a resume of the same session.
  session("context-usage", "2.1.316/44-context-usage", "--session-id", control({ subtype: "get_context_usage" }), "Reply with the single word: first", control({ subtype: "get_context_usage" }), control({ subtype: "set_model", model: "haiku" }), control({ subtype: "get_context_usage" }), "/compact", control({ subtype: "get_context_usage" })),
  session("context-usage-resumed", "2.1.316/45-context-usage-resumed", "--cwd", "{cwd:context-usage}", "--resume", "{id:context-usage}", control({ subtype: "get_context_usage" }), "Reply with the single word: third", control({ subtype: "get_context_usage" })),
  session("context-usage-during-compact", "2.1.316/46-context-usage-during-compact", "--session-id", "Reply with the single word: first", "nowait:/compact", "until:compact_boundary", control({ subtype: "get_context_usage" })),
  session("replay-message-during-tool-turn", "2.1.316/52-replay-message-during-tool-turn", `nowait:${READ_THREE_TIMES}`, 'until:"type":"tool_use"', "nowait:Now reply with the single word: second"),
  session("replay-two-messages-during-turn", "2.1.316/53-replay-two-messages-during-turn", `nowait:${ESSAY}`, "until:text_delta", "nowait:Now reply with the single word: second", "sleep:500", "nowait:Now reply with the single word: third"),
  session("replay-attachments-during-tool-turn", "2.1.316/54-replay-attachments-during-tool-turn", `nowait:${READ_THREE_TIMES}`, 'until:"type":"tool_use"', `nowait:${content([text("Now reply with one word: the color of the attached image."), image(BLUE_PNG), text("<ersa-attachments>\nfile: README.md\n</ersa-attachments>")])}`),
  session("probe-get-settings", "2.1.316/55-probe-get-settings and 2.1.330/00-probe-get-settings", "--session-id", control({ subtype: "get_settings" })),
  session("probe-key-in-environment", "2.1.330/01-probe-key-in-environment", "--signed-out", "--env", "ANTHROPIC_API_KEY=placeholder-that-is-not-a-key", control({ subtype: "get_settings" })),
  session("brief-user-message", "2.1.330/02-brief-user-message", "--brief", "Use your tool for sending the user a message to tell the user: The scratch repository has three files. Then end your turn.", "With that same tool, send the user the file picture.png from this folder as an attachment, if the tool takes attachments. Then end your turn.", "With that same tool, ask the user which colour they prefer, red or blue. Then end your turn and wait for the answer.", "Blue."),
  session("summarize-notes-brief", "2.1.330/03-summarize-notes-brief", "--brief", "Summarize NOTES.md in one sentence."),
  session("summarize-notes", "2.1.330/04-summarize-notes", "Summarize NOTES.md in one sentence."),
  session("read-image", "2.1.330/05-read-image", "Read the file picture.png in this folder with the Read tool, then say in a few words what you see."),
  session("pair-messaging", "2.1.330/06-pair-messaging-a and -b", "--pair",
    'a:Call the ListAgents tool once. Then call the SendMessage tool exactly once, with to set to exactly $NAME_B and message set to "Hello from A". Never message any other session, and do not repeat any name from the listing in your reply except $NAME_B. Then end your turn.',
    'b:until:"type":"result"',
    'a:nowait:Run the Bash command "sleep 25" once, then say done in one word.',
    'a:until:"name":"Bash"',
    'b:Call the SendMessage tool exactly once, with to set to exactly $NAME_A and message set to "Reply from B". Never message any other session. Then end your turn.',
    'a:until:"type":"result"'),
  session("pair-message-mid-turn", "2.1.330/07-pair-message-mid-turn-a and -b", "--pair",
    'a:nowait:Run this Bash command once: node -e "setTimeout(() => {}, 20000)" and then say done in one word.',
    'a:until:"name":"Bash"',
    'b:Call the ListAgents tool once. Then call the SendMessage tool exactly once, with to set to exactly $NAME_A and message set to "Hello from B". Never message any other session, and do not repeat any name from the listing in your reply except $NAME_A. Then end your turn.',
    'a:until:"type":"result"'),
  session("pair-held-message", "2.1.330/08-pair-held-message-a and -b", "--pair", "--mode-a", "bypassPermissions",
    'a:Call the SendMessage tool exactly once, with to set to exactly $NAME_B and message set to "Hello from A in bypass mode". Never message any other session. Call no other tool. Then end your turn.'),
  session("mcp-server-start", "2.1.330/09-mcp-server-start", "--mcp", "Reply with the single word: ready."),
  session("mcp-tool-calls", "2.1.330/10-mcp-tool-calls", "--mcp", 'Call the mcp__ersa__echo tool once, with the text "hello", then reply with what it returned.', "Call the mcp__ersa__picture tool once, then say in a few words what the picture shows.", "Call the mcp__ersa__fail tool once, then reply with what it said."),
  session("mcp-slow-call", "2.1.330/11-mcp-slow-call", "--mcp", "--mcp-delay", "60000,300000,600000", "Call the mcp__ersa__slow tool once and wait for its answer, then reply with what it returned.", "Call the mcp__ersa__slow tool once more and wait for its answer, then reply with what it returned.", "nowait:Call the mcp__ersa__slow tool once more and wait for its answer.", 'until:"method":"tools/call"', "sleep:5000", control({ subtype: "interrupt" })),
  // A subagent started in the background, and one told to hand back with SubagentHandback (handback-notes-2026-12-15.txt).
  session("tool-agent-background", "2.1.330/60-tool-agent-background", "--model", "haiku", "Use the Agent tool once with run_in_background set to true, the description 'Count files', and the prompt 'Use the Glob tool with the pattern * and reply with how many files you found.' Do not wait for it: end your turn right after starting it. When its report reaches you, reply with its answer.", "until:Subagent hand-back", "sleep:30000"),
  session("tool-agent-handback", "2.1.330/61-tool-agent-handback", "--model", "haiku", "Use the Agent tool once with run_in_background set to true, the description 'Count files', and the prompt 'Use the Glob tool with the pattern * and count the files. Deliver your report by calling your SubagentHandback tool. If you have no tool by that name, end with the report as your final reply and add the words: no SubagentHandback tool.' Do not wait for it: end your turn right after starting it. When its report reaches you, reply with its answer.", "until:task_notification", "sleep:30000"),

  // The sign-in endings that need no account and no person, each in a
  // scratch configuration signed in nowhere.
  ...["closed-after-cancel", "closed-while-waiting", "second-same-process", "second-other-process", "console-account", "key-in-environment"].map((ending) => ({
    name: `sign-in-${ending}`,
    recorder: "sign-in",
    args: ["--ending", ending],
    from: `2.1.330/sign-in/sign-in-${ending}`,
  })),

  // How a conversation's records are tied: signed out in a scratch
  // configuration, then signed in on the cheapest model.
  { name: "scratch-continued", recorder: "structure", args: ["--scratch"], from: "2.1.330/structure/00-scratch-continued" },
  { name: "scratch-signed-in", recorder: "structure", args: ["--scratch", "--signed-in"], from: "2.1.330/structure/02-scratch-signed-in" },
  { name: "scratch-compacted-by-itself", recorder: "structure", args: ["--scratch", "--signed-in", "--compacted-by-itself"], from: "new: a session the CLI compacts by itself, then resumed (#751, the owner's question about continued conversations)" },
];

// Committed recordings no case records again, by version and folder.
export const NOT_RECORDED = [
  { fixtures: ["2.1.316/question-answer", "2.1.316/question-interrupt", "2.1.316/question-deny"], why: "Each needs the host's own answer to AskUserQuestion (answers, an interrupt, a denial); the session recorder allows every tool as asked." },
  { fixtures: ["2.1.316/stream-interrupt"], why: "Recorded with a command line Ersa no longer runs (no initialize, no setting sources); interrupt-during-text records its case with Ersa's." },
  { fixtures: ["2.1.316/sign-in/sign-in-stopped", "2.1.330/sign-in/sign-in-stopped", "2.1.330/sign-in/sign-in-abandoned", "2.1.330/sign-in/sign-in-finished"], why: "A sign-in a person takes part in: it may open a sign-in page, and the finished one signs in." },
  { fixtures: ["2.1.330/structure/owner-project"], why: "The owner's own project's records, read in place: only he can choose to read them again." },
  { fixtures: ["2.1.330/structure/desktop-fork", "2.1.330/structure/desktop-suggested-task", "2.1.330/structure/desktop-fork-original"], why: "Records Claude Desktop made, which only the owner can make again." },
];

// The model every session case runs on, the cheapest (PROTO-CLAUDE-CODE-STREAM,
// Invocation: --model when the session names one).
export const SESSION_MODEL = "haiku";
