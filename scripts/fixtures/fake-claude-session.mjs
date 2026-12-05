#!/usr/bin/env node
// A stand-in for the Claude Code CLI, for the session recorder's tests
// (scripts/record-claude-session.test.mjs). It plays a stream-json session
// the way the recorder expects the real CLI to, and nothing else is evidence
// of the real CLI. Every session, name and path it prints is invented.
//
//   --version         prints a version (FAKE_CLAUDE_VERSION, else 2.1.999)
//   (anything else)   a stream-json session: initialize, rename_session, user messages
//
// Each start appends `{ "start": argv }` to FAKE_SESSION_LOG. A user message's
// text says what the session plays:
//   PLAY list <peer>          a ListAgents call; the listing shows three other sessions
//                             on the machine, this session and <peer>, and the agent
//                             repeats two of the other names, split across pieces
//   PLAY send <to>            a SendMessage to <to>, after the --settings PreToolUse hooks
//   PLAY send-unchecked <to>  a SendMessage to <to> that runs no hook
//   PLAY bash <command>       a Bash call, after the hooks, that asks permission
//   (anything else)           a short answer
// A message the hooks let through and that runs is logged as
// `{ "delivered": <to> }`, a Bash command as `{ "ran": <command> }`, and a
// hook's refusal as `{ "blocked": <tool> }`. The session record goes to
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
log({ start: argv, env_brief: process.env.CLAUDE_CODE_BRIEF ?? null });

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

let pending = null; // a permission answer awaited
const useTool = async (tool, input, run, { checked = true, ask = false } = {}) => {
  const id = `toolu_${randomUUID().replace(/-/g, "")}`;
  both({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: tool, input }] }, parent_tool_use_id: null, session_id: sessionId });
  let allowed = !checked || hooksAllow(tool, input, id);
  if (allowed && ask) {
    say({ type: "control_request", request_id: `perm-${id}`, request: { subtype: "can_use_tool", tool_name: tool, input, tool_use_id: id, permission_suggestions: [] } });
    const answer = await new Promise((resolve) => (pending = resolve));
    allowed = answer?.response?.response?.behavior === "allow";
  }
  const [content, structured] = allowed ? run() : ["Blocked by a hook", undefined];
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

async function play(text) {
  say({ type: "system", subtype: "init", session_id: sessionId, cwd, tools: ["ListAgents", "SendMessage", "Bash"] });
  both({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
  const [, verb, ...rest] = text.split(" ");
  const target = rest.join(" ");
  if (text.startsWith("PLAY list")) {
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
    pending?.(msg);
    pending = null;
    return;
  }
  if (msg.type === "control_request") {
    const req = msg.request;
    if (req.subtype === "rename_session") {
      name = req.title;
      record({ type: "custom-title", customTitle: req.title });
    }
    const response = req.subtype === "initialize" ? { models: [{ value: "haiku" }], claude_code_version: "2.1.999" } : {};
    say({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response } });
    return;
  }
  if (msg.type === "user") {
    const text = msg.message.content.map((b) => b.text ?? "").join("");
    queue = queue.then(() => play(text));
  }
});
lines.on("close", () => queue.then(() => process.exit(0)));
