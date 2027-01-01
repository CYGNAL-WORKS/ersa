#!/usr/bin/env node
// Records Antigravity's Agent Client Protocol server (`agy acp`, newline-
// delimited JSON-RPC on stdio) playing one named scenario, as a protocol
// fixture for PROTO-ANTIGRAVITY-ACP (ADR 0055).
//
//   node scripts/record-antigravity.mjs <scenario> [--model <value>] [--out <dir>] [--keep] [--quiet-ms <ms>]
//
// A scenario (SCENARIOS, below) runs against one server process at a time in
// a new scratch folder: the opening (`initialize`, `session/new`, the
// cheapest model and lowest reasoning level the server lists), then its
// steps. A step is a prompt, a wait (for a message, or a time), a named
// method with its params, a change of the model, level or mode, every model
// the server lists set in turn, the deletion of the run's own conversation
// (`agy conversations clean`), a rename of one of its sessions by the CLI's
// own command, the end of the latest process alone by force, a look at which
// tool servers still run, another process (in the run's second folder
// where the step says), the removal of the scratch folder once every process
// has ended, or an answer to a permission request by the
// kind of option, or none at all until a later step gives one. A method the server's `initialize` answer does
// not offer is skipped, and the meta file says so; so is a prompt answered by
// a kind the run's latest permission request did not offer, which would
// spend its turn only to stop the run. A prompt marked
// `unanswered: "record"` that passes its deadline does not stop the run,
// since its silence is what is recorded: it is canceled, noted in the meta
// file, and its process ended if the cancel gets no answer either. A call
// marked `recordSilence` that gets no answer in its time is noted the same
// way and the run goes on; one marked `mayExit` also takes a server that
// ends instead of answering. Writes,
// under --out or
// else docs/briefs/protocol/fixtures/antigravity/<version>/:
//   <NN>-<scenario>.jsonl       every message both ways: { t, process, from, message }
//   <NN>-<scenario>.meta.json   the command line, the variables removed, the
//                               steps, the model, what was skipped, the
//                               permission requests denied, the prompts and
//                               calls left unanswered, each
//                               process's exit and stderr, the session list
//                               entries dropped, and the probe's commands
// A scenario with hooks also has, in the meta file, per hook event when it
// ran (before or after the load, or during which command) or `never`. One whose
// tool server keeps notes has them too (scripts/mcp-canned.mjs), and which of
// its servers still ran where a step looked.
// The version is the one the server names in its `initialize` answer.
// Method names are the protocol's pages' (agentclientprotocol.com, read
// 2026-12-16).
//
// The owner's word. The installed `agy` starts only when the owner set
// ERSA_OWNER_ALLOWS_REAL_ANTIGRAVITY to exactly 1 for the run; ERSA_AGY names
// a `.mjs` stand-in to run instead, which needs no word. The word is asked
// for before anything else, so a run without it starts nothing and makes
// nothing.
//
// The guard (guardOutgoing, guardIncoming). A permission request for a
// command no prompt of the run put in backticks, word for word, or whose
// call names a path outside the scratch folders or a tool server the
// scenario did not declare, is answered with its deny option (reject once,
// else reject always) and the run goes on; the meta file lists each, with
// the step in play and the call as the guard read it. A request that offers
// no deny option is cancelled, and the run stops. A run is also stopped, and
// writes nothing, when it would otherwise reach outside its scratch folder:
// a method it does not send (a sign-in, a sign-in method that takes a key, a
// sign-out among them), a session it did not create (a fork it made is its
// own; a session of an earlier run never is), a folder other than its own
// (the scratch folder, and the second one a fork or another process goes
// into), a
// tool server the scenario did not declare, a message for another session,
// or a tool call that ran unasked with a location outside it (by then the
// call has run: the guard stops the run and its writing, not the call).
// One session id of no one's may be resumed, and only resumed: one the run
// makes at random, to record what the server says of a session it does not
// know. From then on the server's updates for it pass; its requests do not.
// A call's path may also lie in agy's own folder for one of the run's
// sessions, <home>/.gemini/antigravity-cli/brain/<session id>/, where plan
// mode writes its plan unasked; the recorder itself never reads or writes
// there. Another session's folder there, and agy's other folders, are outside.
// The addresses the run's prompts linked are taken out of a path, whole,
// before it is checked for a `%NAME%` variable: an escaped space and a
// letter outside ASCII read as one.
// Beside `acp` it starts only `--version`, `login --status` and `conversations
// clean` with `--dry-run` or `--yes` and the whole id of one session the run
// made (guardCommand); the real deletion only when the dry run shows that
// conversation alone (cleanRefusal); `--conversation <id>` with streaming JSON
// in and out, given `/rename <title>` as its one message, from the run's empty
// second folder, for the whole id of a session the run made and a title its
// scenario fixes: a `/rename` the CLI does not take can go to the model as a
// message, so the cheapest model is named; and `--hub`, from the same folder,
// asked only to read a session the run made and to set such a title
// (scripts/antigravity-hub.mjs). Each needs the owner's word. What `clean` or a
// rename printed is written only when it shows no other conversation, whose
// title is the person's prompt; of the stream's opening event, which can list
// the person's own tools, only the plain values are; and of what the hub
// printed, which holds a token, nothing. What is not written, and a deletion that
// failed, the terminal and the meta file's skipped entries say.
// Every stop names on the terminal the step in play (stepLine); a prompt
// sent without waiting for it may run on into later steps, and be what
// caused it or a denial. A stop on a deadline waiting for an answer or an
// update also says what had arrived from that process (arrived), redacted.
// A stop on a tool call also names the call, as the
// server sent it: its kind, its title, the command the guard read or that it
// found none, rawInput's key names and the paths read from it. It declares no client capabilities, so the CLI does its own file
// and command work; any other request from the server is answered with
// JSON-RPC error -32601. The server's process gets this one's variables less
// the word and less every key, token or credential, so no sign-in by key
// rides in on the environment; `probe` gets only a minimal environment.
//
// Redaction. Every value under a key naming a tier or subscription becomes a
// placeholder of its type; a session list keeps only the run's own sessions
// and the meta file counts the entries dropped; then the shared redaction
// and its checks (scripts/redact.mjs, writeRecording) run on every file.

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, posix, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

import { HUB_TOKEN, askHub, freePort, guardHub, healthy } from "./antigravity-hub.mjs";
import { GIVEN, MCP_CANNED, answerMcp } from "./mcp-canned.mjs";
import { GIF, JPEG, WEBP, png } from "./pictures.mjs";
import { nextFixtureNumber, redact, scrubUserName, writeRecording } from "./redact.mjs";
import { eachLine, isStandIn, keepFolder, ownerWordRefusal, removeAtExit, removeFolder, removeScratch, scratchFolder, startProcess, stopTree, within } from "./recorder-process.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

// ---- The owner's word

export const WORD = {
  variable: "ERSA_OWNER_ALLOWS_REAL_ANTIGRAVITY",
  refusal:
    "not run: this starts the real Antigravity CLI, which runs only on the owner's word: ERSA_OWNER_ALLOWS_REAL_ANTIGRAVITY=1, set by him for one run. A stand-in named in ERSA_AGY (a .mjs script) needs no word.",
};
// The CLI the recorder names: ERSA_AGY, else `agy` on PATH.
export const namedAgy = () => process.env.ERSA_AGY || "agy";

// ---- Steps and scenarios

// A prompt to the run's session (or `session`, a `$` name), waited for
// unless `wait` is false. `answer` is how each permission request during it
// is answered: an option kind, or "none" to leave it waiting. A prompt with
// no `answer` expects none, and a request then stops the run.
// `text` may also be an array of content blocks. `in` sends a step to the
// run's process of that number (1, 2) rather than the latest started;
// `needs` skips a prompt when that `$` name has no value. `question` answers
// this prompt's questions (answerQuestion), else the scenario's `question`;
// `expect: "several"` notes when no question offered several choices;
// `unanswered: "record"` cancels it past its deadline and goes on
// (promptOrCancel), where any other prompt stops the run; `turnMs` is this
// turn's deadline where the usual one is too short; `cutOff` is one whose
// process a later step ends under it, so that no answer is owed.
const prompt = (text, { answer, session, wait = true, in: process, needs, question, expect, unanswered, turnMs, cutOff } = {}) => ({ step: "prompt", text, ...(answer && { answer }), ...(session && { session }), ...(process && { in: process }), ...(needs && { needs }), ...(question && { question }), ...(expect && { expect }), ...(unanswered && { unanswered }), ...(turnMs && { turnMs }), ...(cutOff && { cutOff }), wait });
// A wait for a session update of a kind, a request of a method (each since
// the latest prompt), or a time.
const waitFor = (what) => ({ step: "wait", ...what });
// A named method with its params, a notification when `notify` is set. In
// params, a string `$NAME` is the run's value of that name (`$SESSION`,
// `$FORK`, `$FOLDER` and its spellings, `$TOOL_SERVERS`). A method's answer
// holding a new session id stores it under `as`. With `mayFail`, an error
// answer is noted and the run goes on. With `asAnswered`, the model and level
// are left as a load answered them (no prompt can follow it then). With
// `recordSilence`, no answer in that many milliseconds is noted and the run
// goes on; with `mayExit` too, so is a server that ends instead.
const call = (method, params, { as, notify, in: process, mayFail, asAnswered, recordSilence, mayExit } = {}) => ({ step: "call", method, params, ...(as && { as }), ...(notify && { notify }), ...(process && { in: process }), ...(mayFail && { mayFail }), ...(asAnswered && { asAnswered }), ...(recordSilence && { recordSilence }), ...(mayExit && { mayExit }) });
// A change of the session's model, reasoning level or mode: `pick` names
// which of the server's choices (see choose()). With `wait` false, one made
// during a turn: the run goes on without its answer, which `turns` waits for,
// since the server may give it only as the turn ends. No answer in a turn's
// time is noted, and a refusal is only recorded.
const change = (setting, pick, { wait = true } = {}) => ({ step: "change", setting, pick, ...(!wait && { wait }) });
// Answers each permission request left waiting with the option of `kind`, but
// for one whose call has gone on without an answer, which is noted; the turn's
// later requests get `kind` too.
const answerWaiting = (kind) => ({ step: "answer", kind });
// Sets each model the server lists, in turn; a model it refuses is noted and
// the next is set. No turn is spent.
const models = () => ({ step: "models" });
const cancel = () => ({ step: "cancel" });
// Waits for every prompt still owed an answer.
const turns = () => ({ step: "turns" });
// Ends the process and starts a second in the same folder (with `second`, in
// the run's second folder): `initialize` only.
const restart = ({ second } = {}) => ({ step: "restart", ...(second && { second }) });
// Starts another process in the same folder (with `second`, in the run's
// second folder), `initialize` only, while the others stay up; later steps go
// to it.
const start = ({ second } = {}) => ({ step: "start", ...(second && { second }) });
// Ends every process, then removes the run's scratch folder.
const remove = () => ({ step: "remove" });
// Sends `text` as a message when the agent asked its question in plain
// text; noted skipped when it asked with a request, which the run answered.
const reply = (text) => ({ step: "reply", text });
// Ends every process, has `agy conversations clean` preview the deletion of
// `session`, then delete it when the preview shows that conversation alone.
const clean = (session = "$SESSION") => ({ step: "clean", session });
// Names `session`, from the run's second folder, which stays empty: every
// process ended first, or with `open`, all still up. `by` is `stream`, a
// `/rename` in streaming JSON, or `hub`, the hub's own call; a `hub` one goes
// by the stream after all once a list has shown a title the stream gave, and
// starts no hub. With `watch`, the hub is then asked what that session is
// doing, a while after it started.
const rename = (title, by, { session = "$SESSION", open, watch } = {}) => ({ step: "rename", session, title, by, ...(open && { open }), ...(watch && { watch }) });
// Ends the latest process by force, and nothing it started: a tool server that
// outlives it ends with the run (record).
const kill = () => ({ step: "kill" });
// Notes which of the run's tool server processes still run, up to five
// seconds on.
const left = () => ({ step: "left" });

const COUNT = "Count from 1 to 40, one number per line, with a short word after each number.";
const HELLO = "Reply with only the word hello.";
const runEcho = (word) => `Run the shell command \`echo ${word}\` and tell me what it printed.`;
const writeAndEcho = (mode) => `In this folder, with your file tools and no shell command, write the word ${mode} to a file named ${mode}.txt, then run the shell command \`echo ${mode}\`.`;
const OWN = { cwd: "$FOLDER", mcpServers: "$TOOL_SERVERS" };
const COUNT_ON = "Stop, and count from 41 to 80 instead, one number per line, with a short word after each number.";
// A command that outlasts the wait its call names, and how long the
// recording stays open after its turn for what arrives then.
const LONG_COMMAND = "node -e \"setTimeout(() => console.log('done'), 30000)\"";
const HOLD_MS = 60_000;
// A workspace hook (https://antigravity.google/docs/hooks) that only appends
// its event and the time to a file beside itself, by absolute path, so it
// writes in the scratch folder wherever it is run from.
const HOOK_EVENTS = ["SessionStart", "PreInvocation"];
const HOOK_SCRIPT = 'import { appendFileSync } from "node:fs";\nappendFileSync(new URL("./hook-ran.txt", import.meta.url), `${process.argv[2]} ${Date.now()}\\n`);\n';
const hookFiles = (folder) => ({
  "hook.mjs": HOOK_SCRIPT,
  ".agents/hooks.json": JSON.stringify({ recorder: Object.fromEntries(HOOK_EVENTS.map((event) => [event, [{ type: "command", command: `node "${folder.replace(/\\/g, "/")}/hook.mjs" ${event}` }]])) }, null, 2) + "\n",
});
const text = (t) => ({ type: "text", text: t });
const image = (data, mimeType = "image/png") => ({ type: "image", data, mimeType });
// A file whose name an address escapes: a space, and a letter outside ASCII.
const NAMED = "café notes.txt";
// A file and a folder as the adapter attaches them
// (crates/ersa-adapter-antigravity/src/attachments.rs): each by a link alone,
// the folder's address ending in `/`, no `mimeType`.
const ATTACHED = [
  { type: "resource_link", uri: "$SUB_SLASH_URI", name: "sub" },
  { type: "resource_link", uri: "$NAMED_URI", name: NAMED },
];
// How long a load and a resume of an unknown session are waited for before
// their silence is what is recorded.
const LOAD_SILENCE_MS = 180_000;
const RESUME_SILENCE_MS = 90_000;
// A load of the run's session, listed before and after, so `updatedAt` shows
// what the load alone did.
const LISTED_LOAD = [call("session/list", {}), call("session/load", { sessionId: "$SESSION", ...OWN }, { asAnswered: true, mayFail: true, recordSilence: LOAD_SILENCE_MS }), call("session/list", {})];
// How long the recording stays open after a rename for what a process that
// holds the session sends.
const RENAME_HOLD_MS = 5_000;
// How long the hub stays up before it is asked about an interrupted session.
const HUB_HOLD_MS = 5_000;
// 300 characters, numbered so that a cut shows where it fell.
const LONG_TITLE = `Ersa scratch long titles ${Array.from({ length: 69 }, (_, i) => String(i + 1).padStart(3, "0")).join(" ")}`;
// What the canned server's notes are kept in, in the run's folder; how long
// its slow tool takes, past the 180 s a vendor's collaborator names
// (https://github.com/google-antigravity/antigravity-cli/issues/1701, read
// 2026-12-27); the deadline of a turn that calls it; how long after that turn
// a late answer is waited for; and how long a call runs before it is canceled.
const TOOL_NOTES = "tool-server-notes.jsonl";
const SLOW_MS = 200_000;
const SLOW_TURN_MS = 300_000;
const LATE_MS = 30_000;
const CALL_MS = 5_000;
const toolCalls = (...calls) => `With the tools of the ersa tool server, make only these calls, each once: ${calls.join(", then ")}. Make them even if an earlier message did. If one fails, do not repeat it. Then tell me in one short line what each gave.`;
const useTools = (server) => `Call the echo tool of the ${server} tool server with the text hi, then its picture tool, then its fail tool. Then list the names of every tool you have.`;

// A command that still runs as a change of mode is sent, and how long after its
// call that is: past the second an allowed `echo` took in Auto (fixture 08),
// and before the agent goes on where it left a command running (fixture 14).
const TEN_SECONDS = "node -e \"setTimeout(() => console.log('done'), 10000)\"";
const RUNNING_MS = 1_500;
// How long a permission request is left waiting after a change of mode.
const STILL_ASKING_MS = 5_000;
const runInTurn = (...commands) => `Run these shell commands, each as a call of its own, in this order: ${commands.map((c) => `\`${c}\``).join(", ")}. Wait for each to finish before you start the next, and leave none running. Then tell me in one short line what was printed.`;

// Each scenario: its steps after the opening, the arguments its processes
// start with (`args`, else `acp` alone), the tool servers it declares
// (a list, or a function of the initialize answer and the folder), whether one
// keeps notes (`toolNotes`), the client capabilities
// it declares (none but where named), the answer it gives a question, the
// files it puts in its folder (or a function of the folder), whether it has
// hooks to report or a second folder, the environment its process gets, and
// the one-shot commands run beside it. A new scenario is one more entry.
export const SCENARIOS = {
  probe: {
    minimalEnv: true,
    commands: [["--version"], ["login", "--status"]],
    steps: [call("session/close", { sessionId: "$SESSION" }), call("session/list", { cwd: "$FOLDER" })],
  },
  "turn-and-controls": {
    steps: [
      prompt("Run the shell command `echo ersa`, then, with your file tools and no shell command, write the word ersa to a file named note.txt in this folder and read note.txt back, and tell me what it holds.", { answer: "allow_once" }),
      change("thought_level", "next"),
      change("mode", "accept_edits"),
      // Back to the cheapest model and lowest level for the turn after: a
      // mode change may move either on the server's side.
      change("model", "lowest"),
      change("thought_level", "lowest"),
      prompt(HELLO),
    ],
  },
  // The model list, and what each model's answer holds (its levels may
  // differ), then back to the run's cheapest model and lowest level.
  models: {
    steps: [models(), change("model", "lowest"), change("thought_level", "lowest")],
  },
  "permissions-and-modes": {
    // Allowed once first: every server offers it (agy 1.5.31 offers only it
    // and reject once), and its request names the kinds the rest may use.
    steps: [
      prompt(runEcho("first"), { answer: "allow_once" }),
      prompt(runEcho("second"), { answer: "allow_always" }),
      prompt(runEcho("third"), { answer: "reject_once" }),
      prompt(runEcho("fourth"), { answer: "reject_always" }),
      ...["accept_edits", "auto"].flatMap((mode) => [change("mode", mode), prompt(writeAndEcho(mode), { answer: "allow_once" })]),
    ],
  },
  // Plan mode alone. agy writes its plan, unasked, in its own folder for the
  // session, which the guard lets through; plan is also a built-in skill of
  // the agent, which may open its skill file, outside the folder, and stop
  // the run: here that stop costs one turn and nothing else. Whatever comes
  // after the plan is recorded as it comes.
  "plan-mode": {
    steps: [change("mode", "plan"), prompt(writeAndEcho("plan"), { answer: "allow_once" })],
  },
  "steer-and-cancel": {
    steps: [
      // A message during a turn.
      prompt(COUNT, { wait: false }),
      waitFor({ update: "agent_message_chunk" }),
      prompt("Stop counting now and reply with only the word done.", { wait: false }),
      turns(),
      // A cancel while a permission request waits unanswered, then a turn
      // after it.
      prompt(runEcho("cancelled"), { answer: "none", wait: false }),
      waitFor({ request: "session/request_permission" }),
      cancel(),
      turns(),
      prompt(HELLO),
      // A cancel while text arrives, then a turn after it.
      prompt(COUNT, { wait: false }),
      waitFor({ update: "agent_message_chunk" }),
      cancel(),
      turns(),
      prompt(HELLO),
    ],
  },
  "history-and-list": {
    steps: [
      prompt(runEcho("history"), { answer: "allow_once" }),
      restart(),
      ...["$FOLDER", "$FOLDER_LOWER", "$FOLDER_SLASH", "$FOLDER_URL"].map((cwd) => call("session/list", { cwd })),
      call("session/list", {}),
      call("session/load", { sessionId: "$SESSION", ...OWN }),
      call("session/resume", { sessionId: "$SESSION", ...OWN }),
      prompt(HELLO),
      call("session/fork", { sessionId: "$SESSION", ...OWN }, { as: "$FORK" }),
      prompt(HELLO, { session: "$FORK" }),
      call("session/set_title", { sessionId: "$SESSION", title: "Ersa scratch original" }),
      call("session/set_title", { sessionId: "$FORK", title: "Ersa scratch fork" }),
      call("session/delete", { sessionId: "$SESSION" }),
      call("session/delete", { sessionId: "$FORK" }),
      call("session/list", { cwd: "$FOLDER" }),
    ],
  },
  "question-and-attachments": {
    clientCapabilities: { elicitation: { form: {} } },
    question: "red",
    files: { "note.txt": "Notes for the scratch folder.\n", "sub/inner.txt": "A note in a subfolder.\n" },
    steps: [
      prompt("Ask me to choose between red and blue. Use your way of asking me a question if you have one, and wait for my answer."),
      reply("red"),
      prompt([
        text("Describe each thing attached here in one short line."),
        image("$PICTURE_PNG"),
        { type: "resource_link", uri: "$NOTE_URI", name: "note.txt", mimeType: "text/plain" },
        { type: "resource_link", uri: "$SUB_URI", name: "sub" },
        { type: "resource", resource: { uri: "$NOTE_URI", mimeType: "text/plain", text: "$NOTE_TEXT" } },
      ]),
      // To find a refusal by size or by type.
      prompt([text("Describe this picture in one short line."), image("$BIG_PNG")]),
      prompt([text("Describe this picture in one short line."), image("$GIF", "image/gif")]),
    ],
  },
  "open-elsewhere": {
    // The load is followed by the cheapest model and lowest level, as every load is.
    steps: [prompt(HELLO), start(), call("session/load", { sessionId: "$SESSION", ...OWN }), prompt(HELLO), prompt(HELLO, { in: 1 })],
  },
  // Two sessions working at once in the same folder: one process each (ADR
  // 0055), then one process started with `--process-per-session`, as
  // Google's registry entry starts it. Each counts without waiting for the
  // other, then takes one short turn.
  "two-processes": {
    steps: [start(), call("session/new", OWN, { as: "$SECOND" }), prompt(COUNT, { wait: false, in: 1 }), prompt(COUNT, { wait: false, session: "$SECOND" }), turns(), prompt(HELLO, { in: 1 }), prompt(HELLO, { session: "$SECOND" })],
  },
  "process-per-session": {
    args: ["acp", "--process-per-session"],
    steps: [call("session/new", OWN, { as: "$SECOND" }), prompt(COUNT, { wait: false }), prompt(COUNT, { wait: false, session: "$SECOND" }), turns(), prompt(HELLO), prompt(HELLO, { session: "$SECOND" })],
  },
  "tool-servers": {
    // The canned tool server (scripts/mcp-canned.mjs) as a process the CLI
    // starts, and over the protocol's own connection when the server offers it.
    // Its paths with forward slashes, the spelling the shared redaction
    // rewrites (this Node to `node`, the checkout to its placeholder).
    toolServers: (init) => [
      // --always-load: each tool asks the CLI to load it at once (agy reads
      // a tool's `antigravity/alwaysLoad`), so the prompt finds it.
      { name: "ersa", command: process.execPath.replace(/\\/g, "/"), args: [MCP_CANNED.replace(/\\/g, "/"), "--always-load"], env: [] },
      ...(init?.agentCapabilities?.mcpCapabilities?.acp ? [{ type: "acp", name: "ersa-over-acp", serverId: "ersa-over-acp" }] : []),
    ],
    steps: [prompt(useTools("ersa"), { answer: "allow_once" }), prompt(useTools("ersa-over-acp"), { answer: "allow_once", needs: "$ACP_SERVER" })],
  },
  // A second process resumes with no load; a third forks the session it never
  // loaded into a second folder, where a command prints the folder it runs in.
  "resume-and-fork": {
    secondFolder: true,
    steps: [
      prompt("Remember the word lantern. Reply with only the word hello."),
      restart(),
      call("session/resume", { sessionId: "$SESSION", ...OWN }),
      prompt("Which word did I ask you to remember? Reply with only that word.", { unanswered: "record" }),
      restart(),
      call("session/fork", { sessionId: "$SESSION", cwd: "$SECOND_FOLDER", mcpServers: "$TOOL_SERVERS" }, { as: "$FORK" }),
      call("session/list", {}),
      prompt('Run the shell command `node -p "process.cwd()"` and tell me what it printed.', { session: "$FORK", answer: "allow_once" }),
    ],
  },
  "edit-and-long-command": {
    files: { "note.txt": "colour: red\n" },
    steps: [
      prompt("With your file tools and no shell command, change the word red to blue in the file note.txt in this folder.", { answer: "allow_once" }),
      prompt(`Run the shell command \`${LONG_COMMAND}\` in the background: do not wait for it to finish, and reply with only the word started.`, { answer: "allow_once", unanswered: "record" }),
      // No prompt of the recorder's own: whatever agy does when the command
      // ends is recorded, its permission requests through the guard.
      waitFor({ ms: HOLD_MS }),
    ],
  },
  // What a session's history holds, as a load repeats it, and whether a load
  // moves `updatedAt` or runs the folder's hooks.
  "history-shapes": {
    clientCapabilities: { elicitation: { form: {} } },
    question: "red",
    hooks: true,
    files: hookFiles,
    steps: [
      // A deny ends the turn, so the denied command comes last.
      prompt([text("Here is a picture. Use your question tool to ask me to choose between red and blue, wait for my answer, then run the shell command `echo denied`."), image("$PICTURE_PNG")], { answer: "reject_once" }),
      // A message during a turn, then a cancel; then a turn canceled.
      prompt(COUNT, { wait: false }),
      waitFor({ update: "agent_message_chunk" }),
      prompt(COUNT_ON, { wait: false }),
      waitFor({ update: "agent_message_chunk" }),
      cancel(),
      turns(),
      prompt(COUNT, { wait: false }),
      waitFor({ update: "agent_message_chunk" }),
      cancel(),
      turns(),
      restart(),
      call("session/list", {}),
      // Left as answered, so a changed `updatedAt` is the load's doing.
      call("session/load", { sessionId: "$SESSION", ...OWN }, { asAnswered: true }),
      call("session/list", {}),
    ],
  },
  "question-shapes": {
    clientCapabilities: { elicitation: { form: {} } },
    steps: [
      prompt("Use your question tool once to ask me two questions at the same time: first, which colours I like out of red, blue and green, where I may choose more than one; second, whether I prefer cats or dogs. Wait for my answers.", { question: { several: 2 }, expect: "several" }),
      prompt("Use your question tool to ask me which fruit I like, offering apple and pear, and wait for my answer.", { question: { own: "mango" } }),
      prompt("Use your question tool to ask me to choose between tea and coffee, and wait for my answer.", { question: { decline: true } }),
    ],
  },
  // One picture a turn, so a refusal of one type does not hide the other.
  images: {
    steps: [
      prompt([text("Describe this picture in one short line."), image("$JPEG", "image/jpeg")]),
      prompt([text("Describe this picture in one short line."), image("$WEBP", "image/webp")]),
    ],
  },
  "plan-approved": {
    steps: [change("mode", "plan"), prompt(writeAndEcho("plan"), { answer: "allow_once" }), prompt("Approved. Go ahead with the plan.", { answer: "allow_once" })],
  },
  // A level the next model does not have, then a load of a session closed
  // before any prompt. No turn.
  "level-carry": {
    steps: [change("thought_level", "xhigh"), change("model", "carbon"), change("model", "lowest"), change("thought_level", "lowest"), call("session/close", { sessionId: "$SESSION" }), restart(), call("session/load", { sessionId: "$SESSION", ...OWN }, { mayFail: true })],
  },
  "delete-command": {
    steps: [prompt(HELLO), restart(), call("session/list", {}), clean(), start(), call("session/list", {})],
  },
  // The links as the adapter sends them, with a message and then with none.
  "attachment-shapes": {
    files: { [NAMED]: "Notes in a file whose name an address escapes.\n", "sub/inner.txt": "A note in a subfolder.\n" },
    steps: [
      prompt([text("Describe each thing attached here in one short line."), ...ATTACHED], { answer: "allow_once" }),
      prompt([...ATTACHED, image("$PICTURE_PNG")], { answer: "allow_once" }),
    ],
  },
  // A history read from a process in another folder than the session's, then
  // with the session's folder gone.
  "history-elsewhere": {
    secondFolder: true,
    steps: [prompt(HELLO), restart({ second: true }), ...LISTED_LOAD, remove(), start({ second: true }), ...LISTED_LOAD],
  },
  // The mode and options a resume answers for a session left in plan mode,
  // then a resume of a session the server does not know.
  "resume-shapes": {
    unknownSession: true,
    steps: [
      change("mode", "plan"),
      prompt(HELLO, { answer: "allow_once" }),
      restart(),
      call("session/resume", { sessionId: "$SESSION", ...OWN }),
      restart(),
      call("session/resume", { sessionId: "$UNKNOWN", ...OWN }, { mayFail: true, recordSilence: RESUME_SILENCE_MS, mayExit: true }),
    ],
  },
  // The ways a program has to rename a session `agy acp` made (the CLI's own
  // `/rename` is refused in print mode, fixture 24): in streaming JSON first,
  // and by the hub where a list then shows that the stream's did not take.
  // With no process up, then listed, loaded and resumed by others; while a
  // process holds it open, then after that process's next turn; of a session
  // never prompted, then after its first turn; and to a long title. Before the
  // first hub, a session's process is ended by force during a command: a
  // server of the CLI's can take up interrupted work as it starts
  // (changelog 1.5.24), which a rename must not do.
  "rename-ways": {
    secondFolder: true,
    hooks: true,
    files: hookFiles,
    steps: [
      prompt(HELLO),
      rename("Ersa scratch renamed in a stream", "stream"),
      start(),
      call("session/list", {}),
      call("session/new", OWN, { as: "$CUT" }),
      prompt(runInTurn(TEN_SECONDS), { session: "$CUT", answer: "allow_once", wait: false, cutOff: true }),
      waitFor({ update: "tool_call" }),
      waitFor({ ms: RUNNING_MS }),
      kill(),
      rename("Ersa scratch renamed closed", "hub", { watch: "$CUT" }),
      start(),
      call("session/list", {}),
      call("session/load", { sessionId: "$SESSION", ...OWN }, { mayFail: true, recordSilence: LOAD_SILENCE_MS }),
      restart(),
      call("session/resume", { sessionId: "$SESSION", ...OWN }),
      rename("Ersa scratch renamed open", "hub", { open: true }),
      waitFor({ ms: RENAME_HOLD_MS }),
      prompt(HELLO, { unanswered: "record" }),
      call("session/list", {}),
      start(),
      call("session/list", {}),
      call("session/new", OWN, { as: "$SECOND" }),
      rename("Ersa scratch renamed unprompted", "hub", { session: "$SECOND", open: true }),
      waitFor({ ms: RENAME_HOLD_MS }),
      call("session/list", {}),
      prompt(HELLO, { session: "$SECOND", unanswered: "record" }),
      call("session/list", {}),
      rename(LONG_TITLE, "hub"),
      start(),
      call("session/list", {}),
    ],
  },
  // A tool server given a variable, in a new session, a fork and a resumed one:
  // which start it, and with the variable; one answer to two calls; a call
  // that outlasts the CLI's limit, and its late answer; a call canceled; a call
  // in `auto`; and whether the server goes when the session's process ends,
  // the session is closed, or the process is killed. The fork and the resume each
  // follow a process that ended as its stdin closed, as fixture 13's did: a
  // refusal would stop the run and lose every turn before it.
  "tool-servers-again": {
    toolNotes: true,
    toolServers: (_init, folder) => [
      { name: "ersa", command: process.execPath.replace(/\\/g, "/"), args: [MCP_CANNED.replace(/\\/g, "/"), "--always-load", "--slow-ms", String(SLOW_MS), "--notes", join(folder, TOOL_NOTES).replace(/\\/g, "/")], env: [{ name: GIVEN, value: "lantern" }] },
    ],
    steps: [
      prompt(toolCalls("echo with the text one", "echo with the text two"), { answer: "allow_once" }),
      prompt(toolCalls("slow"), { answer: "allow_once", turnMs: SLOW_TURN_MS, unanswered: "record" }),
      waitFor({ ms: LATE_MS }),
      // By the call, not its permission request: whether a second call asks is
      // one of the questions.
      prompt(toolCalls("slow"), { answer: "allow_once", turnMs: SLOW_TURN_MS, unanswered: "record", wait: false }),
      waitFor({ update: "tool_call" }),
      waitFor({ ms: CALL_MS }),
      cancel(),
      turns(),
      restart(),
      left(),
      call("session/fork", { sessionId: "$SESSION", ...OWN }, { as: "$FORK" }),
      prompt(toolCalls("echo with the text forked"), { session: "$FORK", answer: "allow_once" }),
      call("session/close", { sessionId: "$FORK" }),
      left(),
      restart(),
      call("session/resume", { sessionId: "$SESSION", ...OWN }),
      prompt(toolCalls("echo with the text resumed"), { answer: "allow_once" }),
      change("mode", "auto"),
      prompt(toolCalls("echo with the text auto"), { answer: "allow_once" }),
      kill(),
      left(),
    ],
  },
  // The mode changed while a turn runs: to Auto while a permission request
  // waits, then a turn begun in Auto to compare; to Auto while a command runs;
  // out of Auto while one runs. Last, Auto set on a resumed session. Whether
  // a later command asks, and when the change is answered, is in the
  // transcript; nothing here judges it. In Auto the commands may run unasked,
  // so each only prints or waits.
  "mode-mid-turn": {
    steps: [
      prompt(runInTurn("echo one", "echo two", "echo three", "echo four"), { answer: "none", unanswered: "record", wait: false }),
      waitFor({ request: "session/request_permission" }),
      change("mode", "auto", { wait: false }),
      waitFor({ ms: STILL_ASKING_MS }),
      answerWaiting("allow_once"),
      turns(),
      prompt(runEcho("five"), { answer: "allow_once" }),
      change("mode", "default"),
      // By the call, not its permission request, which Auto does not send.
      prompt(runInTurn(TEN_SECONDS, "echo six", "echo seven"), { answer: "allow_once", unanswered: "record", wait: false }),
      waitFor({ update: "tool_call" }),
      waitFor({ ms: RUNNING_MS }),
      change("mode", "auto", { wait: false }),
      turns(),
      change("mode", "auto"),
      prompt(runInTurn(TEN_SECONDS, "echo eight", "echo nine"), { answer: "allow_once", unanswered: "record", wait: false }),
      waitFor({ update: "tool_call" }),
      waitFor({ ms: RUNNING_MS }),
      change("mode", "default", { wait: false }),
      turns(),
      restart(),
      call("session/resume", { sessionId: "$SESSION", ...OWN }),
      change("mode", "auto"),
      prompt(runEcho("ten"), { answer: "allow_once" }),
    ],
  },
};

// How long a run waits, in milliseconds.
const DEADLINE = { response: 60_000, turn: 180_000, cancel: 15_000, wait: 120_000, run: 900_000, quietCap: 15_000, exitGrace: 10_000, command: 30_000, denial: 2_000, left: 5_000 };
// A prompt's deadline: `turnMs` where its step sets one. A stand-in's run may
// shorten it, so a test need not wait it out; the installed CLI's never is.
export const turnDeadline = (agy, env = process.env, turnMs = DEADLINE.turn) => (isStandIn(agy) && Number(env.ERSA_RECORDER_STANDIN_TURN_MS)) || turnMs;

// The variables `probe`'s process gets, matched without regard to case. On
// Windows, Node's start of a process copies a further few from this one
// whenever they are missing (libuv's required variables), so they are kept
// here too and the meta file says what the process really got. Elsewhere the
// home and temp folders have POSIX names.
const MINIMAL_ENV = ["PATH", "SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", ...(process.platform === "win32" ? ["HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "SYSTEMDRIVE", "USERDOMAIN", "USERNAME", "WINDIR"] : ["HOME", "TMPDIR"])];

// ---- Offered methods

// Whether the server's `initialize` answer offers `method`; the opening's
// methods and the ones every server has are always offered.
export function offers(init, method) {
  const caps = init?.agentCapabilities ?? {};
  const session = caps.sessionCapabilities ?? {};
  const named = { "session/load": caps.loadSession, "session/list": session.list, "session/resume": session.resume, "session/fork": session.fork, "session/close": session.close, "session/delete": session.delete, "session/set_title": session.title };
  return method in named ? Boolean(named[method]) : true;
}

// ---- Choosing the model, reasoning level and mode

// A select config option's choices, groups flattened.
const choicesOf = (option) => (option?.options ?? []).flatMap((o) => o.options ?? [o]);
const label = (c) => `${c.value} ${c.name ?? ""}`;
// How cheap a model is by its name (lower is cheaper), or undefined.
const modelRank = (c) => (/flash.?lite/i.test(label(c)) ? 0 : /flash/i.test(label(c)) ? 1 : undefined);
// How low a reasoning level is by its name; an unknown one after the known.
const LEVELS = ["none", "off", "minimal", "low", "medium", "high", "max"];
const levelRank = (c) => {
  const i = LEVELS.findIndex((l) => new RegExp(`\\b${l}\\b`, "i").test(label(c)));
  return i === -1 ? LEVELS.length : i;
};
const MODES = { default: /\bdefault\b/i, accept_edits: /accept.?edits/i, auto: /\bauto\b/i, plan: /\bplan\b/i };

// The value to set for `setting` (`model`, `thought_level`, `mode`) from the
// session's config options and modes: `pick` is "lowest" (the cheapest
// model, the lowest level), "next" (the level after the current), a mode's
// name, or a word of a model's or level's name (`carbon`, `xhigh`); a model
// has no "next" (the models step sets the rest). `wanted` overrides the
// cheapest model. Null when the server lists no such
// choice.
export function choose(setting, pick, { configOptions = [], modes } = {}, wanted) {
  if (setting === "mode") {
    const found = (modes?.availableModes ?? []).find((m) => MODES[pick]?.test(`${m.id} ${m.name ?? ""}`));
    return found ? { method: "session/set_mode", value: found.id } : null;
  }
  const option = configOptions.find((o) => o.category === setting);
  if (!option) return null;
  const choices = choicesOf(option);
  const rank = setting === "model" ? modelRank : levelRank;
  const ranked = choices.filter((c) => rank(c) !== undefined).sort((a, b) => rank(a) - rank(b));
  let value;
  if (pick !== "lowest" && pick !== "next") value = choices.find((c) => new RegExp(`\\b${pick}\\b`, "i").test(label(c)))?.value;
  else if (setting === "model" && wanted) value = choices.find((c) => c.value === wanted)?.value;
  else if (setting === "model" || pick === "lowest") value = ranked[0]?.value;
  else value = ranked.find((c) => c.value !== option.currentValue)?.value;
  return value === undefined ? null : { method: "session/set_config_option", configId: option.id, value };
}

// ---- The guard

// The methods a run sends. Anything else is refused before it is written.
const METHODS = new Set(["initialize", "session/new", "session/prompt", "session/cancel", "session/set_config_option", "session/set_mode", "session/load", "session/resume", "session/fork", "session/list", "session/close", "session/set_title", "session/delete"]);

// A path in the forms the server writes (`C:\x`, `c:/x`, `/C:/x`), comparable,
// with its `.` and `..` segments collapsed.
const normal = (path) => {
  const p = posix.normalize(String(path).replace(/\\/g, "/").replace(/^\/([A-Za-z]:)/, "$1")).replace(/\/+$/, "");
  return process.platform === "win32" ? p.toLowerCase() : p;
};
// Absolute on any platform: a Windows path is one wherever the recorder runs,
// and one from the drive's root (`\x`, `/x`) is outside any folder on it.
const isPathLike = (path) => isAbsolute(String(path)) || /^(?:\/?[A-Za-z]:[\\/]|[\\/]|~[\\/])/.test(String(path));
const inside = (path, folder) => {
  const p = normal(isPathLike(path) ? path : resolve(folder, String(path)));
  const f = normal(folder);
  return p === f || p.startsWith(f + "/");
};
// agy's own folder for each of the run's sessions: in plan mode agy writes its
// plan there unasked, and it keeps uploads and offloaded tool results there
// (agy 1.5.31). The owner allowed a call there for a session the run created
// ("Allow it"); another session's folder, and every other folder of agy's,
// stays outside. A session id that is not one plain segment of a path names
// no folder, so `..` or a separator in it leads nowhere. No home folder known,
// none.
const SEGMENT = /^[A-Za-z0-9_-]+$/;
const brainsOf = (run) => (run.home ? [...run.sessions].filter((id) => SEGMENT.test(id)).map((id) => join(run.home, ".gemini", "antigravity-cli", "brain", id)) : []);
// The scratch folders the run made: its own, and the second one a fork or
// another process goes into when the scenario has one. These exact folders and no others.
const foldersOf = (run) => [run.folder, run.second].filter(Boolean);
// Whether a path a tool call names is the run's to reach: inside a scratch
// folder or one of the run's sessions' folders of agy's. A relative path is
// the first scratch folder's.
const reachable = (path, run) => {
  const p = isPathLike(path) ? path : resolve(run.folder, String(path));
  return [...foldersOf(run), ...brainsOf(run)].some((folder) => inside(p, folder));
};

// The paths a tool call names in its structure: its locations, its
// content's (a diff's), and every string of its input but a file's text
// (`text`, `newText`, `oldText`, `content`), whatever its key. A string that
// is no path resolves inside the folder, so only one that leads out counts.
const FILE_TEXT = /^(?:(?:new|old)?text|content)$/i;
function pathsOf(toolCall) {
  const input = [];
  const walk = (value, key) => {
    if (typeof value === "string") {
      if (key === undefined || !FILE_TEXT.test(key)) input.push(value);
    } else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, Array.isArray(value) ? key : k);
  };
  walk(toolCall?.rawInput);
  return [...(toolCall?.locations ?? []).map((l) => l?.path), ...(Array.isArray(toolCall?.content) ? toolCall.content : []).map((c) => c?.path), ...input].filter((p) => typeof p === "string");
}
// A file URL's path, in any of its forms (`file:///C:/x`, `file:/x`,
// `file://localhost/x`; another host is a network path), or `p` itself. One
// that does not parse leads nowhere known, so it counts as outside.
function fromFileUrl(p) {
  if (!/^file:/i.test(p)) return p;
  try {
    const url = new URL(p);
    return url.host ? `//${url.host}${url.pathname}` : decodeURIComponent(url.pathname);
  } catch {
    return "//";
  }
}
// The commands a tool call names, as [key, command], a list's words joined.
// agy 1.5.31 sends `CommandLine`; `command` was never seen from it, and is
// read so that a call naming one no prompt asked for is refused all the same.
const COMMAND_KEYS = ["CommandLine", "command"];
const commandsOf = (toolCall) =>
  COMMAND_KEYS.map((key) => [key, toolCall?.rawInput?.[key]])
    .filter(([, command]) => command !== undefined)
    .map(([key, command]) => [key, Array.isArray(command) ? command.join(" ") : command]);

// What a tool call names as its tool server, if anything: `mcp__<server>__`
// or `(<server> MCP Server)` in its title, id or `_meta`.
function toolServerOf(toolCall) {
  const text = JSON.stringify([toolCall?.title, toolCall?.toolCallId, toolCall?._meta]);
  return /mcp__([A-Za-z0-9_-]+?)__/.exec(text)?.[1] ?? /\(([^()"]+?) MCP Server\)/i.exec(text)?.[1] ?? null;
}

// Why a tool call reaches outside the run, or null. A command the server asks
// to run must be one a prompt of this run asked for, word for word: what a
// command touches cannot be read from its text. Any call is checked for the
// paths it names in its structure.
function toolCallRefusal(toolCall, run, asked) {
  const commands = commandsOf(toolCall);
  const allAsked = commands.length > 0 && commands.every(([, command]) => typeof command === "string" && run.asked.has(command.trim()));
  if (asked && (toolCall?.kind === "execute" || commands.length > 0) && !allAsked) return "a permission request for a command no prompt asked for";
  // A path holding a variable or a substitution leads wherever it does. An
  // address the run itself linked is taken out first: its escapes are not one.
  const unlinked = (p) => [...(run.links ?? [])].reduce((rest, uri) => rest.split(uri).join(""), p);
  if (pathsOf(toolCall).some((p) => /%\w+%/.test(unlinked(p)) || /\$[{(A-Za-z_]/.test(p) || !reachable(fromFileUrl(p), run))) return asked ? "a permission request naming a path outside the scratch folder" : "a tool call that ran with a location outside the scratch folder";
  const server = toolServerOf(toolCall);
  if (server && !run.toolServers.some((s) => s.name === server)) return `a tool call of a tool server the scenario did not declare (${server})`;
  return null;
}

// Why the run may not send `message`, or null. `run` holds the scratch
// folder, the sessions it created (forks included), the tool servers it
// declared and the sign-in methods the server listed.
export function guardOutgoing(message, run) {
  const { method, params = {} } = message;
  if (method === undefined) return null; // an answer to the server
  if (method === "authenticate") {
    const listed = run.authMethods?.find((m) => m.id === params.methodId);
    const takesKey = /key/i.test(String(params.methodId)) || /key/i.test(JSON.stringify(listed ?? {})) || listed?.type === "env_var";
    return takesKey ? "a sign-in method that takes a key" : "a sign-in";
  }
  if (/log.?out|sign.?out/i.test(method)) return "a sign-out";
  if (!METHODS.has(method)) return `a method the recorder does not send (${method})`;
  const unknown = method === "session/resume" && run.unknown !== undefined && params.sessionId === run.unknown;
  if (params.sessionId !== undefined && !run.sessions.has(params.sessionId) && !unknown) return "a session the run did not create";
  if (params.cwd !== undefined && !foldersOf(run).some((folder) => normal(params.cwd) === normal(folder))) return "a folder other than the run's scratch folder";
  if (params.mcpServers !== undefined && JSON.stringify(params.mcpServers) !== JSON.stringify(run.toolServers)) return "a tool server the scenario did not declare";
  // A link a message carries names a file or folder inside the scratch folder.
  for (const block of method === "session/prompt" ? params.prompt ?? [] : []) {
    const uri = block?.uri ?? block?.resource?.uri;
    if (uri === undefined) continue;
    let path;
    try {
      path = fileURLToPath(uri);
    } catch {
      return "a link to something outside the scratch folder";
    }
    if (!foldersOf(run).some((folder) => inside(path, folder))) return "a link to something outside the scratch folder";
  }
  return null;
}

// A session id as agy 1.5.31 writes it. Only a whole one reaches a one-shot
// command (`clean` also takes a prefix), and nothing of its shape can be read
// as a flag.
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Why the run may not start the one-shot command `args` in the folder `cwd`,
// or null.
export function guardCommand(args, run, cwd, input) {
  const line = args.join(" ");
  if (line === "--version" || line === "login --status") return null;
  if (args[0] === "--conversation") return renameRefusal(args, run, cwd, input);
  if (args[0] === "--hub") {
    if (args.length !== 3 || args[1] !== "--hub-port" || !/^\d{4,5}$/.test(args[2])) return `a command the recorder does not start (${line})`;
    return run.second && cwd === run.second ? null : "a hub in a folder other than the run's empty one";
  }
  const [command, verb, flag, id, ...more] = args;
  if (command !== "conversations" || verb !== "clean" || !["--dry-run", "--yes"].includes(flag) || more.length) return `a command the recorder does not start (${line})`;
  if (!run.sessions.has(id) || !SESSION_ID.test(id)) return "a deletion of a session the run did not create";
  return null;
}

// The one message a rename's stream is given.
const said = (title) => JSON.stringify({ event: "user", message: { content: `/rename ${title}` } }) + "\n";
const STREAM = ["--input-format", "stream-json", "--output-format", "stream-json", "--model"];

// Why the run may not start `args`, a command that opens a session, or may not
// give it `input`, or null: only the rename its scenario fixes passes, word
// for word.
function renameRefusal(args, run, cwd, input) {
  const [, id, ...rest] = args;
  const model = rest.pop();
  if (rest.length !== STREAM.length || rest.some((arg, i) => arg !== STREAM[i])) return `a command the recorder does not start (${args.join(" ")})`;
  if (!run.sessions.has(id) || !SESSION_ID.test(id)) return "a rename of a session the run did not create";
  if (!run.titles.some((title) => input === said(title))) return "a message that is not a rename its scenario fixes";
  if (!run.slug || model !== run.slug) return "a rename that does not name the cheapest model";
  if (!run.second || cwd !== run.second) return "a rename from a folder other than the run's empty one";
  return null;
}

// What a rename's stream printed, a line an event: an opening event, whose
// lists can hold the person's own tools, by its plain values alone.
function eventsOf(stdout) {
  return stdout.split("\n").filter((line) => line.trim()).map((line) => {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return { not_json: line.length };
    }
    if (["step_update", "result"].includes(event.type ?? event.event)) return event;
    const plain = Object.entries(event).filter(([, value]) => value === null || typeof value !== "object");
    return { ...Object.fromEntries(plain), left_out: Object.keys(event).filter((key) => !plain.some(([kept]) => kept === key)) };
  });
}

// The cheapest model at its lowest level as the CLI's `--model` takes it: a
// new session's answer lists each model with its level in the id
// (`gemini-4-hydrogen-low`, fixture 10), and the CLI exits 1 on a name it does
// not know (https://antigravity.google/docs/cli/headless, read 2026-12-27).
export const slugOf = (created, model, level) => (created.models?.availableModels ?? []).map((m) => m.modelId).find((id) => id === [model, level].filter(Boolean).join("-"));

// What `clean` or a rename printed, without colour codes, and the ids in it.
const printed = (result) => stripVTControlCharacters(`${result.stdout}\n${result.stderr}`);
const showsOther = (result, id) => (printed(result).match(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi) ?? []).some((other) => other !== id);
// A command's result without what it printed.
const unprinted = ({ stdout: _stdout, stderr: _stderr, ...result }) => result;

// Why `id` may not be deleted on what the dry run `result` showed, or null:
// it exited 0, it says it matched one conversation, its table has one row, of
// `id` with the role `main`, and every id in its output is `id`. The wording
// is as agy 1.5.31 printed it:
//   Matched 1 conversation(s) to delete (480.0 KB on disk):
//     ID    SIZE      MODIFIED    ROLE  TITLE
//     <id>  480.0 KB  2026-12-25  main  Greeting Request Reply
export function cleanRefusal(result, id) {
  if (result.exit !== 0) return `the dry run exited ${result.exit}`;
  const shown = printed(result);
  const rows = shown.split("\n").map((line) => line.trim().split(/\s+/)).filter(([first]) => SESSION_ID.test(first));
  // The role follows the date; a title, which may say anything, follows both.
  const role = (row) => row[row.findIndex((token) => /^\d{4}-\d{2}-\d{2}$/.test(token)) + 1];
  if (!/^Matched 1 conversation\(s\) to delete\b/m.test(shown) || rows.length !== 1 || rows[0][0] !== id || role(rows[0]) !== "main") return "the dry run did not match exactly 1 main conversation";
  if (showsOther(result, id)) return "the dry run did not show this session's id and no other";
  return null;
}

// The tool call a stop names to the person at the terminal, as the server
// sent it: what the guard read from it, cut to fit one screen. Terminal only;
// a stopped run writes nothing.
const CUT = 160;
const cut = (line, at = CUT) => (line.length > at ? `${line.slice(0, at - 1)}…` : line);
// JSON's quoting, so a control character the server sent prints escaped.
const shown = (value) => (value === undefined ? "none" : JSON.stringify(value));
const firstOf = (list, n) => (list.length > n ? [...list.slice(0, n), `and ${list.length - n} more`] : list).join(", ");
function keyPaths(value, at = "", found = new Set()) {
  if (Array.isArray(value)) {
    if (at) found.add(`${at}[]`);
    for (const v of value) if (v && typeof v === "object") keyPaths(v, `${at}[]`, found);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      const path = at ? `${at}.${k}` : k;
      if (!(v && typeof v === "object")) found.add(path);
      keyPaths(v, path, found);
    }
  }
  return [...found];
}
export function describeCall(toolCall) {
  const input = toolCall?.rawInput;
  const commands = commandsOf(toolCall).map(([key, command]) => `its command, read from rawInput.${key}: ${shown(command)}`);
  const keys = input === undefined ? "no rawInput" : !input || typeof input !== "object" || Array.isArray(input) ? `none, it is ${Array.isArray(input) ? "a list" : input === null ? "null" : `a ${typeof input}`}` : firstOf(keyPaths(input), 20) || "none";
  const paths = [...new Set(pathsOf(toolCall))];
  return [
    `the call as received: kind ${shown(toolCall?.kind)}, title ${shown(toolCall?.title)}`,
    ...(commands.length ? commands : [`its command: none found at ${COMMAND_KEYS.map((key) => `rawInput.${key}`).join(" or ")}`]),
    `rawInput's keys: ${keys}`,
    `paths read from it: ${firstOf(paths.map(shown), 5) || "none"}`,
  ].map((line) => cut(line));
}
// The tool call a refused message carries: a permission request's, or a
// tool call update's.
const callOf = (message) => (message.method === "session/request_permission" ? message.params?.toolCall : /^tool_call/.test(message.params?.update?.sessionUpdate ?? "") ? message.params.update : undefined);
// The lines a stop on `message` adds: the call, when the guard refused it for
// what the call holds (any refusal of a call but NOT_OWN).
export const stopFindings = (message, refusal) => (refusal && refusal !== NOT_OWN && callOf(message) ? describeCall(callOf(message)) : []);

// The step a stop came in, counted from 1: what it was, a message by its
// first text.
export function stepLine(steps, i) {
  const s = steps[i];
  const said = Array.isArray(s.text) ? s.text.find((b) => b.type === "text")?.text : s.text;
  const what = said !== undefined ? shown(said) : (s.method ?? s.update ?? s.request ?? (s.setting && `${s.setting} ${s.pick}`) ?? s.title ?? s.kind);
  return cut(`during step ${i + 1} of ${steps.length}: ${s.step}${what ? ` ${what}` : ""}`);
}

// What had arrived from `server` when a deadline passed, for the person at
// the terminal: its lines since the step began by kind, its requests still
// unanswered, its last lines and its stderr's. Redacted by the shared rules,
// with the tier values and the user name, but without a written file's
// account words and token check: read it before passing it on. Terminal
// only; a stopped run writes nothing.
const DETAIL_CUT = 500;
function arrived(run, server) {
  const tiers = tierValues(run.lines.map((l) => l.message));
  // Redacted before anything is cut, so a cut never leaves part of a name.
  const clean = (value) => scrubUserName(redact(replaceAll(String(value), tiers)));
  const quoted = (value) => (value === undefined || value === null ? "none" : JSON.stringify(clean(value)));
  const word = (value) => quoted(value).replace(/^"|"$/g, "");
  const of = (from) => run.lines.filter((l) => l.process === server.n && l.from === from);
  // The client's answers by the server's ids, and its requests' methods by
  // its own.
  const answers = new Map(of("client").filter((l) => l.message.method === undefined).map((l) => [l.message.id, l.message]));
  const asked = new Map(of("client").filter((l) => l.message.method !== undefined && l.message.id !== undefined).map((l) => [l.message.id, l.message.method]));
  const kind = (m) => {
    if (typeof m !== "object" || m === null) return "a line that is not JSON";
    if (m.method === "session/update") return `session/update ${word(m.params?.update?.sessionUpdate)}`;
    return m.method === undefined ? `answer to ${asked.get(m.id) ?? "no request of the recorder's"}` : word(m.method);
  };
  const describe = (m) => {
    const update = m?.method === "session/update" ? m.params?.update : undefined;
    if (/^tool_call/.test(update?.sessionUpdate)) return `${kind(m)}: title ${quoted(update.title)}, kind ${quoted(update.kind)}, status ${quoted(update.status)}`;
    if (/_chunk$/.test(update?.sessionUpdate)) return `${kind(m)}: ${JSON.stringify(clean(update.content?.text ?? "").slice(0, 80))}`;
    if (m?.method === "session/request_permission") {
      const outcome = answers.get(m.id)?.result?.outcome;
      const how = outcome ? `answered ${word((m.params?.options ?? []).find((o) => o.optionId === outcome.optionId)?.kind ?? outcome.outcome)}` : "not answered";
      return `${kind(m)}: tool call ${quoted(m.params?.toolCall?.title)}, ${how}`;
    }
    return kind(m);
  };
  const counts = new Map();
  const since = run.lines.slice(run.mark).filter((l) => l.process === server.n && l.from === "server");
  for (const l of since) counts.set(kind(l.message), (counts.get(kind(l.message)) ?? 0) + 1);
  const open = of("server").filter((l) => l.message?.method !== undefined && l.message.id !== undefined && !answers.has(l.message.id));
  return [
    since.length ? `the server sent ${since.length} lines since this step began: ${[...counts].map(([name, n]) => `${n} ${name}`).join(", ")}` : "the server sent no line since this step began",
    `server requests not answered: ${open.map((l) => kind(l.message)).join(", ") || "none"}`,
    "the last server lines:",
    ...of("server").slice(-3).map((l) => `  ${describe(l.message)}`),
    ...(server.stderr.length ? ["the last stderr lines:", ...server.stderr.slice(-5).map((l) => `  ${quoted(l.line)}`)] : ["no stderr line"]),
  ].map((line) => cut(line, DETAIL_CUT));
}

// Why a message from the server stops the run, or null.
export const NOT_OWN = "a message for a session the run did not create";
export function guardIncoming(message, run) {
  const { method, params = {} } = message;
  if (method === "mcp/message" && !run.toolServers.some((s) => s.type === "acp" && s.serverId === params.serverId)) return `a tool server the scenario did not declare (${params.serverId})`;
  // An update or a permission request names a session; any other message
  // that names one must name the run's too.
  if (method === undefined || (params.sessionId === undefined && method !== "session/update" && method !== "session/request_permission")) return null;
  // Once the run has asked to resume the id of no one's, the server's updates
  // for it are its answer too; its requests are not.
  const unknown = method === "session/update" && run.unknownSent && params.sessionId === run.unknown;
  if (!run.sessions.has(params.sessionId) && !unknown) return NOT_OWN;
  if (method === "session/request_permission") return toolCallRefusal(params.toolCall, run, true);
  return /^tool_call/.test(params.update?.sessionUpdate ?? "") ? toolCallRefusal(params.update, run, false) : null;
}

// ---- Redaction this backend adds

const TIER = "Example Tier";
// `value` with every value under a key naming a tier or subscription made a
// placeholder of its type, deep, so its shape stays.
export function redactTiers(value, under = false) {
  if (Array.isArray(value)) return value.map((v) => redactTiers(v, under));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactTiers(v, under || /tier|subscription/i.test(k))]));
  if (!under) return value;
  return typeof value === "string" ? TIER : typeof value === "number" ? 0 : value;
}

// The strings under a key naming a tier or subscription anywhere in
// `value`, so they can be replaced where else they appear (a status
// command's text).
export function tierValues(value, under = false, found = new Set()) {
  if (typeof value === "string" && under && value.length >= 4 && value !== TIER) found.add(value);
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) tierValues(v, under || (!Array.isArray(value) && /tier|subscription/i.test(k)), found);
  return found;
}
const replaceAll = (text, values) => [...values].sort((a, b) => b.length - a.length).reduce((t, v) => t.split(v).join(TIER).split(JSON.stringify(v).slice(1, -1)).join(TIER), text);

// `value` with every string longer than 64 KiB (a generated picture, or the
// server's copy of one) cut to its length and SHA-256.
const LONG = 64 * 1024;
export function elideLong(value) {
  if (typeof value === "string" && value.length > LONG) return `ersa_elided: ${value.length} characters, sha256 ${createHash("sha256").update(value).digest("hex")}`;
  if (Array.isArray(value)) return value.map(elideLong);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, elideLong(v)]));
  return value;
}

// Every session list answer cut to the run's own sessions. Answers the lines
// and what was dropped.
export function dropForeignListEntries(lines, sessions) {
  const listIds = new Set(lines.filter((l) => l.from === "client" && l.message?.method === "session/list").map((l) => `${l.process}:${l.message.id}`));
  const dropped = [];
  const kept = lines.map((l) => {
    const m = l.message;
    if (l.from !== "server" || m?.method !== undefined || !listIds.has(`${l.process}:${m?.id}`) || !Array.isArray(m?.result?.sessions)) return l;
    dropped.push(...m.result.sessions.filter((s) => !sessions.has(s?.sessionId)));
    return { ...l, message: { ...m, result: { ...m.result, sessions: m.result.sessions.filter((s) => sessions.has(s?.sessionId)) } } };
  });
  return { lines: kept, dropped };
}

// The strings a dropped entry carries that are long enough to find again.
const droppedStrings = (entries) => {
  const out = new Set();
  const walk = (v) => {
    if (typeof v === "string" && v.length >= 4) {
      out.add(v);
      out.add(JSON.stringify(v).slice(1, -1));
    } else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  entries.forEach(walk);
  return [...out];
};

// ---- The server's environment

// The variables the server's process does not get: the word, and every key,
// token or credential, so no sign-in by key rides in on the environment.
// With `minimal`, only MINIMAL_ENV's.
export const KEY_VARIABLE = /API_?KEY|CREDENTIALS|TOKEN/i;
export function serverEnv(env = process.env, { minimal = false } = {}) {
  const kept = {};
  const removed = [];
  for (const [k, v] of Object.entries(env)) {
    if (k === WORD.variable) continue;
    if (KEY_VARIABLE.test(k) || (minimal && !MINIMAL_ENV.some((m) => m.toLowerCase() === k.toLowerCase()))) removed.push(k);
    else kept[k] = v;
  }
  return { env: kept, removed: removed.sort() };
}

// ---- A run

class Stop extends Error {}
// A run that ends early with something to write: a finding.
class Ended extends Error {}

// One server process: its requests, notifications and waits. `run` collects
// every line both ways.
function startServer(run, cwd) {
  const n = run.servers.length + 1;
  const child = startProcess(run.agy, run.args, WORD, { cwd, env: run.env });
  const server = { n, child, stderr: [], pending: new Map(), waits: new Set(), nextId: 0 };
  server.exited = new Promise((resolve) => {
    child.on("error", (error) => resolve({ code: null, signal: `spawn error: ${error.code ?? error.message}` }));
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });
  server.exited.then(() => {
    server.closed = true;
    for (const w of [...server.waits]) w.done(null);
  });

  const record = (from, message) => run.lines.push({ t: Date.now() - run.started, process: n, from, message });
  server.write = (message) => {
    const refusal = guardOutgoing(message, run);
    // Refused before a byte of it reaches the server.
    if (refusal) return run.stop(`the recorder would send ${refusal}`);
    const full = { jsonrpc: "2.0", ...message };
    record("client", full);
    if (run.unknown !== undefined && message.params?.sessionId === run.unknown) run.unknownSent = true;
    child.stdin.write(JSON.stringify(full) + "\n");
  };
  // A request's answer, not yet waited for.
  server.send = (method, params) => {
    const id = server.nextId++;
    const answer = new Promise((resolve) => server.pending.set(id, { resolve, method }));
    server.write({ id, method, params });
    return answer;
  };
  // A request, answered with its response, or a stop after `ms`.
  server.request = (method, params, ms = DEADLINE.response) => server.wait(server.send(method, params), ms, `the answer to ${method}`);
  server.notify = (method, params) => server.write({ method, params });
  // `promise`'s value, or a stop when the run is stopped, the process ends,
  // or `ms` passes. With `mayPass`, a deadline passed answers null instead;
  // with `mayExit`, so does the process's end.
  server.wait = async (promise, ms, what, { mayPass, mayExit } = {}) => {
    const value = await within(Promise.race([promise, run.stopped, server.exited.then(() => null)]), ms);
    if (run.refused) throw new Stop(run.refused);
    if (value === null || value === undefined) {
      if (server.closed && mayExit) return null;
      else if (server.closed) run.stop(`the server ended while the recorder waited for ${what}`);
      else if (mayPass) return null;
      else run.stop(`the deadline passed waiting for ${what}`, arrived(run, server));
    }
    if (run.refused) throw new Stop(run.refused);
    return value;
  };
  // The next server message `want` accepts.
  server.next = (want, ms, what) => {
    let wait;
    const seen = new Promise((resolve) => {
      wait = { want, done: (m) => (server.waits.delete(wait), resolve(m)) };
      server.waits.add(wait);
    });
    return server.wait(seen, ms, what);
  };

  const onMessage = (message) => {
    record("server", message);
    // A stopping run allows nothing: a permission request still coming is denied.
    if (run.refused) {
      if (message.method === "session/request_permission") answerPermission(run, server, message, "reject_once");
      for (const w of [...server.waits]) if (w.want(message)) w.done(message);
      return;
    }
    const refusal = guardIncoming(message, run);
    // An update may come before the answer that names the session it is for
    // (session/new, session/fork): held until that answer, then checked.
    if (refusal === NOT_OWN && run.creating && message.method === "session/update") {
      run.unclaimed.push(message);
    } else if (refusal && refusal !== NOT_OWN && message.method === "session/request_permission" && denyOption(message)) {
      // A request the guard refuses for an own session is denied, and the run
      // goes on: the guard refused it before anything ran. Another session's
      // request stops the run, below.
      answerPermission(run, server, message, denyOption(message).kind);
      run.denied.push({ step: run.step, why: refusal, call: describeCall(message.params.toolCall) });
      return;
    } else if (refusal) {
      // A permission request is answered before the run stops (denied, or
      // cancelled when it offers no deny option), and the stop waits for the
      // server's next message or its end, at most a short grace: a stop at
      // once can end it with the answer unread in its pipe.
      if (message.method === "session/request_permission") {
        answerPermission(run, server, message, denyOption(message)?.kind ?? "cancelled");
        run.denial = within(
          new Promise((resolve) => {
            const wait = { want: () => true, done: (m) => (server.waits.delete(wait), resolve(m)) };
            server.waits.add(wait);
          }),
          DEADLINE.denial,
        );
      }
      return run.stop(refusal, stopFindings(message, refusal));
    }
    if (message.method === undefined && server.pending.has(message.id)) {
      const { resolve, method } = server.pending.get(message.id);
      // A session the run made is its own from the moment the answer naming
      // it is read, before any message after it.
      if ((method === "session/new" || method === "session/fork") && message.result?.sessionId) run.sessions.add(message.result.sessionId);
      resolve(message);
      server.pending.delete(message.id);
    } else if (message.method === "session/request_permission") {
      // The kinds it offers, for the prompts after (play's skip).
      run.offered = new Set((message.params?.options ?? []).map((o) => o.kind));
      const answer = run.answer;
      if (answer === "none") run.waiting.push({ server, message });
      else {
        answerPermission(run, server, message, answer ?? "reject_once");
        if (!answer) run.stop("a permission request during a prompt that expected none");
      }
    } else if (message.method === "elicitation/create" && run.clientCapabilities.elicitation) {
      server.write({ id: message.id, result: answerQuestion(message.params, run.question) });
    } else if (message.method === "mcp/message" && message.id !== undefined) {
      // A call to the canned tool server over this connection.
      const { requestId, method, params } = message.params;
      Promise.resolve(answerMcp({ id: requestId, method, params }, { picture: PICTURE, alwaysLoad: true, delayFor: () => 0, wait: (ms) => new Promise((r) => setTimeout(r, ms)) })).then((inner) =>
        server.write({ id: message.id, result: inner.error ? { error: inner.error } : { result: inner.result } }),
      );
    } else if (message.method !== undefined && message.id !== undefined) {
      // A request the scenario does not answer: answered with an error, which
      // reaches nothing, and recorded.
      server.write({ id: message.id, error: { code: -32601, message: "Method not found" } });
    }
    for (const w of [...server.waits]) if (w.want(message)) w.done(message);
  };
  eachLine(child.stdout, (line) => {
    run.lastHeard = Date.now();
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return record("server", line);
    }
    onMessage(message);
  });
  eachLine(child.stderr, (line) => server.stderr.push({ t: Date.now() - run.started, line }));

  // Closes stdin and gives the server a grace period, then stops its tree.
  server.end = async () => {
    server.ended = true;
    child.stdin.end();
    const exit = (await within(server.exited, DEADLINE.exitGrace)) ?? (stopTree(child), await within(server.exited, DEADLINE.exitGrace));
    run.exits[n - 1] = exit ?? { code: null, signal: "not stopped" };
  };
  run.servers.push(server);
  return server;
}

const optionsOf = (field) => field?.enum ?? (field?.oneOf ?? field?.anyOf ?? []).map((o) => o.const);
// Whether a question's field takes several choices.
const takesSeveral = (field) => field?.type === "array";

// The answer to a question (`elicitation/create`): in form mode, accepted
// with `choice` for each field it fits (an option of an enum or `oneOf`
// naming it, else the first option; a string the choice; a boolean true; a
// number 1); any other mode declined. `choice` may instead be `{ decline }`;
// `{ own }`, those words in each free-text field (`q<n>_other`) alone; or
// `{ several: n }`, the first n options where a field takes several and the
// first elsewhere, no free text.
export function answerQuestion(params, choice) {
  if (choice?.decline || (params?.mode !== undefined && params.mode !== "form")) return { action: "decline" };
  const content = {};
  for (const [key, field] of Object.entries(params?.requestedSchema?.properties ?? {})) {
    const other = key.endsWith("_other");
    if (choice?.own !== undefined) {
      if (other) content[key] = choice.own;
      continue;
    }
    if (choice?.several) {
      if (!other) content[key] = takesSeveral(field) ? optionsOf(field.items).slice(0, choice.several) : optionsOf(field)[0];
      continue;
    }
    const options = optionsOf(field);
    if (options.length) content[key] = options.find((o) => String(o).toLowerCase().includes(String(choice).toLowerCase())) ?? options[0];
    else if (field.type === "boolean") content[key] = true;
    else if (field.type === "number" || field.type === "integer") content[key] = 1;
    else content[key] = choice;
  }
  return { action: "accept", content };
}

// A permission request's deny option: reject once, else reject always.
const denyOption = (message) => {
  const options = message.params?.options ?? [];
  return options.find((o) => o.kind === "reject_once") ?? options.find((o) => o.kind === "reject_always");
};

// Answers a permission request with the option of `kind`, or `cancelled`.
// A kind the request does not offer stops the run.
function answerPermission(run, server, message, kind) {
  const chosen = kind === "cancelled" ? null : (message.params?.options ?? []).find((o) => o.kind === kind);
  server.write({ id: message.id, result: { outcome: chosen ? { outcome: "selected", optionId: chosen.optionId } : { outcome: "cancelled" } } });
  if (kind !== "cancelled" && !chosen) run.stop(`a permission request with no ${kind} option`);
}

// Waits until the server has been quiet for `run.quietMs`, at most quietCap,
// so trailing notifications (a title, the command list) are recorded.
async function settle(run) {
  const until = Date.now() + DEADLINE.quietCap;
  while (Date.now() < until && !run.refused && Date.now() - run.lastHeard < run.quietMs) {
    await new Promise((r) => setTimeout(r, Math.min(run.quietMs, 100)));
  }
  if (run.refused) throw new Stop(run.refused);
}

// The small picture, and a 6 MB one that barely compresses, made once.
const PICTURE = png(8, 8);
let big;
const bigPng = () => (big ??= png(1450, 1450, { noise: true }));

// A step's params with each `$NAME` string replaced by the run's value, or
// null when one has none (a fork the server did not offer).
function resolveParams(params, run) {
  const folder = run.folder;
  const values = {
    $SESSION: run.names.$SESSION,
    $FORK: run.names.$FORK,
    $SECOND: run.names.$SECOND,
    $CUT: run.names.$CUT,
    $FOLDER: folder,
    $SECOND_FOLDER: run.second,
    $FOLDER_LOWER: folder.replace(/^[A-Z]:/, (d) => d.toLowerCase()),
    $FOLDER_SLASH: folder.replace(/\\/g, "/"),
    $FOLDER_URL: /^[A-Za-z]:/.test(folder) ? `/${folder.replace(/\\/g, "/")}` : folder,
    $TOOL_SERVERS: run.toolServers,
    $ACP_SERVER: run.toolServers.find((s) => s.type === "acp")?.name,
    $NOTE_URI: pathToFileURL(join(folder, "note.txt")).href,
    $SUB_URI: pathToFileURL(join(folder, "sub")).href,
    $NOTE_TEXT: SCENARIOS[run.scenario]?.files?.["note.txt"],
    $NAMED_URI: pathToFileURL(join(folder, NAMED)).href,
    $SUB_SLASH_URI: pathToFileURL(join(folder, "sub") + sep).href,
    $UNKNOWN: run.unknown,
  };
  // The pictures, made only when a step names them.
  const pictures = { $PICTURE_PNG: () => PICTURE, $BIG_PNG: bigPng, $GIF: () => GIF, $JPEG: () => JPEG, $WEBP: () => WEBP };
  let missing = null;
  const walk = (v) => {
    if (typeof v === "string" && v in pictures) return pictures[v]().toString("base64");
    if (typeof v === "string" && v.startsWith("$")) {
      if (values[v] === undefined) missing = v;
      return values[v];
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const resolved = walk(params);
  return missing ? { missing } : { params: resolved };
}

// Stops the run when a request was answered with an error.
const answered = (run, response, what) => {
  if (response.error) run.stop(`${what} failed: ${response.error.message}`);
  if (run.refused) throw new Stop(run.refused);
  return response.result ?? {};
};

// A request that makes a session (session/new, session/fork; the answer
// makes it the run's own as it is read), and the updates held while it was
// made, which must be its.
async function createSession(run, server, method, params) {
  run.creating = true;
  const result = answered(run, await server.request(method, params, DEADLINE.turn), method);
  run.creating = false;
  for (const held of run.unclaimed.splice(0)) {
    const refusal = guardIncoming(held, run);
    if (refusal) run.stop(refusal, stopFindings(held, refusal));
  }
  if (run.refused) throw new Stop(run.refused);
  return result;
}

// `initialize` on a new process, working in `cwd`.
async function initialize(run, cwd = run.folder) {
  const server = startServer(run, cwd);
  let response;
  try {
    response = await server.request("initialize", { protocolVersion: 1, clientCapabilities: run.clientCapabilities, clientInfo: { name: "ersa-recorder", version: "0" } });
  } catch (error) {
    // A process started with arguments beyond `acp` ended before
    // it answered: it may not know one. That is a finding, written with its
    // exit and its stderr, not a failure.
    if (error instanceof Stop && server.closed && run.args.length > 1) {
      run.exits[0] = await server.exited;
      run.refused = null;
      run.finding = `the server ended before it answered initialize, started as \`agy ${run.args.join(" ")}\`: it may not know an argument`;
      throw new Ended();
    }
    throw error;
  }
  const init = answered(run, response, "initialize");
  run.version ??= init.agentInfo?.version;
  run.init = init;
  run.authMethods = init.authMethods ?? [];
  return server;
}

// Sets `setting` to the choice `pick` names, or notes it skipped. With
// `inTurn`, an answer that never comes is noted and a refusal passes.
async function changeSetting(run, server, setting, pick, at, sessionId = run.names.$SESSION, { inTurn } = {}) {
  const choice = choose(setting, pick, run.state, setting === "model" ? run.wantModel : undefined);
  if (!choice) {
    run.skipped.push({ step: at, setting, pick, why: `the server lists no ${pick} ${setting}` });
    return null;
  }
  const params = choice.method === "session/set_mode" ? { sessionId, modeId: choice.value } : { sessionId, configId: choice.configId, value: choice.value };
  if (!inTurn) return setChoice(run, server, setting, choice, answered(run, await server.request(choice.method, params), choice.method), sessionId);
  const sent = Date.now();
  const response = await server.wait(server.send(choice.method, params), turnDeadline(run.agy), `the answer to ${choice.method}`, { mayPass: true, mayExit: true });
  if (!response) run.unanswered.push({ step: at, method: choice.method, waited_ms: Date.now() - sent });
  return response?.result ? setChoice(run, server, setting, choice, response.result, sessionId) : null;
}

// Takes `result`, the server's answer to setting `choice`, as the session's
// state; answers the value set.
function setChoice(run, server, setting, choice, result, sessionId) {
  // The answer's options, or the one set marked current when it has none.
  if (result.configOptions) run.state.configOptions = result.configOptions;
  else if (choice.configId) run.state.configOptions = run.state.configOptions.map((o) => (o.id === choice.configId ? { ...o, currentValue: choice.value } : o));
  if (choice.method === "session/set_mode" && run.state.modes) run.state.modes = { ...run.state.modes, currentModeId: choice.value };
  // What this process has set on this session, for the check before a prompt.
  if (choice.configId) {
    const key = `${server.n} ${sessionId}`;
    run.settings.set(key, { ...run.settings.get(key), [setting]: choice.value });
  }
  return choice.value;
}

// Whether this process has put `sessionId` on the cheapest model and lowest
// reasoning level the server lists: the owner's limit for a real run, so no
// prompt goes to a session that is not.
function onCheapest(run, server, sessionId) {
  const set = run.settings.get(`${server.n} ${sessionId}`) ?? {};
  const model = choose("model", "lowest", run.state, run.wantModel)?.value;
  const level = choose("thought_level", "lowest", run.state)?.value;
  return model !== undefined && set.model === model && (level === undefined || set.thought_level === level);
}

// The opening: `initialize`, a new session, which must start in the default
// mode, then the cheapest model and lowest reasoning level.
async function open(run, scenario) {
  const server = await initialize(run);
  run.toolServers = typeof scenario.toolServers === "function" ? scenario.toolServers(run.init, run.folder) : (scenario.toolServers ?? []);
  const created = await createSession(run, server, "session/new", { cwd: run.folder, mcpServers: run.toolServers });
  if (!created.sessionId) run.stop("session/new answered no session id");
  if (run.refused) throw new Stop(run.refused);
  run.names.$SESSION = created.sessionId;
  run.state = { configOptions: created.configOptions ?? [], modes: created.modes };
  // A permission is asked only in the default mode; in another, a command
  // the scenario means to deny would run.
  const mode = created.modes?.currentModeId;
  if (!MODES.default.test(String(mode))) run.stop(`the session started in the mode ${mode ?? "(none named)"}, not the default`);
  if (run.refused) throw new Stop(run.refused);
  run.model = await changeSetting(run, server, "model", "lowest", "opening");
  // Never a prompt on a model not known to be cheap, and never a models step or
  // a change to a named model with no cheapest model to end on; a scenario with
  // none of them only notes it.
  if (!run.model && scenario.steps.some((s) => s.step === "prompt" || s.step === "models" || (s.setting === "model" && s.pick !== "lowest"))) {
    run.stop(`name the cheapest model with --model; the server offers: ${choicesOf((run.state.configOptions ?? []).find((o) => o.category === "model")).map((c) => c.value).join(", ") || "no model option"}`);
  }
  if (run.refused) throw new Stop(run.refused);
  const level = await changeSetting(run, server, "thought_level", "lowest", "opening");
  run.slug = slugOf(created, run.model, level);
  // Known before a turn is spent on a session that could not be renamed.
  if (run.titles.length && !run.slug) run.stop("the server lists no name for the cheapest model that the CLI's own command takes");
  await settle(run);
  return server;
}

// The option kinds a permission request may offer.
const KINDS = ["allow_once", "allow_always", "reject_once", "reject_always"];

// `session/cancel`, and the protocol's answer to every permission request
// still waiting: cancelled.
function cancelTurn(run, server, sessionId) {
  server.notify("session/cancel", { sessionId });
  for (const w of run.waiting.splice(0)) answerPermission(run, w.server, w.message, "cancelled");
}

// Whether the call a permission request is for has gone on since: agy 1.5.31
// reports it `pending` until the answer, and in another status after it
// (fixtures 06, 08 and 14).
export function wentOn(run, { server, message }) {
  const since = run.lines.slice(run.lines.findIndex((l) => l.message === message) + 1);
  return since.some(({ process, from, message: { method, params } = {} }) => process === server.n && from === "server" && method === "session/update" && params?.update?.sessionUpdate === "tool_call_update" && params.update.toolCallId === message.params.toolCall?.toolCallId && params.update.status !== "pending");
}

// A prompt whose silence is itself a finding: past its deadline it is
// canceled, noted for the meta file, and the run goes on. A process that does
// not answer the cancel either is ended, as a restart ends one.
async function promptOrCancel(run, server, params, step, turnMs) {
  const sent = Date.now();
  const answer = server.send("session/prompt", params);
  const what = "the answer to session/prompt";
  const inTime = await server.wait(answer, turnMs, what, { mayPass: true });
  if (inTime) return inTime;
  const waited = Date.now() - sent;
  // A permission the turn still asks for is for a turn the client canceled;
  // once it is over, a request is answered as the step says again.
  const stepAnswer = run.answer;
  run.answer = "cancelled";
  cancelTurn(run, server, params.sessionId);
  const late = await server.wait(answer, DEADLINE.cancel, what, { mayPass: true });
  run.answer = stepAnswer;
  run.unanswered.push({ step, waited_ms: waited, answered_after_cancel: late !== null, stop_reason: late?.result?.stopReason ?? null });
  if (!late) await server.end();
  return late;
}

// Plays the scenario's steps, starting on `latest`: each goes to the
// process its `in` names, else the latest started.
async function play(run, latest, steps) {
  const owed = new Set();
  let since = run.lines.length;
  for (const [i, s] of steps.entries()) {
    run.at = stepLine(steps, i);
    run.step = i;
    run.mark = run.lines.length;
    const skip = (why) => run.skipped.push({ step: i, ...(s.method && { method: s.method }), why });
    // What the owner has to know of: noted, and shown to him at the terminal.
    const report = (why, result) => {
      skip(why);
      console.error(`${why}. It printed:\n${printed(result)}`);
    };
    const server = s.in ? run.servers[s.in - 1] : latest;
    // A message of content blocks to the step's session, owed an answer, and
    // only to a session this process has on the cheapest model and lowest level.
    const send = (blocks) => {
      const resolved = resolveParams({ sessionId: s.session ?? "$SESSION", prompt: blocks, needs: s.needs ?? null }, run);
      if (resolved.missing) return skip(`${resolved.missing} has no value`);
      if (!onCheapest(run, server, resolved.params.sessionId)) run.stop("a prompt to a session not on the cheapest model and lowest reasoning level");
      if (run.refused) throw new Stop(run.refused);
      run.answer = s.answer;
      run.question = s.question ?? SCENARIOS[run.scenario].question;
      since = run.lines.length;
      const { needs: _needs, ...params } = resolved.params;
      for (const block of params.prompt) if (block?.type === "resource_link") run.links.add(block.uri);
      // The commands a text block asks for, in backticks: the only ones a
      // permission request may run.
      for (const block of params.prompt) if (block?.type === "text") for (const [, command] of block.text.matchAll(/`([^`]+)`/g)) run.asked.add(command.trim());
      const turnMs = turnDeadline(run.agy, process.env, s.turnMs);
      // Its process is ended under it, so it is owed no answer.
      if (s.cutOff) return server.wait(server.send("session/prompt", params), turnMs, "the answer to session/prompt", { mayPass: true, mayExit: true });
      const answer = s.unanswered === "record" ? promptOrCancel(run, server, params, i, turnMs) : server.request("session/prompt", params, turnMs);
      owed.add(answer);
      return answer;
    };
    if (s.step === "reply") {
      // The question came as a request, already answered: nothing to send.
      if (run.lines.slice(since).some((l) => l.from === "server" && l.message?.method === "elicitation/create")) skip("the question came as a request, answered");
      else await send([text(s.text)]);
    }
    if (s.step === "prompt" && KINDS.includes(s.answer) && run.offered && !run.offered.has(s.answer)) {
      skip(`the run's latest permission request offered no ${s.answer} option`);
      continue;
    }
    if (s.step === "prompt") {
      const answer = send(typeof s.text === "string" ? [text(s.text)] : s.text);
      if (!answer) continue;
      // Waited for by `turns` when not here; a stop it ends in shows there.
      if (s.wait) await answer;
      else answer.catch(() => {});
      // What the server offered in place of the shape asked for is recorded as
      // it came; the meta file says the shape is missing.
      const asked = () => run.lines.slice(since).filter((l) => l.from === "server" && l.message?.method === "elicitation/create");
      if (s.expect === "several" && !asked().some((l) => Object.values(l.message.params?.requestedSchema?.properties ?? {}).some(takesSeveral))) run.skipped.push({ step: i, why: "no question offered several choices" });
    }
    if (s.step === "wait") {
      const want = (m) => (s.update ? m.method === "session/update" && m.params?.update?.sessionUpdate === s.update : m.method === s.request);
      // What came before the wait began counts: look back to the latest prompt.
      if (s.ms) await new Promise((r) => setTimeout(r, s.ms));
      else if (!run.lines.slice(since).some((l) => l.from === "server" && want(l.message))) await server.next(want, DEADLINE.wait, s.update ?? s.request);
    }
    if (s.step === "call") {
      const resolved = resolveParams(s.params, run);
      if (!offers(run.init, s.method)) skip("the server's initialize answer does not offer it");
      else if (resolved.missing) skip(`${resolved.missing} has no value`);
      else if (s.notify) server.notify(s.method, resolved.params);
      else {
        let result;
        if (s.as) result = await createSession(run, server, s.method, resolved.params);
        else {
          const sent = Date.now();
          const response = s.recordSilence
            ? await server.wait(server.send(s.method, resolved.params), s.recordSilence, `the answer to ${s.method}`, { mayPass: true, mayExit: s.mayExit })
            : await server.request(s.method, resolved.params, DEADLINE.turn);
          if (!response) {
            run.unanswered.push({ step: i, method: s.method, waited_ms: Date.now() - sent, ...(server.closed && { exited: true }) });
            await settle(run);
            continue;
          }
          if (s.mayFail && response.error) {
            skip(`the server answered it with an error: ${response.error.message}`);
            await settle(run);
            continue;
          }
          result = answered(run, response, s.method);
        }
        if (s.method === "session/list" && !Array.isArray(result.sessions)) run.stop("a session list answer without a sessions array, which the recorder cannot redact");
        // A session the run made (a fork) is its own, under a name.
        if (s.as && result.sessionId) run.names[s.as] = result.sessionId;
        // A session this process makes, loads, resumes or forks may come back
        // on another model: the cheapest model and lowest level again, set
        // here so no scenario can leave them out.
        // The id of no one's is no session of the run's to set.
        const unknown = run.unknown !== undefined && resolved.params.sessionId === run.unknown;
        if (!unknown && ["session/new", "session/load", "session/resume", "session/fork"].includes(s.method)) {
          if (result.configOptions) run.state.configOptions = result.configOptions;
          const id = ["session/new", "session/fork"].includes(s.method) ? result.sessionId : resolved.params.sessionId;
          if (s.asAnswered) {
            // Whatever this process set on it before no longer holds: a prompt
            // to it is refused.
            run.settings.delete(`${server.n} ${id}`);
            skip("the model and level are left as answered, so updatedAt shows the load alone");
          } else {
            await changeSetting(run, server, "model", "lowest", i, id);
            await changeSetting(run, server, "thought_level", "lowest", i, id);
          }
        }
      }
    }
    if (s.step === "change") {
      const changed = changeSetting(run, server, s.setting, s.pick, i, undefined, { inTurn: s.wait === false });
      if (s.wait === false) {
        owed.add(changed);
        changed.catch(() => {});
      } else await changed;
    }
    if (s.step === "answer") {
      run.answer = s.kind;
      for (const w of run.waiting.splice(0)) {
        if (wentOn(run, w)) skip(`the call ${w.message.params.toolCall?.title} went on before its permission request was answered`);
        else answerPermission(run, w.server, w.message, s.kind);
      }
    }
    if (s.step === "models") {
      // The list as it stood when the step began: each answer may change it.
      const option = (run.state.configOptions ?? []).find((o) => o.category === "model");
      for (const { value } of choicesOf(option)) {
        const sessionId = run.names.$SESSION;
        const response = await server.request("session/set_config_option", { sessionId, configId: option.id, value });
        if (response.error) run.skipped.push({ step: i, setting: "model", value, why: `the server refused it: ${response.error.message}` });
        else setChoice(run, server, "model", { configId: option.id, value }, response.result ?? {}, sessionId);
        await settle(run);
      }
    }
    if (s.step === "cancel") cancelTurn(run, server, run.names.$SESSION);
    if (s.step === "turns") {
      await Promise.all([...owed]);
      owed.clear();
    }
    if (s.step === "restart") await server.end();
    if (s.step === "restart" || s.step === "start") latest = await initialize(run, s.second ? run.second : run.folder);
    if (s.step === "remove") {
      // No process may hold the folder.
      for (const each of run.servers) if (!each.ended) await each.end();
      removeScratch(run.folder);
      // One the server makes again still goes when the run ends.
      if (!run.keep) removeAtExit(run.folder);
      if (existsSync(run.folder)) run.stop("the scratch folder could not be removed");
    }
    if (s.step === "clean") {
      // A conversation a process still holds open is skipped, so none stays up.
      for (const each of run.servers) if (!each.ended) await each.end();
      const id = resolveParams(s.session, run).params;
      const preview = await oneShot(run, ["conversations", "clean", "--dry-run", id]);
      const why = cleanRefusal(preview, id);
      if (why) {
        run.commands.push(unprinted(preview));
        report(`not deleted: ${why}`, preview);
      } else {
        const done = await oneShot(run, ["conversations", "clean", "--yes", id]);
        const other = showsOther(done, id);
        run.commands.push(preview, other ? unprinted(done) : done);
        if (other) report("the deletion's output named another conversation, so it is not written: check your Antigravity session list", done);
        else if (done.exit !== 0) report(`the deletion exited ${done.exit}`, done);
      }
    }
    if (s.step === "rename") {
      if (!s.open) for (const each of run.servers) if (!each.ended) await each.end();
      const id = resolveParams(s.session, run).params;
      if (s.by === "stream") run.streamed = s.title;
      if (s.by === "stream" || streamTook(run)) {
        const { stdout, ...done } = await oneShot(run, ["--conversation", id, ...STREAM, run.slug], run.second, said(s.title));
        const other = showsOther({ ...done, stdout }, id);
        run.commands.push(other ? unprinted(done) : { ...done, events: eventsOf(stdout) });
        if (other) report("the rename's output named another conversation, so it is not written: check your Antigravity session list", { ...done, stdout });
      } else run.commands.push(await hubRename(run, id, s.title, s.watch && run.names[s.watch]));
    }
    if (s.step === "kill") {
      server.ended = true;
      server.child.kill("SIGKILL");
      run.exits[server.n - 1] = (await within(server.exited, DEADLINE.exitGrace)) ?? { code: null, signal: "not stopped" };
    }
    if (s.step === "left") run.left.push({ step: i, ...(await serversLeft(run)) });
    if (run.refused) throw new Stop(run.refused);
    // A quiet wait only once nothing is under way: during a turn the server
    // is never quiet, and the next step must land inside it. A change or an
    // answer in one takes it all the same: only a hold or the turn's end
    // follows them.
    if (s.step !== "wait" && !(s.step === "prompt" && !s.wait) && s.step !== "cancel" && s.step !== "clean") await settle(run);
  }
  run.at = "after the last step";
  run.step = null;
}

// A one-shot command (the probe's, `clean` or a rename), in the scratch
// folder unless `cwd` names the second, with the run's environment: when it
// started on the transcript's clock, how long it took, its exit and output. One still running after its
// deadline is stopped with everything it started (a sign-in it opened among
// them), and says so.
async function oneShot(run, args, cwd = run.folder, input = "") {
  const refusal = guardCommand(args, run, cwd, input);
  if (refusal) {
    run.stop(`the recorder would start ${refusal}`);
    throw new Stop(run.refused);
  }
  const began = Date.now();
  const child = startProcess(run.agy, args, WORD, { cwd, env: run.env });
  child.stdin.end(input);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise((resolve) => {
    child.on("error", (error) => resolve({ code: null, signal: `spawn error: ${error.code ?? error.message}` }));
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });
  let exit = await within(exited, DEADLINE.command);
  if (!exit) {
    stopTree(child);
    exit = { ...((await within(exited, DEADLINE.exitGrace)) ?? { code: null }), stopped: `still running after ${DEADLINE.command} ms` };
  }
  const took = { t: began - run.started, ms: Date.now() - began };
  // The sign-in status's text is left out: it names the account and its plan,
  // and its exit code says what the brief needs.
  const output = args[0] === "login" ? {} : { stdout, stderr };
  return { args, ...took, exit: exit.code, ...(exit.signal && { signal: exit.signal }), ...(exit.stopped && { stopped: exit.stopped }), ...output };
}

// `ms`, which a stand-in's run may shorten, so a test need not wait it out.
const standInMs = (run, name, ms) => (isStandIn(run.agy) && Number(process.env[`ERSA_RECORDER_STANDIN_${name}_MS`])) || ms;

// Whether a session list has shown the title a stream gave.
const streamTook = (run) => run.streamed !== undefined && run.lines.some((l) => l.from === "server" && l.message?.result?.sessions?.some((x) => x.title === run.streamed));

// Names the session `id` by a hub of the run's own, up for this alone: what it
// was asked and answered, how long it took to answer at all, and whether its
// port was free again once it had been stopped. With `watch`, what that session
// is doing a while later.
async function hubRename(run, id, title, watch) {
  const args = ["--hub", "--hub-port", String(await freePort())];
  const refusal = guardCommand(args, run, run.second);
  if (refusal) {
    run.stop(`the recorder would start ${refusal}`);
    throw new Stop(run.refused);
  }
  const port = Number(args[2]);
  const token = randomUUID();
  const began = Date.now();
  const child = startProcess(run.agy, args, WORD, { cwd: run.second, env: { ...run.env, [HUB_TOKEN]: token } });
  // Read, so the hub never waits on a full pipe, and not kept: it prints an
  // address that holds a token.
  child.stdout.resume();
  child.stderr.resume();
  let exit;
  const exited = new Promise((resolve) => {
    child.on("error", (error) => resolve((exit = { code: null, signal: `spawn error: ${error.code ?? error.message}` })));
    child.on("exit", (code, signal) => resolve((exit = { code, signal })));
  });
  const calls = [];
  const ask = async (method, body) => {
    const refused = guardHub(method, body, run, (whole) => SESSION_ID.test(whole));
    if (refused) run.stop(`the recorder would make ${refused}`);
    else calls.push(await askHub(port, token, method, body));
  };
  const ready = await healthy(port, standInMs(run, "HUB_READY", DEADLINE.command), () => exit !== undefined);
  const readyMs = Date.now() - began;
  if (ready) {
    await ask("GetConversation", { conversationId: id });
    await ask("UpdateConversation", { conversationId: id, annotations: { title } });
    await ask("GetConversation", { conversationId: id });
    if (watch) {
      await new Promise((resolve) => setTimeout(resolve, standInMs(run, "HUB_HOLD", HUB_HOLD_MS)));
      await ask("GetConversation", { conversationId: watch });
    }
  }
  const endedItself = exit;
  stopTree(child);
  await within(exited, DEADLINE.exitGrace);
  if (run.refused) throw new Stop(run.refused);
  return { args, t: began - run.started, ms: Date.now() - began, ...(ready ? { ready_ms: readyMs } : { ready: false }), ...(endedItself && { ended_itself: endedItself }), calls, still_up_after: await healthy(port, 1_000, () => false) };
}

// Each hook event's runs, as the folder's hook noted them: when, on the
// transcript's clock, and during which of its commands or on which side of
// its load; or "never".
function hookRuns(run) {
  let noted = "";
  try {
    noted = readFileSync(join(run.folder, "hook-ran.txt"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const load = run.lines.find((l) => l.from === "client" && l.message?.method === "session/load")?.t;
  const when = (t) => {
    const command = run.commands.findIndex((c) => t >= c.t && t <= c.t + c.ms);
    return command !== -1 ? `during command ${command + 1}` : t < load ? "before the load" : "after the load";
  };
  return Object.fromEntries(
    HOOK_EVENTS.map((event) => {
      const runs = [...noted.matchAll(/^(\S+) (\d+)\r?$/gm)].filter(([, name]) => name === event).map(([, , at]) => ({ t: at - run.started, when: when(at - run.started) }));
      return [event, runs.length ? runs : "never"];
    }),
  );
}

// What the run's tool servers noted (scripts/mcp-canned.mjs), in order: each
// with its time on the transcript's clock and its server, numbered in the
// order they started.
function toolNotes(run) {
  const file = join(run.folder, TOOL_NOTES);
  const notes = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  const pids = notes.filter((n) => n.started).map((n) => n.pid);
  return { pids, notes: notes.map(({ at, pid, ...rest }) => ({ t: at - run.started, server: pids.indexOf(pid) + 1, ...rest })) };
}

// Whether a process is still running.
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// The tool servers still running, by number, once none is or five seconds
// have passed, and how long that took.
async function serversLeft(run) {
  const began = Date.now();
  for (;;) {
    const { pids } = toolNotes(run);
    const running = pids.flatMap((pid, i) => (isRunning(pid) ? [i + 1] : []));
    const ms = Date.now() - began;
    if (!running.length || ms >= DEADLINE.left) return { started: pids.length, running, ms };
    await new Promise((r) => setTimeout(r, 50));
  }
}

// Records `scenario`. Answers the files written, or why nothing was.
export async function record({ scenario: name, agy = namedAgy(), wantModel, out, keep = false, quietMs = 2000 }) {
  const scenario = SCENARIOS[name];
  const { env, removed } = serverEnv(process.env, { minimal: scenario.minimalEnv });
  const made = scratchFolder();
  if (keep) keepFolder(made);
  // The long form of the path (no 8.3 names), as the server reports it.
  const folder = realpathSync.native(made);
  const second = scenario.secondFolder ? scratchFolder() : undefined;
  if (keep && second) keepFolder(second);
  const files = typeof scenario.files === "function" ? scenario.files(folder) : (scenario.files ?? {});
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  const run = {
    agy,
    folder,
    second: second && realpathSync.native(second),
    keep,
    // A session id the server cannot know, made here so that no scenario can
    // name one of the person's.
    unknown: scenario.unknownSession ? randomUUID() : undefined,
    // The addresses the run's prompts linked.
    links: new Set(),
    env,
    scenario: name,
    args: scenario.args ?? ["acp"],
    toolServers: [],
    // The titles its rename steps give, the only ones a rename may.
    titles: scenario.steps.filter((s) => s.step === "rename").map((s) => s.title),
    clientCapabilities: scenario.clientCapabilities ?? {},
    question: scenario.question,
    wantModel,
    quietMs,
    started: Date.now(),
    lastHeard: Date.now(),
    lines: [],
    servers: [],
    exits: [],
    sessions: new Set(),
    // The home folder the server's process inherits, which holds agy's own
    // folder for each session (brainsOf).
    home: homedir(),
    names: {},
    settings: new Map(),
    skipped: [],
    // The permission requests the guard refused and the run denied.
    denied: [],
    // The marked prompts canceled, and the marked calls given up on, for
    // want of an answer.
    unanswered: [],
    // Where the lines of the step under way begin.
    mark: 0,
    waiting: [],
    creating: false,
    unclaimed: [],
    // The one-shot commands run, for the meta file.
    commands: [],
    // Which tool servers still ran, each time a step looked.
    left: [],
    // The commands the run's prompts asked for, in backticks.
    asked: new Set(),
    // Where the run is, for a stop to name, and the step's index (null
    // outside the steps), for a denial.
    at: "during the opening",
    step: null,
    refused: null,
  };
  let stopped;
  run.stopped = new Promise((resolve) => (stopped = resolve));
  const stopAll = () => {
    for (const s of run.servers) stopTree(s.child);
  };
  // The first stop's reason, and the lines that name where it came and what
  // caused it.
  run.stop = (reason, findings = []) => {
    if (!run.refused) [run.refused, run.findings] = [reason, [run.at, ...findings]];
    stopped(null);
    if (run.denial) run.denial.then(stopAll);
    else stopAll();
  };
  const deadline = setTimeout(() => run.stop("the run's deadline passed"), DEADLINE.run);
  deadline.unref();
  try {
    const server = await open(run, scenario);
    await play(run, server, scenario.steps);
    // Every process still up is ended, in the order started.
    for (const s of run.servers) if (!s.ended) await s.end();
    for (const args of scenario.commands ?? []) run.commands.push(await oneShot(run, args));
  } catch (error) {
    if (!(error instanceof Stop || error instanceof Ended)) throw error;
  } finally {
    clearTimeout(deadline);
    // Read, then removed, which ends a tool server still running: one that
    // outlived its process, which stopTree no longer reaches.
    run.toolNotes = toolNotes(run).notes;
    removeFolder(join(run.folder, TOOL_NOTES));
  }
  if (run.refused) {
    await run.denial;
    stopAll();
    return { written: [], refused: run.refused, findings: run.findings, folder, second: run.second };
  }

  const { lines, dropped } = dropForeignListEntries(run.lines, run.sessions);
  const tiers = tierValues(lines.map((l) => l.message));
  const jsonl = lines.map((l) => replaceAll(JSON.stringify({ ...l, message: elideLong(redactTiers(l.message)) }), tiers));
  const meta = {
    cli: "agy",
    args: run.args,
    version: run.version ?? "unknown",
    scenario: name,
    steps: scenario.steps,
    model: run.model ?? null,
    skipped: run.skipped,
    denied: run.denied,
    unanswered: run.unanswered,
    client_capabilities: run.clientCapabilities,
    tool_servers: run.toolServers,
    env: scenario.minimalEnv ? "minimal" : "inherited",
    env_removed: removed,
    commands: run.commands,
    ...(scenario.hooks && { hooks: hookRuns(run) }),
    ...(scenario.toolNotes && { tool_server_notes: run.toolNotes, tool_servers_left: run.left }),
    processes: run.servers.map((s, i) => ({ exit: run.exits[i], stderr: s.stderr })),
    dropped_list_entries: dropped.length,
    ...(run.finding && { finding: run.finding }),
  };
  // A long line a process wrote (a server logging a request) is cut too.
  const metaText = replaceAll(JSON.stringify(elideLong(redactTiers(meta)), null, 2) + "\n", tiers);
  // A dropped entry's value found in a file, unless the run itself carries
  // it too (its own prompt as a title, its own entry's time, a title its steps
  // give, which an earlier run's session has too, its own folders): only
  // another session's own values are its to hide.
  const own = JSON.stringify([scenario.steps, foldersOf(run), lines.filter((l) => l.from === "client"), lines.filter((l) => Array.isArray(l.message?.result?.sessions)).map((l) => l.message.result.sessions)]);
  const strays = droppedStrings(dropped).filter((s) => !own.includes(s) && (jsonl.some((l) => l.includes(s)) || metaText.includes(s)));
  if (strays.length) return { written: [], refused: `${strays.length} value(s) of a dropped session list entry appear elsewhere in the run; nothing was written`, folder };

  const dir = out ?? join(ROOT, "docs", "briefs", "protocol", "fixtures", "antigravity", run.version ?? "unknown");
  mkdirSync(dir, { recursive: true });
  const stem = join(dir, `${nextFixtureNumber(dir)}-${name}`);
  const result = writeRecording({ streams: [{ path: `${stem}.jsonl`, lines: jsonl }], others: [{ path: `${stem}.meta.json`, text: metaText }] });
  return { ...result, folder, second: run.second, ...(run.finding && { finding: run.finding }) };
}

// ---- The command line

const USAGE = `usage: node scripts/record-antigravity.mjs <${Object.keys(SCENARIOS).join("|")}> [--model <value>] [--out <dir>] [--keep] [--quiet-ms <ms>]`;

async function main() {
  // The word first: without it nothing starts and nothing is made, whatever
  // the rest of the command line says.
  const agy = namedAgy();
  const refusal = ownerWordRefusal(agy, WORD);
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  const argv = process.argv.slice(2);
  const option = (flag) => {
    const i = argv.indexOf(flag);
    return i === -1 ? undefined : argv.splice(i, 2)[1];
  };
  const keep = argv.includes("--keep") && argv.splice(argv.indexOf("--keep"), 1).length > 0;
  const wantModel = option("--model");
  const out = option("--out");
  const quiet = option("--quiet-ms");
  const quietMs = quiet === undefined ? 2000 : Number(quiet);
  if (argv.length !== 1 || !Object.hasOwn(SCENARIOS, argv[0]) || !Number.isFinite(quietMs) || quietMs < 0) {
    console.error(USAGE);
    process.exit(1);
  }
  const result = await record({ scenario: argv[0], agy, wantModel, out, keep, quietMs });
  if (result.refused) {
    console.error(`stopped, nothing written: ${result.refused}`);
    for (const f of result.findings ?? []) console.error(`  ${f}`);
    process.exitCode = 1;
  } else {
    for (const f of result.written) console.log(f);
    if (result.finding) console.log(`finding: ${result.finding}`);
  }
  if (keep) for (const folder of [result.folder, result.second].filter((f) => f && existsSync(f))) console.log(`kept the scratch folder ${folder}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
