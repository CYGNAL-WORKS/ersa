// Tests for check.mjs's bound on one check: a check that runs past its limit
// is ended with everything it started, and its result says it hung.
// Run: node --test scripts/check.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runBounded } from "./check.mjs";
import { removeFolder } from "./recorder-process.mjs";

const dir = mkdtempSync(join(tmpdir(), "ersa-check-"));
after(() => removeFolder(dir));

// Checks that never end. `hangs.cjs` starts a process of its own, the way a
// test run does. Each records its pids under another name and renames the
// file, so a reader never sees it half written.
const RECORD = 'const fs = require("node:fs");\nconst record = (name, text) => { fs.writeFileSync(name + ".part", text); fs.renameSync(name + ".part", name); };\n';
writeFileSync(
  join(dir, "hangs.cjs"),
  RECORD +
    'const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });\n' +
    'record("pids", process.pid + " " + child.pid);\nsetInterval(() => {}, 1000);\n',
);
writeFileSync(join(dir, "sleeps.cjs"), RECORD + 'record("sleeps.pid", String(process.pid));\nsetInterval(() => {}, 1000);\n');
writeFileSync(join(dir, "passes.cjs"), "process.exit(0);\n");
writeFileSync(join(dir, "fails.cjs"), "process.exit(3);\n");

// Only a real pid: on POSIX `process.kill(0, …)` reaches this test's own process group.
function alive(pid) {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

// Waits for the processes to go, then ends any left, since one left would hold
// this test's output open and hang the run. Returns those that were left.
async function leftRunning(pids) {
  for (let i = 0; i < 50 && pids.some(alive); i++) await sleep(100);
  const left = pids.filter(alive);
  for (const pid of left) process.kill(pid);
  return left;
}

test("a check that ends in time passes or fails by its exit code", async () => {
  assert.equal(await runBounded("node", ["passes.cjs"], { cwd: dir, limit: 30_000 }), "pass");
  assert.equal(await runBounded("node", ["fails.cjs"], { cwd: dir, limit: 30_000 }), "FAIL");
});

test("a check past its limit is ended and reported HUNG", async () => {
  // HUNG comes only from the limit: the check never ends on its own, however slowly it starts.
  assert.equal(await runBounded("node", ["sleeps.cjs"], { cwd: dir, limit: 500 }), "HUNG");
  // The check may have been ended before it recorded its pid; one that did must be gone.
  const pidFile = join(dir, "sleeps.pid");
  const pids = existsSync(pidFile) ? [Number(readFileSync(pidFile, "utf8"))] : [];
  assert.deepEqual(await leftRunning(pids), [], "the check was ended");
});

test("ending a check ends everything it started", async () => {
  // The limit ends a check the same way; here the test ends it once both processes are up.
  const pidFile = join(dir, "pids");
  let end;
  const finished = runBounded("node", ["hangs.cjs"], { cwd: dir, limit: 600_000, onStart: (e) => (end = e) });
  let pids = [];
  try {
    for (let i = 0; i < 600 && !existsSync(pidFile); i++) await sleep(100);
    assert.ok(existsSync(pidFile), "the check started its own process");
    pids = readFileSync(pidFile, "utf8").split(" ").map(Number);
    assert.ok(pids.length === 2 && pids.every((pid) => pid > 0), `two pids: ${pids}`);
  } finally {
    // Ended whatever the asserts found, so a failure is reported at once.
    end();
  }
  assert.equal(await finished, "FAIL", "a check ended before its limit is no hang");
  assert.deepEqual(await leftRunning(pids), [], "the check and the process it started were ended");
});
