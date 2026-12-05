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
writeFileSync(join(dir, "sleeps.cjs"), 'require("node:fs").writeFileSync("sleeps.pid", String(process.pid));\nsetInterval(() => {}, 1000);\n');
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

test("a check past its limit is ended and reported HUNG", async () => {
  // HUNG comes only from the limit: the check never ends on its own, however slowly it starts.
  assert.equal(await runBounded("node", ["sleeps.cjs"], { cwd: dir, limit: 500 }), "HUNG");
  // The check may have been ended before it wrote its pid; one that did must be gone.
  const pidFile = join(dir, "sleeps.pid");
  const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
  for (let i = 0; i < 50 && pid && alive(pid); i++) await sleep(100);
  const left = pid > 0 && alive(pid);
  // Whatever is left would hold this test's output open and hang the run.
  if (left) process.kill(pid);
  assert.equal(left, false, "the check was ended");
});

test("ending a check ends everything it started", async () => {
  // The limit ends a check the same way; here the test ends it once both processes are up.
  const pidFile = join(dir, "pids");
  let end;
  const finished = runBounded("node", ["hangs.mjs"], { cwd: dir, limit: 600_000, onStart: (e) => (end = e) });
  for (let i = 0; i < 600 && !existsSync(pidFile); i++) await sleep(100);
  assert.ok(existsSync(pidFile), "the check started its own process");
  const pids = readFileSync(pidFile, "utf8").split(" ").map(Number);
  end();
  assert.equal(await finished, "FAIL", "a check ended before its limit is no hang");
  // The tree is ended before the result; allow the system a moment to reap it.
  for (let i = 0; i < 50 && pids.some(alive); i++) await sleep(100);
  const left = pids.filter(alive);
  // Whatever is left would hold this test's output open and hang the run.
  for (const pid of left) process.kill(pid);
  assert.deepEqual(left, [], "the check and the process it started were ended");
});
