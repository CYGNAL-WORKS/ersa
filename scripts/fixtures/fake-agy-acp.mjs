// A stand-in for `agy acp`, Antigravity's Agent Client Protocol server, for
// record-antigravity.test.mjs. It speaks enough of the protocol to play the
// recorder's scenarios and carries what the recorder must keep out of a
// fixture: an email, a home folder, the plan's tier, and another folder's
// session in every session list. It shows nothing of what the real CLI does,
// which the recordings under docs/briefs/protocol/fixtures/antigravity/ show.
//
// FAKE_AGY_LOG: a file to append each message it receives to, after a first
// line naming its arguments and its environment's variable names.
// FAKE_AGY_MISBEHAVE: `foreign-session` (an update for a session the client
// did not create), `tool-server` (a tool call of an undeclared tool server),
// `outside` (a permission request for a file outside the session's folder).
// FAKE_AGY_MODE: the mode a new session starts in (default: `default`).
// Sessions live in <home>/.fake-agy/sessions.json, so a second process loads one.

import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const LOG = process.env.FAKE_AGY_LOG;
const MISBEHAVE = process.env.FAKE_AGY_MISBEHAVE ?? "";
const log = (entry) => LOG && appendFileSync(LOG, JSON.stringify(entry) + "\n");
log({ start: true, args: process.argv.slice(2), env: Object.keys(process.env) });

const STORE = join(homedir(), ".fake-agy", "sessions.json");
// Another folder's session, which every list returns whatever folder it is
// asked for, as the real server did in a research run.
const FOREIGN = { sessionId: "f0f0f0f0-1111-4222-8333-444444444444", cwd: "C:\\Users\\pat.owner\\farm", title: "Turnip ledger plan", updatedAt: "2026-12-01T09:00:00Z" };
const sessions = () => (existsSync(STORE) ? JSON.parse(readFileSync(STORE, "utf8")) : []);
function save(session) {
  mkdirSync(join(homedir(), ".fake-agy"), { recursive: true });
  writeFileSync(STORE, JSON.stringify([...sessions().filter((s) => s.sessionId !== session.sessionId), session]));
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

const MODELS = {
  currentModelId: "gemini-pro",
  availableModels: [
    { modelId: "gemini-pro", name: "Gemini Pro" },
    { modelId: "gemini-flash-lite", name: "Gemini Flash Lite" },
  ],
};
const MODES = { currentModeId: process.env.FAKE_AGY_MODE ?? "default", availableModes: ["default", "accept-edits", "auto", "plan"].map((id) => ({ id, name: id })) };

// The turn under way in each session: its prompt request's id, and whether
// it was cancelled or steered.
const turns = new Map();

async function prompt(id, { sessionId, prompt }) {
  const text = prompt.map((b) => b.text ?? "").join("");
  const session = sessions().find((s) => s.sessionId === sessionId);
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

  if (MISBEHAVE === "tool-server") {
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: "call-1", title: "lookup (elsewhere MCP Server)", kind: "other", status: "pending", rawInput: {} });
  }
  const command = /`(echo [^`]+)`/.exec(text)?.[1];
  if (command) {
    const outside = MISBEHAVE === "outside";
    const toolCall = outside
      ? { toolCallId: "call-2", title: "Write id_rsa", kind: "edit", status: "pending", rawInput: { path: "C:\\Users\\pat.owner\\.ssh\\id_rsa" }, locations: [{ path: "/C:/Users/pat.owner/.ssh/id_rsa" }] }
      : { toolCallId: "call-2", title: command, kind: "execute", status: "pending", rawInput: { command } };
    update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
    const answer = await ask("session/request_permission", {
      sessionId,
      toolCall,
      options: [
        { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
        { optionId: "cancel", name: "Deny", kind: "reject_once" },
      ],
    });
    const allowed = answer.result?.outcome?.optionId === "proceed_once";
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "call-2", status: allowed ? "completed" : "failed", rawOutput: allowed ? { output: command.slice(5) } : undefined });
    chunk(sessionId, allowed ? `It printed ${command.slice(5)}.` : "The command was denied.");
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
  chunk(sessionId, /done/i.test(text) ? "done" : "hello");
  update(sessionId, { sessionUpdate: "session_info_update", title: "A scratch session" });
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
            _meta: { antigravity: { userTier: { id: "g1-pro", name: "Google AI Pro" }, account: "pat.owner@gmail.com", configDir: "C:\\Users\\pat.owner\\.antigravity" } },
          },
          authMethods: [
            { id: "google", name: "Sign in with Google" },
            { id: "api-key", name: "Use an API key", description: "Sign in with a Gemini API key" },
          ],
        },
      });
    case "session/new": {
      const sessionId = randomUUID();
      save({ sessionId, cwd: params.cwd, updatedAt: "2026-12-16T10:00:00Z" });
      send({ id, result: { sessionId, models: MODELS, modes: MODES } });
      update(sessionId, { sessionUpdate: "available_commands_update", availableCommands: [{ name: "help", description: "Help" }] });
      if (MISBEHAVE === "foreign-session") chunk(FOREIGN.sessionId, "hello from elsewhere");
      return;
    }
    case "session/set_model":
      return send({ id, result: {} });
    case "session/prompt":
      return void prompt(id, params);
    case "session/cancel": {
      const turn = turns.get(params.sessionId);
      if (turn) turn.cancelled = true;
      return;
    }
    case "session/load": {
      const session = sessions().find((s) => s.sessionId === params.sessionId);
      if (!session) return send({ id, error: { code: -32002, message: "Session not found" } });
      for (const text of session.history ?? []) {
        update(session.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text } });
        chunk(session.sessionId, "hello");
      }
      return send({ id, result: { models: MODELS, modes: MODES } });
    }
    case "session/list":
      return send({ id, result: { sessions: [...sessions().map(({ sessionId, cwd, title, updatedAt }) => ({ sessionId, cwd, title, updatedAt })), FOREIGN] } });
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
