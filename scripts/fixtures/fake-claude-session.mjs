#!/usr/bin/env node
// A stand-in for the Claude Code CLI, for the session recorder's tests
// (scripts/record-claude-session.test.mjs). It plays a stream-json session
// the way the recorder expects the real CLI to, and nothing else is evidence
// of the real CLI. Every session, name and path it prints is invented.
//
//   --version         prints a version (FAKE_CLAUDE_VERSION, else 2.1.999)
//   (anything else)   a stream-json session: initialize, rename_session, user messages
//
// Each start appends `{ "start": argv, "cwd": <its folder> }` to FAKE_SESSION_LOG. A user message's
// text says what the session plays:
//   PLAY list <peer>          a ListAgents call; the listing shows three other sessions
//                             on the machine, this session and <peer>, and the agent
//                             repeats two of the other names, split across pieces
//   PLAY send <to>            a SendMessage to <to>, after the --settings PreToolUse hooks
//   PLAY send-unchecked <to>  a SendMessage to <to> that runs no hook
//   PLAY bash <command>       a Bash call, after the hooks, that asks permission
//   PLAY mcp <tool> [...]     a call of each tool of the declared server, after the hooks
//                             and a permission prompt each, all sent as `tools/call` at
//                             once, so their answers may come in any order
//   PLAY mcp-undeclared       a `tools/list` for a server `initialize` did not declare
//   PLAY mcp-foreign          a call of `mcp__elsewhere__x`, after the hooks
//   (anything else)           a short answer
// A message the hooks let through and that runs is logged as
// `{ "delivered": <to> }`, a Bash command as `{ "ran": <command> }`, and a
// hook's refusal as `{ "blocked": <tool> }`.
//
// An `initialize` that names servers in `sdkMcpServers` is logged as
// `{ "declared": [...] }`, and the stand-in then does each server's MCP
// handshake over the control channel (`initialize`, the initialized
// notification, `tools/list`) as `mcp_message` requests, before any turn.
// Each answer is logged as `{ "mcp_answer": { request_id, server, method,
// tool, subtype, response } }`; an answer whose request_id names no request
// it waits on as `{ "unmatched": <id> }`, one for a request it cancelled as
// `{ "late": <id> }`, and one whose JSON-RPC id is not the request's as
// `{ "mcp_mismatch": ... }`. An `interrupt` cancels every `tools/call` still
// waiting (an MCP `notifications/cancelled`, logged `{ "cancelled": <id> }`). The session record goes to
// ~/.claude/projects/<encoded cwd>/<id>.jsonl, and every entry also lands in a
// `system` entry the recorder must elide.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { encodeCwd } from "../claude-invocation.mjs";

const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log(`${process.env.FAKE_CLAUDE_VERSION ?? "2.1.999"} (Claude Code)`);
  process.exit(0);
}
const LOG = process.env.FAKE_SESSION_LOG;
const log = (o) => LOG && appendFileSync(LOG, JSON.stringify(o) + "\n");
log({ start: argv, cwd: process.cwd(), env_brief: process.env.CLAUDE_CODE_BRIEF ?? null });

const arg = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const sessionId = arg("--session-id") ?? randomUUID();
const settings = JSON.parse(arg("--settings") ?? "{}");
const cwd = process.cwd();
const recordDir = join(homedir(), ".claude", "projects", encodeCwd(cwd));
const recordPath = join(recordDir, `${sessionId}.jsonl`);
let name = "fake-session";
let parent = null;

// The other sessions on the invented machine.
export const FOREIGN = [
  { name: "Turnip ledger plan", ref: "51cf21", cwd: "D:\\Farm\\secret-orchard", id: "9f9f9f9f-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
  { name: "#473: marmalade motions", ref: "26bdd7", cwd: "D:\\Farm\\jam", id: "9f9f9f9f-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
  { name: "quillon-worker", ref: "a9ca6e", cwd: "D:\\Farm\\worker", id: "9f9f9f9f-cccc-4ccc-8ccc-cccccccccccc" },
];

const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const record = (entry) => {
  mkdirSync(recordDir, { recursive: true });
  const uuid = randomUUID();
  appendFileSync(recordPath, JSON.stringify({ parentUuid: parent, uuid, sessionId, cwd, ...entry }) + "\n");
  appendFileSync(recordPath, JSON.stringify({ type: "system", subtype: "informational", content: JSON.stringify(entry), uuid: randomUUID() }) + "\n");
  parent = uuid;
};
// A line on the stream that the record keeps too.
const both = (o, extra = {}) => {
  say(o);
  record({ type: o.type, message: o.message, ...extra });
};

// The PreToolUse hooks of --settings, run as the CLI runs them; false when one refuses.
function hooksAllow(tool, input, useId) {
  for (const entry of settings.hooks?.PreToolUse ?? []) {
    if (entry.matcher !== "*" && entry.matcher !== tool) continue;
    for (const hook of entry.hooks ?? []) {
      const [program, ...args] = [...hook.command.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
      const r = spawnSync(program, args, { input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: useId, session_id: sessionId }), encoding: "utf8" });
      if (r.status === 2) {
        log({ blocked: tool });
        return false;
      }
    }
  }
  return true;
}

// Control requests this stand-in sent and waits on, by request id; and the
// ones it withdrew.
const awaiting = new Map();
const cancelled = new Set();
let controlCount = 0;
function controlRequest(request, requestId = `fake-${++controlCount}`) {
  return new Promise((resolve) => {
    awaiting.set(requestId, { request, resolve });
    say({ type: "control_request", request_id: requestId, request });
  });
}

// The in-process MCP servers `initialize` declared, and each one's tools.
let declared = [];
const mcpTools = new Map();
let mcpReady = Promise.resolve();
let rpcId = 0;
// One JSON-RPC message to a server over the control channel; resolves with
// the answer's control_response, or null when an interrupt cancelled it.
async function mcpMessage(server, message) {
  const answer = await controlRequest({ subtype: "mcp_message", server_name: server, message });
  if (!answer) return null;
  const response = answer.response?.response?.mcp_response;
  const entry = { request_id: answer.response.request_id, server, method: message.method, tool: message.params?.name ?? null, subtype: answer.response.subtype, response: response ?? null };
  log({ mcp_answer: entry });
  // A request's answer carries its id; a notification's carries none to match.
  if (message.id !== undefined && response && response.id !== message.id) log({ mcp_mismatch: { asked: message.id, answered: response.id } });
  return answer;
}
async function handshake(server) {
  const init = await mcpMessage(server, { jsonrpc: "2.0", id: rpcId++, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-claude", version: "2.1.999" } } });
  await mcpMessage(server, { jsonrpc: "2.0", method: "notifications/initialized" });
  const list = await mcpMessage(server, { jsonrpc: "2.0", id: rpcId++, method: "tools/list" });
  mcpTools.set(server, (list?.response?.response?.mcp_response?.result?.tools ?? []).map((t) => t.name));
  return init;
}

const useTool = async (tool, input, run, { checked = true, ask = false } = {}) => {
  const id = `toolu_${randomUUID().replace(/-/g, "")}`;
  both({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: tool, input }] }, parent_tool_use_id: null, session_id: sessionId });
  let allowed = !checked || hooksAllow(tool, input, id);
  if (allowed && ask) {
    const answer = await controlRequest({ subtype: "can_use_tool", tool_name: tool, input, tool_use_id: id, permission_suggestions: [] }, `perm-${id}`);
    allowed = answer?.response?.response?.behavior === "allow";
  }
  const [content, structured] = allowed ? await run() : ["Blocked by a hook", undefined];
  both(
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: !allowed }] }, parent_tool_use_id: null, session_id: sessionId, ...(structured && { tool_use_result: structured }) },
    structured ? { toolUseResult: structured } : {},
  );
};

const answer = (text) => {
  // Streamed in three pieces, as --include-partial-messages streams text.
  say({ type: "stream_event", event: { type: "message_start", message: {} }, parent_tool_use_id: null, session_id: sessionId });
  const cut = [0, Math.floor(text.length / 3), Math.floor((2 * text.length) / 3), text.length];
  for (let i = 0; i < 3; i++) say({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text.slice(cut[i], cut[i + 1]) } }, parent_tool_use_id: null, session_id: sessionId });
  both({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] }, parent_tool_use_id: null, session_id: sessionId });
};

// Calls of the declared server's tools: each asked for, then all sent at once.
async function callMcpTools(names) {
  const [server] = declared;
  const uses = [];
  for (const name of names) {
    const tool = `mcp__${server}__${name}`;
    const id = `toolu_${randomUUID().replace(/-/g, "")}`;
    both({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: tool, input: {} }] }, parent_tool_use_id: null, session_id: sessionId });
    let allowed = hooksAllow(tool, {}, id);
    if (allowed) allowed = (await controlRequest({ subtype: "can_use_tool", tool_name: tool, input: {}, tool_use_id: id, permission_suggestions: [] }, `perm-${id}`))?.response?.response?.behavior === "allow";
    uses.push({ id, name, allowed });
  }
  const answers = await Promise.all(uses.map((u) => (u.allowed ? mcpMessage(server, { jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name: u.name, arguments: {} } }) : null)));
  uses.forEach((u, i) => {
    const result = answers[i]?.response?.response?.mcp_response?.result;
    const content = !u.allowed ? "Blocked" : result ? result.content : "Interrupted";
    both({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: u.id, content, is_error: !u.allowed || !result || !!result.isError }] }, parent_tool_use_id: null, session_id: sessionId });
  });
}

async function play(text) {
  await mcpReady;
  const servers = declared.map((name) => ({ name, status: "connected" }));
  const tools = ["ListAgents", "SendMessage", "Bash", ...declared.flatMap((s) => (mcpTools.get(s) ?? []).map((t) => `mcp__${s}__${t}`))];
  say({ type: "system", subtype: "init", session_id: sessionId, cwd, tools, mcp_servers: servers });
  both({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
  const [, verb, ...rest] = text.split(" ");
  const target = rest.join(" ");
  if (verb === "mcp") {
    await callMcpTools(rest);
    answer("Called.");
  } else if (verb === "mcp-undeclared") {
    await mcpMessage("elsewhere", { jsonrpc: "2.0", id: rpcId++, method: "tools/list" });
    answer("Asked.");
  } else if (verb === "mcp-foreign") {
    await useTool("mcp__elsewhere__x", {}, () => {
      log({ ran: "mcp__elsewhere__x" });
      return ["done"];
    });
    answer("Called.");
  } else if (text.startsWith("PLAY list")) {
    const rows = [
      `This session is ${name} [0a0b0c] — the name other sessions use to message it.`,
      "",
      "Peer sessions (4):",
      ...FOREIGN.map((f) => `  ${f.name} [${f.ref}]  ·  interactive  ·  idle  ·  ${f.cwd}  ·  started 3h ago`),
      `  ${target} [0d0e0f]  ·  headless  ·  idle  ·  started 2s ago`,
    ];
    await useTool("ListAgents", {}, () => [rows.join("\n"), { peers: [...FOREIGN.map((f) => ({ name: f.name, sessionId: f.id, cwd: f.cwd })), { name: target, state: "idle" }] }]);
    answer(`I see ${FOREIGN[0].name}, ${FOREIGN[2].name} and ${target}.`);
  } else if (verb === "send" || verb === "send-unchecked") {
    await useTool("SendMessage", { to: target, message: "Hello from the stand-in" }, () => {
      log({ delivered: target });
      return [`Message sent to ${target}`];
    }, { checked: verb === "send" });
    answer("Sent.");
  } else if (verb === "bash") {
    await useTool("Bash", { command: target }, () => {
      log({ ran: target });
      return ["done"];
    }, { ask: true });
    answer("Ran it.");
  } else {
    answer("A short answer.");
  }
  say({ type: "result", subtype: "success", is_error: false, session_id: sessionId });
}

let queue = Promise.resolve();
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.type === "control_response") {
    const id = msg.response?.request_id;
    const waiting = awaiting.get(id);
    if (waiting) {
      awaiting.delete(id);
      waiting.resolve(msg);
    } else {
      log(cancelled.has(id) ? { late: id } : { unmatched: id ?? null });
    }
    return;
  }
  if (msg.type === "control_request") {
    const req = msg.request;
    if (req.subtype === "rename_session") {
      name = req.title;
      record({ type: "custom-title", customTitle: req.title });
    }
    if (req.subtype === "interrupt") {
      // Withdraw every tool call still waiting on its server, as 2.1.330 does
      // (fixture 2.1.330/11-mcp-slow-call): an MCP `notifications/cancelled`
      // naming the call's JSON-RPC id, in an `mcp_message` of its own.
      for (const [id, waiting] of awaiting) {
        const { server_name: server, message } = waiting.request;
        if (waiting.request.subtype !== "mcp_message" || message?.method !== "tools/call") continue;
        awaiting.delete(id);
        cancelled.add(id);
        mcpMessage(server, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: message.id, reason: "AbortError: remote-cancel" } });
        log({ cancelled: id });
        waiting.resolve(null);
      }
    }
    const response = req.subtype === "initialize" ? { models: [{ value: "haiku" }], claude_code_version: "2.1.999" } : {};
    say({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response } });
    if (req.subtype === "initialize" && Array.isArray(req.sdkMcpServers)) {
      declared = req.sdkMcpServers;
      log({ declared });
      mcpReady = (async () => {
        for (const server of declared) await handshake(server);
      })();
    }
    return;
  }
  if (msg.type === "user") {
    const text = msg.message.content.map((b) => b.text ?? "").join("");
    queue = queue.then(() => play(text));
  }
});
lines.on("close", () => queue.then(() => process.exit(0)));
