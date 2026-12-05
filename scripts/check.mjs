#!/usr/bin/env node
// The fast local checks a session runs before it pushes: the same gates CI
// runs, in the order that fails cheapest first.
//
//   node scripts/check.mjs          run every check, then summarise
//   node scripts/check.mjs --quick  skip the test runs (fmt, clippy, generated files, manifest only)
//
// Exit 0 when everything passes. Each check is ended after LIMIT_MINUTES with
// everything it started, so a run in the background always ends and wakes the
// session that started it, even when a test hangs, and leaves nothing
// running. CI's own job, every check included, fits in 30.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const QUICK = process.argv.includes("--quick");
const LIMIT_MINUTES = 30;

const scriptTests = existsSync(join(ROOT, "scripts"))
  ? readdirSync(join(ROOT, "scripts")).filter((f) => f.endsWith(".test.mjs")).map((f) => join("scripts", f))
  : [];

const checks = [
  // `--all` formats every workspace member, the Shell included; formatting
  // needs no build, so Tauri is not compiled.
  { name: "rustfmt", cmd: "cargo", args: ["fmt", "--all", "--check"] },
  // Clippy and tests build the default members, Core's crates, as CI's linux
  // job does. CI's shell job builds the Shell (`-p ersa-shell`). The tests
  // run as CI's Test step runs them: the binaries side by side.
  { name: "clippy", cmd: "cargo", args: ["clippy", "--all-targets", "--locked", "--", "-D", "warnings"] },
  ...(QUICK ? [] : [{ name: "tests", cmd: "node", args: ["scripts/test-rust.mjs", "--locked"] }]),
  ...(scriptTests.length ? [{ name: "script tests", cmd: "node", args: ["--test", ...scriptTests] }] : []),
  // The interface's TypeScript types, design tokens and catalog export are
  // generated from the protocol schemas, DESIGN.md and the string catalog; a
  // schema change in a Rust ticket makes them stale. Needs the interface's packages installed (`node scripts/install-packages.mjs`).
  ...(existsSync(join(ROOT, "apps", "shell", "node_modules"))
    ? [
        { name: "interface types", cmd: "node", args: ["scripts/gen-types.mjs", "--check"], cwd: join(ROOT, "apps", "shell") },
        { name: "interface tokens", cmd: "node", args: ["scripts/gen-tokens.mjs", "--check"], cwd: join(ROOT, "apps", "shell") },
        { name: "interface catalog export", cmd: "node", args: ["scripts/gen-catalog.mjs", "--check"], cwd: join(ROOT, "apps", "shell") },
        // The interface's types, as CI's Interface job checks them (`pnpm typecheck`):
        // the unit tests strip types, so a type error in a test passes them.
        { name: "interface type-check", cmd: "node", args: ["node_modules/typescript/bin/tsc", "--noEmit"], cwd: join(ROOT, "apps", "shell") },
        // The interface's unit tests, as CI's Interface job runs them (`pnpm test`).
        ...(QUICK ? [] : [{ name: "interface tests", cmd: "node", args: ["node_modules/vitest/vitest.mjs", "run"], cwd: join(ROOT, "apps", "shell") }]),
      ]
    : []),
  { name: "manifest", cmd: "node", args: ["scripts/manifest.mjs", "--check"] },
];

// Ends a process and everything under it: a hung test binary, and the Core or
// git it started, would outlive their parent otherwise. On Windows taskkill
// walks the tree; elsewhere the check leads its own process group.
function endTree(pid) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/**
 * Runs one check with its output on this terminal. Resolves to "pass",
 * "FAIL", or "HUNG" when it ran past `limit` milliseconds and was ended with
 * everything it started. `onStart` is given a function that ends it now.
 */
export function runBounded(cmd, args, { cwd, limit, onStart = () => {} }) {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32", detached: process.platform !== "win32" });
    let hung = false;
    const timer = setTimeout(() => {
      hung = true;
      endTree(child.pid);
    }, limit);
    onStart(() => endTree(child.pid));
    child.on("error", () => {
      clearTimeout(timer);
      done("FAIL");
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      done(hung ? "HUNG" : code === 0 ? "pass" : "FAIL");
    });
  });
}

async function main() {
  // Outside Windows a check leads its own process group, so Ctrl+C reaches it
  // only through this.
  let stop = () => {};
  process.on("SIGINT", () => {
    stop();
    process.exit(130);
  });
  const results = [];
  for (const check of checks) {
    process.stdout.write(`\n== ${check.name}: ${check.cmd} ${check.args.join(" ")}\n`);
    const status = await runBounded(check.cmd, check.args, {
      cwd: check.cwd ?? ROOT,
      limit: LIMIT_MINUTES * 60_000,
      onStart: (end) => (stop = end),
    });
    results.push({ name: check.name, status });
  }

  process.stdout.write("\n== summary\n");
  for (const r of results) process.stdout.write(`${r.status.padEnd(6)} ${r.name}\n`);
  if (results.some((r) => r.status === "HUNG")) {
    process.stdout.write(
      `HUNG: ended after ${LIMIT_MINUTES} minutes with everything it started. The tests' "still running" lines name a hung test.\n`,
    );
  }
  process.exit(results.every((r) => r.status === "pass") ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
