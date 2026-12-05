// Tests for the recorders' one CLI driver (claude-invocation.mjs), against
// the session stand-in (scripts/fixtures/fake-claude-session.mjs). They show
// the guard holds for every session a recorder starts, a run stops its CLIs
// and removes its scratch folders however it ends, and no recorder keeps a
// copy of any of it; they show nothing of what the real CLI does.
// Run: node --test scripts/claude-invocation.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ENV_REMOVED, ENV_SET, recordingRun, scratchEnv } from "./claude-invocation.mjs";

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
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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

test("no recorder keeps its own copy of the driver: every CLI start, tree stop, exit cleanup and scratch folder is the shared one", () => {
  const recorders = readdirSync(HERE).filter((f) => /^record-claude.*\.mjs$/.test(f) && !f.endsWith(".test.mjs"));
  assert.ok(recorders.length >= 3);
  for (const file of recorders) {
    const text = readFileSync(join(HERE, file), "utf8");
    for (const copy of ["taskkill", "process.kill(-", "mkdtempSync", 'process.on("exit"', "ERSA_GUARD_LOG", "guardTool", "commandFor("]) {
      assert.ok(!text.includes(copy), `${file} carries its own ${copy}`);
    }
  }
});
