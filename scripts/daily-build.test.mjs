// Tests for daily-build.mjs against real git repositories in a temporary
// folder: an "origin", the owner's clone of it, and the script's own checkout.
// Nothing is built. Run: node --test scripts/daily-build.test.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { build, prepareCheckout, verifyAtMain } from "./daily-build.mjs";
import { installFolder } from "./install-packages.mjs";
import { sealGit } from "./test-support.mjs";

// The tests' git and the script's git read none of the configuration of whoever runs them.
sealGit();

const roots = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function commit(cwd, file, text) {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", file);
}

// An origin with one commit on main, and the owner's clone of it.
function repos() {
  const root = mkdtempSync(join(tmpdir(), "daily-build-test-"));
  roots.push(root);
  const origin = join(root, "origin");
  git(root, "init", "-q", "-b", "main", origin);
  commit(origin, "a.txt", "one");
  const owner = join(root, "owner");
  git(root, "clone", "-q", origin, owner);
  return { root, origin, owner, checkout: join(root, "daily") };
}

test("a checkout at origin/main with no changes may be built", () => {
  const { owner, checkout } = repos();
  prepareCheckout(owner, checkout);
  assert.doesNotThrow(() => verifyAtMain(checkout));
});

test("a checkout with a commit origin/main lacks is refused", () => {
  const { owner, checkout } = repos();
  prepareCheckout(owner, checkout);
  commit(checkout, "b.txt", "local");
  assert.throws(() => verifyAtMain(checkout), /isn't at origin\/main/);
});

test("a checkout behind origin/main is refused", () => {
  const { origin, owner, checkout } = repos();
  prepareCheckout(owner, checkout);
  commit(origin, "b.txt", "two");
  git(checkout, "fetch", "-q", "origin", "main");
  assert.throws(() => verifyAtMain(checkout), /isn't at origin\/main/);
});

test("a checkout with a changed or untracked file is refused", () => {
  const { owner, checkout } = repos();
  prepareCheckout(owner, checkout);
  writeFileSync(join(checkout, "a.txt"), "edited");
  assert.throws(() => verifyAtMain(checkout), /has changes/);
  git(checkout, "checkout", "--", "a.txt");
  writeFileSync(join(checkout, "new.txt"), "untracked");
  assert.throws(() => verifyAtMain(checkout), /has changes/);
});

test("preparing again moves a stale, changed checkout to the new origin/main", () => {
  const { origin, owner, checkout } = repos();
  prepareCheckout(owner, checkout);
  commit(origin, "b.txt", "two");
  writeFileSync(join(checkout, "a.txt"), "edited");
  writeFileSync(join(checkout, "stray.txt"), "untracked");
  prepareCheckout(owner, checkout);
  assert.equal(git(checkout, "rev-parse", "HEAD"), git(origin, "rev-parse", "main"));
  assert.ok(!existsSync(join(checkout, "stray.txt")));
  assert.doesNotThrow(() => verifyAtMain(checkout));
});

test("the owner's working tree is untouched", () => {
  const { origin, owner, checkout } = repos();
  writeFileSync(join(owner, "a.txt"), "owner's edit");
  const before = git(owner, "rev-parse", "HEAD");
  commit(origin, "b.txt", "two");
  prepareCheckout(owner, checkout);
  assert.equal(git(owner, "rev-parse", "HEAD"), before);
  assert.equal(git(owner, "status", "--porcelain"), "M a.txt");
});

test("run from another clone, a checkout made by the first one still moves to the new origin/main", () => {
  const { root, origin, owner, checkout } = repos();
  const second = join(root, "second");
  git(root, "clone", "-q", origin, second);
  prepareCheckout(owner, checkout);
  commit(origin, "b.txt", "two");
  prepareCheckout(second, checkout);
  assert.equal(git(checkout, "rev-parse", "HEAD"), git(origin, "rev-parse", "main"));
  assert.doesNotThrow(() => verifyAtMain(checkout));
});

// The daily build and the sessions' offline install must run one pnpm version, so both start it where it is pinned.
test("installs packages from the folder that pins pnpm", () => {
  const root = mkdtempSync(join(tmpdir(), "daily-build-test-"));
  roots.push(root);
  const [bin, checkout, log] = [join(root, "bin"), join(root, "checkout"), join(root, "pnpm.log")];
  mkdirSync(bin);
  mkdirSync(installFolder(checkout), { recursive: true });
  // A stand-in pnpm that records where and how it was started, then fails, so the build stops there.
  writeFileSync(join(bin, "pnpm"), `#!/bin/sh\necho "$PWD" > "${log}"\necho "$@" >> "${log}"\nexit 1\n`, { mode: 0o755 });
  writeFileSync(join(bin, "pnpm.cmd"), `@cd > "${log}"\r\n@echo %*>> "${log}"\r\n@exit /b 1\r\n`);
  const path = process.env.PATH;
  // Nothing else is on the PATH: no real pnpm or cargo can start.
  process.env.PATH = bin;
  try {
    assert.throws(() => build(checkout), /pnpm install --frozen-lockfile failed \(exit 1\)/);
  } finally {
    process.env.PATH = path;
  }
  const [cwd, args] = readFileSync(log, "utf8").split(/\r?\n/);
  assert.equal(realpathSync.native(cwd), realpathSync.native(installFolder(checkout)));
  assert.equal(args.trim(), "install --frozen-lockfile");
});
