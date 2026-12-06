// Ersa's command line and environment for a Claude Code session
// (PROTO-CLAUDE-CODE-STREAM, Invocation), and the one driver every recorder
// starts the CLI with: its scratch folders and environment, the guard over
// each session, the stop of a CLI and everything it started, and the cleanup
// when a run ends however it ends. One copy, so a fix reaches every recorder.

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { deflateSync } from "node:zlib";

import { SEND_TOOL, guardTool, guardedSettings, readGuardLog } from "./scratch-pair.mjs";

export const ERSA_ARGS = [
  "--input-format", "stream-json",
  "--output-format", "stream-json",
  "--verbose",
  "--include-partial-messages",
  "--permission-mode", "default",
  "--setting-sources", "user,project,local",
  "--permission-prompt-tool", "stdio",
  "--await-initialize",
  "--replay-user-messages",
];
// Ersa's environment changes: its own entrypoint, and nothing inherited from
// whatever started it.
export const ENV_SET = { CLAUDE_CODE_ENTRYPOINT: "ersa" };
// R13 and R19: what a parent Claude Code session would otherwise hand down
// (its session, messaging socket, IDE link).
export const ENV_REMOVED = [
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_ENTRYPOINT",
  "NODE_OPTIONS",
  "TRACEPARENT",
  "TRACESTATE",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SSE_PORT",
  "ENABLE_IDE_INTEGRATION",
  "CLAUDE_AGENT_SDK_VERSION",
];

// The CLI's directory name for a working directory, under its configuration
// folder's `projects/` (PROTO-CLAUDE-CODE-STREAM, Session record; long names
// verified on 2.1.316).
export function encodeCwd(path) {
  const encoded = path.replace(/[^a-zA-Z0-9]/g, "-");
  if (encoded.length <= 200) return encoded;
  let h = 0;
  for (let i = 0; i < path.length; i++) h = ((h << 5) - h + path.charCodeAt(i)) | 0;
  return `${encoded.slice(0, 200)}-${Math.abs(h).toString(36)}`;
}

// ---- The owner's word

// The installed Claude Code is the owner's: it runs only on his word, the
// variable live checks read too (docs/agents/live-checks.md), set by him for
// one run to exactly "1". A stand-in a test names needs no word. A stand-in
// is a `.mjs` script: the installed program is never one (the native
// `claude.exe` or `claude`, or an npm package's `.js` bin), so naming the
// real executable in ERSA_CLAUDE does not pass for a stand-in.
export const OWNER_WORD = "ERSA_OWNER_ALLOWS_REAL_CLAUDE";
export const REFUSAL = `not run: this starts the real Claude Code, which runs only on the owner's word: ${OWNER_WORD}=1, set by him for one run (docs/agents/live-checks.md). A stand-in named in ERSA_CLAUDE (a .mjs script) needs no word.`;
export const isStandIn = (claude) => /\.mjs$/i.test(claude);

// Why `claude` may not start in a run with `env`, or null when it may.
export const ownerWordRefusal = (claude, env = process.env) => (isStandIn(claude) || env[OWNER_WORD] === "1" ? null : REFUSAL);

// `env` less the word: it is the recorder's, for this run alone, so it never
// reaches the CLI or a tool it runs.
function withoutOwnerWord(env) {
  const { [OWNER_WORD]: _word, ...rest } = env;
  return rest;
}

// The CLI a recorder names: ERSA_CLAUDE, else `claude` on PATH.
export const namedClaude = () => process.env.ERSA_CLAUDE || "claude";

// `claude`, when it is a stand-in or the owner gave his word for this run.
// Otherwise it says why and ends the run before anything starts, so a
// recorder calls it first.
export function claudeOrRefuse(claude = namedClaude()) {
  const refusal = ownerWordRefusal(claude);
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  return claude;
}

// The program to start for `claude`, and the arguments it needs first: a
// script (the tests' `.mjs` stand-in, or a package's `.js` bin) runs under
// this Node; the real CLI runs as itself. Every start of the CLI comes
// through here, so it throws for the installed program without the owner's
// word, whatever a recorder checked before.
export function commandFor(claude, env = process.env) {
  const refusal = ownerWordRefusal(claude, env);
  if (refusal) throw new Error(refusal);
  return /\.[cm]?js$/i.test(claude) ? [process.execPath, [claude]] : [claude, []];
}

// A one-shot command of the CLI that starts no session (`--version`,
// `auth status`), run to its end within a minute.
export function runCommand(claude, args, env = process.env) {
  const [exe, exeArgs] = commandFor(claude);
  return spawnSync(exe, [...exeArgs, ...args], { encoding: "utf8", env: withoutOwnerWord(env), windowsHide: true, timeout: 60_000 });
}

// The version `claude --version` answers, or undefined when it does not run.
export const cliVersion = (claude, env = process.env) => runCommand(claude, ["--version"], env).stdout?.trim().split(/\s+/)[0];

// `promise`'s value, or null after `ms`. The timer goes either way, so a wait
// that ended never keeps the recorder's process alive.
export function within(promise, ms) {
  let timer;
  const late = new Promise((resolve) => (timer = setTimeout(() => resolve(null), ms)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// ---- Stopping, and what a run leaves behind

// Ends a CLI and everything it started (tool shells, MCP servers): on Windows
// taskkill /T walks the tree; on POSIX the CLI leads its own process group
// (it is started detached), so a kill of the group reaches all of it.
export function stopTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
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
// import: the stand-in CLIs import this file too.
const running = new Set();
const scratch = new Set();
let installed = false;
function cleanUpOnExit() {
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
// only such a folder, and the CLI's record folder for it, may a recorder delete.
export const isScratchFolder = (dir) => typeof dir === "string" && basename(dir).startsWith("ersa-rec-") && resolve(dirname(dir)) === resolve(tmpdir());

// Leaves a scratch folder in place when the run ends (`--keep`).
export const keepFolder = (dir) => scratch.delete(dir);

// Removes a scratch folder now. One that cannot be removed stays on the list,
// so the run's end tries again, and the person is told.
export function removeScratch(dir) {
  try {
    // A killed process lets go of its files a moment after it dies.
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    scratch.delete(dir);
  } catch (error) {
    console.error(`could not remove the scratch folder ${dir} (${error.code ?? error.message}); remove it yourself: it may hold what the CLI wrote there, a credential among it`);
  }
}

// The environment a recorder's CLI runs with: this process's, less what Ersa
// removes and each of `remove` (a name, or a pattern a name matches), then
// Ersa's own changes, then `set`.
export function scratchEnv({ remove = [], set = {} } = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (ENV_REMOVED.includes(key) || remove.some((r) => (r instanceof RegExp ? r.test(key) : r === key))) continue;
    env[key] = value;
  }
  return { ...env, ...ENV_SET, ...set };
}

// A small picture for a recording to attach or read: 8 by 8, one colour.
function picturePng() {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(8, 0);
  header.writeUInt32BE(8, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: 8 }, () => [0x2a, 0x7a, 0xe2]).flat())]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: 8 }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
}
export const PICTURE = picturePng();

// A new scratch git repository for a CLI to run in, never a real project:
// two notes and a picture, so a recording can read two files at once or
// attach a picture, in one commit. Removed when the run ends unless kept.
export function scratchRepo() {
  const repo = scratchFolder("ersa-rec-");
  const git = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
  git("init", "--quiet");
  // The CLI quotes the git user in its prompt; keep the owner's out of it.
  git("config", "user.name", "Ersa recorder");
  git("config", "user.email", "recorder@example.com");
  writeFileSync(join(repo, "README.md"), "Scratch repository for an Ersa protocol recording.\n");
  writeFileSync(join(repo, "NOTES.md"), "Notes for the scratch repository.\n");
  writeFileSync(join(repo, "picture.png"), PICTURE);
  git("add", "README.md", "NOTES.md", "picture.png");
  git("commit", "--quiet", "-m", "Scratch");
  return repo;
}

// ---- A recording run: the CLIs it starts, and the guard over them

const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

// Calls `onLine` with each line `stream` writes, without its line ending,
// skipping empty ones.
function eachLine(stream, onLine) {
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

// A run of no pair: no session may be messaged and no MCP server is declared.
export const NO_PAIR = { names: [], ids: [], mcpServers: [] };

// One recording's run of the CLI. `pair` is what the guard lets a session
// reach (scripts/scratch-pair.mjs: names, ids and the MCP servers the run
// declared); `settings`, a `--settings` JSON text the guard hook joins;
// `allowTools`, whether a permission prompt the guard lets through is
// allowed. Only the session recorder allows one: every other recorder records
// no tool, and its signed-in runs spend the runner's own account, so a prompt
// there is denied and stops the run, which writes nothing.
//
// Every session the run starts is guarded. A PreToolUse hook on every tool
// call (scripts/scratch-guard-hook.mjs, in `--settings`) refuses a
// SendMessage outside the pair, a call that reaches the CLI's own folder, a
// named pipe or the messaging variables, and an MCP tool of a server the run
// did not declare. The run answers each permission prompt the same way
// (allow with the input as asked, the way Ersa answers an unedited allow, or
// deny and stop), stops at a SendMessage the CLI writes to a target outside the pair
// or runs without the hook having checked it, and reads the hook's log as it
// goes. A refusal stops every CLI and ends every wait: `run.refused` says
// why, and a stopped run writes nothing.
export function recordingRun({ claude = namedClaude(), pair = NO_PAIR, settings, allowTools = false } = {}) {
  cleanUpOnExit();
  const [exe, exeArgs] = commandFor(claude);
  const started = Date.now();
  const guardLog = join(scratchFolder("ersa-rec-guard-"), "guard.jsonl");
  const clis = [];
  const run = { started, pair, guardLog, refused: null, clis };

  run.stop = (reason) => {
    if (!run.refused) run.refused = reason;
    for (const cli of clis) {
      stopTree(cli.child);
      cli.endWaits();
    }
  };
  const hookRefusal = () => readGuardLog(guardLog).find((e) => e.refused)?.refused;
  const watch = setInterval(() => {
    const refusal = hookRefusal();
    if (refusal) run.stop(`the guard hook: ${refusal}`);
  }, 200);
  // The watch alone never keeps the recorder's process alive.
  watch.unref();
  // Ends the watch, and catches a refusal the hook logged as the run ended.
  // Answers why the run was stopped, or null.
  run.finish = () => {
    clearInterval(watch);
    const refusal = hookRefusal();
    if (refusal && !run.refused) run.refused = `the guard hook: ${refusal}`;
    return run.refused;
  };
  // The tool calls the hook checked.
  run.checked = () => readGuardLog(guardLog).filter((e) => e.tool_use_id);

  // Starts one CLI with `args`. `guarded` is false only for a command that
  // runs no session (`auth login`, `auth logout`), which takes no settings.
  run.start = (args, { cwd, env = process.env, guarded = true } = {}) => {
    const fullArgs = guarded ? [...args, "--settings", guardedSettings(settings)] : args;
    const fullEnv = withoutOwnerWord(guarded ? { ...env, ERSA_GUARD_PAIR: JSON.stringify(pair), ERSA_GUARD_LOG: guardLog } : env);
    const child = spawn(exe, [...exeArgs, ...fullArgs], { cwd, env: fullEnv, detached: process.platform !== "win32", windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    running.add(child);
    // Each line each way, timed from the run's start; stderr also as it came.
    const cli = { args: fullArgs, cwd, env: fullEnv, child, stdout: [], stderrLines: [], stderr: "", sent: [] };
    const waits = new Set();
    const handlers = [];
    // The SendMessage calls the CLI wrote, for the guard's check of their results.
    const sendUses = new Set();
    let closed = false;
    cli.exited = new Promise((resolve) => {
      child.on("error", () => resolve({ code: null, signal: "spawn-error" }));
      child.on("exit", (code, signal) => resolve({ code, signal }));
    });
    cli.exited.then(() => running.delete(child));
    // A CLI that exits early closes its stdin; a write then fails here, not as a crash.
    child.stdin.on("error", () => {});

    cli.send = (message) => {
      const line = JSON.stringify(message);
      cli.sent.push({ t: Date.now() - started, line });
      child.stdin.write(line + "\n");
    };
    // `handler` sees every message the CLI writes, before any wait does.
    cli.on = (handler) => handlers.push(handler);
    // The next message `want` accepts, or null after `ms`, once the CLI has
    // closed its output, or once the run is stopped.
    cli.next = (want, ms) =>
      new Promise((resolve) => {
        if (run.refused || closed) return resolve(null);
        const wait = {
          want,
          done: (message) => {
            clearTimeout(timer);
            waits.delete(wait);
            resolve(message);
          },
        };
        const timer = setTimeout(() => wait.done(null), ms);
        waits.add(wait);
      });
    cli.endWaits = () => {
      for (const wait of [...waits]) wait.done(null);
    };
    // Closes stdin and gives the CLI `graceMs` to exit, then stops its tree.
    // Answers its exit and whether it was stopped. A CLI still running 10 s
    // after the stop throws: its files can be neither trusted nor removed.
    cli.end = async (graceMs = 30_000) => {
      child.stdin.end();
      const exit = await within(cli.exited, graceMs);
      if (exit) return { ...exit, killed: false };
      stopTree(child);
      const gone = await within(cli.exited, 10_000);
      if (!gone) throw new Error(`could not stop the CLI (pid ${child.pid})`);
      return { ...gone, killed: true };
    };

    // The guard's watch on what the CLI writes.
    const guard = (message) => {
      const blocks = Array.isArray(message.message?.content) ? message.message.content : [];
      if (message.type === "assistant") {
        for (const b of blocks.filter((b) => b?.type === "tool_use" && b.name === SEND_TOOL)) {
          sendUses.add(b.id);
          const reason = guardTool(SEND_TOOL, b.input, pair);
          if (reason) run.stop(`the CLI's tool call: ${reason}`);
        }
      }
      if (message.type === "user") {
        for (const b of blocks.filter((b) => b?.type === "tool_result" && sendUses.has(b.tool_use_id))) {
          // The hook runs before the tool, so its line is in the log by now.
          if (!readGuardLog(guardLog).some((e) => e.tool_use_id === b.tool_use_id)) run.stop("the CLI ran a SendMessage the guard hook did not check");
        }
      }
      if (message.type === "control_request" && message.request?.subtype === "can_use_tool") {
        const { tool_name: tool, input } = message.request;
        const reason = guardTool(tool, input, pair) ?? (allowTools ? null : `a permission prompt for ${tool}, in a recording that runs no tool, was refused`);
        cli.send({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: message.request_id,
            response: reason ? { behavior: "deny", message: reason } : { behavior: "allow", updatedInput: input },
          },
        });
        if (reason) run.stop(`a permission prompt: ${reason}`);
      }
    };

    eachLine(child.stdout, (line) => {
      cli.stdout.push({ t: Date.now() - started, line });
      const message = parse(line);
      if (!message || typeof message !== "object") return;
      if (guarded) guard(message);
      for (const handler of handlers) handler(message);
      for (const wait of [...waits]) if (wait.want(message)) wait.done(message);
    });
    child.stderr.on("data", (text) => (cli.stderr += text));
    eachLine(child.stderr, (line) => cli.stderrLines.push({ t: Date.now() - started, line }));
    // Every line has been read once the CLI's output closes: a wait still
    // open then can never be met.
    child.on("close", () => {
      closed = true;
      cli.endWaits();
    });

    clis.push(cli);
    return cli;
  };
  return run;
}
