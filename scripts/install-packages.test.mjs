// Tests for install-packages.mjs, with a stand-in for pnpm.
// Run: node --test scripts/install-packages.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { INSTALL_ARGS, OFFLINE_ENV, explain, install, newEnough, spawnOptions } from "./install-packages.mjs";

test("starts pnpm from the repository root with the offline settings over whatever the caller set", () => {
  const opts = spawnOptions({ PATH: "x", COREPACK_ENABLE_NETWORK: "1", COREPACK_DEFAULT_TO_LATEST: "1" });
  assert.equal(opts.cwd, join(fileURLToPath(import.meta.url), "..", ".."));
  assert.equal(opts.env.PATH, "x");
  for (const [name, value] of Object.entries(OFFLINE_ENV)) assert.equal(opts.env[name], value, name);
});

// A stand-in pnpm: answers `--version` with `version`, and the install with `installed`.
function pnpm(version, installed = { status: 0, output: "Done" }) {
  const calls = [];
  const run = (args) => {
    calls.push(args);
    return args[0] === "--version" ? { status: 0, output: `${version}\n` } : installed;
  };
  const printed = [];
  return { calls, printed, opts: { run, print: (s) => printed.push(s) } };
}

test("installs offline from the lockfile as it is, with corepack kept off the network", () => {
  assert.deepEqual(INSTALL_ARGS, ["install", "--offline", "--frozen-lockfile"]);
  assert.deepEqual(OFFLINE_ENV, { COREPACK_ENABLE_NETWORK: "0", COREPACK_DEFAULT_TO_LATEST: "0", COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" });
  const p = pnpm("12.23.0");
  assert.equal(install(p.opts), 0);
  assert.deepEqual(p.calls, [["--version"], INSTALL_ARGS]);
  assert.match(p.printed[0], /pnpm 12\.23\.0, corepack's default/, "says which pnpm ran");
});

test("refuses a pnpm older than 12.23, which checks the lockfile again and can't offline", () => {
  for (const v of ["12.15.0", "12.22.9", "11.30.0", "", "not a version"]) {
    const p = pnpm(v);
    assert.equal(install(p.opts), 1, v);
    assert.deepEqual(p.calls, [["--version"]], `${v}: no install runs`);
    assert.match(p.printed.join("\n"), /12\.23\.0 or later/);
  }
  for (const v of ["12.23.0", "12.23.1", "13.0.0", "12.24.0+sha512.abc"]) assert.ok(newEnough(v), v);
});

test("with no pnpm on disk for corepack to run, fails in plain words and installs nothing", () => {
  // Corepack with the network off answers --version with an error instead of downloading.
  const calls = [];
  const printed = [];
  const run = (args) => (calls.push(args), { status: 1, output: "Usage Error: Network access disabled by the environment" });
  assert.equal(install({ run, print: (s) => printed.push(s) }), 1);
  assert.deepEqual(calls, [["--version"]]);
  assert.match(printed.join("\n"), /no pnpm on disk to run/);
  assert.match(printed.join("\n"), /never lets it download one/);
});

test("with no record of the lockfile, sends a desktop-app session to the Terminal panel before blaming the owner", () => {
  const p = pnpm("12.23.0", { status: 1, output: "ERR_PNPM_NO_OFFLINE_META: Failed to resolve x" });
  assert.equal(install(p.opts), 1);
  const said = p.printed.join("\n");
  assert.match(said, /ERR_PNPM_NO_OFFLINE_META/, "pnpm's own output is shown");
  // The desktop app's tools see a private copy of pnpm's record; the Terminal panel sees the real one.
  assert.match(said, /private copy of pnpm's record\s+under %LOCALAPPDATA%\\pnpm-cache/);
  const terminal = said.search(/Run this same\s+command in the app's Terminal panel/);
  const owner = said.search(/the owner\s+hasn't installed that lockfile/);
  assert.ok(terminal >= 0, "names the Terminal panel");
  assert.ok(owner > terminal, "blames the owner's install only after the Terminal panel");
  assert.match(said, /If it fails there too/);
  assert.match(said, /draft pull request and let CI run/);
  assert.match(said, /Don't install online, don't lower minimumReleaseAge or turn the check off/);
  assert.match(said, /don't\s+write pnpm's record by hand/);
});

test("any other failure fails, and passes nothing through as a success", () => {
  assert.equal(explain(0, "anything"), null);
  assert.match(explain(1, "ERR_PNPM_SOMETHING_ELSE"), /Don't retry it online/);
  const p = pnpm("12.23.0", { status: 1, output: "boom" });
  assert.equal(install(p.opts), 1);
});
