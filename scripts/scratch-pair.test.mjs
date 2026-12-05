// Tests for scratch-pair.mjs: the refusal of a message outside the recorder's
// own pair of sessions, and the redaction of every other session a ListAgents
// call shows. Every session here is invented.
// Run: node --test scripts/scratch-pair.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { GUARD_HOOK, guardCommand, guardTool, guardedSettings, readGuardLog, redactPeers } from "./scratch-pair.mjs";

const PAIR = { names: ["scratch-a-1f2e3d", "scratch-b-4c5b6a"], ids: ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"] };
// The other sessions on the invented machine: names, refs, a working folder
// and a session id, none of which may be written.
const FOREIGN = {
  names: ["#473: turnip ledger motions", "Weekly marmalade planning", "quillon-worker"],
  refs: ["51cf21", "26bdd7", "a9ca6e"],
  cwd: "D:\\Farm\\secret-orchard",
  id: "9f9f9f9f-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};

const listing = [
  `This session is ${PAIR.names[0]} [0a0b0c] — the name other sessions use to message it.`,
  "",
  "Peer sessions (4):",
  `  ${FOREIGN.names[0]} [${FOREIGN.refs[0]}]  ·  interactive  ·  busy  ·  Claude Desktop session  ·  started 3m ago`,
  `  ${FOREIGN.names[1]} [${FOREIGN.refs[1]}]  ·  interactive  ·  idle  ·  ${FOREIGN.cwd}  ·  started 3d ago`,
  `  ${PAIR.names[1]} [0d0e0f]  ·  headless  ·  idle  ·  started 5s ago`,
  `  ${FOREIGN.names[2]} [${FOREIGN.refs[2]}]  ·  interactive  ·  idle  ·  started 2h ago`,
  "",
  "[Cloud sessions and other computers are not listed because Remote Control is off in this session.]",
].join("\n");

const line = (o) => JSON.stringify(o);
const assistantUse = (id, name, input) => line({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
const result = (id, content, structured) => line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }, tool_use_result: structured });
const delta = (index, text) => line({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index, delta: { type: "text_delta", text } } });
const start = () => line({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: {} } });

function assertNoForeign(text) {
  for (const s of [...FOREIGN.names, ...FOREIGN.refs, FOREIGN.cwd, JSON.stringify(FOREIGN.cwd).slice(1, -1), FOREIGN.id, "turnip", "marmalade", "secret-orchard", "quillon"]) {
    assert.ok(!text.includes(s), `the output carries ${JSON.stringify(s)}`);
  }
}

test("a message to the other pair member is allowed, by name, by name with a ref, or by session id", () => {
  assert.equal(guardTool("SendMessage", { to: PAIR.names[1], message: "hi" }, PAIR), null);
  assert.equal(guardTool("SendMessage", { to: `${PAIR.names[1]} [0d0e0f]`, message: "hi" }, PAIR), null);
  assert.equal(guardTool("SendMessage", { to: PAIR.ids[1], message: "hi" }, PAIR), null);
});

test("a message to any other target is refused, and every message is refused in a run with no pair", () => {
  for (const to of [FOREIGN.names[0], FOREIGN.names[2], `${FOREIGN.names[2]} [${FOREIGN.refs[2]}]`, "scratch-b", "", undefined, "main"]) {
    assert.match(guardTool("SendMessage", { to, message: "hi" }, PAIR), /outside the scratch pair/, `to ${JSON.stringify(to)}`);
  }
  assert.match(guardTool("SendMessage", { to: PAIR.names[1], message: "hi" }, { names: [], ids: [] }), /outside the scratch pair/);
});

test("a tool call that reaches the CLI's own data or the messaging socket is refused; others pass", () => {
  assert.match(guardTool("Bash", { command: "cat ~/.claude/sessions/1.json" }, PAIR), /refused/);
  assert.match(guardTool("Read", { file_path: "C:\\Users\\x\\.claude\\projects\\a.jsonl" }, PAIR), /refused/);
  assert.match(guardTool("PowerShell", { command: "echo $env:CLAUDE_CODE_MESSAGING_SOCKET" }, PAIR), /refused/);
  assert.match(guardTool("Bash", { command: "echo hi > //./pipe/claude-x" }, PAIR), /refused/);
  assert.equal(guardTool("Bash", { command: "sleep 20" }, PAIR), null);
  assert.equal(guardTool("Read", { file_path: "C:/tmp/ersa-rec-x/picture.png" }, PAIR), null);
});

test("an MCP tool is refused unless the run declared its server", () => {
  // The CLI loads the recording person's own MCP servers (connectors to their
  // accounts); a call to one would use the account, so only the run's own pass.
  const declared = { ...PAIR, mcpServers: ["ersa"] };
  assert.equal(guardTool("mcp__ersa__echo", { text: "hi" }, declared), null);
  for (const tool of ["mcp__claude_ai_Google_Drive__search", "mcp__claude-artifacts__publish", "mcp__ersa2__echo", "mcp__"]) {
    assert.match(guardTool(tool, {}, declared), /not one the recording declared/, tool);
  }
  // A run that declared nothing, or a pair with no list at all, refuses every MCP tool.
  assert.match(guardTool("mcp__ersa__echo", {}, PAIR), /not one the recording declared/);
  assert.match(guardTool("mcp__ersa__echo", {}, { ...PAIR, mcpServers: [] }), /not one the recording declared/);
  // The CLI's own tools that reach any server's resources by name pass only for the run's own server.
  assert.equal(guardTool("ReadMcpResourceTool", { server: "ersa", uri: "x" }, declared), null);
  assert.equal(guardTool("ListMcpResourcesTool", { server: "ersa" }, declared), null);
  assert.match(guardTool("ReadMcpResourceTool", { server: "claude.ai Google Drive", uri: "x" }, declared), /not one the recording declared/);
  assert.match(guardTool("ListMcpResourcesTool", {}, declared), /not one the recording declared/);
  // Its input is checked as any tool's is.
  assert.match(guardTool("mcp__ersa__echo", { text: "~/.claude/sessions" }, declared), /reaches the CLI's own data/);
});

test("the settings run the guard hook before every tool call, keeping settings given", () => {
  const hook = { matcher: "*", hooks: [{ type: "command", command: '"C:/node/node.exe" "D:/repo/scripts/scratch-guard-hook.mjs"' }] };
  assert.equal(guardCommand("C:\\node\\node.exe", "D:\\repo\\scripts\\scratch-guard-hook.mjs"), hook.hooks[0].command);
  assert.deepEqual(JSON.parse(guardedSettings(undefined, hook.hooks[0].command)), { hooks: { PreToolUse: [hook] } });
  const mine = { matcher: "Bash", hooks: [] };
  assert.deepEqual(JSON.parse(guardedSettings(JSON.stringify({ autoMemoryEnabled: false, hooks: { PreToolUse: [mine] } }), hook.hooks[0].command)), {
    autoMemoryEnabled: false,
    hooks: { PreToolUse: [mine, hook] },
  });
});

test("the hook refuses by exiting 2, logs each call it checked, and refuses without its pair", () => {
  const dir = mkdtempSync(join(tmpdir(), "ersa-guard-test-"));
  try {
    const log = join(dir, "guard.jsonl");
    const hook = (call, pair = PAIR) =>
      spawnSync(process.execPath, [GUARD_HOOK], { input: JSON.stringify(call), env: { ...process.env, ERSA_GUARD_PAIR: pair ? JSON.stringify(pair) : "", ERSA_GUARD_LOG: log }, encoding: "utf8" });
    assert.equal(hook({ tool_name: "SendMessage", tool_input: { to: PAIR.names[1], message: "hi" }, tool_use_id: "t1" }).status, 0);
    const refused = hook({ tool_name: "SendMessage", tool_input: { to: FOREIGN.names[2], message: "hi" }, tool_use_id: "t2" });
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /outside the scratch pair/);
    assert.equal(hook({ tool_name: "ListAgents", tool_input: {}, tool_use_id: "t3" }, null).status, 2);
    // The servers the run declared ride in the pair.
    assert.equal(hook({ tool_name: "mcp__ersa__echo", tool_input: {}, tool_use_id: "t4" }, { ...PAIR, mcpServers: ["ersa"] }).status, 0);
    assert.equal(hook({ tool_name: "mcp__claude_ai_Gmail__send", tool_input: {}, tool_use_id: "t5" }, { ...PAIR, mcpServers: ["ersa"] }).status, 2);
    assert.deepEqual(readGuardLog(log).map((e) => [e.tool_use_id, !!e.refused]), [["t1", false], ["t2", true], ["t3", true], ["t4", false], ["t5", true]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("blanks every other session in a ListAgents result, in text and structured form, and keeps the pair's rows", () => {
  const structured = { peers: [{ name: FOREIGN.names[0], sessionId: FOREIGN.id, cwd: FOREIGN.cwd, state: "busy" }, { name: PAIR.names[1], sessionId: PAIR.ids[1], state: "idle" }] };
  const stream = [assistantUse("toolu_1", "ListAgents", {}), result("toolu_1", listing, structured)];
  const record = result("toolu_1", [{ type: "text", text: listing }], undefined).replace('"tool_use_result"', '"toolUseResult"');
  const out = redactPeers({ streams: [stream], records: [record] }, PAIR);
  const written = out.streams[0].join("\n") + out.records[0];
  assertNoForeign(written);
  // The pair's rows, the header naming this session and the notices stay.
  for (const s of [PAIR.names[0], PAIR.names[1], "0d0e0f", PAIR.ids[1], "Peer sessions (4):", "Remote Control is off"]) assert.ok(written.includes(s), `lost ${s}`);
  assert.equal(out.blanked_rows, 3);
  // The same row gets the same placeholder in the stream and the record.
  const placeholders = (t) => [...t.matchAll(/other-session-\d+/g)].map((m) => m[0]);
  assert.deepEqual(placeholders(out.records[0]), ["other-session-1", "other-session-2", "other-session-3"]);
  assert.deepEqual(placeholders(JSON.parse(out.streams[0][1]).message.content[0].content), ["other-session-1", "other-session-2", "other-session-3"]);
  // The pair's structured row is kept whole; the other's strings are blanked.
  const kept = JSON.parse(out.streams[0][1]).tool_use_result.peers;
  assert.deepEqual(kept[1], structured.peers[1]);
  assert.deepEqual(kept[0], { name: "ersa_redacted", sessionId: "ersa_redacted", cwd: "ersa_redacted", state: "busy" });
});

test("a structured result that repeats the listing blanks its other rows too, and keeps words that name no one", () => {
  // The shape 2.1.330 gives: the listing's text, and sections of rows.
  const structured = {
    listing,
    sections: [{ kind: "peer sessions", total: 4, rows: [{ name: FOREIGN.names[0], ref: FOREIGN.refs[0], type: "interactive", status: "busy" }, { name: PAIR.names[1], ref: "0d0e0f", type: "headless", status: "idle" }] }],
  };
  const out = redactPeers({ streams: [[assistantUse("t", "ListAgents", {}), result("t", listing, structured)]], records: [] }, PAIR);
  assertNoForeign(out.streams[0].join("\n"));
  const kept = JSON.parse(out.streams[0][1]).tool_use_result;
  assert.equal(kept.listing, JSON.parse(out.streams[0][1]).message.content[0].content);
  assert.equal(kept.sections[0].kind, "peer sessions");
  assert.deepEqual(kept.sections[0].rows[0], { name: "ersa_redacted", ref: "ersa_redacted", type: "interactive", status: "busy" });
  assert.deepEqual(kept.sections[0].rows[1], structured.sections[0].rows[1]);
  // "sessions" is not taken for a name, so the heading keeps it.
  assert.ok(kept.listing.includes("Peer sessions (4):"));
});

test("replaces a listed session's name wherever the agent repeats it, split across streamed pieces too", () => {
  const stream = [
    assistantUse("toolu_1", "ListAgents", {}),
    result("toolu_1", listing),
    start(),
    delta(0, "I can see Weekly marm"),
    delta(0, "alade planning and quillon-"),
    delta(0, "worker."),
    line({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "I can see Weekly marmalade planning and quillon-worker." }] } }),
    assistantUse("toolu_2", "SendMessage", { to: PAIR.names[1], message: `not ${FOREIGN.names[0]}` }),
  ];
  const record = line({ type: "assistant", message: { content: [{ type: "text", text: `Saw ${FOREIGN.names[2]} in ${FOREIGN.cwd}` }] } });
  const meta = JSON.stringify({ sent: [{ line: JSON.stringify({ input: { message: FOREIGN.names[1] } }) }] });
  const out = redactPeers({ streams: [stream], records: [record], others: [meta] }, PAIR);
  assertNoForeign(out.streams[0].join("\n") + out.records[0] + out.others[0]);
  // The joined pieces read as the full message did, placeholders in place.
  const pieces = out.streams[0].slice(3, 6).map((l) => JSON.parse(l).event.delta.text);
  assert.equal(pieces.join(""), "I can see other-session-2 and other-session-3.");
  assert.deepEqual(pieces.slice(1), ["", ""]);
  // The pair's name in the SendMessage stays.
  assert.ok(out.streams[0][7].includes(PAIR.names[1]));
});

test("a row in a shape it does not know is blanked whole", () => {
  const odd = `Your other local sessions:\n- ${FOREIGN.names[1]} | ${FOREIGN.cwd} | idle\n- ${PAIR.names[1]} | idle`;
  const out = redactPeers({ streams: [[assistantUse("t", "ListAgents", {}), result("t", odd)]], records: [] }, PAIR);
  assertNoForeign(out.streams[0].join("\n"));
  assert.ok(out.streams[0][1].includes(PAIR.names[1]));
});

test("nothing is changed in a run whose sessions list no one", () => {
  const stream = [delta(0, "Weekly marmalade planning")];
  const out = redactPeers({ streams: [stream], records: ["{}"] }, PAIR);
  assert.deepEqual(out.streams[0], stream);
  assert.equal(out.list_calls, 0);
});
