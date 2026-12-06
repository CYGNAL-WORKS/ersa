// Tests for the comparison of two Claude Code fixture folders
// (compare-claude-shapes.mjs), over hand-made folders and the committed
// 2.1.316 and 2.1.330 fixtures. They show what the comparison reports and
// when it fails; they show nothing of what a real CLI writes.
// Run: node --test scripts/compare-claude-shapes.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ERSA_ARGS } from "./claude-invocation.mjs";

const HERE = join(fileURLToPath(import.meta.url), "..");
const SCRIPT = join(HERE, "compare-claude-shapes.mjs");
const FIXTURES = join(HERE, "..", "docs", "briefs", "protocol", "fixtures", "claude-code");

// The guard's `--settings`, as every recorder adds it (claude-invocation.mjs).
const GUARD = JSON.stringify({ hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: '"node" "C:/x/scripts/scratch-guard-hook.mjs"' }] }] } });
const FULL_INIT = { type: "system", subtype: "init", session_id: "s", scratchpad_path: "p", memory_paths: { auto: "m" }, messaging_socket_path: "x" };
const BARE_INIT = { type: "system", subtype: "init", session_id: "s" };
const RESULT = { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1 } };

// A version folder: each case is { name, lines, args, record, folder }.
function folder(root, version, cases) {
  const dir = join(root, version);
  for (const [n, c] of cases.entries()) {
    const at = c.folder ? join(dir, c.folder) : dir;
    mkdirSync(join(at, "record"), { recursive: true });
    const stem = `${String(c.number ?? n).padStart(2, "0")}-${c.name}`;
    writeFileSync(join(at, `${stem}.jsonl`), c.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    writeFileSync(join(at, `${stem}.meta.json`), JSON.stringify({ claude_code_version: version, args: c.args ?? [...ERSA_ARGS, "--settings", GUARD] }));
    if (c.record) writeFileSync(join(at, "record", `${stem}.jsonl`), c.record.map((l) => JSON.stringify(l)).join("\n") + "\n");
  }
  return dir;
}

function compare(t, older, newer) {
  const root = mkdtempSync(join(tmpdir(), "ersa-shapes-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const r = spawnSync(process.execPath, [SCRIPT, folder(root, "1.0.0", older), folder(root, "1.0.1", newer)], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("reports a kind, a key and a record entry kind the newer version added, a subtype it lost, and a key whose type changed", (t) => {
  const older = [
    { name: "hello", lines: [FULL_INIT, { type: "result", subtype: "error_max_turns", is_error: true, usage: { input_tokens: 1 } }, RESULT], record: [{ type: "user", uuid: "1", message: { role: "user", content: "hi" } }] },
  ];
  const newer = [
    {
      name: "hello",
      lines: [{ ...FULL_INIT, fast_mode: false }, { type: "system", subtype: "status", status: null }, { ...RESULT, usage: "elided" }],
      record: [
        { type: "user", uuid: "1", message: { role: "user", content: "hi" } },
        { type: "bridge-session", uuid: "2", ersa_elided: true },
        { type: "system", subtype: "turn_duration", uuid: "3", parentUuid: "1", ersa_elided: true },
      ],
    },
  ];
  older[0].record.push({ type: "system", subtype: "turn_duration", uuid: "3", ersa_elided: true });
  const { code, out } = compare(t, older, newer);
  assert.equal(code, 0, out);
  assert.match(out, /^# Claude Code shapes: 1\.0\.0 to 1\.0\.1$/m);
  assert.match(out, /^## Stream$/m);
  assert.match(out, /^- Kind added: `system\/status` \(hello\)$/m);
  assert.match(out, /^- Kind removed: `result\/error_max_turns` \(hello\)$/m);
  assert.match(out, /^### `system\/init`\n- Added `fast_mode` \(boolean\) \(hello\)$/m);
  assert.match(out, /^### `result\/success`\n- Changed `usage`: object to string \(hello\)$/m);
  assert.match(out, /^- Removed `usage\.input_tokens` \(number\) \(hello\)$/m);
  assert.match(out, /^## Session record\n- Kind added: `bridge-session` \(hello\)$/m);
  // An elided entry shows its kind only, never its keys.
  assert.doesNotMatch(out, /ersa_elided|parentUuid|turn_duration/);
});

test("of two recordings of one case in a folder, the higher number counts", (t) => {
  const newer = [
    { name: "hello", number: 3, lines: [FULL_INIT] },
    { name: "hello", number: 12, lines: [{ ...FULL_INIT, fast_mode: true }] },
  ];
  const { out } = compare(t, [{ name: "hello", lines: [FULL_INIT] }], newer);
  assert.match(out, /^- Added `fast_mode` \(boolean\) \(hello\)$/m);
});

test("an object added or removed whole is one line, without its keys", (t) => {
  const older = [{ name: "hello", lines: [{ ...FULL_INIT, startup_timing: { phases: { boot_ms: 1 } } }] }];
  const newer = [{ name: "hello", lines: [{ ...FULL_INIT, plugins: [{ name: "p", path: "q" }] }] }];
  const { out } = compare(t, older, newer);
  assert.match(out, /^- Added `plugins` \(array\) \(hello\)$/m);
  assert.match(out, /^- Removed `startup_timing` \(object\) \(hello\)$/m);
  assert.doesNotMatch(out, /plugins\[\]|startup_timing\./);
});

test("compares only the cases both versions recorded, pairs them by name whatever their number, and lists the rest", (t) => {
  const older = [
    { name: "hello", lines: [FULL_INIT, RESULT] },
    { name: "only-old", lines: [FULL_INIT, { type: "rate_limit_event", rate_limit_info: {} }] },
  ];
  const newer = [
    { name: "only-new", lines: [FULL_INIT, { type: "system", subtype: "brand_new" }] },
    { name: "hello", number: 7, lines: [FULL_INIT, RESULT] },
  ];
  const { code, out } = compare(t, older, newer);
  assert.equal(code, 0, out);
  assert.match(out, /^Cases compared: 1\.$/m);
  assert.match(out, /^Only in 1\.0\.0: only-old\.$/m);
  assert.match(out, /^Only in 1\.0\.1: only-new\.$/m);
  // Neither one-sided case's kinds count as added or removed.
  assert.doesNotMatch(out, /rate_limit_event|brand_new/);
  assert.match(out, /^No shape changed in the cases compared\.$/m);
});

test("a key that is not an identifier, such as a model's name, compares as `*`", (t) => {
  const usage = (model) => ({ ...RESULT, modelUsage: { [model]: { inputTokens: 1 } } });
  const { out } = compare(t, [{ name: "hello", lines: [FULL_INIT, usage("claude-a-1")] }], [{ name: "hello", lines: [FULL_INIT, usage("claude-b-2")] }]);
  assert.match(out, /^No shape changed in the cases compared\.$/m);
});

test("fails when a session started with Ersa's own invocation is bare, and names it", (t) => {
  const ours = [...ERSA_ARGS, "--session-id", "u", "--model", "haiku", "--settings", GUARD];
  const newer = [
    { name: "hello", lines: [BARE_INIT, RESULT], args: ours },
    { name: "fine", lines: [FULL_INIT, RESULT], args: ours },
  ];
  const { code, out } = compare(t, [{ name: "hello", lines: [FULL_INIT, RESULT] }], newer);
  assert.equal(code, 1, out);
  assert.match(out, /^## Minimal mode$/m);
  assert.match(out, /^Started in minimal mode, which Ersa can't use, with Ersa's own invocation: 00-hello\.$/m);
  assert.match(out, /^Sessions counted: 2\.$/m);
});

test("the bare check reads every recording, also one whose name a later recording repeats", (t) => {
  const newer = [
    { name: "hello", number: 1, lines: [BARE_INIT, RESULT] },
    { name: "hello", number: 5, lines: [FULL_INIT, RESULT] },
  ];
  const { code, out } = compare(t, [{ name: "hello", lines: [FULL_INIT] }], newer);
  assert.equal(code, 1, out);
  assert.match(out, /^Started in minimal mode, which Ersa can't use, with Ersa's own invocation: 01-hello\.$/m);
  assert.match(out, /^Sessions counted: 2\.$/m);
});

test("the bare check counts only Ersa's own invocation, and only all three fields missing", (t) => {
  const newer = [
    // --bare: evidence of minimal mode, not Ersa's invocation.
    { name: "bare-mode", lines: [BARE_INIT, RESULT], args: [...ERSA_ARGS, "--bare"] },
    // A user's own --settings beside the guard's: not Ersa's invocation.
    { name: "no-auto-memory", lines: [BARE_INIT, RESULT], args: [...ERSA_ARGS, "--settings", JSON.stringify({ autoMemoryEnabled: false })] },
    // The guard with a user's own setting in the same --settings, or another
    // hook beside it: not the guard alone, so not Ersa's invocation.
    { name: "guard-and-more", lines: [BARE_INIT, RESULT], args: [...ERSA_ARGS, "--settings", JSON.stringify({ ...JSON.parse(GUARD), autoMemoryEnabled: false })] },
    { name: "guard-and-a-hook", lines: [BARE_INIT, RESULT], args: [...ERSA_ARGS, "--settings", JSON.stringify({ hooks: { ...JSON.parse(GUARD).hooks, Stop: [] } })] },
    // Signed out with auto-memory off: two of three missing, not bare.
    { name: "signed-out", lines: [{ type: "system", subtype: "init", messaging_socket_path: "x" }, RESULT] },
    // A sign-in recording's running session is counted too.
    { name: "sign-in-stopped-running", folder: "sign-in", lines: [FULL_INIT] },
  ];
  const { code, out } = compare(t, [{ name: "hello", lines: [FULL_INIT] }], newer);
  assert.equal(code, 0, out);
  assert.match(out, /^No session started with Ersa's own invocation is in minimal mode\.$/m);
  assert.match(out, /^Sessions counted: 2\.$/m);
});

test("fails when no session in the newer folder was started with Ersa's own invocation, since the check then proves nothing", (t) => {
  const { code, out } = compare(t, [{ name: "hello", lines: [FULL_INIT] }], [{ name: "hello", lines: [FULL_INIT], args: ["-p"] }]);
  assert.equal(code, 1, out);
  assert.match(out, /^Sessions counted: 0: no session in 1\.0\.1 was started with Ersa's own invocation\.$/m);
});

test("compares the committed 2.1.316 and 2.1.330 fixtures, and finds no session in minimal mode", () => {
  const r = spawnSync(process.execPath, [SCRIPT, join(FIXTURES, "2.1.316"), join(FIXTURES, "2.1.330")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^# Claude Code shapes: 2\.1\.316 to 2\.1\.330$/m);
  assert.match(r.stdout, /^No session started with Ersa's own invocation is in minimal mode\.$/m);
  assert.match(r.stdout, /^Sessions counted: [1-9]\d*\.$/m);
});

test("usage: two folders", () => {
  const r = spawnSync(process.execPath, [SCRIPT, FIXTURES], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^usage: node scripts\/compare-claude-shapes\.mjs <older version folder> <newer version folder>/);
});
