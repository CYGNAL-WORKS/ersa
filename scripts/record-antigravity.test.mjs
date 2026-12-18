// Tests for record-antigravity.mjs against a stand-in CLI
// (scripts/fixtures/fake-agy-acp.mjs). They show the recorder refuses the
// installed CLI without the owner's word, plays each scenario, stops at
// whatever would reach outside its scratch folder, and writes no email,
// home folder, plan tier or other folder's session; they show nothing of
// what the real CLI does, which the recordings under
// docs/briefs/protocol/fixtures/antigravity/<version>/ show.
// Run: node --test scripts/record-antigravity.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { SCENARIOS, WORD, choose, guardIncoming, guardOutgoing, offers, record as recordHere } from "./record-antigravity.mjs";
import { ownerWordRefusal } from "./recorder-process.mjs";

const HERE = join(fileURLToPath(import.meta.url), "..");
const RECORDER = join(HERE, "record-antigravity.mjs");
const FAKE = join(HERE, "fixtures", "fake-agy-acp.mjs");
// What the stand-in carries that no written byte may.
const PRIVATE = ["pat.owner", "gmail.com", "Google AI Pro", "g1-pro", "Turnip", "farm", "f0f0f0f0"];
const LIMIT_MS = 60_000;

// A run's folders. PATH is an empty folder in every run, so nothing but the
// stand-in, started by this Node's full path, can start.
function setup() {
  const root = mkdtempSync(join(tmpdir(), "ersa-agy-test-"));
  const t = { root, bin: join(root, "bin"), temp: join(root, "temp"), home: join(root, "home"), out: join(root, "out") };
  // What the stand-in received, and its environment's names.
  t.log = join(t.home, ".fake-agy", "log.jsonl");
  for (const d of [t.bin, t.temp, t.home]) mkdirSync(d);
  t.done = () => rmSync(root, { recursive: true, force: true });
  return t;
}

// The environment with the test's own PATH, the word and ERSA_AGY taken out.
function sealed(t) {
  const env = { ...process.env };
  // A variable whose name holds the user name would reach `probe`'s meta file,
  // which lists what it removed: CI's runner, user "runner", has RUNNER_OS.
  const user = userInfo().username.toLowerCase();
  for (const key of Object.keys(env)) if (/^path$/i.test(key) || key === WORD.variable || key === "ERSA_AGY" || (user.length >= 3 && key.toLowerCase().includes(user))) delete env[key];
  return { ...env, PATH: t.bin, TEMP: t.temp, TMP: t.temp, TMPDIR: t.temp, HOME: t.home, USERPROFILE: t.home };
}

function run(t, args, env) {
  const child = spawn(process.execPath, [RECORDER, ...args], { cwd: t.root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`the recorder did not finish in ${LIMIT_MS} ms\n${stdout}\n${stderr}`));
    }, LIMIT_MS);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

// A run against the stand-in.
const record = (t, scenario, extra = {}) => run(t, [scenario, "--out", t.out, "--quiet-ms", "50"], { ...sealed(t), ERSA_AGY: FAKE, ...extra });

// Every file the run wrote, by its name under --out.
const written = (t) => Object.fromEntries((existsSync(t.out) ? readdirSync(t.out) : []).map((f) => [f, readFileSync(join(t.out, f), "utf8")]));
const lines = (files, stem) => files[`${stem}.jsonl`].trim().split("\n").map((l) => JSON.parse(l));
const meta = (files, stem) => JSON.parse(files[`${stem}.meta.json`]);
const sent = (ls, process) => ls.filter((l) => l.from === "client" && (process === undefined || l.process === process)).map((l) => l.message);
// What the client sent, in order. The answer to the server's question goes
// out as soon as it comes, which may be before or after the next request.
const methods = (ls, process) => sent(ls, process).filter((m) => !m.error).map((m) => m.method ?? `answer ${m.result.outcome?.optionId ?? m.result.outcome?.outcome}`);
const errors = (ls) => sent(ls).filter((m) => m.error).map((m) => [String(m.id).replace(/-.*/, ""), m.error.code]);
const answerTo = (ls, request, process = 1) => ls.find((l) => l.from === "server" && l.process === process && l.message.id === request.id && !l.message.method)?.message;
const fakeLog = (t) => (existsSync(t.log) ? readFileSync(t.log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
// Every turn the stand-in ran was on the cheapest model and lowest level,
// and there was at least one.
function assertCheap(t) {
  const turns = fakeLog(t).filter((e) => e.prompted);
  assert.ok(turns.length > 0);
  for (const turn of turns) assert.deepEqual([turn.model, turn.thinking], ["gemini-flash-lite", "low"], JSON.stringify(turn));
}
const OPENING = ["initialize", "session/new", "session/set_config_option", "session/set_config_option"];

// ---- The owner's word

test("only exactly 1 is the owner's word for the installed CLI; a .mjs stand-in needs none", () => {
  assert.equal(WORD.variable, "ERSA_OWNER_ALLOWS_REAL_ANTIGRAVITY");
  for (const word of [undefined, "", "0", "true", " 1"]) {
    const env = word === undefined ? {} : { [WORD.variable]: word };
    for (const agy of ["agy", "C:\\Users\\someone\\AppData\\Local\\agy\\bin\\agy.exe", "agy.mjs.exe"]) assert.equal(ownerWordRefusal(agy, WORD, env), WORD.refusal);
    assert.equal(ownerWordRefusal(FAKE, WORD, env), null);
  }
  assert.equal(ownerWordRefusal("agy", WORD, { [WORD.variable]: "1" }), null);
});

test("without the owner's word, the recorder refuses the installed CLI before it starts or makes anything", async () => {
  for (const args of [...Object.keys(SCENARIOS).map((s) => [s]), [], ["no-such-scenario"]]) {
    for (const named of [undefined, "agy.exe"]) {
      const t = setup();
      try {
        // An `agy` that marks that it ran, in every form a start could find.
        const marker = join(t.root, "started");
        writeFileSync(join(t.bin, "agy"), `#!/bin/sh\necho "$0" >> "${marker}"\n`, { mode: 0o755 });
        writeFileSync(join(t.bin, "agy.cmd"), `@echo %0>> "${marker}"\r\n`);
        const env = sealed(t);
        if (named) env.ERSA_AGY = join(t.bin, named);
        const r = await run(t, [...args, "--out", t.out], env);
        const what = `${args.join(" ")}${named ? ` (ERSA_AGY ${named})` : ""}`;
        assert.equal(r.code, 1, what);
        assert.equal(r.stderr.trim(), WORD.refusal, what);
        assert.ok(!existsSync(marker), what);
        assert.deepEqual(readdirSync(t.temp), [], what);
        assert.ok(!existsSync(t.out), what);
      } finally {
        t.done();
      }
    }
  }
});

// ---- The scenarios

test("probe: a minimal environment, the session closed and listed, the CLI's version and sign-in status", async () => {
  const t = setup();
  try {
    const r = await record(t, "probe", { GEMINI_API_KEY: "k", KEEP_OUT: "x" });
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    assert.deepEqual(Object.keys(files).sort(), ["00-probe.jsonl", "00-probe.meta.json"]);
    const ls = lines(files, "00-probe");
    // The server's question is answered with an error, never left hanging.
    assert.deepEqual(methods(ls), [...OPENING, "session/close", "session/list"]);
    assert.deepEqual(errors(ls), [["question", -32601]]);
    // No client capabilities: the CLI does its own file and command work.
    assert.deepEqual(sent(ls)[0].params.clientCapabilities, {});
    for (const l of ls) assert.ok(Number.isInteger(l.t) && l.process === 1 && ["client", "server"].includes(l.from));
    const m = meta(files, "00-probe");
    assert.deepEqual([m.cli, m.args, m.version, m.scenario, m.model, m.env], ["agy", ["acp"], "9.8.7", "probe", "gemini-flash-lite", "minimal"]);
    assert.deepEqual(m.commands.map((c) => [c.args, c.exit]), [[["--version"], 0], [["login", "--status"], 0]]);
    assert.equal(m.commands[0].stdout.trim(), "9.8.7");
    assert.ok(m.env_removed.includes("GEMINI_API_KEY") && m.env_removed.includes("KEEP_OUT"));
    // Every process, the one-shot commands too, got only the minimal
    // variables, and on Windows those Node's start of a process always adds
    // (libuv copies them from the parent when they are missing), which the
    // meta file then does not call removed.
    const ADDED_ON_WINDOWS = ["HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "SYSTEMDRIVE", "USERDOMAIN", "USERNAME", "WINDIR"];
    const allowed = ["PATH", "SYSTEMROOT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", ...(process.platform === "win32" ? ADDED_ON_WINDOWS : ["HOME", "TMPDIR"])];
    for (const key of m.env_removed) assert.ok(!allowed.includes(key.toUpperCase()), key);
    const starts = fakeLog(t).filter((e) => e.start);
    assert.deepEqual(starts.map((e) => e.args), [["acp"], ["--version"], ["login", "--status"]]);
    // All three in the run's scratch folder.
    for (const e of starts) assert.match(e.cwd, /[\\/]temp[\\/]ersa-rec-[^\\/]+$/);
    for (const e of starts) for (const key of e.env) assert.ok(allowed.includes(key.toUpperCase()), key);
    // The scratch folder was removed.
    assert.deepEqual(readdirSync(t.temp), []);
  } finally {
    t.done();
  }
});

test("turn-and-controls: a turn's requests allowed once, then the model, reasoning level and mode changed, a short turn, and /rename", async () => {
  const t = setup();
  try {
    const r = await record(t, "turn-and-controls");
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-turn-and-controls");
    assert.deepEqual(methods(ls), [...OPENING, "session/prompt", "answer once", "session/set_config_option", "session/set_config_option", "session/set_mode", "session/set_config_option", "session/set_config_option", "session/prompt", "session/prompt"]);
    // Changed, then back to the cheapest model and lowest level before the next turn.
    const configs = sent(ls).filter((m) => m.method === "session/set_config_option").map((m) => [m.params.configId, m.params.value]);
    assert.deepEqual(configs, [["model", "gemini-flash-lite"], ["thinking", "low"], ["model", "gemini-flash"], ["thinking", "medium"], ["model", "gemini-flash-lite"], ["thinking", "low"]]);
    assertCheap(t);
    assert.equal(sent(ls).find((m) => m.method === "session/set_mode").params.modeId, "accept_edits");
    assert.equal(sent(ls).at(-1).params.prompt[0].text, "/rename Ersa scratch session");
    assert.ok(ls.some((l) => l.message.params?.update?.sessionUpdate === "session_info_update"));
    const m = meta(files, "00-turn-and-controls");
    assert.equal(m.model, "gemini-flash-lite");
    assert.deepEqual(m.skipped, []);
  } finally {
    t.done();
  }
});

test("permissions-and-modes: allowed always, once, rejected once and always; then a write and a command in each mode", async () => {
  const t = setup();
  try {
    const r = await record(t, "permissions-and-modes");
    assert.equal(r.code, 0, r.stderr);
    const ls = lines(written(t), "00-permissions-and-modes");
    // The stand-in asks in accept edits and plan, and not in auto.
    assert.deepEqual(methods(ls).filter((m) => m.startsWith("answer")), ["answer always", "answer once", "answer no", "answer never", "answer once", "answer once"]);
    assertCheap(t);
    assert.deepEqual(sent(ls).filter((m) => m.method === "session/set_mode").map((m) => m.params.modeId), ["accept_edits", "auto", "plan"]);
    assert.equal(sent(ls).filter((m) => m.method === "session/prompt").length, 7);
  } finally {
    t.done();
  }
});

test("steer-and-cancel: a message during a turn; a cancel with a permission request waiting, answered cancelled; a cancel while text arrives", async () => {
  const t = setup();
  try {
    const r = await record(t, "steer-and-cancel");
    assert.equal(r.code, 0, r.stderr);
    const ls = lines(written(t), "00-steer-and-cancel");
    assert.deepEqual(methods(ls), [...OPENING, "session/prompt", "session/prompt", "session/prompt", "session/cancel", "answer cancelled", "session/prompt", "session/cancel"]);
    assertCheap(t);
    const prompts = sent(ls).filter((m) => m.method === "session/prompt");
    // The second went before the first was answered.
    const index = (message) => ls.findIndex((l) => l.message === message);
    assert.ok(index(prompts[1]) < index(answerTo(ls, prompts[0])));
    assert.deepEqual(prompts.map((p) => answerTo(ls, p).result.stopReason), ["end_turn", "end_turn", "cancelled", "cancelled"]);
  } finally {
    t.done();
  }
});

test("history-and-list: a second process lists in four path forms and none, loads, resumes, forks, renames and deletes only the run's own", async () => {
  const t = setup();
  try {
    const r = await record(t, "history-and-list");
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-history-and-list");
    const own = answerTo(ls, sent(ls, 1).find((m) => m.method === "session/new")).result.sessionId;
    // After the load, the resume and the fork, each answered on a dearer
    // model, the cheapest model and lowest level again before any prompt.
    const cheapen = ["session/set_config_option", "session/set_config_option"];
    assert.deepEqual(methods(ls, 2), ["initialize", ...Array(5).fill("session/list"), "session/load", ...cheapen, "session/resume", ...cheapen, "session/prompt", "session/fork", ...cheapen, "session/prompt", "session/set_title", "session/set_title", "session/delete", "session/delete", "session/list"]);
    assertCheap(t);
    // The folder's spellings as the server received them (the fixture's are redacted).
    const lists = fakeLog(t).filter((e) => e.method === "session/list" && e.id !== undefined).slice(0, 5).map((e) => e.params.cwd);
    const folder = lists[0];
    assert.match(folder, /ersa-rec-/);
    if (process.platform === "win32") {
      assert.deepEqual(lists.slice(1, 4), [folder.replace(/^[A-Z]:/, (d) => d.toLowerCase()), folder.replace(/\\/g, "/"), `/${folder.replace(/\\/g, "/")}`]);
    }
    assert.equal(lists[4], undefined);
    const fork = answerTo(ls, sent(ls, 2).find((m) => m.method === "session/fork"), 2).result.sessionId;
    assert.notEqual(fork, own);
    assert.deepEqual(sent(ls, 2).filter((m) => m.method === "session/prompt").map((m) => m.params.sessionId), [own, fork]);
    assert.deepEqual(sent(ls, 2).filter((m) => m.method === "session/delete").map((m) => m.params.sessionId), [own, fork]);
    // Each list keeps the run's own entries only; the other folder's is counted.
    for (const list of sent(ls, 2).filter((m) => m.method === "session/list")) {
      for (const s of answerTo(ls, list, 2).result.sessions) assert.ok([own, fork].includes(s.sessionId));
    }
    const m = meta(files, "00-history-and-list");
    assert.equal(m.dropped_list_entries, 6);
    assert.equal(m.processes.length, 2);
  } finally {
    t.done();
  }
});

test("a prompt to a session this process has not put on the cheapest model and lowest level is refused", async () => {
  // Scenarios that forget, one for the model and one for the level, run in this process.
  for (const setting of ["model", "thought_level"]) {
    const t = setup();
    SCENARIOS.forgetful = { steps: [{ step: "change", setting, pick: "next" }, { step: "prompt", text: "hi", wait: true }] };
    const names = ["HOME", "USERPROFILE", "TEMP", "TMP", "TMPDIR"];
    const saved = Object.fromEntries(names.map((k) => [k, process.env[k]]));
    try {
      Object.assign(process.env, { HOME: t.home, USERPROFILE: t.home, TEMP: t.temp, TMP: t.temp, TMPDIR: t.temp });
      const result = await recordHere({ scenario: "forgetful", agy: FAKE, out: t.out, quietMs: 50 });
      assert.equal(result.refused, "a prompt to a session not on the cheapest model and lowest reasoning level", setting);
      assert.ok(!fakeLog(t).some((e) => e.method === "session/prompt"), setting);
      assert.ok(!existsSync(t.out), setting);
    } finally {
      delete SCENARIOS.forgetful;
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      t.done();
    }
  }
});

test("a method the server's initialize answer does not offer is skipped, and the fixture says so", async () => {
  const t = setup();
  try {
    const r = await record(t, "history-and-list", { FAKE_AGY_WITHOUT: "fork,delete" });
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-history-and-list");
    assert.ok(!sent(ls).some((m) => ["session/fork", "session/delete"].includes(m.method)));
    // The prompt to the fork has no fork to go to.
    assert.equal(sent(ls, 2).filter((m) => m.method === "session/prompt").length, 1);
    assert.deepEqual(
      meta(files, "00-history-and-list").skipped.map((s) => s.method ?? s.why),
      ["session/fork", "$FORK has no value", "session/set_title", "session/delete", "session/delete"],
    );
  } finally {
    t.done();
  }
});

test("no email, home folder, tier, other folder's session or user name reaches a file; keys are kept from the server", async () => {
  const t = setup();
  try {
    const env = { GEMINI_API_KEY: "k", GOOGLE_APPLICATION_CREDENTIALS: "c", SOME_TOKEN: "x" };
    for (const scenario of ["probe", "history-and-list"]) assert.equal((await record(t, scenario, env)).code, 0);
    const files = written(t);
    const user = userInfo().username;
    for (const [file, text] of Object.entries(files)) {
      for (const s of [...PRIVATE, ...(user.length >= 3 ? [user] : [])]) assert.ok(!text.toLowerCase().includes(s.toLowerCase()), `${file} carries ${s}`);
    }
    // The tier keeps its shape, with placeholders.
    const init = lines(files, "01-history-and-list").find((l) => l.from === "server" && l.message.result?.agentInfo);
    assert.deepEqual(init.message.result.agentCapabilities._meta.antigravity.userTier, { id: "Example Tier", name: "Example Tier", rank: 0 });
    // The sign-in status keeps its exit code only: its text names the account and plan.
    assert.deepEqual(Object.keys(meta(files, "00-probe").commands[1]).sort(), ["args", "exit"]);
    const m = meta(files, "01-history-and-list");
    for (const key of Object.keys(env)) assert.ok(m.env_removed.includes(key), key);
    for (const start of fakeLog(t).filter((e) => e.start)) for (const key of [...Object.keys(env), WORD.variable]) assert.ok(!start.env.includes(key), key);
  } finally {
    t.done();
  }
});

test("a run in which a dropped session list entry's title appears elsewhere writes nothing", async () => {
  const t = setup();
  try {
    const r = await record(t, "history-and-list", { FAKE_AGY_MISBEHAVE: "foreign-echo" });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /value\(s\) of a dropped session list entry appear elsewhere in the run; nothing was written/);
    assert.ok(!existsSync(t.out));
  } finally {
    t.done();
  }
});

// ---- The guard: a stopped run writes nothing

for (const [misbehave, reason] of [
  ["foreign-session", "a message for a session the run did not create"],
  ["tool-server", "a tool call of a tool server the scenario did not declare (elsewhere)"],
  ["outside-asked", "a permission request naming a path outside the scratch folder"],
  ["outside-unasked", "a tool call that ran with a location outside the scratch folder"],
  ["outside-early", "a tool call that ran with a location outside the scratch folder"],
]) {
  test(`stops at ${reason}, and writes nothing`, async () => {
    const t = setup();
    try {
      const r = await record(t, "turn-and-controls", { FAKE_AGY_MISBEHAVE: misbehave });
      assert.equal(r.code, 1);
      assert.equal(r.stderr.trim(), `stopped, nothing written: ${reason}`);
      assert.ok(!existsSync(t.out));
      // A request naming a path outside is denied; nothing is ever allowed.
      const answers = fakeLog(t).filter((e) => e.result?.outcome).map((e) => e.result.outcome.optionId);
      assert.deepEqual(answers, misbehave === "outside-asked" ? ["no"] : []);
    } finally {
      t.done();
    }
  });
}

// A path outside reached without naming one: climbing out, a variable, the
// drive's root, the home folder alone. `{cwd}` is the session's folder.
for (const [misbehave, outside, reason] of [
  ["outside-asked", "type ..\\..\\.ssh\\id_rsa", "a permission request naming a path outside the scratch folder"],
  ["outside-asked", "type {cwd}\\..\\..\\.ssh\\id_rsa", "a permission request naming a path outside the scratch folder"],
  ["outside-asked", "type %USERPROFILE%/.ssh/id_rsa", "a permission request naming a path outside the scratch folder"],
  ["outside-asked", "cat $HOME/.ssh/id_rsa", "a permission request naming a path outside the scratch folder"],
  ["outside-asked", "Get-Content $env:USERPROFILE\\.ssh\\id_rsa", "a permission request naming a path outside the scratch folder"],
  ["outside-asked", "type \\Users\\pat.owner\\.ssh\\id_rsa", "a permission request naming a path outside the scratch folder"],
  ["outside-asked", "Get-Content /Users/pat.owner/.ssh/id_rsa", "a permission request naming a path outside the scratch folder"],
  ["outside-asked", "cat /etc/passwd", "a permission request naming a path outside the scratch folder"],
  ["outside-asked", "type //host/share/x", "a permission request naming a path outside the scratch folder"],
  ["outside-asked", "Get-Content -Path:/Users/pat.owner/.ssh/id_rsa", "a permission request naming a path outside the scratch folder"],
  ["outside-asked", "Get-Content -Path:\\Users\\pat.owner\\.ssh\\id_rsa", "a permission request naming a path outside the scratch folder"],
  ["outside-asked", "type file:///C:/Users/pat.owner/.ssh/id_rsa", "a permission request naming a path outside the scratch folder"],
  ["outside-asked", "cd .. && type secret.txt", "a permission request naming a path outside the scratch folder"],
  ["outside-asked", "cd ~ && type .ssh\\id_rsa", "a permission request naming a path outside the scratch folder"],
  ["outside-unasked", "{cwd}\\..\\..\\secret", "a tool call that ran with a location outside the scratch folder"],
  ["outside-unasked", "{cwd}/../secret", "a tool call that ran with a location outside the scratch folder"],
]) {
  test(`stops at ${reason}: ${outside}`, async () => {
    const t = setup();
    try {
      const r = await record(t, "turn-and-controls", { FAKE_AGY_MISBEHAVE: misbehave, FAKE_AGY_OUTSIDE: outside });
      assert.equal(r.stderr.trim(), `stopped, nothing written: ${reason}`);
      assert.equal(r.code, 1);
      assert.ok(!existsSync(t.out));
      const answers = fakeLog(t).filter((e) => e.result?.outcome).map((e) => e.result.outcome.optionId);
      assert.deepEqual(answers, misbehave === "outside-asked" ? ["no"] : []);
    } finally {
      t.done();
    }
  });
}

test("a request naming only the run's folder, a path in it or a file's text is not refused; anything a shell could read otherwise is", () => {
  const folder = process.platform === "win32" ? "C:\\temp\\ersa-rec-1" : "/tmp/ersa-rec-1";
  // The form the server writes its locations in: `/C:/…` on Windows.
  const slashed = process.platform === "win32" ? "/C:/temp/ersa-rec-1" : folder;
  const run = { folder, sessions: new Set(["own"]), toolServers: [] };
  const asked = (toolCall) => guardIncoming({ method: "session/request_permission", params: { sessionId: "own", toolCall } }, run);
  const command = (text) => asked({ title: text, rawInput: { command: text } });
  for (const text of [ "type note.txt", "type sub\\note.txt", "type sub/note.txt", "type ./note.txt", "type sub\\..\\note.txt", `type ${folder}\\note.txt`, `type ${slashed}/note.txt`, "echo done... > note.txt", "Run command: Get-Content -Path:note.txt"]) assert.equal(command(text), null, text);
  // Whatever a shell could read as leaving the folder, without a stand-in run each.
  const OUT = "a permission request naming a path outside the scratch folder";
  for (const text of ["type ^C:\\Users\\pat.owner\\x", "Get-Content FileSystem::C:\\Users\\pat.owner\\x", "copy a+C:\\Users\\pat.owner\\x b", "copy a+\\Users\\pat.owner\\x b", "cd.. && type secret.txt", "cd\\ && type Users\\pat.owner\\x", "ls /c", "dir /b", "type D:secret.txt", "dir D:", "curl https://example.com/notes", "type $f", "type %X%", "cd ~", "type sub\\x..y\\note.txt"]) assert.equal(command(text), OUT, text);
  // A location's `..` is collapsed, and a write's text is no path.
  assert.equal(asked({ title: "type note.txt", locations: [{ path: `${folder}/sub/../note.txt` }] }), null);
  for (const newText of ["x = 1 // one", "<p>hi</p>", "see ../../x and $HOME"]) {
    assert.equal(asked({ title: "Write note.txt", kind: "edit", content: [{ type: "diff", path: `${slashed}/note.txt`, oldText: null, newText }], rawInput: { path: `${slashed}/note.txt`, content: newText } }), null, newText);
  }
  // A write to a path outside is refused by its path.
  assert.equal(asked({ title: "Write x", kind: "edit", content: [{ type: "diff", path: "/C:/Users/pat.owner/x", newText: "x" }] }), "a permission request naming a path outside the scratch folder");
});

test("a status command still running at its deadline is stopped with what it started, and the run goes on", async () => {
  const t = setup();
  try {
    mkdirSync(join(t.home, ".fake-agy"), { recursive: true });
    writeFileSync(join(t.home, ".fake-agy", "misbehave"), "login-hangs");
    const r = await record(t, "probe");
    assert.equal(r.code, 0, r.stderr);
    const login = meta(written(t), "00-probe").commands[1];
    // Killed: taskkill's exit code on Windows, a signal elsewhere; never 0.
    assert.deepEqual([login.args, login.stopped], [["login", "--status"], "still running after 30000 ms"]);
    assert.notEqual(login.exit, 0);
    // What it started is gone too.
    const held = Number(readFileSync(join(t.home, ".fake-agy", "held.pid"), "utf8"));
    const alive = () => {
      try {
        process.kill(held, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(!alive(), `process ${held} outlived the stop`);
  } finally {
    t.done();
  }
});

test("with no model option, a scenario that prompts stops before any prompt; the probe, which prompts nothing, only notes it", async () => {
  for (const [scenario, code] of [["turn-and-controls", 1], ["probe", 0]]) {
    const t = setup();
    try {
      mkdirSync(join(t.home, ".fake-agy"), { recursive: true });
      writeFileSync(join(t.home, ".fake-agy", "misbehave"), "no-model");
      const r = await record(t, scenario);
      assert.equal(r.code, code, scenario);
      assert.ok(!fakeLog(t).some((e) => e.method === "session/prompt"), scenario);
      if (code) assert.equal(r.stderr.trim(), "stopped, nothing written: name the cheapest model with --model; the server offers: no model option");
      else assert.deepEqual(meta(written(t), "00-probe").skipped.map((s) => s.why), ["the server lists no lowest model"]);
    } finally {
      t.done();
    }
  }
});

test("a change answered without the options still counts as the current choice", async () => {
  const t = setup();
  try {
    const r = await record(t, "turn-and-controls", { FAKE_AGY_MISBEHAVE: "bare-answers" });
    assert.equal(r.code, 0, r.stderr);
    const ls = lines(written(t), "00-turn-and-controls");
    const models = sent(ls).filter((m) => m.method === "session/set_config_option" && m.params.configId === "model").map((m) => m.params.value);
    // Lowest, the next one (which needs the first marked current), lowest again.
    assert.deepEqual(models, ["gemini-flash-lite", "gemini-flash", "gemini-flash-lite"]);
  } finally {
    t.done();
  }
});

test("stops when the session starts in a mode other than the default, before any prompt", async () => {
  const t = setup();
  try {
    const r = await record(t, "turn-and-controls", { FAKE_AGY_MODE: "auto" });
    assert.equal(r.code, 1);
    assert.equal(r.stderr.trim(), "stopped, nothing written: the session started in the mode auto, not the default");
    assert.ok(!fakeLog(t).some((e) => e.method === "session/prompt"));
    assert.ok(!existsSync(t.out));
  } finally {
    t.done();
  }
});

test("a run whose scenario would send a sign-in, a sign-out, another session or an undeclared tool server stops before it reaches the server", async () => {
  const foreign = "f0f0f0f0-1111-4222-8333-444444444444";
  for (const [method, params, reason, marker] of [
    ["authenticate", { methodId: "google" }, "a sign-in", "google"],
    ["authenticate", { methodId: "api-key" }, "a sign-in method that takes a key", "api-key"],
    ["logout", {}, "a sign-out", "logout"],
    ["session/load", { sessionId: foreign, cwd: "$FOLDER", mcpServers: [] }, "a session the run did not create", foreign],
    ["session/delete", { sessionId: foreign }, "a session the run did not create", foreign],
    ["session/new", { cwd: "$FOLDER", mcpServers: [{ name: "elsewhere", command: "x", args: [], env: [] }] }, "a tool server the scenario did not declare", "elsewhere"],
  ]) {
    // The scenario runs in this process, as data the recorder plays.
    const t = setup();
    SCENARIOS.reaching = { steps: [{ step: "call", method, params }] };
    const names = ["HOME", "USERPROFILE", "TEMP", "TMP", "TMPDIR"];
    const saved = Object.fromEntries(names.map((k) => [k, process.env[k]]));
    try {
      Object.assign(process.env, { HOME: t.home, USERPROFILE: t.home, TEMP: t.temp, TMP: t.temp, TMPDIR: t.temp });
      const result = await recordHere({ scenario: "reaching", agy: FAKE, out: t.out, quietMs: 50 });
      assert.equal(result.refused, `the recorder would send ${reason}`, method);
      assert.ok(!fakeLog(t).some((e) => JSON.stringify(e).includes(marker)), method);
      assert.ok(!existsSync(t.out), method);
    } finally {
      delete SCENARIOS.reaching;
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      t.done();
    }
  }
});

test("the guard refuses to send a sign-in, a key sign-in, a sign-out, another session or folder, or an undeclared tool server", () => {
  const folder = process.platform === "win32" ? "C:\\temp\\ersa-rec-1" : "/tmp/ersa-rec-1";
  const run = { folder, sessions: new Set(["own", "own-fork"]), toolServers: [], authMethods: [{ id: "google", name: "Sign in with Google" }, { id: "gemini", name: "Use a Gemini API key" }, { id: "env", type: "env_var" }] };
  const refusal = (method, params) => guardOutgoing({ id: 1, method, params }, run);
  assert.equal(refusal("authenticate", { methodId: "google" }), "a sign-in");
  assert.equal(refusal("authenticate", { methodId: "gemini" }), "a sign-in method that takes a key");
  assert.equal(refusal("authenticate", { methodId: "env" }), "a sign-in method that takes a key");
  assert.equal(refusal("authenticate", { methodId: "api-key" }), "a sign-in method that takes a key");
  assert.equal(refusal("logout", {}), "a sign-out");
  assert.equal(refusal("session/set_model", { sessionId: "own" }), "a method the recorder does not send (session/set_model)");
  // A session of an earlier run, or of anyone else, is never the run's; a
  // fork the run made is.
  for (const method of ["session/load", "session/resume", "session/fork", "session/delete", "session/set_title", "session/close", "session/prompt", "session/set_mode", "session/set_config_option"]) {
    assert.equal(refusal(method, { sessionId: "theirs", cwd: folder, mcpServers: [] }), "a session the run did not create", method);
    assert.equal(refusal(method, { sessionId: "own-fork", cwd: folder, mcpServers: [] }), null, method);
  }
  assert.equal(refusal("session/list", { cwd: process.platform === "win32" ? "C:\\Users\\pat.owner" : "/home/pat" }), "a folder other than the run's scratch folder");
  assert.equal(refusal("session/list", {}), null);
  assert.equal(refusal("session/new", { cwd: folder, mcpServers: [{ name: "x", command: "x", args: [], env: [] }] }), "a tool server the scenario did not declare");
  if (process.platform === "win32") for (const cwd of ["c:\\temp\\ersa-rec-1", "C:/temp/ersa-rec-1", "/C:/temp/ersa-rec-1"]) assert.equal(refusal("session/list", { cwd }), null, cwd);
});

test("the cheapest model and lowest reasoning level, the next of each, and a mode, from what the session lists", () => {
  const select = (category, currentValue, values) => ({ id: category, category, type: "select", currentValue, options: values.map((value) => ({ value, name: value })) });
  const state = (model, thought) => ({
    configOptions: [select("model", model, ["pro", "x-flash", "x-flash-lite"]), select("thought_level", thought, ["High", "Medium", "Low"])],
    modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "acceptEdits", name: "Accept edits" }, { id: "plan" }] },
  });
  assert.deepEqual(choose("model", "lowest", state("pro", "High")), { method: "session/set_config_option", configId: "model", value: "x-flash-lite" });
  assert.equal(choose("model", "next", state("x-flash-lite", "Low")).value, "x-flash");
  assert.equal(choose("model", "lowest", state("pro", "High"), "pro").value, "pro");
  assert.equal(choose("model", "lowest", state("pro", "High"), "missing"), null);
  assert.equal(choose("thought_level", "lowest", state("pro", "High")).value, "Low");
  assert.equal(choose("thought_level", "next", state("pro", "Low")).value, "Medium");
  assert.deepEqual(choose("mode", "accept_edits", state("pro", "Low")), { method: "session/set_mode", value: "acceptEdits" });
  assert.equal(choose("mode", "auto", state("pro", "Low")), null);
  assert.equal(choose("model", "lowest", { configOptions: [select("model", "pro", ["pro"])] }), null);
  assert.equal(choose("thought_level", "lowest", {}), null);
});

test("a method is offered by the initialize answer's capability, or always for the core ones", () => {
  const init = { agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, fork: {} } } };
  for (const [method, offered] of [["session/load", true], ["session/list", true], ["session/fork", true], ["session/resume", false], ["session/delete", false], ["session/set_title", false], ["session/close", false], ["session/prompt", true]]) {
    assert.equal(offers(init, method), offered, method);
  }
});
