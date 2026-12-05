// Tests for check.mjs's bound on one check: a check that runs past its limit
// is ended with everything it started, and its result says it hung.
// Run: node --test scripts/check.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runBounded } from "./check.mjs";

const dir = mkdtempSync(join(tmpdir(), "ersa-check-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// A check that hangs the way a test run does: it starts a process of its own,
// and both record their pids, and neither ever ends.
writeFileSync(
  join(dir, "hangs.mjs"),
  `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
writeFileSync("pids", process.pid + " " + child.pid);
setInterval(() => {}, 1000);
`,
);
writeFileSync(join(dir, "passes.mjs"), "process.exit(0);\n");
writeFileSync(join(dir, "fails.mjs"), "process.exit(3);\n");

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

test("a check that ends in time passes or fails by its exit code", async () => {
  assert.equal(await runBounded("node", ["passes.mjs"], { cwd: dir, limit: 30_000 }), "pass");
  assert.equal(await runBounded("node", ["fails.mjs"], { cwd: dir, limit: 30_000 }), "FAIL");
});

test("a check past its limit is HUNG, and nothing it started is left running", async () => {
  const pidFile = join(dir, "pids");
  const status = await runBounded("node", ["hangs.mjs"], { cwd: dir, limit: 3_000 });
  assert.equal(status, "HUNG");
  assert.ok(existsSync(pidFile), "the check started its own process before the limit");
  const pids = readFileSync(pidFile, "utf8").split(" ").map(Number);
  // The tree is ended before the result; allow the system a moment to reap it.
  for (let i = 0; i < 50 && pids.some(alive); i++) await sleep(100);
  const left = pids.filter(alive);
  // Whatever is left would hold this test's output open and hang the run.
  for (const pid of left) process.kill(pid);
  assert.deepEqual(left, [], "the check and the process it started were ended");
});
