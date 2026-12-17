#!/usr/bin/env node
// Installs the interface's packages into this checkout, a worktree included,
// without the network:
//
//   node scripts/install-packages.mjs
//
// Runs `pnpm install --offline --frozen-lockfile` from the repository root, with
// corepack told not to look anything up either. From the root, corepack runs the
// pnpm it last installed rather than the older one apps/shell pins. pnpm 12.23
// (the oldest version seen to do this; 12.15 does not) accepts a lockfile that
// this machine's pnpm cache records as already checked against minimumReleaseAge
// under the same policy, whichever checkout was checked. Older versions check it
// again, which needs registry metadata the cache lacks offline.
//
// That record lives under %LOCALAPPDATA%\pnpm-cache. The Claude desktop app gives
// the programs a session's Bash and PowerShell tools run a private copy of that
// folder, so a lockfile the owner installed after the copy was made looks
// unchecked there and the install fails with ERR_PNPM_NO_OFFLINE_META. The app's
// Terminal panel sees the real folder, so the same command passes there.
//
// The packages land in this checkout's own node_modules: hard links into pnpm's
// store, and links within this checkout, so removing them reaches no other
// checkout. A hard link shares its file with the store, so never edit a file
// under node_modules. The script never fetches and never relaxes a check; when
// the install fails, it says why and what to do instead.

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

/** The oldest pnpm seen to reuse a lockfile verification recorded for another checkout (12.15.0 does not). */
export const MIN_PNPM = [12, 23, 0];

/**
 * Corepack runs the pnpm it already has: it never asks the registry for a newer one, never downloads a missing one,
 * and never asks whether it may.
 */
export const OFFLINE_ENV = { COREPACK_ENABLE_NETWORK: "0", COREPACK_DEFAULT_TO_LATEST: "0", COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" };

export const INSTALL_ARGS = ["install", "--offline", "--frozen-lockfile"];

/** Whether `version` (as `pnpm --version` prints it) is at least MIN_PNPM. */
export function newEnough(version) {
  const parts = String(version).trim().split(/[.+-]/).slice(0, 3).map(Number);
  if (parts.length < 3 || parts.some(Number.isNaN)) return false;
  for (let i = 0; i < 3; i++) if (parts[i] !== MIN_PNPM[i]) return parts[i] > MIN_PNPM[i];
  return true;
}

const NO_RECORD = [
  "pnpm found no record that this checkout's pnpm-lock.yaml passed the release-age check, and it can't",
  "check it again without the network.",
  "",
  "In the Claude desktop app, this command's Bash and PowerShell tools see a private copy of pnpm's record",
  "under %LOCALAPPDATA%\\pnpm-cache, which misses lockfiles installed since the copy was made. Run this same",
  "command in the app's Terminal panel, which sees the real record, before you conclude anything else.",
  "",
  "If it fails there too, or you're not in the desktop app, this branch changed pnpm-lock.yaml and the owner",
  "hasn't installed that lockfile yet. Push the branch as a draft pull request and let CI run the",
  "interface's tests. Don't install online, don't lower minimumReleaseAge or turn the check off, and don't",
  "write pnpm's record by hand.",
].join("\n");

const NO_PNPM = [
  "Corepack has no pnpm on disk to run from the repository root, and this script never lets it download one.",
  "Stop and tell the owner, who can install one.",
].join("\n");

/** What to tell the session when the install exited with `status` and printed `output`; null when it passed. */
export function explain(status, output) {
  if (status === 0) return null;
  if (output.includes("ERR_PNPM_NO_OFFLINE_META")) return NO_RECORD;
  return "pnpm install failed (its output is above). Don't retry it online or with a check turned off.";
}

/** How pnpm is started: from the repository root, with OFFLINE_ENV over the caller's environment. */
export function spawnOptions(env = process.env) {
  return { cwd: ROOT, encoding: "utf8", env: { ...env, ...OFFLINE_ENV }, shell: process.platform === "win32" };
}

function defaultRun(args) {
  const r = spawnSync("pnpm", args, spawnOptions());
  if (r.error) return { status: 1, output: String(r.error.message) };
  return { status: r.status ?? 1, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** Installs, printing through `print`; returns the exit code. */
export function install({ run = defaultRun, print = (s) => process.stdout.write(`${s}\n`) } = {}) {
  const version = run(["--version"]);
  if (version.status !== 0) {
    if (version.output.trim()) print(version.output.trimEnd());
    print(NO_PNPM);
    return 1;
  }
  const ran = version.output.trim();
  if (!newEnough(ran)) {
    print(
      `From the repository root, pnpm is ${ran || "(no version)"}. This needs ${MIN_PNPM.join(".")} or later, ` +
        "which reuses the release-age check recorded for another checkout. Stop and tell the owner, who can install a newer pnpm.",
    );
    return 1;
  }
  // The root pins no version, so which pnpm runs is corepack's default on this machine, not apps/shell's pin.
  print(`Installing with pnpm ${ran}, corepack's default, from the repository root, offline.`);
  const result = run(INSTALL_ARGS);
  if (result.output) print(result.output.trimEnd());
  const why = explain(result.status, result.output);
  if (why) print(`\n${why}`);
  return why ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(install());
}
