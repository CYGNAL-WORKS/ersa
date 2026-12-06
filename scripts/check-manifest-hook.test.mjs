// Tests for the commit hook, scripts/hooks/check-manifest.mjs. Each case runs the
// hook against a scratch repository whose scripts/manifest.mjs is a stub.
// Run: node --test scripts/check-manifest-hook.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { blockingProblems, commitTarget } from "./hooks/check-manifest.mjs";
import { hookShell, sealGit } from "./test-support.mjs";

// The tests' git and the hook's git read none of the configuration of whoever runs them.
sealGit();

const HOOK = join(fileURLToPath(import.meta.url), "..", "hooks", "check-manifest.mjs");
const scratch = [];
after(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

test("recognizes a commit and where it runs", () => {
  assert.deepEqual(commitTarget('git commit -m "x"'), { dir: null, all: false });
  assert.deepEqual(commitTarget("git add -A && git commit -qF -"), { dir: null, all: false });
  assert.deepEqual(commitTarget('git -C "D:/a b" commit -m x'), { dir: "D:/a b", all: false });
  assert.deepEqual(commitTarget("git -c user.name=x -C ../w commit -qam msg"), { dir: "../w", all: true });
  assert.deepEqual(commitTarget("git commit --all -m x"), { dir: null, all: true });
  assert.deepEqual(commitTarget('git commit --amend -m "-a in a message"'), { dir: null, all: false });
});

test("a commit after a directory change is not recognized, since where it runs is unknown", () => {
  for (const command of ["cd sub && git commit -m x", "Set-Location sub; git commit -m x", "pushd sub && git -C . commit -m x"]) {
    assert.equal(commitTarget(command), null, command);
  }
  assert.deepEqual(commitTarget("git commit -m x && cd sub"), { dir: null, all: false });
});

test("ignores everything that is not a commit", () => {
  for (const command of ["git status", "git log --oneline", "git commit-tree abc", "echo commit", "git merge main"]) {
    assert.equal(commitTarget(command), null, command);
  }
});

// The short runs come first, so that an expression that doubles its work with
// each repeat fails at 30 after some seconds instead of never returning at
// 20,000; 36 does the same for a repeated last piece, whose doublings are
// cheaper. The run of 10 matters: V8 interprets an expression on its first use,
// which is many times slower, and compiles it for the next.
test("a long run of quoted arguments or value pieces with no commit is rejected quickly", () => {
  for (const repeats of [10, 30, 36, 20_000]) {
    // Many values, then many pieces in one value.
    const runs = [' -C ""', " -C ''"].map((option) => option.repeat(repeats));
    runs.push(...['""', "a"].map((piece) => " -C " + piece.repeat(repeats)));
    for (const run of runs) {
      const started = performance.now();
      assert.equal(commitTarget(`git${run} x`), null);
      const elapsed = performance.now() - started;
      assert.ok(elapsed < 5000, `${repeats} repeats in "${run.slice(0, 12)}" took ${elapsed} ms`);
    }
  }
});

test("a -c or -C value is one value, however much of it is quoted", () => {
  assert.deepEqual(commitTarget('git -c "user.name"=x commit'), { dir: null, all: false });
  assert.deepEqual(commitTarget("git -c 'user.name'=x commit"), { dir: null, all: false });
  assert.deepEqual(commitTarget('git -C a"b c"d commit'), { dir: "ab cd", all: false });
  assert.deepEqual(commitTarget(`git -C "D:/a b"/'c d' commit`), { dir: "D:/a b/c d", all: false });
  assert.deepEqual(commitTarget("git -C '' commit"), { dir: "", all: false });
  assert.deepEqual(commitTarget('git -c "user.name=A B" -C x commit -a'), { dir: "x", all: true });
  // A `-C` inside a quoted value is part of that value.
  assert.deepEqual(commitTarget('git -c "k=a -C b" -C x commit'), { dir: "x", all: false });
  // A quote that never closes.
  assert.equal(commitTarget('git -C a"b commit'), null);
  assert.equal(commitTarget('git -C "a commit'), null);
});

test("every listed problem blocks", () => {
  assert.deepEqual(blockingProblems("## Problems\n\n- x: missing id\r\n- y: cycle\n"), ["- x: missing id", "- y: cycle"]);
  // An open inbox entry, when --inbox lists it, blocks like any other problem.
  assert.deepEqual(blockingProblems("## Problems\n\n- 1 open inbox entry needs a planning pass\n"), ["- 1 open inbox entry needs a planning pass"]);
  assert.deepEqual(blockingProblems("## Problems\n\nNone.\n"), []);
});

// A repository with a committed docs/MANIFEST.md and a stub manifest script
// that writes `manifest` to it (and `adr` to the ADR index, when given), says so
// as the real script does, and exits with `status`. `crash` makes it throw first.
function repo({ manifest = "## Problems\n\nNone.\n", status = 0, adr, crash = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ersa-hook-"));
  scratch.push(dir);
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, "docs", "adr"), { recursive: true });
  writeFileSync(join(dir, "docs", "MANIFEST.md"), "## Problems\n\nNone.\n");
  writeFileSync(join(dir, "docs", "adr", "README.md"), "index\n");
  writeFileSync(
    join(dir, "scripts", "manifest.mjs"),
    `import { writeFileSync } from "node:fs";\n` +
      `writeFileSync("ran", "");\n` +
      (crash ? `throw new Error("stub crashed");\n` : "") +
      `writeFileSync("docs/MANIFEST.md", ${JSON.stringify(manifest)});\n` +
      (adr ? `writeFileSync("docs/adr/README.md", ${JSON.stringify(adr)});\n` : "") +
      `console.log("wrote docs/MANIFEST.md and the ADR index");\n` +
      `process.exit(${status});\n`
  );
  const git = (...args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git("init", "-q");
  git("add", "docs", "scripts");
  git("commit", "-qm", "init");
  return dir;
}

function hook(command, cwd) {
  const input = JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd });
  return spawnSync(process.execPath, [HOOK], { input, encoding: "utf8" });
}

test("a clean check allows the commit", () => {
  const dir = repo();
  const run = hook('git commit -m "x"', dir);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(existsSync(join(dir, "ran")));
});

test("a command that is not a commit runs no check", () => {
  const dir = repo();
  assert.equal(hook("git status", dir).status, 0);
  assert.ok(!existsSync(join(dir, "ran")));
});

test("a structural problem blocks the commit and is named", () => {
  const dir = repo({ manifest: "## Problems\n\n- tests cite X-R01, which no brief defines\n", status: 1 });
  const run = hook('git commit -m "x"', dir);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /tests cite X-R01, which no brief defines/);
  // A command chained before the commit, such as a formatter, did not run either.
  assert.match(run.stderr, /Nothing in this command ran/);
});

test("a regenerated file left unstaged blocks, unless the commit stages it", () => {
  const dir = repo({ manifest: "## Problems\n\nNone.\n\n<!-- new -->\n" });
  const run = hook('git commit -m "x"', dir);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /docs\/MANIFEST\.md/);
  assert.match(run.stderr, /Nothing in this command ran/);
  assert.equal(hook('git commit -am "x"', dir).status, 0);
});

test("a regenerated ADR index left unstaged blocks", () => {
  const dir = repo({ adr: "new index\n" });
  const run = hook('git commit -m "x"', dir);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /docs\/adr\/README\.md/);
});

test("git -C naming another worktree of the session's repository checks that worktree", () => {
  const dir = repo();
  const tree = mkdtempSync(join(tmpdir(), "ersa-hook-wt-"));
  scratch.push(tree);
  rmSync(tree, { recursive: true });
  spawnSync("git", ["-C", dir, "worktree", "add", "-q", "--detach", tree]);
  assert.equal(hook(`git -C "${tree}" commit -m x`, dir).status, 0);
  assert.ok(existsSync(join(tree, "ran")));
  assert.ok(!existsSync(join(dir, "ran")));
});

test("git -C naming another repository runs none of its scripts", () => {
  const own = repo();
  const other = repo({ status: 1 });
  assert.equal(hook(`git -C "${other}" commit -m x`, own).status, 0);
  assert.ok(!existsSync(join(other, "ran")));
  assert.ok(!existsSync(join(own, "ran")));
});

test("a check that crashes blocks with its own output", () => {
  const dir = repo({ crash: true });
  const run = hook('git commit -m "x"', dir);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /stub crashed/);
});

test("a failing check that reports no problem blocks with its stderr", () => {
  const dir = repo({ status: 1 });
  const run = hook('git commit -m "x"', dir);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /manifest check failed/);
});

// The hook as Claude Code runs it: the command .claude/settings.json gives,
// through a shell whose folder is a subfolder (a `cd` earlier in the session).
test("blocks from a subfolder of the repository, as the settings command runs it", () => {
  const root = join(fileURLToPath(import.meta.url), "..", "..");
  const settings = JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8"));
  const { command } = settings.hooks.PreToolUse.find((h) => h.matcher.includes("Bash")).hooks[0];
  const sub = join(repo({ status: 1 }), "docs");
  const run = spawnSync(hookShell(), ["-c", command], {
    cwd: sub,
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command: 'git commit -m "x"' }, cwd: sub }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    encoding: "utf8",
  });
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /manifest check failed/);
});
