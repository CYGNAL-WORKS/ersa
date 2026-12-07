// Tests for test-support.mjs: sealed git holds in a hostile home, the script tests that run git pass there, and the
// hook shell is the one Claude Code uses. Run: node --test scripts/test-support.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { SEALED_GIT, UNSEALING, hookShell, hostileHome, sealGit } from "./test-support.mjs";

const SCRIPTS = join(fileURLToPath(import.meta.url), "..");
const roots = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "test-support-test-"));
  roots.push(dir);
  return dir;
}

// This process's environment pointed at a hostile home, with any sealing it inherited taken off, as on the machine
// of a user whose configuration hooks and signs every commit.
function hostileEnv(dir) {
  const env = { ...process.env };
  for (const name of [...Object.keys(SEALED_GIT), ...UNSEALING]) delete env[name];
  // A `node --test` started from a test would report to this run instead of printing its own results.
  delete env.NODE_TEST_CONTEXT;
  return { ...env, ...hostileHome(dir) };
}

function commitIn(dir, env) {
  const repo = join(dir, "repo");
  const git = (...args) => spawnSync("git", ["-C", repo, ...args], { env, encoding: "utf8" });
  spawnSync("git", ["init", "-q", repo], { env });
  writeFileSync(join(repo, "a.txt"), "a");
  git("add", "a.txt");
  return git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "a");
}

test("the check is real: git that is not sealed fails to commit in a hostile home", () => {
  const dir = scratch();
  assert.notEqual(commitIn(dir, hostileEnv(dir)).status, 0);
});

test("sealed git commits in a hostile home, even with configuration passed in the environment", () => {
  const dir = scratch();
  const env = hostileEnv(dir);
  env.GIT_CONFIG_COUNT = "1";
  env.GIT_CONFIG_KEY_0 = "commit.gpgsign";
  env.GIT_CONFIG_VALUE_0 = "true";
  env.GIT_CONFIG_PARAMETERS = "'commit.gpgsign'='true'";
  const run = commitIn(dir, sealGit(env));
  assert.equal(run.status, 0, run.stderr);
  assert.equal(env.GIT_CONFIG_PARAMETERS, undefined);
  // The only configuration left in the environment is the seal's own.
  assert.equal(env.GIT_CONFIG_COUNT, "1");
  assert.equal(env.GIT_CONFIG_KEY_0, "maintenance.auto");
  assert.equal(env.GIT_CONFIG_GLOBAL, "/dev/null");
  assert.equal(env.GIT_CONFIG_NOSYSTEM, "1");
});

// Every script test file that starts git, run alone in a hostile home.
for (const file of ["check-manifest-hook.test.mjs", "daily-build.test.mjs", "live-shots.test.mjs"]) {
  test(`${file} passes in a hostile home`, () => {
    const dir = scratch();
    const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", join(SCRIPTS, file)], { env: hostileEnv(dir), encoding: "utf8" });
    // A file that runs no test passes too, so the count is checked.
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /^# fail 0$/m);
    assert.match(run.stdout, /^# pass [1-9]/m);
  });
}

test("the hook shell is bash outside Windows, whatever the environment names", () => {
  const shell = hookShell({ platform: "linux", env: { CLAUDE_CODE_GIT_BASH_PATH: "/x/bash" }, exists: () => true, gitExecPath: () => "/usr/lib/git-core" });
  assert.equal(shell, "bash");
});

test("on Windows the hook shell is CLAUDE_CODE_GIT_BASH_PATH when it exists", () => {
  const named = "D:\\Tools\\Git\\bin\\bash.exe";
  const shell = hookShell({ platform: "win32", env: { CLAUDE_CODE_GIT_BASH_PATH: named }, exists: () => true, gitExecPath: () => "C:/Program Files/Git/mingw64/libexec/git-core" });
  assert.equal(shell, named);
});

test("on Windows the hook shell is Git's own bash when CLAUDE_CODE_GIT_BASH_PATH is unset or missing", () => {
  const gitBash = join("C:/Program Files/Git", "bin", "bash.exe");
  const exists = (path) => path === gitBash;
  const gitExecPath = () => "C:/Program Files/Git/mingw64/libexec/git-core";
  assert.equal(hookShell({ platform: "win32", env: {}, exists, gitExecPath }), gitBash);
  assert.equal(hookShell({ platform: "win32", env: { CLAUDE_CODE_GIT_BASH_PATH: "D:\\gone\\bash.exe" }, exists, gitExecPath }), gitBash);
});

test("on Windows the hook shell is bash when neither is found", () => {
  assert.equal(hookShell({ platform: "win32", env: {}, exists: () => false, gitExecPath: () => "C:/Git/mingw64/libexec/git-core" }), "bash");
  assert.equal(hookShell({ platform: "win32", env: {}, exists: () => true, gitExecPath: () => null }), "bash");
});
