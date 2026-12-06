// Tests for record-claude-session.mjs against a stand-in CLI
// (scripts/fixtures/fake-claude-session.mjs). They show the recorder passes
// its flags, runs and cleans up a pair of sessions, refuses a message to any
// session outside the pair, and writes no name, id or path of another
// session; they show nothing of what the real CLI does, which the recordings
// under docs/briefs/protocol/fixtures/claude-code/<version>/ show.
// Run: node --test scripts/record-claude-session.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { encodeCwd } from "./claude-invocation.mjs";
import { sealGit } from "./test-support.mjs";

sealGit();
const HERE = join(fileURLToPath(import.meta.url), "..");
const RECORDER = join(HERE, "record-claude-session.mjs");
const FAKE = join(HERE, "fixtures", "fake-claude-session.mjs");
// The stand-in's other sessions: no written byte may carry any of these.
const FOREIGN = ["Turnip ledger plan", "#473: marmalade motions", "quillon-worker", "51cf21", "26bdd7", "a9ca6e", "secret-orchard", "Farm", "9f9f9f9f", "turnip", "marmalade", "quillon"];
// Each run may take this long at most; a recorder that hangs fails here.
const LIMIT_MS = 60_000;

function setup() {
  const root = mkdtempSync(join(tmpdir(), "ersa-session-test-"));
  const t = { root, temp: join(root, "temp"), home: join(root, "home"), out: join(root, "out"), log: join(root, "fake.jsonl") };
  for (const d of [t.temp, t.home]) mkdirSync(d);
  t.done = () => rmSync(root, { recursive: true, force: true });
  return t;
}

function run(t, args) {
  const env = {
    ...process.env,
    ERSA_CLAUDE: FAKE,
    FAKE_SESSION_LOG: t.log,
    TEMP: t.temp,
    TMP: t.temp,
    TMPDIR: t.temp,
    USERPROFILE: t.home,
    HOME: t.home,
  };
  const child = spawn(process.execPath, [RECORDER, "--out", t.out, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`the recorder did not finish in ${LIMIT_MS} ms\n${stdout}\n${stderr}`));
    }, LIMIT_MS);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

const fakeLog = (t) => (existsSync(t.log) ? readFileSync(t.log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
// Every file the run wrote, by its path under --out.
function written(t) {
  const files = {};
  const walk = (dir, prefix) => {
    for (const f of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      if (f.isDirectory()) walk(join(dir, f.name), `${prefix}${f.name}/`);
      else files[prefix + f.name] = readFileSync(join(dir, f.name), "utf8");
    }
  };
  walk(t.out, "");
  return files;
}
function assertNoForeign(files) {
  for (const [file, text] of Object.entries(files)) {
    for (const s of FOREIGN) assert.ok(!text.toLowerCase().includes(s.toLowerCase()), `${file} carries ${JSON.stringify(s)}`);
  }
}
// What the run left in the temp folder and in the CLI's folder of records.
function leftBehind(t) {
  const projects = join(t.home, ".claude", "projects");
  return [...readdirSync(t.temp), ...(existsSync(projects) ? readdirSync(projects) : [])];
}
const meta = (files, stem) => JSON.parse(files[`${stem}.meta.json`]);

test("refuses a flag it does not know, rather than send it as a message, and starts nothing", async () => {
  const t = setup();
  try {
    const r = await run(t, ["typo", "--sesion-id", "Say hello"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^usage: /);
    assert.deepEqual(fakeLog(t), []);
  } finally {
    t.done();
  }
});

test("refuses a line count for --cut-original, which names no fixed point in another version's record", async () => {
  const t = setup();
  try {
    const r = await run(t, ["cut", "--cwd", t.root, "--resume", "11111111-2222-4333-8444-555555555555", "--fork-session", "--cut-original", "4", "Say hello"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^usage: .*--cut-original tool-use\|prompt/);
    assert.deepEqual(fakeLog(t), []);
  } finally {
    t.done();
  }
});

// A fork's original, planted where the CLI keeps it: a prompt, an entry
// the CLI writes beside it, a tool call, its result and the answer.
function plantOriginal(t) {
  const cwd = join(t.root, "original");
  mkdirSync(cwd);
  const id = "11111111-2222-4333-8444-555555555555";
  const dir = join(t.home, ".claude", "projects", encodeCwd(cwd));
  mkdirSync(dir, { recursive: true });
  const entries = [
    { type: "user", uuid: "u1", message: { role: "user", content: "Read README.md" } },
    { type: "attachment", uuid: "a1", attachment: { type: "date" } },
    { type: "assistant", uuid: "a2", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Read", input: {} }] } },
    { type: "user", uuid: "u2", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "x" }] } },
    { type: "assistant", uuid: "a3", message: { role: "assistant", content: [{ type: "text", text: "done" }] } },
  ];
  const file = join(dir, `${id}.jsonl`);
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return { cwd, id, file };
}

for (const [cut, kept, uuids] of [["tool-use", 3, ["u1", "a1", "a2"]], ["prompt", 2, ["u1", "a1"]]]) {
  test(`--cut-original ${cut} cuts the fork's original to ${kept} entries before the fork starts`, async () => {
    const t = setup();
    try {
      const original = plantOriginal(t);
      const r = await run(t, ["cut", "--cwd", original.cwd, "--resume", original.id, "--fork-session", "--cut-original", cut, "Say hello"]);
      assert.equal(r.code, 0, r.stderr);
      const left = readFileSync(original.file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).uuid);
      assert.deepEqual(left, uuids);
      const fork = meta(written(t), "00-cut").fork_original;
      assert.equal(fork.cut_to_lines, kept);
      assert.equal(fork.before.lines, kept);
    } finally {
      t.done();
    }
  });
}

test("passes --model, --brief, --env and the guard hook in --settings to the CLI", async () => {
  const t = setup();
  try {
    const r = await run(t, ["flags", "--model", "haiku", "--brief", "--env", "CLAUDE_CODE_BRIEF=1", "Say hello"]);
    assert.equal(r.code, 0, r.stderr);
    const [first] = fakeLog(t).filter((e) => e.start);
    const start = first.start;
    assert.equal(first.env_brief, "1");
    assert.equal(meta(written(t), "00-flags").env_set.CLAUDE_CODE_BRIEF, "1");
    // The hook's command names the checkout by the placeholder alone, and
    // this Node as `node`: no path on the recording machine is written.
    assert.ok(meta(written(t), "00-flags").args.some((a) => a.includes('\\"node\\" \\"C:/Users/user/repo/scripts/scratch-guard-hook.mjs\\"')));
    for (const args of [start, meta(written(t), "00-flags").args]) {
      assert.deepEqual(args.slice(args.indexOf("--model"), args.indexOf("--model") + 2), ["--model", "haiku"]);
      assert.ok(args.includes("--brief"));
      const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
      assert.equal(settings.hooks.PreToolUse[0].matcher, "*");
      assert.match(settings.hooks.PreToolUse[0].hooks[0].command, /scratch-guard-hook\.mjs"$/);
    }
    assert.deepEqual(leftBehind(t), []);
  } finally {
    t.done();
  }
});

test("runs two sessions, names each before its first message, lets A message B, and cleans both up", async () => {
  const t = setup();
  try {
    const r = await run(t, ["pair", "--pair", "--mode-a", "acceptEdits", "--mode-b", "bypassPermissions", "a:PLAY list $NAME_B", "a:PLAY send $NAME_B", "b:Hello"]);
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    assert.deepEqual(Object.keys(files).sort(), ["00-pair-a.jsonl", "00-pair-a.meta.json", "00-pair-b.jsonl", "00-pair-b.meta.json", "record/00-pair-a.jsonl", "record/00-pair-b.jsonl"]);
    const [a, b] = [meta(files, "00-pair-a"), meta(files, "00-pair-b")];
    assert.match(a.pair.names.a, /^scratch-a-[0-9a-f]{6}$/);
    assert.match(a.pair.names.b, /^scratch-b-[0-9a-f]{6}$/);
    // Two processes, each under an id of its own; B in the mode asked for.
    const starts = fakeLog(t).filter((e) => e.start).map((e) => e.start);
    assert.equal(starts.length, 2);
    const id = (args) => args[args.indexOf("--session-id") + 1];
    assert.notEqual(id(starts[0]), id(starts[1]));
    assert.equal(a.args[a.args.indexOf("--permission-mode") + 1], "acceptEdits");
    assert.equal(b.args[b.args.indexOf("--permission-mode") + 1], "bypassPermissions");
    // Each named with rename_session, as Ersa names one, before any message.
    for (const [m, label] of [[a, "a"], [b, "b"]]) {
      const sent = m.sent.map((s) => JSON.parse(s.line));
      assert.equal(sent[0].request.subtype, "initialize");
      assert.deepEqual(sent[1].request, { subtype: "rename_session", title: m.pair.names[label], source: "host", session_id: id(m.args) });
      assert.equal(sent[2].type, "user");
    }
    // The message reached B's name, and B's listing row and name stayed.
    assert.deepEqual(fakeLog(t).filter((e) => e.delivered).map((e) => e.delivered), [a.pair.names.b]);
    assert.ok(files["00-pair-a.jsonl"].includes(a.pair.names.b));
    assert.equal(a.guard.send_targets_allowed.length, 2);
    // The stand-in copies every entry into a `system` entry, which names the
    // other session; the record keeps only its kind, as for any other session.
    const system = files["record/00-pair-a.jsonl"].split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === "system");
    assert.ok(system.length > 0);
    for (const e of system) assert.deepEqual(e, { type: "system", subtype: "informational", uuid: e.uuid, ersa_elided: true });
    assertNoForeign(files);
    assert.deepEqual(leftBehind(t), []);
  } finally {
    t.done();
  }
});

test("blanks every other session the listing shows, in the stream, the record and the meta file", async () => {
  const t = setup();
  try {
    const r = await run(t, ["listing", "--pair", "a:PLAY list $NAME_B"]);
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    assertNoForeign(files);
    // Three rows blanked, the same placeholders in the stream and the record.
    const placeholders = (text) => [...new Set(text.match(/other-session-\d+/g))].sort();
    assert.deepEqual(placeholders(files["00-listing-a.jsonl"]), ["other-session-1", "other-session-2", "other-session-3"]);
    assert.deepEqual(placeholders(files["record/00-listing-a.jsonl"]), ["other-session-1", "other-session-2", "other-session-3"]);
    assert.match(r.stdout, /other sessions blanked: 3 row\(s\)/);
  } finally {
    t.done();
  }
});

test("refuses a message to a session outside the pair, stops, and writes nothing", async () => {
  const t = setup();
  try {
    const r = await run(t, ["refused", "--pair", "a:PLAY send quillon-worker", "a:Hello again"]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /outside the scratch pair/);
    assert.deepEqual(fakeLog(t).filter((e) => e.delivered), []);
    // Which layer stops it first, the hook or the watch on the stream, is a
    // race; either way nothing is delivered or written.
    assert.deepEqual(written(t), {});
    assert.deepEqual(leftBehind(t), []);
  } finally {
    t.done();
  }
});

test("refuses every message in a run of one session", async () => {
  const t = setup();
  try {
    const r = await run(t, ["single", "PLAY send scratch-b-000000"]);
    assert.equal(r.code, 2);
    assert.deepEqual(fakeLog(t).filter((e) => e.delivered), []);
    assert.deepEqual(written(t), {});
  } finally {
    t.done();
  }
});

test("stops and writes nothing when the CLI sends a message the guard did not check", async () => {
  const t = setup();
  try {
    const r = await run(t, ["unchecked", "--pair", "a:PLAY send-unchecked $NAME_B"]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /did not check/);
    assert.deepEqual(written(t), {});
    assert.deepEqual(leftBehind(t), []);
  } finally {
    t.done();
  }
});

test("refuses a tool call that reaches the CLI's own folder, and writes nothing", async () => {
  const t = setup();
  try {
    const r = await run(t, ["claude-folder", "PLAY bash cat ~/.claude/sessions/1.json"]);
    assert.equal(r.code, 2);
    assert.deepEqual(fakeLog(t).filter((e) => e.ran), []);
    // The hook refused it: no other layer watches a Bash call's input.
    assert.deepEqual(fakeLog(t).filter((e) => e.blocked).map((e) => e.blocked), ["Bash"]);
    assert.deepEqual(written(t), {});
  } finally {
    t.done();
  }
});

// --- An in-process MCP server (--mcp) ----------------------------------------

const answers = (t) => fakeLog(t).filter((e) => e.mcp_answer).map((e) => e.mcp_answer);
// What went wrong in the stand-in's eyes: an answer to no request, one to a
// request it withdrew, or one whose JSON-RPC id is not the request's.
const mismatches = (t) => fakeLog(t).filter((e) => e.unmatched !== undefined || e.late !== undefined || e.mcp_mismatch);

test("with --mcp, declares the ersa server and answers its handshake and each canned tool under the request's own ids", async () => {
  const t = setup();
  try {
    const r = await run(t, ["mcp", "--mcp", "PLAY mcp echo", "PLAY mcp picture", "PLAY mcp fail"]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(fakeLog(t).filter((e) => e.declared).map((e) => e.declared), [["ersa"]]);
    assert.deepEqual(mismatches(t), []);
    const got = answers(t);
    assert.ok(got.every((a) => a.server === "ersa" && a.subtype === "success"));
    // The handshake: initialize in the version asked, the notification, the tools.
    const [init, note, list] = got;
    assert.equal(init.method, "initialize");
    assert.equal(init.response.result.protocolVersion, "2025-06-18");
    assert.deepEqual(init.response.result.serverInfo, { name: "ersa", version: "0.0.0" });
    assert.deepEqual([note.method, note.response], ["notifications/initialized", { jsonrpc: "2.0", id: 0, result: {} }]);
    assert.deepEqual(list.response.result.tools.map((tool) => tool.name), ["echo", "picture", "fail", "slow"]);
    // Each tool's canned answer.
    const call = (tool) => got.find((a) => a.method === "tools/call" && a.tool === tool).response.result;
    assert.deepEqual(call("echo"), { content: [{ type: "text", text: "echo from the recording's server" }] });
    const [image] = call("picture").content;
    assert.equal(image.type, "image");
    assert.equal(image.mimeType, "image/png");
    assert.ok(image.data.startsWith("iVBORw0KGgo"), "a base64 PNG");
    assert.equal(call("fail").isError, true);
    // The stream carries the tools and the meta file says what the run gave.
    const files = written(t);
    assert.match(files["00-mcp.jsonl"], /mcp__ersa__picture/);
    assert.deepEqual(meta(files, "00-mcp").mcp, { servers: ["ersa"], tools: ["echo", "picture", "fail", "slow"], delays_ms: [] });
    assert.deepEqual(JSON.parse(meta(files, "00-mcp").sent[0].line).request.sdkMcpServers, ["ersa"]);
    assert.deepEqual(leftBehind(t), []);
  } finally {
    t.done();
  }
});

test("without --mcp, declares no server", async () => {
  const t = setup();
  try {
    const r = await run(t, ["plain", "Say hello"]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(fakeLog(t).filter((e) => e.declared), []);
    const files = written(t);
    assert.equal(JSON.parse(meta(files, "00-plain").sent[0].line).request.sdkMcpServers, undefined);
    assert.equal(meta(files, "00-plain").mcp, undefined);
  } finally {
    t.done();
  }
});

test("answers a server the run did not declare with an error, never a canned answer", async () => {
  const t = setup();
  try {
    const r = await run(t, ["undeclared", "--mcp", "PLAY mcp-undeclared"]);
    assert.equal(r.code, 0, r.stderr);
    const [answer] = answers(t).filter((a) => a.server === "elsewhere");
    assert.equal(answer.subtype, "error");
    assert.equal(answer.response, null);
    assert.deepEqual(mismatches(t), []);
  } finally {
    t.done();
  }
});

test("answers calls in flight together each under its own ids, the slow ones after the delays the run sets, in order", async () => {
  const t = setup();
  try {
    // The first slow call waits 600 ms, the second 100: echo answers first,
    // then the second slow call, then the first.
    const r = await run(t, ["in-flight", "--mcp", "--mcp-delay", "600,100", "PLAY mcp slow slow echo"]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(mismatches(t), []);
    const calls = answers(t).filter((a) => a.method === "tools/call");
    assert.deepEqual(calls.map((a) => [a.tool, a.response.result.content[0].text]), [
      ["echo", "echo from the recording's server"],
      ["slow", "slow answered after 100 ms"],
      ["slow", "slow answered after 600 ms"],
    ]);
    assert.deepEqual(meta(written(t), "00-in-flight").mcp.delays_ms, [600, 100]);
  } finally {
    t.done();
  }
});

test("drops the answer of a call the CLI cancels with notifications/cancelled after an interrupt", async () => {
  const t = setup();
  try {
    const r = await run(t, ["interrupt", "--mcp", "--mcp-delay", "1500", "nowait:PLAY mcp slow", 'until:"method":"tools/call"', 'control:{"subtype":"interrupt"}', "sleep:2500"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(fakeLog(t).filter((e) => e.cancelled).length, 1);
    // The run outlived the delay: an answer would have come by now.
    assert.deepEqual(mismatches(t), []);
    assert.deepEqual(answers(t).filter((a) => a.method === "tools/call"), []);
    // The notification itself is answered, as every notification is.
    const [note] = answers(t).filter((a) => a.method === "notifications/cancelled");
    assert.deepEqual([note.subtype, note.response], ["success", { jsonrpc: "2.0", id: 0, result: {} }]);
  } finally {
    t.done();
  }
});

test("stops, and writes nothing, when the CLI calls an MCP tool of a server the run did not declare", async () => {
  const t = setup();
  try {
    const r = await run(t, ["foreign-mcp", "--mcp", "PLAY mcp-foreign"]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /not one the recording declared/);
    assert.deepEqual(fakeLog(t).filter((e) => e.ran), []);
    assert.deepEqual(written(t), {});
    assert.deepEqual(leftBehind(t), []);
  } finally {
    t.done();
  }
});
