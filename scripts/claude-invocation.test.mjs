// Tests for the recorders' one CLI driver (claude-invocation.mjs), against
// the session stand-in (scripts/fixtures/fake-claude-session.mjs). They show
// the guard holds for every session a recorder starts, a run stops its CLIs
// and removes its scratch folders however it ends, and no recorder keeps a
// copy of any of it; they show nothing of what the real CLI does.
// Run: node --test scripts/claude-invocation.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ENV_REMOVED, ENV_SET, OWNER_WORD, REFUSAL, cliVersion, commandFor, namedClaude, ownerWordRefusal, recordingRun, runCommand, scratchEnv } from "./claude-invocation.mjs";
import { removeFolder } from "./recorder-process.mjs";

const HERE = join(fileURLToPath(import.meta.url), "..");
const FAKE = join(HERE, "fixtures", "fake-claude-session.mjs");
const INVOCATION = pathToFileURL(join(HERE, "claude-invocation.mjs")).href;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (ok, ms) => {
  for (let waited = 0; !ok() && waited < ms; waited += 50) await new Promise((r) => setTimeout(r, 50));
  return ok();
};

// One message to a session of the stand-in, started through a run of the
// driver as a recorder starts one; the stand-in plays what the message says.
async function play(text, { allowTools = false, pair } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ersa-invocation-test-"));
  const home = join(root, "home");
  mkdirSync(home);
  const log = join(root, "fake.jsonl");
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home, FAKE_SESSION_LOG: log };
    const run = recordingRun({ claude: FAKE, allowTools, pair });
    const cli = run.start(["--session-id", randomUUID()], { cwd: root, env });
    const result = cli.next((m) => m.type === "result", 20_000);
    cli.send({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
    const got = await result;
    await cli.end(5_000);
    run.finish();
    const fakeLog = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
    return { run, cli, got, fakeLog };
  } finally {
    removeFolder(root);
  }
}

test("starts every session with the guard hook in --settings, joined to the run's own settings, and the guard's pair in its environment", async () => {
  const pair = { names: ["scratch-b-1"], ids: [], mcpServers: [] };
  const { run, cli } = await play("Hello", { pair });
  const settings = JSON.parse(cli.args.at(-1));
  assert.equal(cli.args.at(-2), "--settings");
  assert.equal(settings.hooks.PreToolUse[0].matcher, "*");
  assert.match(settings.hooks.PreToolUse[0].hooks[0].command, /scratch-guard-hook\.mjs"$/);
  assert.deepEqual(JSON.parse(cli.env.ERSA_GUARD_PAIR), pair);
  assert.equal(cli.env.ERSA_GUARD_LOG, run.guardLog);
  assert.equal(run.refused, null);
  const joined = recordingRun({ claude: FAKE, settings: '{"autoMemoryEnabled":false}' });
  const other = joined.start(["--version"], { cwd: tmpdir() });
  await other.exited;
  joined.finish();
  assert.equal(JSON.parse(other.args.at(-1)).autoMemoryEnabled, false);
});

test("starts a command that runs no session without the guard", async () => {
  const run = recordingRun({ claude: FAKE });
  const cli = run.start(["--version"], { cwd: tmpdir(), guarded: false });
  await cli.exited;
  run.finish();
  assert.deepEqual(cli.args, ["--version"]);
  assert.equal(cli.env.ERSA_GUARD_PAIR, undefined);
});

test("guard: a message to a session outside the pair stops the run, and is never delivered", async () => {
  const { run, got, fakeLog } = await play("PLAY send someone-else", { pair: { names: ["scratch-b-1"], ids: [], mcpServers: [] } });
  assert.match(run.refused, /a message to a target outside the scratch pair/);
  assert.equal(got, null);
  assert.deepEqual(fakeLog.filter((e) => e.delivered), []);
});

test("guard: a SendMessage the hook did not check stops the run", async () => {
  const { run } = await play("PLAY send-unchecked scratch-b-1", { pair: { names: ["scratch-b-1"], ids: [], mcpServers: [] } });
  assert.equal(run.refused, "the CLI ran a SendMessage the guard hook did not check");
});

test("guard: a tool call that reaches the CLI's own folder stops the run, and does not run", async () => {
  const { run, fakeLog } = await play("PLAY bash cat ~/.claude/sessions/x.json", { allowTools: true });
  assert.match(run.refused, /reaches the CLI's own data or messaging socket/);
  assert.deepEqual(fakeLog.filter((e) => e.ran), []);
});

test("guard: an MCP tool of a server the run did not declare stops the run, and does not run", async () => {
  const { run, fakeLog } = await play("PLAY mcp-foreign", { allowTools: true });
  assert.match(run.refused, /not one the recording declared \(mcp__elsewhere__x on elsewhere\)/);
  assert.deepEqual(fakeLog.filter((e) => e.ran), []);
});

test("a permission prompt the guard lets through is allowed only in a run that allows tools; elsewhere it is denied and stops the run", async () => {
  const allowed = await play("PLAY bash echo hi", { allowTools: true });
  assert.equal(allowed.run.refused, null);
  assert.deepEqual(allowed.fakeLog.filter((e) => e.ran), [{ ran: "echo hi" }]);
  const answer = (cli) => JSON.parse(cli.sent.find((s) => s.line.includes('"control_response"')).line).response.response;
  assert.deepEqual(answer(allowed.cli), { behavior: "allow", updatedInput: { command: "echo hi" } });

  const denied = await play("PLAY bash echo hi");
  assert.equal(denied.run.refused, "a permission prompt: a permission prompt for Bash, in a recording that runs no tool, was refused");
  assert.deepEqual(denied.fakeLog.filter((e) => e.ran), []);
  assert.deepEqual(answer(denied.cli), { behavior: "deny", message: "a permission prompt for Bash, in a recording that runs no tool, was refused" });
});

test("a stop ends every wait at once, and a wait begun after it ends at once", async () => {
  const run = recordingRun({ claude: FAKE });
  const cli = run.start([], { cwd: tmpdir() });
  const waiting = cli.next(() => false, 60_000);
  run.stop("a test's stop");
  assert.equal(await waiting, null);
  assert.equal(await cli.next(() => true, 60_000), null);
  await cli.exited;
  assert.equal(run.finish(), "a test's stop");
});

test("ends a CLI that does not exit after its stdin closes, with what it started, and says so", async () => {
  const root = mkdtempSync(join(tmpdir(), "ersa-invocation-test-"));
  const pidFile = join(root, "started.pid");
  let pid = null;
  try {
    const stuck = join(root, "stuck.mjs");
    writeFileSync(stuck, [
      'import { spawn } from "node:child_process";',
      'import { writeFileSync } from "node:fs";',
      'const started = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
      `writeFileSync(${JSON.stringify(pidFile)}, String(started.pid));`,
      "setInterval(() => {}, 1000);",
    ].join("\n") + "\n");
    const run = recordingRun({ claude: stuck });
    const cli = run.start([], { cwd: root, guarded: false });
    assert.ok(await until(() => existsSync(pidFile), 10_000));
    pid = Number(readFileSync(pidFile, "utf8"));
    const exit = await cli.end(300);
    run.finish();
    assert.equal(exit.killed, true);
    assert.ok(await until(() => !alive(pid), 10_000), "a process the CLI started outlived it");
  } finally {
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
    removeFolder(root);
  }
});

test("a recorder that exits leaves no CLI running and no scratch folder, and no finished wait holds it open", async () => {
  const root = mkdtempSync(join(tmpdir(), "ersa-invocation-test-"));
  const temp = join(root, "temp");
  mkdirSync(temp);
  const pids = join(root, "pids.json");
  let pid = null;
  try {
    // A recorder that makes a scratch repository, starts a CLI that will not
    // end, waits on a promise that settles at once under a minute's limit,
    // and then simply returns.
    const stuck = join(root, "stuck.mjs");
    writeFileSync(stuck, "setInterval(() => {}, 1000);\n");
    const recorder = join(root, "recorder.mjs");
    writeFileSync(recorder, [
      `import { recordingRun, scratchRepo, within } from ${JSON.stringify(INVOCATION)};`,
      'import { writeFileSync } from "node:fs";',
      "const repo = scratchRepo();",
      `const run = recordingRun({ claude: ${JSON.stringify(stuck)} });`,
      "const cli = run.start([], { cwd: repo, guarded: false });",
      "await within(Promise.resolve(1), 60_000);",
      `writeFileSync(${JSON.stringify(pids)}, JSON.stringify({ cli: cli.child.pid }));`,
      "run.finish();",
      "cli.child.unref(); cli.child.stdout.destroy(); cli.child.stderr.destroy(); cli.child.stdin.destroy();",
    ].join("\n") + "\n");
    const started = Date.now();
    const child = spawn(process.execPath, [recorder], { env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp }, stdio: "ignore" });
    const code = await new Promise((r) => child.on("exit", r));
    assert.equal(code, 0);
    assert.ok(Date.now() - started < 30_000, "a finished wait kept the recorder alive");
    pid = JSON.parse(readFileSync(pids, "utf8")).cli;
    assert.ok(await until(() => !alive(pid), 10_000), "the CLI outlived the recorder");
    assert.deepEqual(readdirSync(temp), []);
  } finally {
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
    removeFolder(root);
  }
});

test("the scratch environment drops what Ersa removes and what the recorder names, then sets Ersa's own and the recorder's", () => {
  const saved = { ...process.env };
  try {
    process.env.CLAUDECODE = "1";
    process.env.ANTHROPIC_API_KEY = "x";
    process.env.CLAUDE_CONFIG_DIR = "elsewhere";
    process.env.KEEP_ME = "kept";
    const env = scratchEnv({ remove: [/^ANTHROPIC/, "KEEP_NOT"], set: { CLAUDE_CONFIG_DIR: "scratch" } });
    for (const key of ENV_REMOVED) assert.ok(!(key in env) || ENV_SET[key] === env[key], key);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.KEEP_ME, "kept");
    assert.equal(env.CLAUDE_CODE_ENTRYPOINT, "ersa");
    assert.equal(env.CLAUDE_CONFIG_DIR, "scratch");
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});

test("a folder an ending process still holds is removed once it lets go", async () => {
  const root = mkdtempSync(join(tmpdir(), "ersa-invocation-test-"));
  // On Windows a process holds the folder it runs in.
  const holds = spawn(process.execPath, ["-e", "process.stdout.write('here'); setTimeout(() => {}, 300)"], { cwd: root, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  await once(holds.stdout, "data");
  removeFolder(root);
  assert.ok(!existsSync(root));
});

test("no recorder keeps its own copy of the driver: every CLI start, tree stop, exit cleanup and scratch folder is the shared one", () => {
  const recorders = readdirSync(HERE).filter((f) => /^record-(claude|antigravity).*\.mjs$/.test(f) && !f.endsWith(".test.mjs"));
  assert.ok(recorders.length >= 3);
  for (const file of recorders) {
    const text = readFileSync(join(HERE, file), "utf8");
    for (const copy of ["taskkill", "process.kill(-", "mkdtempSync", 'process.on("exit"', "ERSA_GUARD_LOG", "guardTool", "commandFor(", "process.env.ERSA_CLAUDE", OWNER_WORD]) {
      assert.ok(!text.includes(copy), `${file} carries its own ${copy}`);
    }
  }
});

// ---- The owner's word: the installed CLI starts only on it

// The environment of a run with no stand-in named and no word given.
function withoutWord(env = process.env) {
  const out = { ...env };
  delete out.ERSA_CLAUDE;
  delete out[OWNER_WORD];
  return out;
}

test("the installed CLI is refused without the owner's word, by whatever path it is named; a .mjs stand-in needs none", () => {
  const installed = ["claude", "C:\\Users\\someone\\.local\\bin\\claude.exe", "/usr/local/bin/claude", "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js", "C:\\npm\\claude.cmd", "cli.cjs", "stand-in.mjs.exe"];
  const standIns = [FAKE, "C:\\temp\\FAKE.MJS"];
  assert.equal(OWNER_WORD, "ERSA_OWNER_ALLOWS_REAL_CLAUDE");
  assert.equal(REFUSAL, `not run: this starts the real Claude Code, which runs only on the owner's word: ${OWNER_WORD}=1, set by him for one run (docs/agents/live-checks.md). A stand-in named in ERSA_CLAUDE (a .mjs script) needs no word.`);
  // Only "1" is the word. These objects are never handed to a process.
  for (const word of [undefined, "", "0", "true", "yes", " 1"]) {
    const env = word === undefined ? {} : { [OWNER_WORD]: word };
    for (const claude of installed) {
      assert.equal(ownerWordRefusal(claude, env), REFUSAL, `${claude} with ${JSON.stringify(word)}`);
      assert.throws(() => commandFor(claude, env), { message: REFUSAL });
    }
    for (const claude of standIns) {
      assert.equal(ownerWordRefusal(claude, env), null);
      assert.deepEqual(commandFor(claude, env), [process.execPath, [claude]]);
    }
  }
  const word = { [OWNER_WORD]: "1" };
  for (const claude of installed) assert.equal(ownerWordRefusal(claude, word), null);
  assert.deepEqual(commandFor("claude", word), ["claude", []]);
  const bin = "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js";
  assert.deepEqual(commandFor(bin, word), [process.execPath, [bin]]);
});

test("the driver's own starts refuse the installed CLI without the owner's word, before they make anything", () => {
  const saved = { ...process.env };
  const temp = mkdtempSync(join(tmpdir(), "ersa-invocation-word-"));
  try {
    for (const key of Object.keys(process.env)) delete process.env[key];
    // PATH is an empty folder, so were the refusal gone, `claude` would
    // start nothing real.
    const env = withoutWord(saved);
    for (const key of Object.keys(env)) if (/^path$/i.test(key)) delete env[key];
    Object.assign(process.env, env, { PATH: temp, TEMP: temp, TMP: temp, TMPDIR: temp });
    assert.equal(namedClaude(), "claude");
    assert.throws(() => runCommand("claude", ["--version"]), { message: REFUSAL });
    assert.throws(() => cliVersion("claude"), { message: REFUSAL });
    assert.throws(() => recordingRun(), { message: REFUSAL });
    assert.throws(() => recordingRun({ claude: "C:\\Users\\someone\\.local\\bin\\claude.exe" }), { message: REFUSAL });
    // No guard folder or other scratch was made.
    assert.deepEqual(readdirSync(temp), []);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    removeFolder(temp);
  }
});

test("the owner's word never reaches the CLI or what it starts", async () => {
  const saved = process.env[OWNER_WORD];
  const root = mkdtempSync(join(tmpdir(), "ersa-invocation-word-"));
  try {
    // A stand-in that prints the word as it sees it. The word is set on this
    // test's process only for the stand-in's run, and given to it in `env`.
    const echo = join(root, "echo-word.mjs");
    writeFileSync(echo, `console.log(JSON.stringify(process.env[${JSON.stringify(OWNER_WORD)}] ?? null));\n`);
    process.env[OWNER_WORD] = "1";
    assert.equal(runCommand(echo, [], { ...process.env }).stdout.trim(), "null");
    const run = recordingRun({ claude: echo });
    const cli = run.start([], { guarded: false, env: { ...process.env } });
    await cli.exited;
    run.finish();
    assert.deepEqual(cli.stdout.map((l) => l.line), ["null"]);
    assert.equal(cli.env[OWNER_WORD], undefined);
  } finally {
    if (saved === undefined) delete process.env[OWNER_WORD];
    else process.env[OWNER_WORD] = saved;
    removeFolder(root);
  }
});

// Each recorder with no stand-in named and no word given, in each of the
// ways it starts the CLI, the signed-out scratch ones among them.
const RECORDERS = [
  ["record-claude-session.mjs", ["name", "hello"]],
  ["record-claude-session.mjs", ["name", "--signed-out", "hello"]],
  ["record-claude-sign-in.mjs", ["--ending", "stopped"]],
  ["record-claude-sign-in.mjs", ["--ending", "no-account"]],
  ["record-claude-sign-in.mjs", ["--cli-version", "9.8.7", "--ending", "stopped"]],
  ["record-claude-structure.mjs", ["name", "--scratch"]],
  ["record-claude-structure.mjs", ["name", "--scratch", "--signed-in"]],
  ["record-claude-structure.mjs", ["name", "--project", "."]],
  ["record-claude.mjs", ["name", "hello"]],
  // A usage the recorder would refuse: the word is asked for first, so a
  // broken usage check still reaches nothing.
  ["record-claude-session.mjs", []],
  ["record-claude-structure.mjs", []],
];

test("with no stand-in named and no word given, each recorder refuses before it starts or writes anything", async () => {
  for (const [file, args] of RECORDERS) {
    for (const named of [undefined, "claude.exe"]) {
      const root = mkdtempSync(join(tmpdir(), "ersa-invocation-word-"));
      try {
        const [bin, temp, home, out] = ["bin", "temp", "home", "out"].map((d) => join(root, d));
        for (const d of [bin, temp, home]) mkdirSync(d);
        // PATH holds no CLI and no npm, so were the refusal gone, `claude`
        // and npm would start nothing real. The folder holds a `claude` and
        // an `npm` that mark that they ran: on POSIX the scripts; on Windows
        // npm's `.cmd`, which npm runs through cmd as (the driver starts
        // `claude` without a shell, which finds only an .exe).
        const marker = join(root, "started");
        for (const name of ["claude", "npm"]) {
          writeFileSync(join(bin, name), `#!/bin/sh\necho "$0" >> "${marker}"\n`, { mode: 0o755 });
          writeFileSync(join(bin, `${name}.cmd`), `@echo %0>> "${marker}"\r\n`);
        }
        const env = withoutWord();
        for (const key of Object.keys(env)) if (/^path$/i.test(key)) delete env[key];
        Object.assign(env, { PATH: bin, TEMP: temp, TMP: temp, TMPDIR: temp, HOME: home, USERPROFILE: home });
        // A path that names the installed program, not a stand-in.
        if (named) env.ERSA_CLAUDE = join(bin, named);
        const outArgs = args.length && file !== "record-claude.mjs" ? ["--out", out] : [];
        const child = spawn(process.execPath, [join(HERE, file), ...args, ...outArgs], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
        let stderr = "";
        child.stderr.on("data", (d) => (stderr += d));
        const code = await new Promise((resolve) => child.on("exit", resolve));
        const what = `${file} ${args.join(" ")}${named ? ` (ERSA_CLAUDE ${named})` : ""}`;
        assert.equal(code, 1, what);
        assert.equal(stderr.trim(), REFUSAL, what);
        assert.ok(!existsSync(marker), `${what} started ${existsSync(marker) && readFileSync(marker, "utf8")}`);
        assert.deepEqual(readdirSync(temp), [], what);
        assert.ok(!existsSync(out), what);
      } finally {
        removeFolder(root);
      }
    }
  }
});
