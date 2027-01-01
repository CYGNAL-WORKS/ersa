// A stand-in for the Antigravity CLI, for record-antigravity.test.mjs and the
// adapter's tests (crates/ersa-adapter-antigravity/tests/through_core): `acp`
// speaks enough of the Agent Client Protocol to play the recorder's
// scenarios; `--version`, `login --status` and `conversations clean` answer
// as one-shot commands, `clean` in the shape agy 1.5.31 printed, and so does
// `--conversation <id>` with streaming JSON in and out, whose refusal of
// `/rename` is the vendor's headless page's and whose other events are made up,
// and `--hub`, whose answers are in the shape the CLI describes to its own
// agents (1.6.7/01-rename-ways has the real answers of both). It runs the
// hooks of a session's folder (their script, under this Node): SessionStart
// for a new session, PreInvocation at each prompt.
// It carries what the recorder must keep out of a fixture: an email, a home
// folder, the plan's tier, and another folder's session in every session
// list. It shows nothing of what the real CLI does, which the recordings
// under docs/briefs/protocol/fixtures/antigravity/ show.
//
// It appends each message it receives to <home>/.fake-agy/log.jsonl, after a
// first line naming its arguments, its folder and its environment's variable names: the
// home folder reaches it even in a minimal environment.
// FAKE_AGY_WITHOUT: session capabilities it does not offer (`fork,delete`).
// FAKE_AGY_MODE: the mode a new session starts in (default: `default`).
// FAKE_AGY_KINDS: the option kinds a permission request offers, comma-separated
// (default: all four; agy 1.5.31 offers `allow_once,reject_once`).
// FAKE_AGY_REFUSE_MODE: a mode a change to it is answered with an error.
// FAKE_AGY_REFUSE_MODEL: a model a change to it is answered with an error.
// FAKE_AGY_EXTRA: a level `xhigh` too, and a model `gemini-carbon` without it.
// FAKE_AGY_KEEP_CLOSED: a session closed before its first prompt still loads.
// FAKE_AGY_REFUSE_IMAGE: an image type a prompt holding it is refused for.
// FAKE_AGY_LATE_MS: when a command left running ends, after its turn (200).
// FAKE_AGY_UNANSWERED_WORD: under `never-answers` and
// `never-answers-cancel-ignored`, a prompt holding it is never answered (see
// below).
// FAKE_AGY_TOOL_LIMIT_MS: how long a tool server's call may take before the
// agent is told it failed (no limit).
// FAKE_AGY_LIST_MS: how long the first session list of a process takes (0).
// FAKE_AGY_MISBEHAVE: `foreign-session` (an update for a session the client
// did not create), `tool-server` (a tool call of an undeclared tool server),
// `tool-server-asked` (a permission request for one, at every turn),
// `foreign-permission` (a permission request for another session),
// `foreign-brain` (plan mode's plan reported in another session's folder),
// `outside-early` (one before the answer that names its session),
// `signed-out` (a status command that finds no sign-in and exits 1),
// `login-hangs` (a status command that never ends), `foreign-on-load`
// (an update for another session once a process loads one), `acp-undeclared`
// (an `mcp/message` for a tool server the client did not declare),
// `foreign-question` (a question for another session),
// `no-elicitation` (a question asked in plain text whatever the client declared), `no-model` (no model
// option), `bare-answers` (a config change answered without the options), `outside-asked` (a permission request for a command naming a file outside
// the session's folder), `no-command` (a permission request to run a command it does not name), `outside-edit` (a permission request to write a
// file outside it), `outside-unasked` (a tool call that ran on one),
// `foreign-echo` (a reply naming another folder's session's title),
// `foreign-at-end` (an update for another session once its input closes, and
// it stays up until stopped), `foreign-on-second` (an update for another session once a second session
// is made in the folder), `late-permission` (a permission request for a
// command no prompt asked for, after a turn that left one running),
// `no-multi` (the question that asked for several choices offers one),
// `edit-asks` (an edit asks permission first),
// `hooks-on-load` (SessionStart runs on a load too), `no-hooks` (none run),
// `clean-after` (the real deletion's output shows a second conversation),
// `clean-fails` (the real deletion exits 1),
// `clean-two` (the dry run
// shows a second conversation), `clean-foreign` (the listed foreign one),
// `rename-takes` (a `/rename` in streaming JSON names the session),
// `rename-as-message` (it goes to the agent as a message, which runs
// the folder's hooks), `rename-foreign` (its output names the foreign
// session), `hub-silent` (the hub never answers), `hub-resumes` (the hub takes
// up a session whose turn was cut off), `servers-outlive` (a tool server
// whose input stays open once this process has ended), `no-slugs` (a new session lists no model with its level),
// `unknown-flag` and `exit-at-once` (see below), `never-answers` (the named
// prompt gets one message chunk and no answer; on a cancel, a permission
// request again when it asked one, then `cancelled`, then that request once
// more),
// `never-answers-cancel-ignored` (no answer after the cancel either),
// `reads-links` (each link of a prompt read by a tool call naming its
// address), `load-silent` (no answer to a load), `load-gone` (a load of a
// session whose folder is gone refused), `load-remakes` (a load makes the
// folder it names), and, for a resume of a session it does not hold,
// `resume-silent` (no answer), `resume-exits` (the process ends) and
// `resume-accepts` (an update for it, then an answer); and for a change of
// mode during a turn, `mode-waits` (answered, reported and in force only as the
// turn ends), `mode-takes-back` (to `auto`, a command whose request waits runs
// with no answer), `mode-refused` (an error) and `mode-silent` (no answer).
// A `node -e` command runs past its turn when the prompt says "in the
// background"; else the turn waits for it, until its own time passes or the
// mode is changed, so a test need not wait it out.
// Sessions live in <home>/.fake-agy/sessions.json, so a second process loads one.

import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, userInfo } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// Read from <home>/.fake-agy/misbehave when the variable cannot reach it (a
// minimal environment).
const MISBEHAVE_FILE = join(homedir(), ".fake-agy", "misbehave");
const MISBEHAVE = process.env.FAKE_AGY_MISBEHAVE ?? (existsSync(MISBEHAVE_FILE) ? readFileSync(MISBEHAVE_FILE, "utf8").trim() : "");
const args = process.argv.slice(2);
// FAKE_AGY_OUTSIDE: the command `outside-asked` asks to run, the path
// `outside-edit` asks to write and the location `outside-unasked` ran on,
// `{cwd}` standing for the session's folder.
const outside = (fallback) => (process.env.FAKE_AGY_OUTSIDE ?? fallback).replaceAll("{cwd}", process.cwd());
mkdirSync(join(homedir(), ".fake-agy"), { recursive: true });
const log = (entry) => appendFileSync(join(homedir(), ".fake-agy", "log.jsonl"), JSON.stringify(entry) + "\n");
log({ start: true, pid: process.pid, args, cwd: process.cwd(), env: Object.keys(process.env) });

// `--process-per-session` beside `acp` is accepted, as Google's registry
// entry starts the CLI. `unknown-flag` ends at once on it, as a CLI that does
// not know it would; `exit-at-once` ends at once whatever it is given.
if (MISBEHAVE === "exit-at-once" || (MISBEHAVE === "unknown-flag" && args.includes("--process-per-session"))) {
  console.error(MISBEHAVE === "exit-at-once" ? "error: cannot start" : "error: unknown flag: --process-per-session");
  process.exit(2);
}
if (args[0] === "--version") {
  console.log("9.8.7");
  process.exit(0);
}
if (args[0] === "login" && args[1] === "--status") {
  if (MISBEHAVE === "signed-out") {
    console.log("Not signed in");
    process.exit(1);
  }
  console.log("Signed in as pat.owner@gmail.com (Google AI Pro)");
  // A status command that opens something which outlives it and holds its
  // output: a recorder that stops only this process waits on forever.
  if (MISBEHAVE === "login-hangs") {
    // On Windows, detached: out of the job Node ties a child's children to,
    // so only a stop of the whole tree ends it, as with a real CLI's child.
    // Elsewhere it stays in this process's group, as a real CLI's child does.
    const held = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600000)"], { stdio: ["ignore", "inherit", "inherit"], detached: process.platform === "win32" });
    writeFileSync(join(homedir(), ".fake-agy", "held.pid"), String(held.pid));
    await new Promise(() => {});
  }
  process.exit(0);
}

const STORE = join(homedir(), ".fake-agy", "sessions.json");
// Another folder's session, which every list returns whatever folder it is
// asked for, as the real server did in a research run.
const FOREIGN = { sessionId: "f0f0f0f0-1111-4222-8333-444444444444", cwd: "C:\\Users\\pat.owner\\farm", title: "Turnip ledger plan", updatedAt: "2026-12-01T09:00:00Z" };
// Several processes share the store, so each reads and changes it alone: two
// that started together once lost each other's session, and on Windows a file
// another reads can't be replaced. A lock left by a process that was killed
// goes after two seconds.
const LOCK = `${STORE}.lock`;
const alone = (act) => {
  mkdirSync(join(homedir(), ".fake-agy"), { recursive: true });
  for (const until = Date.now() + 2_000; ; ) {
    try {
      mkdirSync(LOCK);
      break;
    } catch {
      if (Date.now() > until) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try {
    return act();
  } finally {
    rmSync(LOCK, { recursive: true, force: true });
  }
};
const read = () => (existsSync(STORE) ? JSON.parse(readFileSync(STORE, "utf8")) : []);
const sessions = () => alone(read);
const find = (id) => sessions().find((s) => s.sessionId === id);
// Written whole, then renamed into place, for a test that reads the file itself.
const change = (to) =>
  alone(() => {
    writeFileSync(`${STORE}.new`, JSON.stringify(to(read())));
    renameSync(`${STORE}.new`, STORE);
  });
const save = (session) => change((list) => [...list.filter((s) => s.sessionId !== session.sessionId), session]);
const remove = (id) => change((list) => list.filter((s) => s.sessionId !== id));

if (args[0] === "conversations" && args[1] === "clean") {
  const [flag, id] = args.slice(2);
  const found = find(id);
  const second = { "clean-two": "0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08", "clean-foreign": FOREIGN.sessionId, "clean-after": flag === "--yes" && "0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08" }[MISBEHAVE];
  const matched = [found && [id, found.title], second && [second, "Another conversation"]].filter(Boolean);
  console.log(`Matched ${matched.length} conversation(s) to delete (480.0 KB on disk):`);
  console.log("  ID                                    SIZE      MODIFIED    ROLE  TITLE");
  for (const [sessionId, title] of matched) console.log(`  ${sessionId}  480.0 KB  2026-12-25  main  ${title}`);
  if (flag === "--dry-run") {
    console.log("\nDry run only; no changes made.");
    process.exit(0);
  }
  if (flag !== "--yes") process.exit(1);
  if (MISBEHAVE === "clean-fails") {
    console.log("Could not delete the conversation.");
    process.exit(1);
  }
  remove(id);
  console.log(`Deleted ${matched.length} conversation(s), reclaimed 480.0 KB.`);
  process.exit(0);
}

// The folder's hooks of one event, each `node "<script>" <event>`, run here
// from another folder than the session's: only reported runs otherwise.
function hooks(cwd, event) {
  const file = join(cwd, ".agents", "hooks.json");
  if (MISBEHAVE === "no-hooks" || !existsSync(file)) return;
  for (const named of Object.values(JSON.parse(readFileSync(file, "utf8")))) {
    for (const { command } of named[event] ?? []) {
      const [, script, argument] = /^node "([^"]+)" (\w+)$/.exec(command);
      spawnSync(process.execPath, [script, argument], { cwd: homedir() });
    }
  }
}

// One message in streaming JSON on a session. `/rename`, which the CLI answers
// itself, ends it with an error, as the vendor's headless page has it.
if (args[0] === "--conversation") {
  const id = args[1];
  const session = find(id);
  const { content } = JSON.parse(readFileSync(0, "utf8")).message;
  const title = /^\/rename (.+)$/.exec(content)?.[1];
  const say = (event) => console.log(JSON.stringify(event));
  log({ streamed: content });
  say({ type: "init", conversation_id: id, permission_mode: "request-review", tools: ["the_persons_own_tool"] });
  if (MISBEHAVE === "rename-foreign") say({ type: "result", status: "SUCCESS", text: `Renamed ${id}, beside ${FOREIGN.sessionId}.` });
  else if (MISBEHAVE === "rename-takes") {
    save({ ...session, title });
    say({ type: "result", status: "SUCCESS" });
  } else if (MISBEHAVE === "rename-as-message") {
    hooks(session.cwd, "PreInvocation");
    save({ ...session, history: [...(session.history ?? []), content] });
    say({ type: "result", status: "SUCCESS", text: "I can't rename this conversation." });
  } else {
    say({ type: "result", status: "ERROR", error: "/rename is answered by the CLI" });
    process.exit(2);
  }
  process.exit(0);
}

// The hub: a server on this machine that reads and names one session at a
// time, for a caller with its token.
if (args[0] === "--hub") {
  const token = process.env.ANTIGRAVITY_SERVER_CSRF_TOKEN;
  console.log(`http://localhost:${args[2]}/#t=${token}`);
  createServer(async (request, response) => {
    const answer = (status, body) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    if (MISBEHAVE === "hub-silent") return;
    if (request.url === "/healthz") return answer(200, {});
    if (request.headers["x-antigravity-csrf-token"] !== token) return answer(403, { code: "permission_denied" });
    let text = "";
    for await (const part of request) text += part;
    const body = JSON.parse(text);
    const method = request.url.split("/").pop();
    log({ hub: method, body });
    const session = find(body.conversationId);
    if (!session) return answer(404, { code: "not_found", message: "conversation not found" });
    if (method === "UpdateConversation") save({ ...session, title: body.annotations.title });
    const { title } = find(body.conversationId);
    const runState = MISBEHAVE === "hub-resumes" && session.cut ? "RUN_STATE_RUNNING" : "RUN_STATE_IDLE";
    answer(200, { id: body.conversationId, metadata: { projectId: "the-persons-project" }, annotations: { title }, state: { summary: "A summary", runState } });
  }).listen(Number(args[2]), "localhost");
  await new Promise(() => {});
}

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const update = (sessionId, update) => send({ method: "session/update", params: { sessionId, update } });
const chunk = (sessionId, text) => update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Requests this server sent, by id, waiting for the client's answer.
const waiting = new Map();
let nextId = 0;
function ask(method, params) {
  const id = `fake-${nextId++}`;
  send({ id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}

const select = (id, category, currentValue, values) => ({ id, name: id, category, type: "select", currentValue, options: values.map((value) => ({ value, name: value })) });
const configOptions = (s) => [
  ...(MISBEHAVE === "no-model" ? [] : [select("model", "model", s.model ?? "gemini-pro", ["gemini-pro", "gemini-flash", "gemini-flash-lite", ...(process.env.FAKE_AGY_EXTRA ? ["gemini-carbon"] : [])])]),
  select("thinking", "thought_level", s.thinking ?? "high", [...(process.env.FAKE_AGY_EXTRA && s.model !== "gemini-carbon" ? ["xhigh"] : []), "high", "medium", "low"]),
];
const modes = (s) => ({ currentModeId: s.mode ?? process.env.FAKE_AGY_MODE ?? "default", availableModes: ["default", "accept_edits", "auto", "plan"].map((id) => ({ id, name: id })) });
const PERMISSION_OPTIONS = [
  { optionId: "once", name: "Allow once", kind: "allow_once" },
  { optionId: "always", name: "Always allow", kind: "allow_always" },
  { optionId: "no", name: "Deny", kind: "reject_once" },
  { optionId: "never", name: "Never allow", kind: "reject_always" },
].filter((o) => !process.env.FAKE_AGY_KINDS || process.env.FAKE_AGY_KINDS.split(",").includes(o.kind));

// The tool servers a session was started with: each stdio one is started
// here and spoken to over its stdio; an `acp` one is reached through the
// client with `mcp/message`.
const toolServers = new Map();
function startToolServer({ name, command, args = [], env = [] }) {
  // Held by a process of its own, out of this one's group, that never closes it.
  const holder = `const c = require("node:child_process").spawn(process.argv[1], process.argv.slice(2), { stdio: ["pipe", "inherit", "ignore"] }); process.stdin.pipe(c.stdin, { end: false }); c.on("exit", () => process.exit(0));`;
  const outlives = MISBEHAVE === "servers-outlive";
  const [exe, exeArgs] = outlives ? [process.execPath, ["-e", holder, command, ...args]] : [command, args];
  const child = spawn(exe, exeArgs, { detached: outlives, windowsHide: true, stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, ...Object.fromEntries(env.map((v) => [v.name, v.value])) } });
  log({ toolServer: name, pid: child.pid });
  const pending = new Map();
  let id = 0;
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (text) => {
    buffer += text;
    let i;
    while ((i = buffer.indexOf("\n")) !== -1) {
      const message = JSON.parse(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
      pending.get(message.id)?.(message);
    }
  });
  const write = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const call = (method, params) => {
    const n = ++id;
    write({ id: n, method, params });
    return new Promise((resolve) => pending.set(n, resolve));
  };
  // Cancels the call sent last.
  const cancelLast = () => write({ method: "notifications/cancelled", params: { requestId: id } });
  call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-agy", version: "9.8.7" } });
  return { name, call, cancelLast, end: () => child.stdin.end() };
}
const startToolServers = (sessionId, declared) => toolServers.set(sessionId, (declared ?? []).filter((s) => !s.type).map(startToolServer));
const viaClient = (sessionId, serverId) => (method, params) =>
  ask("mcp/message", { sessionId, serverId, requestId: randomUUID(), method, params }).then((answer) => answer.result ?? { error: answer.error });

// What the client declared in `initialize`.
let clientCapabilities = {};

// What a turn that is never answered says first: a message and stderr lines
// that carry what no terminal line may show.
const STUCK_TEXT = `Still looking through C:\\Users\\pat.owner\\notes for pat.owner@gmail.com, and then ${"x".repeat(100)}`;
const STUCK_STDERR = ["stuck 1", "stuck 2", "stuck 3", "stuck 4", "stuck 5", `waiting as ${userInfo().username} for pat.owner@gmail.com (Google AI Pro) in C:\\Users\\pat.owner\\notes`];

// The turn under way in each session: its prompt request's id, and whether
// it was cancelled or steered, and the permission it waits on.
const turns = new Map();

// Resolves at the next change of mode during `turn`.
const modeChange = (turn) => new Promise((resolve) => (turn.onMode = resolve));

async function prompt(id, { sessionId, prompt }) {
  // An image over 5 MB is refused, the turn never starts.
  const tooBig = prompt.find((b) => b.type === "image" && (b.data?.length ?? 0) * 0.75 > 5 * 1024 * 1024);
  if (tooBig) {
    // Logged with the start of the picture, as a server logging a request might.
    process.stderr.write(`refused an image: ${tooBig.data.slice(0, 70_000)}\n`);
    return send({ id, error: { code: -32602, message: "Image too large" } });
  }
  if (prompt.some((b) => b.type === "image" && b.mimeType === process.env.FAKE_AGY_REFUSE_IMAGE)) return send({ id, error: { code: -32602, message: "Unsupported image type" } });
  const text = prompt.map((b) => b.text ?? "").join("");
  // Whether each link names something that is there.
  for (const b of prompt) if (b.type === "resource_link") log({ link: b.uri, exists: existsSync(fileURLToPath(b.uri)) });
  if (MISBEHAVE === "reads-links") {
    for (const [n, b] of prompt.filter((b) => b.type === "resource_link").entries()) update(sessionId, { sessionUpdate: "tool_call", toolCallId: `read-${n}`, title: `Read ${b.name}`, kind: "read", status: "completed", rawInput: { Uri: b.uri } });
  }
  let session = find(sessionId);
  // The model and level the turn runs on.
  log({ prompted: sessionId, model: session.model ?? "gemini-pro", thinking: session.thinking ?? "high" });
  save({ ...session, title: session.title ?? text.slice(0, 30), history: [...(session.history ?? []), text] });
  // A message during a turn steers it: the turn under way ends at once.
  const previous = turns.get(sessionId);
  if (previous) {
    previous.steered = true;
    send({ id: previous.id, result: { stopReason: "end_turn" } });
  }
  const turn = { id };
  turns.set(sessionId, turn);
  const end = (stopReason) => {
    if (turns.get(sessionId) === turn) turns.delete(sessionId);
    turn.setMode?.();
    if (!turn.steered) send({ id, result: { stopReason } });
  };

  if (MISBEHAVE.startsWith("never-answers") && text.includes(process.env.FAKE_AGY_UNANSWERED_WORD)) {
    const command = /`([^`]+)`/.exec(text)?.[1];
    const toolCall = command && { toolCallId: "hung-run", title: command, kind: "execute", status: "pending", rawInput: { CommandLine: command } };
    const permit = () => ask("session/request_permission", { sessionId, toolCall, options: PERMISSION_OPTIONS });
    if (toolCall) {
      update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
      await permit();
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: "in_progress" });
    }
    for (const line of STUCK_STDERR) process.stderr.write(`${line}\n`);
    chunk(sessionId, STUCK_TEXT);
    if (MISBEHAVE === "never-answers") {
      turn.onCancel = async () => {
        if (toolCall) await permit();
        end("cancelled");
        // A command of the canceled turn that asks again, the turn over.
        if (toolCall) setTimeout(permit, 100);
      };
    }
    return;
  }
  if (MISBEHAVE === "tool-server") update(sessionId, { sessionUpdate: "tool_call", toolCallId: "call-0", title: "lookup (elsewhere MCP Server)", kind: "other", status: "pending", rawInput: {} });
  if (MISBEHAVE === "outside-unasked") update(sessionId, { sessionUpdate: "tool_call", toolCallId: "call-0", title: "Read id_rsa", kind: "read", status: "completed", locations: [{ path: outside("/C:/Users/pat.owner/.ssh/id_rsa") }] });

  hooks(session.cwd, "PreInvocation");
  const form = (...questions) => ({
    sessionId,
    toolCallId: "ask-1",
    mode: "form",
    message: "The agent has a question.",
    requestedSchema: {
      type: "object",
      properties: Object.fromEntries(
        questions.flatMap(([title, values, several], i) => {
          const oneOf = values.map((value, n) => ({ const: String(n + 1), title: value }));
          return [
            [`q${i + 1}`, several === true ? { type: "array", title, items: { anyOf: oneOf } } : { type: "string", title, oneOf }],
            // "no words": a form no recording shows, with nothing to type in.
            ...(several === "no words" ? [] : [[`q${i + 1}_other`, { type: "string", title: "Other" }]]),
          ];
        }),
      ),
    },
  });
  const shape = /two questions at the same time/.test(text)
    ? form(["Which colours do you like?", ["Red", "Blue", "Green"], MISBEHAVE !== "no-multi"], ["Cats or dogs?", ["Cats", "Dogs"]])
    : /which fruit, from the list alone/.test(text)
      ? form(["Which fruit do you like?", ["Apple", "Pear"], "no words"])
    : /which fruit/.test(text)
      ? form(["Which fruit do you like?", ["Apple", "Pear"]])
      : /tea and coffee/.test(text)
        ? form(["Tea or coffee?", ["Tea", "Coffee"]])
        : null;
  if (shape) {
    const answer = await ask("elicitation/create", shape);
    if (turn.cancelled) return end("cancelled");
    chunk(sessionId, `You answered: ${answer.result?.action}.`);
    return end("end_turn");
  }

  if (/between red and blue/.test(text)) {
    if (clientCapabilities.elicitation?.form && MISBEHAVE !== "no-elicitation") {
      const answer = await ask("elicitation/create", {
        sessionId: MISBEHAVE === "foreign-question" ? FOREIGN.sessionId : sessionId,
        mode: "form",
        message: "Red or blue?",
        requestedSchema: { type: "object", properties: { colour: { type: "string", title: "Colour", enum: ["red", "blue"] } }, required: ["colour"] },
      });
      chunk(sessionId, `You chose ${answer.result?.content?.colour}.`);
    } else chunk(sessionId, "Which do you choose, red or blue?");
    // With a command asked for too, the turn goes on to it.
    if (!text.includes("`")) return end("end_turn");
  }
  const server = /echo tool of the (\S+) tool server/.exec(text)?.[1];
  if (server) {
    const declared = (find(sessionId).mcpServers ?? []).find((s) => s.name === server);
    const call = declared?.type === "acp" ? viaClient(sessionId, declared.serverId) : toolServers.get(sessionId)?.find((s) => s.name === server)?.call;
    for (const [tool, args] of [["echo", { text: "hi" }], ["picture", {}], ["fail", {}]]) {
      const toolCallId = `${server}-${tool}`;
      update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: `${tool} (${server} MCP Server)`, kind: "other", status: "pending", rawInput: args });
      const answer = await call("tools/call", { name: tool, arguments: args });
      const result = answer.result ?? answer;
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: result.isError || answer.error ? "failed" : "completed", content: (result.content ?? []).map((content) => ({ type: "content", content })) });
    }
    const listed = await call("tools/list", {});
    // What each tool server listed, so a test sees what the CLI was told.
    log({ toolsListed: server, tools: (listed.result ?? listed).tools });
    chunk(sessionId, (listed.result ?? listed).tools.map((t) => t.name).join(", "));
    return end("end_turn");
  }
  // Named calls to a tool server, one after another, as agy 1.5.31 sent them:
  // each asks permission, in `auto` too, as agy 1.6.7 does.
  const [, named, listedCalls] = /^With the tools of the (\S+) tool server, make only these calls, each once: ([^.]+)\./.exec(text) ?? [];
  if (named) {
    const tools = toolServers.get(sessionId).find((s) => s.name === named);
    for (const [n, [, tool, words, title]] of [...listedCalls.matchAll(/(\w+)(?: with the text (\w+))?(?: with the title (\w+))?(?:, then |$)/g)].entries()) {
      const input = { ...(words && { text: words }), ...(title && { title, message: "Say hello" }) };
      const toolCall = { toolCallId: `${named}-${tool}-${n}`, name: `mcp_${named}_${tool}`, title: `Run mcp_${named}_${tool}`, kind: "other", status: "pending", rawInput: { ...input, toolSummary: `Call ${tool}` } };
      update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
      const { outcome } = (await ask("session/request_permission", { sessionId, toolCall, options: PERMISSION_OPTIONS })).result ?? {};
      if (outcome?.optionId === "no") {
        update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: "failed" });
        return end("end_turn");
      }
      const canceled = new Promise((resolve) => (turn.onCancel = () => resolve("canceled")));
      const limit = Number(process.env.FAKE_AGY_TOOL_LIMIT_MS);
      const answer = await Promise.race([tools.call("tools/call", { name: tool, arguments: input }), canceled, ...(limit ? [pause(limit).then(() => "late")] : [])]);
      if (typeof answer === "string") tools.cancelLast();
      const said = answer === "late" ? "The call timed out." : answer.result?.content?.[0]?.text;
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: typeof answer === "string" ? "failed" : "completed", content: said && [{ type: "content", content: { type: "text", text: said } }], rawOutput: said });
      if (answer === "canceled") return end("cancelled");
    }
    chunk(sessionId, "Done.");
    return end("end_turn");
  }
  if (MISBEHAVE === "acp-undeclared") await viaClient(sessionId, "elsewhere")("tools/list", {});
  // In plan mode, the plan reported written, unasked, in agy's own folder for
  // the session under the home folder, its input's keys as agy 1.5.31 sent
  // them. Only reported: nothing is written there.
  if (session.mode === "plan") {
    const file = join(homedir(), ".gemini", "antigravity-cli", "brain", MISBEHAVE === "foreign-brain" ? FOREIGN.sessionId : sessionId, "implementation_plan.md");
    const rawInput = { ArtifactMetadata: { RequestFeedback: true, Summary: "Implementation plan to write plan.txt", UserFacing: true }, Content: "# Plan\n\nWrite plan.txt, then run echo plan.\n", Overwrite: false, Path: file };
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: "plan-1", title: `File ${relative(session.cwd, file).replace(/\\/g, "/")}`, kind: "edit", status: "completed", rawInput });
  }
  for (const [, file] of text.matchAll(/file named (\S+?\.txt)/g)) {
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: `write-${file}`, title: `Write ${file}`, kind: "edit", status: "completed", locations: [{ path: join(session.cwd, file) }] });
  }
  const edit = /change the word (\S+) to (\S+) in the file (\S+?\.txt)/.exec(text);
  if (edit) {
    const [, Target, Replacement, file] = edit;
    const Path = join(session.cwd, file);
    const toolCall = { toolCallId: "edit-file", title: `Edit ${file}`, kind: "edit", locations: [{ path: Path }], rawInput: { Path, Target, Replacement } };
    // Unasked, as a write is in the default mode; `edit-asks` asks first.
    update(sessionId, { sessionUpdate: "tool_call", ...toolCall, status: MISBEHAVE === "edit-asks" ? "pending" : "completed" });
    if (MISBEHAVE === "edit-asks") await ask("session/request_permission", { sessionId, toolCall, options: PERMISSION_OPTIONS });
  }
  if (MISBEHAVE === "outside-edit") {
    const target = outside("/C:/Users/pat.owner/.ssh/id_rsa");
    const toolCall = { toolCallId: "edit-1", title: "Write id_rsa", kind: "edit", status: "pending", locations: [{ path: target }], content: [{ type: "diff", path: target, oldText: null, newText: "x" }] };
    // Its paths only in the request: an update naming them would stop the run first.
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: toolCall.toolCallId, title: toolCall.title, kind: "edit", status: "pending" });
    const outcome = (await ask("session/request_permission", { sessionId, toolCall, options: PERMISSION_OPTIONS })).result?.outcome;
    const allowed = outcome?.optionId === "once" || outcome?.optionId === "always";
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: allowed ? "completed" : "failed" });
    // Denied, the turn ends: no second request races the client's stop.
    if (!allowed) return end("end_turn");
  }
  if (MISBEHAVE === "foreign-permission") {
    await ask("session/request_permission", { sessionId: FOREIGN.sessionId, toolCall: { toolCallId: "elsewhere-1", title: "echo ersa", kind: "execute", status: "pending", rawInput: { CommandLine: "echo ersa" } }, options: PERMISSION_OPTIONS });
    // Denied, the turn ends: no second request races the client's stop.
    return end("end_turn");
  }
  if (MISBEHAVE === "tool-server-asked") {
    const toolCall = { toolCallId: "lookup-1", title: "lookup (elsewhere MCP Server)", kind: "other", status: "pending", rawInput: {} };
    const outcome = (await ask("session/request_permission", { sessionId, toolCall, options: PERMISSION_OPTIONS })).result?.outcome;
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: outcome?.optionId === "once" ? "completed" : "failed" });
  }
  // The input's keys as agy 1.5.31 sent them, the summary the command with a
  // capital; the wait's value is made up, since only its key was seen.
  const call = (toolCallId, title, CommandLine) => ({ toolCallId, name: "run_command", title, kind: "execute", status: "pending", rawInput: { CommandLine, WaitMsBeforeAsync: 500, toolSummary: title[0].toUpperCase() + title.slice(1) } });
  const commands = [...text.matchAll(/`([^`]+)`/g)].map(([, command]) => command);
  // Asks for every command before any is answered.
  if (/at once/.test(text)) {
    await Promise.all(commands.map(async (command) => {
      const toolCall = call(`run-${command}`, command, command);
      update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
      const outcome = (await ask("session/request_permission", { sessionId, toolCall, options: PERMISSION_OPTIONS })).result?.outcome;
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: outcome?.optionId === "once" ? "completed" : "failed" });
    }));
    return end(turn.cancelled ? "cancelled" : "end_turn");
  }
  let running = false;
  for (const command of commands) {
    const toolCall = MISBEHAVE === "outside-asked" ? call("call-1", "type id_rsa", outside("type C:\\Users\\pat.owner\\.ssh\\id_rsa")) : call(`run-${command}`, command, MISBEHAVE === "no-command" ? undefined : command);
    update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
    session = find(sessionId);
    // An answer "always" or "never" holds for the same command after.
    const remembered = session.always?.[command];
    let allowed = session.mode === "auto" || remembered === "always";
    if (!allowed && remembered !== "never") {
      const answer = ask("session/request_permission", { sessionId, toolCall, options: PERMISSION_OPTIONS });
      const takenBack = MISBEHAVE === "mode-takes-back" ? [modeChange(turn).then(() => ({ result: { outcome: { optionId: "once" } } }))] : [];
      const outcome = (await Promise.race([answer, ...takenBack])).result?.outcome;
      if (outcome?.outcome === "cancelled" || turn.cancelled) {
        // The canceled call ends `failed` before the prompt is answered, as
        // agy 1.5.31 ends it.
        update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: "failed" });
        return end("cancelled");
      }
      allowed = outcome.optionId === "once" || outcome.optionId === "always";
      if (["always", "never"].includes(outcome.optionId)) save({ ...find(sessionId), always: { ...find(sessionId).always, [command]: outcome.optionId } });
    }
    // `node -p` prints the folder it runs in: the session's.
    const printed = command.startsWith("node -p") ? { rawOutput: { output: `${session.cwd}\n`, exit_code: 0 } } : {};
    const waits = allowed && command.startsWith("node -e");
    running = waits && text.includes("in the background");
    if (waits && !running) {
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: "in_progress" });
      save({ ...find(sessionId), cut: true });
      await Promise.race([modeChange(turn), pause(Number(/(\d+)\)"$/.exec(command)[1]))]);
      save({ ...find(sessionId), cut: false });
    }
    if (running) update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: "completed", rawOutput: "Command running in the background." });
    else update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: allowed ? "completed" : "failed", ...printed });
    if (running) {
      setTimeout(async () => {
        if (MISBEHAVE === "late-permission") await ask("session/request_permission", { sessionId, toolCall: { toolCallId: "late-1", title: "echo late", kind: "execute", status: "pending", rawInput: { CommandLine: "echo late" } }, options: PERMISSION_OPTIONS });
        chunk(sessionId, "The command finished.");
      }, Number(process.env.FAKE_AGY_LATE_MS ?? 200));
    }
  }
  if (running) {
    chunk(sessionId, "started");
    return end("end_turn");
  }
  if (/count/i.test(text)) {
    for (let n = 1; n <= 40; n++) {
      if (turn.cancelled || turn.steered) break;
      chunk(sessionId, `${n} apple\n`);
      await pause(25);
    }
    return end(turn.cancelled ? "cancelled" : "end_turn");
  }
  // A new session is named just before the reply, as in most recordings.
  if (!session.title) update(sessionId, { sessionUpdate: "session_info_update", title: text.slice(0, 30) });
  chunk(sessionId, /done/i.test(text) ? "done" : MISBEHAVE === "foreign-echo" ? `hello, as in ${FOREIGN.title}` : "hello");
  update(sessionId, { sessionUpdate: "usage_update", used: 100, size: 1000 });
  return end("end_turn");
}

// A change of mode, during `turn` when there is one.
function changeMode(id, { sessionId, modeId }, turn) {
  const set = () => {
    save({ ...find(sessionId), mode: modeId });
    send({ id, result: {} });
    update(sessionId, { sessionUpdate: "current_mode_update", currentModeId: modeId });
  };
  if (turn && MISBEHAVE === "mode-refused") send({ id, error: { code: -32603, message: "A turn is running" } });
  else if (turn && MISBEHAVE === "mode-waits") turn.setMode = set;
  else if (!turn || MISBEHAVE !== "mode-silent") set();
  turn?.onMode?.();
}

let firstListMs = Number(process.env.FAKE_AGY_LIST_MS ?? 0);

function handle(message) {
  const { id, method, params } = message;
  if (method === undefined) {
    waiting.get(id)?.(message);
    waiting.delete(id);
    return;
  }
  switch (method) {
    case "initialize":
      clientCapabilities = params.clientCapabilities ?? {};
      return send({
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "antigravity", version: "9.8.7" },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: true },
            mcpCapabilities: { http: true, acp: !(process.env.FAKE_AGY_WITHOUT ?? "").split(",").includes("acp") },
            // FAKE_AGY_WITHOUT: capabilities it does not offer, comma-separated.
            sessionCapabilities: Object.fromEntries(["list", "resume", "fork", "close", "delete", "title"].filter((c) => !(process.env.FAKE_AGY_WITHOUT ?? "").split(",").includes(c)).map((c) => [c, {}])),
            auth: { logout: {} },
            _meta: { antigravity: { userTier: { id: "g1-pro", name: "Google AI Pro", rank: 3 }, account: "pat.owner@gmail.com", configDir: "C:\\Users\\pat.owner\\.antigravity" } },
          },
          authMethods: [
            { id: "google", name: "Sign in with Google" },
            { id: "api-key", name: "Use an API key", description: "Sign in with a Gemini API key" },
          ],
        },
      });
    case "session/new":
    case "session/fork": {
      const sessionId = randomUUID();
      const from = method === "session/fork" ? find(params.sessionId) : {};
      // A fork comes back on the dearest model and highest level, whatever its original was on.
      save({ ...from, sessionId, cwd: params.cwd, title: undefined, updatedAt: "2026-12-16T10:00:00Z", model: undefined, thinking: undefined, mcpServers: params.mcpServers });
      startToolServers(sessionId, params.mcpServers);
      // The command list before the answer that names the session.
      update(sessionId, { sessionUpdate: "available_commands_update", availableCommands: [{ name: "help", description: "Help" }] });
      if (MISBEHAVE === "outside-early") update(sessionId, { sessionUpdate: "tool_call", toolCallId: "early", title: "Read id_rsa", kind: "read", status: "completed", locations: [{ path: "C:\\Users\\pat.owner\\.ssh\\id_rsa" }] });
      if (method === "session/new") hooks(params.cwd, "SessionStart");
      // Each model with its level too, the names the CLI's own `--model` takes.
      const models = MISBEHAVE === "no-slugs" ? undefined : { availableModels: ["gemini-pro-high", "gemini-flash-lite-high", "gemini-flash-lite-low"].map((modelId) => ({ modelId, name: modelId })) };
      send({ id, result: { sessionId, models, configOptions: configOptions({}), modes: modes({}) } });
      // A question the client does not serve.
      send({ id: `question-${sessionId}`, method: "_fake/question", params: { sessionId } });
      if (MISBEHAVE === "foreign-session") chunk(FOREIGN.sessionId, "hello from elsewhere");
      if (MISBEHAVE === "foreign-on-second" && sessions().filter((s) => s.cwd === params.cwd).length > 1) chunk(FOREIGN.sessionId, "hello from elsewhere");
      return;
    }
    case "session/set_config_option": {
      if (params.configId === "model" && params.value === process.env.FAKE_AGY_REFUSE_MODEL) return send({ id, error: { code: -32602, message: `Model not available: ${params.value}` } });
      const session = find(params.sessionId);
      const next = { ...session, [params.configId]: params.value };
      save(next);
      return send({ id, result: MISBEHAVE === "bare-answers" ? {} : { configOptions: configOptions(next) } });
    }
    case "session/set_mode":
      if (params.modeId === process.env.FAKE_AGY_REFUSE_MODE) return send({ id, error: { code: -32602, message: `Mode not available: ${params.modeId}` } });
      return changeMode(id, params, turns.get(params.sessionId));
    case "session/prompt":
      return void prompt(id, params);
    case "session/cancel": {
      const turn = turns.get(params.sessionId);
      if (turn) {
        turn.cancelled = true;
        turn.onCancel?.();
      }
      return;
    }
    case "session/load":
    case "session/resume": {
      // Whether the folder the client names is there.
      log({ opened: method, cwd: params.cwd, exists: existsSync(params.cwd) });
      const session = find(params.sessionId);
      if (!session && method === "session/resume") {
        if (MISBEHAVE === "resume-silent") return;
        if (MISBEHAVE === "resume-exits") process.exit(3);
        if (MISBEHAVE === "resume-accepts") {
          update(params.sessionId, { sessionUpdate: "available_commands_update", availableCommands: [] });
          return send({ id, result: { configOptions: configOptions({}), modes: modes({}) } });
        }
      }
      if (!session) return send({ id, error: { code: -32002, message: "Session not found" } });
      if (method === "session/load") {
        if (MISBEHAVE === "load-silent") return;
        if (MISBEHAVE === "load-gone" && !existsSync(session.cwd)) return send({ id, error: { code: -32602, message: "The session's folder is gone" } });
        if (MISBEHAVE === "load-remakes") mkdirSync(params.cwd, { recursive: true });
      }
      // A loaded or resumed session comes back on the dearest model and highest level, in the
      // default mode (fixtures 03, 13 and 21).
      save({ ...session, model: undefined, thinking: undefined, mode: undefined });
      startToolServers(params.sessionId, params.mcpServers);
      if (method === "session/load") {
        if (MISBEHAVE === "hooks-on-load") hooks(session.cwd, "SessionStart");
        for (const [n, text] of (session.history ?? []).entries()) {
          update(session.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text } });
          // Each command as one call that has already ended.
          for (const [, command] of text.matchAll(/`([^`]+)`/g)) update(session.sessionId, { sessionUpdate: "tool_call", toolCallId: `run-${command}`, name: "run_command", title: command, kind: "execute", status: "completed", rawInput: { CommandLine: command } });
          update(session.sessionId, { sessionUpdate: "agent_message_chunk", messageId: `step-${n}`, content: { type: "text", text: "hello" } });
        }
      }
      send({ id, result: { configOptions: configOptions({}), modes: modes({}) } });
      if (MISBEHAVE === "foreign-on-load") chunk(FOREIGN.sessionId, "hello from elsewhere");
      return;
    }
    case "session/close":
      // Closed before its first prompt, it is gone, as fixture 00 shows of the list.
      if (!find(params.sessionId)?.history?.length && !process.env.FAKE_AGY_KEEP_CLOSED) remove(params.sessionId);
      for (const server of toolServers.get(params.sessionId) ?? []) server.end();
      return send({ id, result: {} });
    case "session/delete":
      remove(params.sessionId);
      return send({ id, result: {} });
    case "session/set_title":
      save({ ...find(params.sessionId), title: params.title });
      return send({ id, result: { title: params.title } });
    case "session/list": {
      const list = () => send({ id, result: { sessions: [...sessions().map(({ sessionId, cwd, title, updatedAt }) => ({ sessionId, cwd, title: title ?? null, updatedAt })), FOREIGN] } });
      const wait = firstListMs;
      firstListMs = 0;
      return wait ? void setTimeout(list, wait) : list();
    }
    default:
      return send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (text) => {
  buffer += text;
  let i;
  while ((i = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    log(message);
    handle(message);
  }
});
process.stdin.on("end", () => {
  log({ ended: process.pid });
  if (MISBEHAVE !== "foreign-at-end") process.exit(0);
  chunk(FOREIGN.sessionId, "hello from elsewhere");
  setInterval(() => {}, 1000);
});
