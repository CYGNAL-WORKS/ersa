// What every recorder of a backend's real CLI shares, whatever the backend:
// the owner's word that a CLI of his may start, the start itself, the stop of
// a CLI and everything it started, the scratch folders a run makes, and the
// cleanup when a run ends however it ends. One copy, so a fix reaches every
// recorder. What is one backend's own (its command line, its guard) lives in
// that backend's module: scripts/claude-invocation.mjs for Claude Code,
// scripts/record-antigravity.mjs for Antigravity.

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

// ---- The owner's word

// A backend's installed CLI is the owner's: it runs only on his word, a
// variable of its own (`word.variable`) set by him for one run to exactly
// "1". A stand-in a test names needs no word. A stand-in is a `.mjs` script:
// an installed program is never one (a native executable, or an npm
// package's `.js` bin), so naming the real executable does not pass for a
// stand-in.
export const isStandIn = (cli) => /\.mjs$/i.test(cli);

// Why `cli` may not start in a run with `env`, or null when it may. `word`
// is `{ variable, refusal }`: the variable that carries the word, and the
// text that says why not.
export const ownerWordRefusal = (cli, word, env = process.env) => (isStandIn(cli) || env[word.variable] === "1" ? null : word.refusal);

// `env` less the word: it is the recorder's, for this run alone, so it never
// reaches the CLI or a tool it runs.
export function withoutOwnerWord(env, word) {
  const { [word.variable]: _word, ...rest } = env;
  return rest;
}

// The program to start for `cli`, and the arguments it needs first: a script
// (a test's `.mjs` stand-in, or a package's `.js` bin) runs under this Node;
// the real CLI runs as itself. Every start of a CLI comes through here, so it
// throws for the installed program without the owner's word, whatever a
// recorder checked before.
export function commandFor(cli, word, env = process.env) {
  const refusal = ownerWordRefusal(cli, word, env);
  if (refusal) throw new Error(refusal);
  return /\.[cm]?js$/i.test(cli) ? [process.execPath, [cli]] : [cli, []];
}

// Starts `cli` with `args`, piped both ways, hidden on Windows, tracked so
// the run's end stops it. On POSIX it leads its own process group, so
// stopTree reaches everything it starts. The word is checked first and never
// handed down.
export function startProcess(cli, args, word, { cwd, env = process.env } = {}) {
  const [exe, exeArgs] = commandFor(cli, word);
  cleanUpOnExit();
  const child = spawn(exe, [...exeArgs, ...args], { cwd, env: withoutOwnerWord(env, word), detached: process.platform !== "win32", windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  running.add(child);
  child.on("exit", () => running.delete(child));
  child.on("error", () => running.delete(child));
  // A CLI that exits early closes its stdin; a write then fails here, not as a crash.
  child.stdin.on("error", () => {});
  return child;
}

// `promise`'s value, or null after `ms`. The timer goes either way, so a wait
// that ended never keeps the recorder's process alive.
export function within(promise, ms) {
  let timer;
  const late = new Promise((resolve) => (timer = setTimeout(() => resolve(null), ms)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// Calls `onLine` with each line `stream` writes, without its line ending,
// skipping empty ones.
export function eachLine(stream, onLine) {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (text) => {
    buffer += text;
    let i;
    while ((i = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, i).replace(/\r$/, "");
      buffer = buffer.slice(i + 1);
      if (line) onLine(line);
    }
  });
}

// ---- Stopping, and what a run leaves behind

// Ends a CLI and everything it started (tool shells, tool servers): on
// Windows taskkill /T walks the tree; on POSIX the CLI leads its own process
// group (it is started detached), so a kill of the group reaches all of it.
// taskkill is named by its full path, so a run whose PATH holds no system
// folder still stops what it started.
export function stopTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    spawnSync(taskkill, ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

// The CLIs still running, and the scratch folders still to remove. One `exit`
// handler stops the first, then removes the second, since a folder a CLI
// still writes into cannot be removed. It is installed on first use, never on
// import: the stand-in CLIs import the backends' modules too.
const running = new Set();
const scratch = new Set();
let installed = false;
export function cleanUpOnExit() {
  if (installed) return;
  installed = true;
  process.on("exit", cleanUp);
  // Ctrl+C and a closed terminal end the run through `exit`: on POSIX the CLI
  // leads its own process group, so the terminal's signal never reaches it.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, () => process.exit(130));
}

// Stops every CLI still running, then removes every scratch folder not kept.
export function cleanUp() {
  for (const child of running) stopTree(child);
  running.clear();
  for (const dir of [...scratch]) removeScratch(dir);
}

// A folder the run made, or that a CLI it started will make, removed when
// the run ends unless kept.
export function removeAtExit(dir) {
  cleanUpOnExit();
  scratch.add(dir);
  return dir;
}

// A new folder under the temp folder, removed when the run ends unless kept.
export const scratchFolder = (prefix = "ersa-rec-") => removeAtExit(mkdtempSync(join(tmpdir(), prefix)));

// Whether a folder is one scratchFolder makes, directly under the temp folder:
// only such a folder, and a CLI's record folder for it, may a recorder delete.
export const isScratchFolder = (dir) => typeof dir === "string" && basename(dir).startsWith("ersa-rec-") && resolve(dirname(dir)) === resolve(tmpdir());

// Leaves a scratch folder in place when the run ends (`--keep`).
export const keepFolder = (dir) => scratch.delete(dir);

// Removes a folder and all it holds. Windows lets go of an ended process's
// files, and of the folder it ran in, a moment after the process is gone, so
// a removal refused for that is tried again for up to 20 seconds. Node has
// options for this, but rmSync of Node 22 fails at once whatever
// `maxRetries` says. It blocks, since an `exit` handler cannot wait.
export function removeFolder(dir) {
  const until = Date.now() + 20_000;
  for (;;) {
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      if (!["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code) || Date.now() > until) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

// Removes a scratch folder now. One that cannot be removed stays on the list,
// so the run's end tries again, and the person is told.
export function removeScratch(dir) {
  try {
    removeFolder(dir);
    scratch.delete(dir);
  } catch (error) {
    console.error(`could not remove the scratch folder ${dir} (${error.code ?? error.message}); remove it yourself: it may hold what the CLI wrote there, a credential among it`);
  }
}
