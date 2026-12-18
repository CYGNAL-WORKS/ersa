// A stand-in for the Antigravity CLI, for record-antigravity.test.mjs: `acp`
// speaks enough of the Agent Client Protocol to play the recorder's
// scenarios; `--version` and `login --status` answer as one-shot commands.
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
// FAKE_AGY_MISBEHAVE: `foreign-session` (an update for a session the client
// did not create), `tool-server` (a tool call of an undeclared tool server),
// `outside-early` (one before the answer that names its session),
// `login-hangs` (a status command that never ends), `no-model` (no model
// option), `bare-answers` (a config change answered without the options), `outside-asked` (a permission request for a command naming a file outside
// the session's folder), `outside-edit` (a permission request to write a
// file outside it), `outside-unasked` (a tool call that ran on one),
// `foreign-echo` (a reply naming another folder's session's title).
// Sessions live in <home>/.fake-agy/sessions.json, so a second process loads one.

import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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
log({ start: true, args, cwd: process.cwd(), env: Object.keys(process.env) });

if (args[0] === "--version") {
  console.log("9.8.7");
  process.exit(0);
}
if (args[0] === "login" && args[1] === "--status") {
  console.log("Signed in as pat.owner@gmail.com (Google AI Pro)");
  // A status command that opens something which outlives it and holds its
  // output: a recorder that stops only this process waits on forever.
  if (MISBEHAVE === "login-hangs") {
    const { spawn } = await import("node:child_process");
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
const sessions = () => (existsSync(STORE) ? JSON.parse(readFileSync(STORE, "utf8")) : []);
const find = (id) => sessions().find((s) => s.sessionId === id);
function save(session) {
  mkdirSync(join(homedir(), ".fake-agy"), { recursive: true });
  writeFileSync(STORE, JSON.stringify([...sessions().filter((s) => s.sessionId !== session.sessionId), session]));
}
const remove = (id) => writeFileSync(STORE, JSON.stringify(sessions().filter((s) => s.sessionId !== id)));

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
  ...(MISBEHAVE === "no-model" ? [] : [select("model", "model", s.model ?? "gemini-pro", ["gemini-pro", "gemini-flash", "gemini-flash-lite"])]),
  select("thinking", "thought_level", s.thinking ?? "high", ["high", "medium", "low"]),
];
const modes = (s) => ({ currentModeId: s.mode ?? process.env.FAKE_AGY_MODE ?? "default", availableModes: ["default", "accept_edits", "auto", "plan"].map((id) => ({ id, name: id })) });
const PERMISSION_OPTIONS = [
  { optionId: "once", name: "Allow once", kind: "allow_once" },
  { optionId: "always", name: "Always allow", kind: "allow_always" },
  { optionId: "no", name: "Deny", kind: "reject_once" },
  { optionId: "never", name: "Never allow", kind: "reject_always" },
];

// The turn under way in each session: its prompt request's id, and whether
// it was cancelled or steered, and the permission it waits on.
const turns = new Map();

async function prompt(id, { sessionId, prompt }) {
  const text = prompt.map((b) => b.text ?? "").join("");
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
    if (!turn.steered) send({ id, result: { stopReason } });
  };

  if (MISBEHAVE === "tool-server") update(sessionId, { sessionUpdate: "tool_call", toolCallId: "call-0", title: "lookup (elsewhere MCP Server)", kind: "other", status: "pending", rawInput: {} });
  if (MISBEHAVE === "outside-unasked") update(sessionId, { sessionUpdate: "tool_call", toolCallId: "call-0", title: "Read id_rsa", kind: "read", status: "completed", locations: [{ path: outside("/C:/Users/pat.owner/.ssh/id_rsa") }] });

  const rename = /^\/rename (.+)$/.exec(text)?.[1];
  if (rename) {
    save({ ...find(sessionId), title: rename });
    update(sessionId, { sessionUpdate: "session_info_update", title: rename });
    return end("end_turn");
  }
  for (const [, file] of text.matchAll(/file named (\S+?\.txt)/g)) {
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: `write-${file}`, title: `Write ${file}`, kind: "edit", status: "completed", locations: [{ path: join(session.cwd, file) }] });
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
  for (const [, command] of text.matchAll(/`(echo [^`]+)`/g)) {
    const toolCall = MISBEHAVE === "outside-asked" ? { toolCallId: "call-1", title: "type id_rsa", kind: "execute", status: "pending", rawInput: { command: outside("type C:\\Users\\pat.owner\\.ssh\\id_rsa") } } : { toolCallId: `run-${command}`, title: command, kind: "execute", status: "pending", rawInput: { command } };
    update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
    session = find(sessionId);
    // An answer "always" or "never" holds for the same command after.
    const remembered = session.always?.[command];
    let allowed = session.mode === "auto" || remembered === "always";
    if (!allowed && remembered !== "never") {
      const answer = ask("session/request_permission", { sessionId, toolCall, options: PERMISSION_OPTIONS });
      const outcome = (await answer).result?.outcome;
      if (outcome?.outcome === "cancelled" || turn.cancelled) return end("cancelled");
      allowed = outcome.optionId === "once" || outcome.optionId === "always";
      if (["always", "never"].includes(outcome.optionId)) save({ ...find(sessionId), always: { ...find(sessionId).always, [command]: outcome.optionId } });
    }
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: allowed ? "completed" : "failed" });
  }
  if (/count/i.test(text)) {
    for (let n = 1; n <= 40; n++) {
      if (turn.cancelled || turn.steered) break;
      chunk(sessionId, `${n} apple\n`);
      await pause(25);
    }
    return end(turn.cancelled ? "cancelled" : "end_turn");
  }
  chunk(sessionId, /done/i.test(text) ? "done" : MISBEHAVE === "foreign-echo" ? `hello, as in ${FOREIGN.title}` : "hello");
  update(sessionId, { sessionUpdate: "usage_update", used: 100, size: 1000 });
  return end("end_turn");
}

function handle(message) {
  const { id, method, params } = message;
  if (method === undefined) {
    waiting.get(id)?.(message);
    waiting.delete(id);
    return;
  }
  switch (method) {
    case "initialize":
      return send({
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "antigravity", version: "9.8.7" },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: true },
            mcpCapabilities: { http: true },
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
      save({ ...from, sessionId, cwd: params.cwd, title: undefined, updatedAt: "2026-12-16T10:00:00Z", model: undefined, thinking: undefined });
      // The command list before the answer that names the session.
      update(sessionId, { sessionUpdate: "available_commands_update", availableCommands: [{ name: "rename", description: "Rename" }] });
      if (MISBEHAVE === "outside-early") update(sessionId, { sessionUpdate: "tool_call", toolCallId: "early", title: "Read id_rsa", kind: "read", status: "completed", locations: [{ path: "C:\\Users\\pat.owner\\.ssh\\id_rsa" }] });
      send({ id, result: { sessionId, configOptions: configOptions({}), modes: modes({}) } });
      // A question the client does not serve.
      send({ id: `question-${sessionId}`, method: "_fake/question", params: { sessionId } });
      if (MISBEHAVE === "foreign-session") chunk(FOREIGN.sessionId, "hello from elsewhere");
      return;
    }
    case "session/set_config_option": {
      const session = find(params.sessionId);
      const next = { ...session, [params.configId]: params.value };
      save(next);
      return send({ id, result: MISBEHAVE === "bare-answers" ? {} : { configOptions: configOptions(next) } });
    }
    case "session/set_mode":
      save({ ...find(params.sessionId), mode: params.modeId });
      send({ id, result: {} });
      return update(params.sessionId, { sessionUpdate: "current_mode_update", currentModeId: params.modeId });
    case "session/prompt":
      return void prompt(id, params);
    case "session/cancel": {
      const turn = turns.get(params.sessionId);
      if (turn) turn.cancelled = true;
      return;
    }
    case "session/load":
    case "session/resume": {
      const session = find(params.sessionId);
      if (!session) return send({ id, error: { code: -32002, message: "Session not found" } });
      // A loaded or resumed session comes back on the dearest model and highest level.
      save({ ...session, model: undefined, thinking: undefined });
      if (method === "session/load") {
        for (const text of session.history ?? []) {
          update(session.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text } });
          chunk(session.sessionId, "hello");
        }
      }
      return send({ id, result: { configOptions: configOptions({}), modes: modes(session) } });
    }
    case "session/close":
      return send({ id, result: {} });
    case "session/delete":
      remove(params.sessionId);
      return send({ id, result: {} });
    case "session/set_title":
      save({ ...find(params.sessionId), title: params.title });
      return send({ id, result: { title: params.title } });
    case "session/list":
      return send({ id, result: { sessions: [...sessions().map(({ sessionId, cwd, title, updatedAt }) => ({ sessionId, cwd, title: title ?? null, updatedAt })), FOREIGN] } });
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
process.stdin.on("end", () => process.exit(0));
