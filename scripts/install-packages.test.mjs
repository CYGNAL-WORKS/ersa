// Tests for install-packages.mjs, with a stand-in for pnpm.
// Run: node --test scripts/install-packages.test.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { INSTALL_ARGS, OFFLINE_ENV, explain, install, installFolder, spawnOptions } from "./install-packages.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

// A second pin, or an install outside the pin's folder, brings back two pnpm versions that reject each other's record.
test("one package.json pins pnpm, in the folder packages are installed from", () => {
  const files = execFileSync("git", ["ls-files", "--", "package.json", "*/package.json"], { cwd: ROOT, encoding: "utf8" });
  const pinned = files.split("\n").filter((f) => f && JSON.parse(readFileSync(join(ROOT, f), "utf8")).packageManager);
  assert.deepEqual(pinned.map((f) => join(ROOT, f)), [join(installFolder(ROOT), "package.json")]);
});

test("starts pnpm from the pin's folder with the offline settings over whatever the caller set", () => {
  const opts = spawnOptions({ PATH: "x", COREPACK_ENABLE_NETWORK: "1", COREPACK_DEFAULT_TO_LATEST: "1" });
  assert.equal(opts.cwd, installFolder(ROOT));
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
  assert.match(p.printed[0], /pnpm 12\.23\.0, which apps\/shell\/package\.json pins/, "says which pnpm ran");
});

test("with no pnpm on disk for corepack to run, fails in plain words and installs nothing", () => {
  // Corepack with the network off answers --version with an error instead of downloading.
  const calls = [];
  const printed = [];
  const run = (args) => (calls.push(args), { status: 1, output: "Usage Error: Network access disabled by the environment" });
  assert.equal(install({ run, print: (s) => printed.push(s) }), 1);
  assert.deepEqual(calls, [["--version"]]);
  assert.match(printed.join("\n"), /doesn't have the pnpm that apps\/shell\/package\.json pins/);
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
  const owner = said.search(/the owner\s+hasn't installed this pnpm-lock\.yaml/);
  assert.ok(terminal >= 0, "names the Terminal panel");
  assert.ok(owner > terminal, "blames the owner's install only after the Terminal panel");
  assert.match(said, /If it fails there too/);
  assert.match(said, /draft pull request and let CI run/);
  assert.match(said, /Don't install online, don't lower\s+minimumReleaseAge or turn the check off/);
  assert.match(said, /don't write pnpm's record by hand/);
});

test("any other failure fails, and passes nothing through as a success", () => {
  assert.equal(explain(0, "anything"), null);
  assert.match(explain(1, "ERR_PNPM_SOMETHING_ELSE"), /Don't retry it online/);
  const p = pnpm("12.23.0", { status: 1, output: "boom" });
  assert.equal(install(p.opts), 1);
});
