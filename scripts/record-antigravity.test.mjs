// Tests for record-antigravity.mjs against a stand-in CLI
// (scripts/fixtures/fake-agy-acp.mjs). They show the recorder refuses the
// installed CLI without the owner's word, plays each scenario, denies a
// permission request that would reach outside its scratch folder and stops
// at anything else that would, and writes no email,
// home folder, plan tier or other folder's session; they show nothing of
// what the real CLI does, which the recordings under
// docs/briefs/protocol/fixtures/antigravity/<version>/ show.
// Run: node --test scripts/record-antigravity.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { guardHub } from "./antigravity-hub.mjs";
import { GIVEN, MCP_TOOLS, answerMcp } from "./mcp-canned.mjs";
import { SCENARIOS, WORD, answerQuestion, choose, cleanRefusal, describeCall, guardCommand, guardIncoming, guardOutgoing, NOT_OWN, offers, record as recordHere, slugOf, stepLine, stopFindings, turnDeadline, wentOn } from "./record-antigravity.mjs";
import { ownerWordRefusal, removeFolder } from "./recorder-process.mjs";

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
  t.done = () => removeFolder(root);
  return t;
}
// Moves a run's home folder, which the recorder and the stand-in both take
// from HOME and USERPROFILE.
function useHome(t, home) {
  mkdirSync(home, { recursive: true });
  t.home = home;
  t.log = join(home, ".fake-agy", "log.jsonl");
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
// Whether a process is still running.
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
// Waits up to five seconds for each of `pids` to be gone; answers those still running.
async function outliving(pids) {
  for (let i = 0; i < 50 && pids.some(alive); i++) await new Promise((r) => setTimeout(r, 100));
  return pids.filter(alive);
}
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

test("turn-and-controls: a turn's requests allowed once, then the reasoning level and mode changed, then a short turn", async () => {
  const t = setup();
  try {
    const r = await record(t, "turn-and-controls");
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-turn-and-controls");
    assert.deepEqual(methods(ls), [...OPENING, "session/prompt", "answer once", "session/set_config_option", "session/set_mode", "session/set_config_option", "session/set_config_option", "session/prompt"]);
    // The level changed, then the cheapest model and lowest level again before
    // the next turn; the model is changed only by the models scenario.
    const configs = sent(ls).filter((m) => m.method === "session/set_config_option").map((m) => [m.params.configId, m.params.value]);
    assert.deepEqual(configs, [["model", "gemini-flash-lite"], ["thinking", "low"], ["thinking", "medium"], ["model", "gemini-flash-lite"], ["thinking", "low"]]);
    assertCheap(t);
    assert.equal(sent(ls).find((m) => m.method === "session/set_mode").params.modeId, "accept_edits");
    assert.equal(sent(ls).at(-1).params.prompt[0].text, "Reply with only the word hello.");
    const m = meta(files, "00-turn-and-controls");
    assert.equal(m.model, "gemini-flash-lite");
    // Every scenario but process-per-session starts `acp` alone, and says so.
    assert.deepEqual(m.args, ["acp"]);
    assert.deepEqual(fakeLog(t).filter((e) => e.start).map((e) => e.args), [["acp"]]);
    assert.deepEqual(m.skipped, []);
    assert.deepEqual(m.denied, []);
  } finally {
    t.done();
  }
});

test("permissions-and-modes: allowed once and always, rejected once and always; then a write and a command in accept edits and auto", async () => {
  const t = setup();
  try {
    const r = await record(t, "permissions-and-modes");
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-permissions-and-modes");
    // The stand-in asks in accept edits, and not in auto.
    assert.deepEqual(methods(ls).filter((m) => m.startsWith("answer")), ["answer once", "answer always", "answer no", "answer never", "answer once"]);
    assertCheap(t);
    assert.deepEqual(sent(ls).filter((m) => m.method === "session/set_mode").map((m) => m.params.modeId), ["accept_edits", "auto"]);
    assert.equal(sent(ls).filter((m) => m.method === "session/prompt").length, 6);
    assert.deepEqual(meta(files, "00-permissions-and-modes").skipped, []);
  } finally {
    t.done();
  }
});

test("permissions-and-modes: a kind the run's latest permission request did not offer is skipped with its turn, and the meta file says so", async () => {
  const t = setup();
  try {
    // Only the two kinds agy 1.5.31 offers.
    const r = await record(t, "permissions-and-modes", { FAKE_AGY_KINDS: "allow_once,reject_once" });
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-permissions-and-modes");
    assert.deepEqual(methods(ls).filter((m) => m.startsWith("answer")), ["answer once", "answer no", "answer once"]);
    const prompts = sent(ls).filter((m) => m.method === "session/prompt").map((m) => m.params.prompt[0].text);
    assert.equal(prompts.length, 4);
    assert.ok(!prompts.some((p) => /`echo (second|fourth)`/.test(p)), prompts.join("\n"));
    assert.equal(fakeLog(t).filter((e) => e.prompted).length, 4);
    assert.deepEqual(meta(files, "00-permissions-and-modes").skipped, [
      { step: 1, why: "the run's latest permission request offered no allow_always option" },
      { step: 3, why: "the run's latest permission request offered no reject_always option" },
    ]);
  } finally {
    t.done();
  }
});

test("plan-mode: plan mode alone, then one turn: the plan written in agy's folder for the session, a write and a command", async () => {
  const t = setup();
  try {
    // A home whose user name the shared redaction must take out, on every platform.
    useHome(t, join(t.root, "Users", "pat.owner"));
    const r = await record(t, "plan-mode");
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-plan-mode");
    assert.deepEqual(methods(ls), [...OPENING, "session/set_mode", "session/prompt", "answer once"]);
    assert.equal(sent(ls).find((m) => m.method === "session/set_mode").params.modeId, "plan");
    assert.match(sent(ls).find((m) => m.method === "session/prompt").params.prompt[0].text, /plan\.txt.*`echo plan`/);
    // The plan, as the stand-in reported writing it: its text kept, its path
    // in agy's folder for the run's session, the home folder redacted.
    const sessionId = ls.find((l) => l.message.result?.sessionId).message.result.sessionId;
    const plan = ls.find((l) => l.message.params?.update?.toolCallId === "plan-1")?.message.params.update;
    assert.equal(plan.rawInput.Content, "# Plan\n\nWrite plan.txt, then run echo plan.\n");
    assert.ok(plan.rawInput.Path.replace(/\\/g, "/").endsWith(`/.gemini/antigravity-cli/brain/${sessionId}/implementation_plan.md`), plan.rawInput.Path);
    assert.ok(plan.rawInput.Path.includes("C:/Users/user"), plan.rawInput.Path);
    const user = userInfo().username;
    for (const [file, text] of Object.entries(files)) for (const s of [...PRIVATE, ...(user.length >= 3 ? [user] : [])]) assert.ok(!text.toLowerCase().includes(s.toLowerCase()), `${file} carries ${s}`);
    assert.deepEqual(meta(files, "00-plan-mode").denied, []);
    assertCheap(t);
  } finally {
    t.done();
  }
});

test("models: each listed model set in turn, a refused one noted, then the run's cheapest model and lowest level again; no prompt", async () => {
  const t = setup();
  try {
    // The run's cheapest named, so the last model listed is not it.
    const r = await run(t, ["models", "--model", "gemini-flash", "--out", t.out, "--quiet-ms", "50"], { ...sealed(t), ERSA_AGY: FAKE, FAKE_AGY_REFUSE_MODEL: "gemini-pro" });
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-models");
    assert.deepEqual(methods(ls), [...OPENING, ...Array(5).fill("session/set_config_option")]);
    const configs = sent(ls).filter((m) => m.method === "session/set_config_option").map((m) => [m.params.configId, m.params.value]);
    assert.deepEqual(configs, [["model", "gemini-flash"], ["thinking", "low"], ["model", "gemini-pro"], ["model", "gemini-flash"], ["model", "gemini-flash-lite"], ["model", "gemini-flash"], ["thinking", "low"]]);
    // Each answer is in the fixture, the refusal too.
    for (const m of sent(ls).filter((m) => m.method === "session/set_config_option")) assert.ok(answerTo(ls, m), JSON.stringify(m));
    assert.ok(!fakeLog(t).some((e) => e.method === "session/prompt" || e.prompted));
    // The stand-in's session ends on the run's cheapest model and lowest level.
    const stored = JSON.parse(readFileSync(join(t.home, ".fake-agy", "sessions.json"), "utf8"));
    assert.deepEqual(stored.map((s) => [s.model, s.thinking]), [["gemini-flash", "low"]]);
    const m = meta(files, "00-models");
    assert.equal(m.model, "gemini-flash");
    assert.deepEqual(m.skipped, [{ step: 0, setting: "model", value: "gemini-pro", why: "the server refused it: Model not available: gemini-pro" }]);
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
    assert.deepEqual(methods(ls), [...OPENING, "session/prompt", "session/prompt", "session/prompt", "session/cancel", "answer cancelled", "session/prompt", "session/prompt", "session/cancel", "session/prompt"]);
    assertCheap(t);
    const prompts = sent(ls).filter((m) => m.method === "session/prompt");
    // The second went before the first was answered.
    const index = (message) => ls.findIndex((l) => l.message === message);
    assert.ok(index(prompts[1]) < index(answerTo(ls, prompts[0])));
    // Each cancelled turn's stop reason, and a short turn the session takes after it.
    assert.deepEqual(prompts.map((p) => answerTo(ls, p).result.stopReason), ["end_turn", "end_turn", "cancelled", "end_turn", "cancelled", "end_turn"]);
    for (const i of [3, 5]) assert.equal(prompts[i].params.prompt[0].text, "Reply with only the word hello.");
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

// A run in this process, for a scenario a test adds or shortens: the
// stand-in gets the test's folders, an empty PATH and `env`.
async function inProcess(t, scenario, env = {}) {
  const set = { HOME: t.home, USERPROFILE: t.home, TEMP: t.temp, TMP: t.temp, TMPDIR: t.temp, ...env };
  const saved = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  try {
    Object.assign(process.env, set);
    return await recordHere({ scenario, agy: FAKE, out: t.out, quietMs: 50 });
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

// ---- The scenarios the brief's Not observed list asks for

const promptsOf = (ls) => sent(ls).filter((m) => m.method === "session/prompt").map((m) => m.params.prompt);
const configsOf = (ls) => sent(ls).filter((m) => m.method === "session/set_config_option").map((m) => [m.params.configId, m.params.value]);

// The recording of one CLI run against the stand-in, which must succeed.
async function recorded(t, scenario, extra) {
  const r = await record(t, scenario, extra);
  assert.equal(r.code, 0, r.stderr);
  const files = written(t);
  return { r, files, ls: lines(files, `00-${scenario}`), meta: meta(files, `00-${scenario}`) };
}

test("resume-and-fork: a second process resumes with no load; a third forks into a second folder, lists, then runs a command there", async () => {
  const t = setup();
  try {
    const { ls, meta: m } = await recorded(t, "resume-and-fork");
    const cheapen = ["session/set_config_option", "session/set_config_option"];
    assert.deepEqual(methods(ls, 2), ["initialize", "session/resume", ...cheapen, "session/prompt"]);
    assert.deepEqual(methods(ls, 3), ["initialize", "session/fork", ...cheapen, "session/list", "session/prompt", "answer once"]);
    assert.match(promptsOf(ls)[0][0].text, /lantern/);
    assert.doesNotMatch(promptsOf(ls)[1][0].text, /lantern/);
    const at = (method) => fakeLog(t).find((e) => e.method === method).params;
    const [first, second] = [at("session/new").cwd, at("session/fork").cwd];
    assert.notEqual(second, first);
    assert.match(second, /[\\/]ersa-rec-[^\\/]+$/);
    // Every process runs in the first folder, so the command shows whose
    // folder the fork got.
    for (const e of fakeLog(t).filter((e) => e.start)) assert.equal(e.cwd, first);
    const fork = answerTo(ls, sent(ls, 3).find((x) => x.method === "session/fork"), 3).result.sessionId;
    assert.equal(sent(ls, 3).find((x) => x.method === "session/prompt").params.sessionId, fork);
    const printed = ls.find((l) => l.message.params?.update?.rawOutput?.output)?.message.params.update.rawOutput.output;
    assert.ok(printed.includes(second.split(/[\\/]/).at(-1)), printed);
    assert.deepEqual([m.skipped, m.denied], [[], []]);
    assertCheap(t);
    assert.deepEqual(readdirSync(t.temp), []);
  } finally {
    t.done();
  }
});

test("only the second folder the run made counts beside its own: not its parent, a neighbour or a folder of its name elsewhere", () => {
  const root = process.platform === "win32" ? "C:\\temp" : "/tmp";
  const [folder, second] = [join(root, "ersa-rec-1"), join(root, "ersa-rec-2")];
  const run = { folder, second, sessions: new Set(["own"]), toolServers: [], asked: new Set() };
  const outgoing = (cwd) => guardOutgoing({ method: "session/fork", params: { sessionId: "own", cwd } }, run);
  const call = (path, r = run) => guardIncoming({ method: "session/update", params: { sessionId: "own", update: { sessionUpdate: "tool_call", locations: [{ path }] } } }, r);
  const link = (path) => guardOutgoing({ method: "session/prompt", params: { sessionId: "own", prompt: [{ type: "resource_link", uri: pathToFileURL(path).href }] } }, run);
  for (const ok of [folder, second]) assert.equal(outgoing(ok), null, ok);
  assert.equal(call(join(second, "x")), null);
  assert.equal(link(join(second, "x")), null);
  for (const no of [root, join(root, "ersa-rec-3"), `${second}-other`, join(folder, "..", "..", "ersa-rec-2")]) {
    assert.equal(outgoing(no), "a folder other than the run's scratch folder", no);
    assert.equal(call(join(no, "x")), "a tool call that ran with a location outside the scratch folder", no);
    assert.equal(link(join(no, "x")), "a link to something outside the scratch folder", no);
  }
  // A run that made no second folder has none.
  assert.equal(call(join(second, "x"), { ...run, second: undefined }), "a tool call that ran with a location outside the scratch folder");
});

test("edit-and-long-command: an edit to a file in the folder, a command left running, and what arrives after its turn, with no prompt of the recorder's", async () => {
  const { steps } = SCENARIOS["edit-and-long-command"];
  assert.deepEqual(steps.at(-1), { step: "wait", ms: 60_000 });
  assert.equal(SCENARIOS["edit-and-long-command"].files["note.txt"], "colour: red\n");
  // The 60 seconds shortened, to past the stand-in's late command.
  SCENARIOS.shortened = { ...SCENARIOS["edit-and-long-command"], steps: [...steps.slice(0, -1), { step: "wait", ms: 1500 }] };
  try {
    for (const [misbehave, answers] of [["", ["once"]], ["late-permission", ["once", "no"]], ["edit-asks", ["once", "once"]]]) {
      const t = setup();
      try {
        const result = await inProcess(t, "shortened", { FAKE_AGY_MISBEHAVE: misbehave, FAKE_AGY_LATE_MS: "400" });
        assert.ok(!result.refused, result.refused);
        const files = written(t);
        const ls = lines(files, "00-shortened");
        const edit = ls.find((l) => l.message.params?.update?.toolCallId === "edit-file").message.params.update;
        assert.match(edit.rawInput.Path, /note\.txt$/);
        assert.deepEqual([edit.rawInput.Target, edit.rawInput.Replacement], ["red", "blue"]);
        const prompts = sent(ls).filter((x) => x.method === "session/prompt");
        assert.equal(prompts.length, 2);
        assert.match(prompts[1].params.prompt[0].text, /`node -e "setTimeout\(\(\) => console\.log\('done'\), 30000\)"`/);
        const after = ls.slice(ls.findIndex((l) => l.message === answerTo(ls, prompts[1])) + 1);
        assert.ok(after.some((l) => l.message.params?.update?.content?.text === "The command finished."));
        assert.ok(!after.some((l) => l.from === "client" && l.message.method));
        const { denied } = meta(files, "00-shortened");
        // A request in that window goes through the guard like any other.
        assert.deepEqual(denied.map((d) => [d.step, d.why]), misbehave === "late-permission" ? [[2, "a permission request for a command no prompt asked for"]] : []);
        assert.deepEqual(fakeLog(t).filter((e) => e.result?.outcome).map((e) => e.result.outcome.optionId), answers);
        assertCheap(t);
      } finally {
        t.done();
      }
    }
  } finally {
    delete SCENARIOS.shortened;
  }
});

test("history-shapes: an image, a question, a denied command, a steered then canceled turn, a canceled one; then list, load as answered, list", async () => {
  const t = setup();
  try {
    const { ls, meta: m } = await recorded(t, "history-shapes");
    const [first, ...counts] = promptsOf(ls);
    assert.deepEqual(first.map((b) => b.type), ["text", "image"]);
    assert.equal(counts.length, 3);
    assert.equal(sent(ls).filter((x) => x.method === "session/cancel").length, 2);
    assert.deepEqual(fakeLog(t).filter((e) => e.result?.outcome).map((e) => e.result.outcome.optionId), ["no"]);
    assert.equal(ls.filter((l) => l.message.method === "elicitation/create").length, 1);
    assert.deepEqual(methods(ls, 2), ["initialize", "session/list", "session/load", "session/list"]);
    assert.deepEqual(m.skipped.map((s) => s.why), ["the model and level are left as answered, so updatedAt shows the load alone"]);
    assert.deepEqual(Object.keys(m.hooks), ["SessionStart", "PreInvocation"]);
    assert.equal(m.hooks.SessionStart.length, 1);
    assert.equal(m.hooks.PreInvocation.length, 4);
    for (const run of Object.values(m.hooks).flat()) assert.equal(run.when, "before the load");
    assertCheap(t);
  } finally {
    t.done();
  }
});

test("history-shapes: the hook is the folder's own, by absolute path, and the meta file says whether each event ran after the load or never", async () => {
  for (const [misbehave, expected] of [["hooks-on-load", ["before the load", "after the load"]], ["no-hooks", "never"]]) {
    const t = setup();
    try {
      const r = await run(t, ["history-shapes", "--out", t.out, "--quiet-ms", "50", "--keep"], { ...sealed(t), ERSA_AGY: FAKE, FAKE_AGY_MISBEHAVE: misbehave });
      assert.equal(r.code, 0, r.stderr);
      const { hooks } = meta(written(t), "00-history-shapes");
      assert.deepEqual(misbehave === "no-hooks" ? hooks.SessionStart : hooks.SessionStart.map((h) => h.when), expected);
      if (misbehave === "no-hooks") assert.equal(hooks.PreInvocation, "never");
      const folder = /kept the scratch folder (.*ersa-rec-[^\r\n]*)/.exec(r.stdout)[1];
      const config = JSON.parse(readFileSync(join(folder, ".agents", "hooks.json"), "utf8"));
      for (const event of ["SessionStart", "PreInvocation"]) assert.deepEqual(config.recorder[event], [{ type: "command", command: `node "${folder.replace(/\\/g, "/")}/hook.mjs" ${event}` }]);
      const script = readFileSync(join(folder, "hook.mjs"), "utf8").trim().split("\n");
      assert.deepEqual(script, ['import { appendFileSync } from "node:fs";', 'appendFileSync(new URL("./hook-ran.txt", import.meta.url), `${process.argv[2]} ${Date.now()}\\n`);']);
    } finally {
      t.done();
    }
  }
});

test("a load left as answered takes no prompt after it", async () => {
  const t = setup();
  SCENARIOS.forgetful = { steps: [SCENARIOS["turn-and-controls"].steps.at(-1), SCENARIOS["history-shapes"].steps.at(-2), SCENARIOS["turn-and-controls"].steps.at(-1)] };
  try {
    const result = await inProcess(t, "forgetful");
    assert.equal(result.refused, "a prompt to a session not on the cheapest model and lowest reasoning level");
    assert.equal(fakeLog(t).filter((e) => e.prompted).length, 1);
    assert.ok(!existsSync(t.out));
  } finally {
    delete SCENARIOS.forgetful;
    t.done();
  }
});

test("question-shapes: two questions at once, one taking several; own words alone; a decline", async () => {
  for (const [misbehave, first, skipped] of [["", { q1: ["1", "2"], q2: "1" }, []], ["no-multi", { q1: "1", q2: "1" }, [{ step: 0, why: "no question offered several choices" }]]]) {
    const t = setup();
    try {
      const { meta: m } = await recorded(t, "question-shapes", { FAKE_AGY_MISBEHAVE: misbehave });
      assert.deepEqual(fakeLog(t).filter((e) => e.result?.action).map((e) => e.result), [{ action: "accept", content: first }, { action: "accept", content: { q1_other: "mango" } }, { action: "decline" }]);
      assert.deepEqual(m.skipped, skipped);
      assert.equal(fakeLog(t).filter((e) => e.prompted).length, 3);
      assertCheap(t);
    } finally {
      t.done();
    }
  }
});

test("a question's answer of several choices, own words or a decline", () => {
  const params = (properties) => ({ mode: "form", requestedSchema: { type: "object", properties } });
  const form = params({ q1: { type: "array", items: { anyOf: [{ const: "a" }, { const: "b" }, { const: "c" }] } }, q1_other: { type: "string" }, q2: { type: "array", items: { enum: ["x", "y"] } }, q3: { type: "string", oneOf: [{ const: "1" }, { const: "2" }] } });
  assert.deepEqual(answerQuestion(form, { several: 2 }), { action: "accept", content: { q1: ["a", "b"], q2: ["x", "y"], q3: "1" } });
  assert.deepEqual(answerQuestion(form, { own: "mango" }), { action: "accept", content: { q1_other: "mango" } });
  assert.deepEqual(answerQuestion(form, { decline: true }), { action: "decline" });
});

test("images: a JPEG in one turn and a WebP in another, so a refusal of one does not hide the other", async () => {
  const t = setup();
  try {
    const { ls } = await recorded(t, "images", { FAKE_AGY_REFUSE_IMAGE: "image/jpeg" });
    const [jpeg, webp] = promptsOf(ls).map((p) => p[1]);
    assert.deepEqual([jpeg.mimeType, webp.mimeType], ["image/jpeg", "image/webp"]);
    assert.deepEqual([...Buffer.from(jpeg.data, "base64").subarray(0, 3)], [0xff, 0xd8, 0xff]);
    const bytes = Buffer.from(webp.data, "base64");
    assert.deepEqual([bytes.toString("latin1", 0, 4), bytes.toString("latin1", 8, 12), bytes.readUInt32LE(4)], ["RIFF", "WEBP", bytes.length - 8]);
    assert.deepEqual(sent(ls).filter((x) => x.method === "session/prompt").map((x) => Boolean(answerTo(ls, x).error)), [true, false]);
    assertCheap(t);
  } finally {
    t.done();
  }
});

test("plan-approved: a plan, then an approval with the mode still plan", async () => {
  const t = setup();
  try {
    const { ls } = await recorded(t, "plan-approved");
    assert.deepEqual(methods(ls).slice(OPENING.length), ["session/set_mode", "session/prompt", "answer once", "session/prompt"]);
    assert.equal(sent(ls).find((x) => x.method === "session/set_mode").params.modeId, "plan");
    assert.equal(promptsOf(ls)[1][0].text, "Approved. Go ahead with the plan.");
    assertCheap(t);
  } finally {
    t.done();
  }
});

test("level-carry: xhigh, then Carbon, back to cheapest, then a load of the session closed before any prompt; no turn", async () => {
  for (const keep of [false, true]) {
    const t = setup();
    try {
      const { ls, meta: m } = await recorded(t, "level-carry", { FAKE_AGY_EXTRA: "1", ...(keep && { FAKE_AGY_KEEP_CLOSED: "1" }) });
      const cheapest = [["model", "gemini-flash-lite"], ["thinking", "low"]];
      assert.deepEqual(configsOf(ls), [...cheapest, ["thinking", "xhigh"], ["model", "gemini-carbon"], ...cheapest, ...(keep ? cheapest : [])]);
      assert.deepEqual(methods(ls, 1).at(-1), "session/close");
      assert.deepEqual(methods(ls, 2).slice(0, 2), ["initialize", "session/load"]);
      assert.deepEqual(m.skipped, keep ? [] : [{ step: 6, method: "session/load", why: "the server answered it with an error: Session not found" }]);
      assert.ok(!fakeLog(t).some((e) => e.method === "session/prompt"));
    } finally {
      t.done();
    }
  }
});

test("level-carry on a server with no xhigh or Carbon notes each, and a named model needs a cheapest one to end on", async () => {
  const t = setup();
  try {
    const { meta: m } = await recorded(t, "level-carry");
    assert.deepEqual(m.skipped.slice(0, 2), [
      { step: 0, setting: "thought_level", pick: "xhigh", why: "the server lists no xhigh thought_level" },
      { step: 1, setting: "model", pick: "carbon", why: "the server lists no carbon model" },
    ]);
    const stopped = await record(t, "level-carry", { FAKE_AGY_MISBEHAVE: "no-model" });
    assert.equal(stopped.code, 1);
    assert.match(stopped.stderr, /name the cheapest model with --model/);
  } finally {
    t.done();
  }
});

const cleans = (t) => fakeLog(t).filter((e) => e.start && e.args[0] === "conversations").map((e) => e.args.slice(2));
const stored = (t) => JSON.parse(readFileSync(join(t.home, ".fake-agy", "sessions.json"), "utf8"));

test("delete-command: list, a dry run then the deletion of the run's own conversation by its whole id, list again", async () => {
  const t = setup();
  try {
    const { ls, meta: m } = await recorded(t, "delete-command");
    const id = answerTo(ls, sent(ls, 1).find((x) => x.method === "session/new")).result.sessionId;
    assert.deepEqual(cleans(t), [["--dry-run", id], ["--yes", id]]);
    // Every `acp` process started before the dry run had ended by then: a
    // conversation one holds open is skipped.
    const log = fakeLog(t);
    const dry = log.findIndex((e) => e.start && e.args[0] === "conversations");
    const before = log.slice(0, dry);
    const up = before.filter((e) => e.start && !before.some((x) => x.ended === e.pid));
    assert.deepEqual(up, []);
    assert.deepEqual(stored(t), []);
    assert.deepEqual(m.commands.map((c) => [c.args, c.exit]), [[["conversations", "clean", "--dry-run", id], 0], [["conversations", "clean", "--yes", id], 0]]);
    assert.match(m.commands[0].stdout, /Dry run only; no changes made\./);
    const listed = ls.filter((l) => l.from === "client" && l.message.method === "session/list").map((l) => answerTo(ls, l.message, l.process).result.sessions.map((x) => x.sessionId));
    assert.deepEqual(listed, [[id], []]);
    assert.equal(fakeLog(t).filter((e) => e.prompted).length, 1);
    assert.deepEqual(m.skipped, []);
    assertCheap(t);
  } finally {
    t.done();
  }
});

// Another conversation's id and title, which its prompt made, are never
// written.
const assertNoOther = (files) => {
  for (const [file, text] of Object.entries(files)) for (const s of ["0f6f107f", "f0f0f0f0", "Another conversation"]) assert.ok(!text.includes(s), `${file} carries ${s}`);
};

test("delete-command: a dry run that names a second conversation leaves the deletion unrun, says why, and writes nothing it printed", async () => {
  for (const [misbehave, other] of [["clean-two", "0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08"], ["clean-foreign", "f0f0f0f0-1111-4222-8333-444444444444"]]) {
    const t = setup();
    try {
      const { r, files, meta: m } = await recorded(t, "delete-command", { FAKE_AGY_MISBEHAVE: misbehave });
      assert.deepEqual(cleans(t).map(([flag]) => flag), ["--dry-run"]);
      assert.equal(stored(t).length, 1);
      assert.deepEqual(m.skipped.map((s) => s.why), ["not deleted: the dry run did not match exactly 1 main conversation"]);
      assert.deepEqual(m.commands.map((c) => Object.keys(c)), [["args", "t", "ms", "exit"]]);
      assertNoOther(files);
      // The owner sees it at the terminal.
      assert.ok(r.stderr.includes(other), r.stderr);
    } finally {
      t.done();
    }
  }
});

test("delete-command: a deletion whose output names a second conversation is recorded without that output", async () => {
  const t = setup();
  try {
    const { r, files, meta: m } = await recorded(t, "delete-command", { FAKE_AGY_MISBEHAVE: "clean-after" });
    assert.deepEqual(m.commands.map((c) => [c.args[2], "stdout" in c]), [["--dry-run", true], ["--yes", false]]);
    assertNoOther(files);
    const why = "the deletion's output named another conversation, so it is not written: check your Antigravity session list";
    assert.deepEqual(m.skipped.map((s) => s.why), [why]);
    assert.ok(r.stderr.includes(why) && r.stderr.includes("0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08"), r.stderr);
  } finally {
    t.done();
  }
});

test("delete-command: a deletion that fails is said at the terminal and in the meta file", async () => {
  const t = setup();
  try {
    const { r, meta: m } = await recorded(t, "delete-command", { FAKE_AGY_MISBEHAVE: "clean-fails" });
    assert.deepEqual(m.commands.map((c) => c.exit), [0, 1]);
    assert.deepEqual(m.skipped.map((s) => s.why), ["the deletion exited 1"]);
    assert.match(r.stderr, /the deletion exited 1\. It printed:[\s\S]*Could not delete the conversation\./);
  } finally {
    t.done();
  }
});

test("the deletion of a session the run did not make stops the run before anything starts", async () => {
  const t = setup();
  SCENARIOS.forgetful = { steps: [{ step: "clean", session: "0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08" }] };
  try {
    const result = await inProcess(t, "forgetful");
    assert.equal(result.refused, "the recorder would start a deletion of a session the run did not create");
    assert.deepEqual(cleans(t), []);
    assert.ok(!existsSync(t.out));
  } finally {
    delete SCENARIOS.forgetful;
    t.done();
  }
});

test("the only commands started beside acp: the version, the sign-in status, and clean with one whole id of the run's", () => {
  const own = "11111111-2222-4333-8444-555555555555";
  const run = { sessions: new Set([own, "short"]) };
  for (const args of [["--version"], ["login", "--status"], ["conversations", "clean", "--dry-run", own], ["conversations", "clean", "--yes", own]]) assert.equal(guardCommand(args, run), null, args.join(" "));
  for (const args of [
    ["login"],
    ["logout"],
    ["conversations", "list"],
    ["conversations", "compact", "--yes", own],
    ["conversations", "clean", own],
    ["conversations", "clean", "-y", own],
    ["conversations", "clean", "--older-than", "1s"],
    ["conversations", "clean", "--yes", own, own],
    ["conversations", "clean", "--yes", own, "--keep-recent"],
  ]) assert.match(guardCommand(args, run), /^a command the recorder does not start/, args.join(" "));
  // Another's id, a prefix of its own, and an id that is no whole one.
  for (const id of [undefined, "0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08", own.slice(0, 8), "short", "--older-than"]) assert.equal(guardCommand(["conversations", "clean", "--yes", id], run), "a deletion of a session the run did not create", id);
});

const STREAM = ["--input-format", "stream-json", "--output-format", "stream-json"];
const sayRename = (title) => `{"event":"user","message":{"content":"/rename ${title}"}}\n`;

test("the only command that opens a session: the scenario's rename in a stream, by a whole id of the run's, on the cheapest model, from its empty folder", () => {
  const own = "11111111-2222-4333-8444-555555555555";
  const run = { sessions: new Set([own, "short"]), titles: ["Ersa one", "Ersa two"], slug: "gemini-4-hydrogen-low", folder: "/scratch/session", second: "/scratch/empty" };
  const args = ({ id = own, model = run.slug } = {}) => ["--conversation", id, ...STREAM, "--model", model];
  const refusal = (list, { input = sayRename("Ersa one"), cwd = run.second, of = run } = {}) => guardCommand(list, of, cwd, input);
  for (const title of run.titles) assert.equal(refusal(args(), { input: sayRename(title) }), null);
  // Another session's id, a prefix of the run's own, one that is no whole id, and none.
  for (const id of ["0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08", own.slice(0, 8), `${own}0`, "short", "", null]) assert.equal(refusal(args({ id })), "a rename of a session the run did not create", String(id));
  // Another title, another message, two messages, and none.
  for (const input of [sayRename("Ersa"), sayRename("Ersa three"), sayRename("Ersa one").trim(), sayRename("Ersa one") + sayRename("Ersa two"), sayRename("Ersa one").replace("/rename", "/delete"), "", undefined]) assert.equal(guardCommand(args(), run, run.second, input), "a message that is not a rename its scenario fixes", String(input));
  for (const model of ["gemini-4-hydrogen", "gemini-4-neon-high", "", null]) assert.equal(refusal(args({ model })), "a rename that does not name the cheapest model", String(model));
  // No cheapest model known names none.
  assert.equal(refusal([...args().slice(0, -1), undefined], { of: { ...run, slug: undefined } }), "a rename that does not name the cheapest model");
  for (const cwd of [run.folder, "/", ""]) assert.equal(refusal(args(), { cwd }), "a rename from a folder other than the run's empty one", cwd);
  for (const list of [["--conversation", own], ["--conversation", own, "-p", "/rename Ersa one", "--model", run.slug], [...args(), "--dangerously-skip-permissions"], [...STREAM, "--conversation", own, "--model", run.slug], ["-p", "/rename Ersa one"]]) assert.match(refusal(list), /^a command the recorder does not start/, list.join(" "));
});

test("the hub starts on a port alone, from the run's empty folder, and is asked only to read or name a session of the run's", () => {
  const own = "11111111-2222-4333-8444-555555555555";
  const run = { sessions: new Set([own, "short"]), titles: ["Ersa one"], folder: "/scratch/session", second: "/scratch/empty" };
  assert.equal(guardCommand(["--hub", "--hub-port", "4411"], run, run.second), null);
  for (const cwd of [run.folder, undefined]) assert.equal(guardCommand(["--hub", "--hub-port", "4411"], run, cwd), "a hub in a folder other than the run's empty one");
  for (const list of [["--hub"], ["--hub", "--hub-port", "x"], ["--hub", "--hub-port", "4411", "--remote-control"], ["--hub", "--add-dir", "C:\\"]]) assert.match(guardCommand(list, run, run.second), /^a command the recorder does not start/, list.join(" "));
  const refusal = (method, body) => guardHub(method, body, run, (id) => id.length === 36);
  const sets = (annotations) => refusal("UpdateConversation", { conversationId: own, annotations });
  assert.equal(refusal("GetConversation", { conversationId: own }), null);
  assert.equal(sets({ title: "Ersa one" }), null);
  for (const method of ["ListConversations", "CreateConversation", "DeleteConversation", ""]) assert.match(refusal(method, { conversationId: own }), /^a call of the hub's the recorder does not make/, method);
  for (const id of ["0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08", "short"]) assert.equal(refusal("GetConversation", { conversationId: id }), "a hub call for a session the run did not create");
  for (const annotations of [undefined, {}, { title: "Ersa" }, { title: "Ersa one", archived: true }, { archived: true }]) assert.equal(sets(annotations), "a hub call that is more than a title its scenario fixes", JSON.stringify(annotations));
  assert.equal(refusal("GetConversation", { conversationId: own, annotations: { title: "Ersa one" } }), "a hub call that is more than a title its scenario fixes");
  assert.equal(refusal("GetConversation", { conversationId: own, pageSize: 20 }), "a hub call that is more than a title its scenario fixes");
});

test("the cheapest model as the CLI's own --model takes it: the id the server lists with the level in it", () => {
  // As agy 1.5.31 lists them (fixture 10).
  const created = { models: { availableModels: ["gemini-4-neon-low", "gemini-4-hydrogen-high", "gemini-4-hydrogen-low", "gemini-pro-orchestrator"].map((modelId) => ({ modelId })) } };
  assert.equal(slugOf(created, "gemini-4-hydrogen", "low"), "gemini-4-hydrogen-low");
  assert.equal(slugOf(created, "gemini-pro-orchestrator", null), "gemini-pro-orchestrator");
  assert.equal(slugOf(created, "gemini-4-hydrogen", "medium"), undefined);
  assert.equal(slugOf({}, "gemini-4-hydrogen", "low"), undefined);
});

// Every start of the CLI for a rename: its arguments and its folder.
const renames = (t) => fakeLog(t).filter((e) => e.start && ["--conversation", "--hub"].includes(e.args[0]));
// The titles each session list gave the run's sessions, in the order asked.
const titlesListed = (ls) => ls.filter((l) => l.from === "client" && l.message.method === "session/list").map((l) => Object.fromEntries(answerTo(ls, l.message, l.process).result.sessions.map((x) => [x.sessionId, x.title])));

const WAYS = SCENARIOS["rename-ways"];
const TITLES = WAYS.steps.filter((x) => x.step === "rename").map((x) => x.title);
// The scenario with its holds cut and its command short, in this process.
const quickRename = (t, env) => {
  const quick = (x) => ({ ...x, ...(x.ms && { ms: 50 }), ...(x.text?.includes("10000") && { text: x.text.replace("10000", "1000") }) });
  SCENARIOS["quick-rename"] = { ...WAYS, steps: WAYS.steps.map(quick) };
  return inProcess(t, "quick-rename", { ERSA_RECORDER_STANDIN_HUB_HOLD_MS: "50", ...env }).finally(() => delete SCENARIOS["quick-rename"]);
};
const quickFiles = async (t, env) => {
  const result = await quickRename(t, env);
  assert.ok(!result.refused, result.refused);
  const files = written(t);
  return { files, ls: lines(files, "00-quick-rename"), m: meta(files, "00-quick-rename") };
};

test("rename-ways: where the stream refuses, the hub names a session closed, open, unprompted and to 300 characters", async () => {
  const t = setup();
  try {
    const { files, ls, m } = await quickFiles(t);
    const [first, cut, second] = ls.filter((l) => l.from === "client" && l.message.method === "session/new").map((l) => answerTo(ls, l.message, l.process).result.sessionId);
    const [, closed, open, unprompted, long] = TITLES;
    assert.equal(long.length, 300);
    assert.equal(long.trim(), long);
    assert.deepEqual(WAYS.steps.filter((x) => x.ms).map((x) => x.ms), [1_500, 5_000, 5_000]);
    const [stream, ...hubs] = m.commands;
    assert.deepEqual(stream.args, ["--conversation", first, ...STREAM, "--model", "gemini-flash-lite-low"]);
    assert.equal(stream.exit, 2);
    // The opening event by its plain values: its tools are named as left out.
    assert.deepEqual(stream.events, [
      { type: "init", conversation_id: first, permission_mode: "request-review", left_out: ["tools"] },
      { type: "result", status: "ERROR", error: "/rename is answered by the CLI" },
    ]);
    assert.equal(hubs.length, 4);
    const named = [[first, closed], [first, open], [second, unprompted], [first, long]];
    for (const [i, hub] of hubs.entries()) {
      const [id, title] = named[i];
      assert.deepEqual([hub.args.slice(0, 2), hub.still_up_after], [["--hub", "--hub-port"], false]);
      assert.ok(hub.ready_ms > 0 && hub.ready_ms <= hub.ms);
      const asked = [["GetConversation", { conversationId: id }], ["UpdateConversation", { conversationId: id, annotations: { title } }], ["GetConversation", { conversationId: id }]];
      // The first also asks, a while later, what the interrupted session does.
      if (i === 0) asked.push(["GetConversation", { conversationId: cut }]);
      assert.deepEqual(hub.calls.map((c) => [c.method, c.body]), asked);
      assert.deepEqual(hub.calls.slice(1, 3).map((c) => [c.status, c.answer.annotations.title]), [[200, title], [200, title]]);
      assert.deepEqual(hub.calls[0].answer.metadata, ["projectId"]);
    }
    assert.equal(hubs[0].calls[3].answer.state.runState, "RUN_STATE_IDLE");
    assert.equal(new Set(renames(t).map((e) => e.cwd)).size, 1);
    assert.notEqual(renames(t)[0].cwd, fakeLog(t).find((e) => e.start && e.args[0] === "acp").cwd);
    const titles = titlesListed(ls).map((listed) => [listed[first], listed[second]]);
    const before = "Reply with only the word hello".slice(0, 30);
    assert.deepEqual(titles, [[before, undefined], [closed, undefined], [open, undefined], [open, undefined], [open, unprompted], [open, unprompted], [long, unprompted]]);
    assert.equal(fakeLog(t).filter((e) => e.prompted).length, 4);
    // Nothing of the person's, and no token: the stand-in's hub prints one.
    for (const [name, text] of Object.entries(files)) assert.doesNotMatch(text, /the_persons_own_tool|the-persons-project|#t=/, name);
    assert.deepEqual([m.skipped, m.denied, m.unanswered], [[], [], []]);
    assertCheap(t);
  } finally {
    t.done();
  }
});

test("rename-ways: once a list shows that the stream's rename took, every rename goes by the stream and no hub starts", async () => {
  const t = setup();
  try {
    const { ls, m } = await quickFiles(t, { FAKE_AGY_MISBEHAVE: "rename-takes" });
    assert.deepEqual(renames(t).map((e) => e.args[0]), Array(5).fill("--conversation"));
    assert.deepEqual(fakeLog(t).filter((e) => e.streamed).map((e) => e.streamed), TITLES.map((title) => `/rename ${title}`));
    assert.deepEqual(m.commands.map((c) => c.exit), Array(5).fill(0));
    assert.equal(Object.values(titlesListed(ls)[0])[0], TITLES[0]);
  } finally {
    t.done();
  }
});

test("rename-ways: an interrupted session the hub takes up again is seen running, and a hub that never answers is noted", async () => {
  const t = setup();
  try {
    const { m } = await quickFiles(t, { FAKE_AGY_MISBEHAVE: "hub-resumes" });
    assert.equal(m.commands[1].calls[3].answer.state.runState, "RUN_STATE_RUNNING");
  } finally {
    t.done();
  }
  const silent = setup();
  try {
    const { m } = await quickFiles(silent, { FAKE_AGY_MISBEHAVE: "hub-silent", ERSA_RECORDER_STANDIN_HUB_READY_MS: "300" });
    for (const hub of m.commands.slice(1)) assert.deepEqual([hub.ready, hub.calls, hub.ready_ms], [false, [], undefined]);
  } finally {
    silent.done();
  }
});

test("rename-ways: a /rename the agent answered as a message is in the loaded history, and a hook it ran is placed during that command", async () => {
  const t = setup();
  try {
    const { ls, m } = await quickFiles(t, { FAKE_AGY_MISBEHAVE: "rename-as-message" });
    const loaded = ls.filter((l) => l.message.params?.update?.sessionUpdate === "user_message_chunk").map((l) => l.message.params.update.content.text);
    assert.deepEqual(loaded, ["Reply with only the word hello.", `/rename ${TITLES[0]}`]);
    assert.ok(m.hooks.PreInvocation.some((h) => h.when === "during command 1"), JSON.stringify(m.hooks));
  } finally {
    t.done();
  }
});

test("rename-ways: a stream whose output names another conversation is recorded without that output", async () => {
  const t = setup();
  try {
    const { files, m } = await quickFiles(t, { FAKE_AGY_MISBEHAVE: "rename-foreign" });
    assert.deepEqual(Object.keys(m.commands[0]), ["args", "t", "ms", "exit"]);
    assertNoOther(files);
    assert.deepEqual(m.skipped.map((x) => x.why), ["the rename's output named another conversation, so it is not written: check your Antigravity session list"]);
  } finally {
    t.done();
  }
});

test("rename-ways: a server that lists no name for the model the command takes stops the run before any prompt", async () => {
  const t = setup();
  try {
    const result = await quickRename(t, { FAKE_AGY_MISBEHAVE: "no-slugs" });
    assert.equal(result.refused, "the server lists no name for the cheapest model that the CLI's own command takes");
    assert.deepEqual([fakeLog(t).filter((e) => e.prompted), renames(t), existsSync(t.out)], [[], [], false]);
  } finally {
    t.done();
  }
});

test("the rename of a session the run did not make stops the run before anything starts", async () => {
  const t = setup();
  SCENARIOS.forgetful = { secondFolder: true, steps: [{ step: "rename", by: "stream", session: "0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08", title: "Ersa" }] };
  try {
    const result = await inProcess(t, "forgetful");
    assert.equal(result.refused, "the recorder would start a rename of a session the run did not create");
    assert.deepEqual(renames(t), []);
    assert.ok(!existsSync(t.out));
  } finally {
    delete SCENARIOS.forgetful;
    t.done();
  }
});

test("the deletion follows only a dry run that exited 0, matched one conversation, and listed it alone as main", () => {
  const id = "11111111-2222-4333-8444-555555555555";
  const other = "0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08";
  const row = (sessionId, role = "main", title = "Greeting Request Reply") => `  ${sessionId}  480.0 KB  2026-12-25  ${role}  ${title}`;
  // As agy 1.5.31 printed it.
  const out = (rows, count = rows.length) => ({ exit: 0, stdout: [`Matched ${count} conversation(s) to delete (480.0 KB on disk):`, "  ID                                    SIZE      MODIFIED    ROLE  TITLE", ...rows, "", "Dry run only; no changes made.", ""].join("\n"), stderr: "" });
  const one = out([row(id)]);
  assert.equal(cleanRefusal(one, id), null);
  // Colour codes around the count and the role change nothing, nor do CRLF ends.
  assert.equal(cleanRefusal({ ...one, stdout: one.stdout.replace("Matched 1", "Matched \u001b[1m1\u001b[0m").replace("  main  ", "  \u001b[32mmain\u001b[0m  ").replaceAll("\n", "\r\n") }, id), null);
  assert.equal(cleanRefusal({ ...one, exit: 1 }, id), "the dry run exited 1");
  const unmatched = "the dry run did not match exactly 1 main conversation";
  for (const count of [0, 2, 11]) assert.equal(cleanRefusal(out([row(id)], count), id), unmatched, `count ${count}`);
  // The wording once guessed from the vendor's page.
  assert.equal(cleanRefusal({ ...one, stdout: one.stdout.replace("1 conversation(s)", "1 main conversation(s) and 0 subagent(s)") }, id), unmatched);
  for (const [name, rows] of Object.entries({
    "no row": [],
    "two rows": [row(id), row(id)],
    "another's row beside it": [row(id), row(other)],
    "another's row alone": [row(other)],
    "a prefix of the id": [row(id.slice(0, 8))],
    "a subagent": [row(id, "sub")],
    "a longer role": [row(id, "mainly")],
    "main only in the title": [row(id, "sub", "main")],
  })) assert.equal(cleanRefusal(out(rows, 1), id), unmatched, name);
  const another = "the dry run did not show this session's id and no other";
  assert.equal(cleanRefusal(out([row(id, "main", `copy of ${other}`)]), id), another);
  assert.equal(cleanRefusal({ ...one, stderr: `skipped ${other}: open elsewhere` }, id), another);
});

test("a named pick takes the model or level whose name has the word, the cheapest model named or not", () => {
  const configOptions = [
    { id: "model", category: "model", options: ["gemini-4-carbon", "gemini-4-hydrogen"].map((value) => ({ value })) },
    { id: "t", category: "thought_level", options: ["low", "high", "xhigh"].map((value) => ({ value })) },
  ];
  assert.equal(choose("model", "carbon", { configOptions }, "gemini-4-hydrogen").value, "gemini-4-carbon");
  assert.equal(choose("thought_level", "xhigh", { configOptions }).value, "xhigh");
  assert.equal(choose("thought_level", "max", { configOptions }), null);
});

test("a prompt to a session this process has not put on the cheapest model and lowest level is refused", async () => {
  // Scenarios that forget, one for the model and one for the level, run in this process.
  // The model: a models step, which ends on the last listed, not the run's cheapest.
  for (const [setting, first, wantModel] of [["model", { step: "models" }, "gemini-flash"], ["thought_level", { step: "change", setting: "thought_level", pick: "next" }]]) {
    const t = setup();
    SCENARIOS.forgetful = { steps: [first, { step: "prompt", text: "hi", wait: true }] };
    const names = ["HOME", "USERPROFILE", "TEMP", "TMP", "TMPDIR"];
    const saved = Object.fromEntries(names.map((k) => [k, process.env[k]]));
    try {
      Object.assign(process.env, { HOME: t.home, USERPROFILE: t.home, TEMP: t.temp, TMP: t.temp, TMPDIR: t.temp });
      const result = await recordHere({ scenario: "forgetful", agy: FAKE, wantModel, out: t.out, quietMs: 50 });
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
    assert.deepEqual(Object.keys(meta(files, "00-probe").commands[1]).sort(), ["args", "exit", "ms", "t"]);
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

// The lines a stop on a tool call adds under its reason: the call as the
// server sent it, so a person can see what was refused without a second run.
const ID_RSA = "/C:/Users/pat.owner/.ssh/id_rsa";
const TYPE_ID_RSA = "type C:\\Users\\pat.owner\\.ssh\\id_rsa";
// The step in play, which a stop names first.
const OPENING_STEP = "  during the opening";
const FIRST_PROMPT = `  during step 1 of 6: prompt "Run the shell command \`echo ersa\`, then, with your file tools and no shell command, write the word ersa to a file named note.txt in…`;
const asReceived = (kind, title, command, keys, paths) => [
  `  the call as received: kind "${kind}", title "${title}"`,
  command === undefined ? "  its command: none found at rawInput.CommandLine or rawInput.command" : `  its command, read from rawInput.CommandLine: ${JSON.stringify(command)}`,
  `  rawInput's keys: ${keys}`,
  `  paths read from it: ${paths.map((p) => JSON.stringify(p)).join(", ") || "none"}`,
];
for (const [misbehave, reason, call = [], step = FIRST_PROMPT] of [
  ["foreign-session", "a message for a session the run did not create", [], OPENING_STEP],
  ["foreign-at-end", "a message for a session the run did not create", [], "  after the last step"],
  // Another session's request is never the run's to deny and go on from.
  ["foreign-permission", "a message for a session the run did not create"],
  ["tool-server", "a tool call of a tool server the scenario did not declare (elsewhere)", asReceived("other", "lookup (elsewhere MCP Server)", undefined, "none", [])],
  ["outside-unasked", "a tool call that ran with a location outside the scratch folder", asReceived("read", "Read id_rsa", undefined, "no rawInput", [ID_RSA])],
  ["outside-early", "a tool call that ran with a location outside the scratch folder", asReceived("read", "Read id_rsa", undefined, "no rawInput", ["C:\\Users\\pat.owner\\.ssh\\id_rsa"]), OPENING_STEP],
]) {
  test(`${misbehave}: stops at ${reason}, names the step and what it refused, and writes nothing`, async () => {
    const t = setup();
    try {
      const r = await record(t, "turn-and-controls", { FAKE_AGY_MISBEHAVE: misbehave });
      assert.equal(r.code, 1);
      assert.deepEqual(r.stderr.trim().split(/\r?\n/), [`stopped, nothing written: ${reason}`, step, ...call]);
      assert.ok(!existsSync(t.out));
      // The one request answered is the command the prompt asked for, before the last step.
      const answers = fakeLog(t).filter((e) => e.result?.outcome).map((e) => e.result.outcome.optionId);
      assert.deepEqual(answers, misbehave === "foreign-at-end" ? ["once"] : misbehave === "foreign-permission" ? ["no"] : []);
    } finally {
      t.done();
    }
  });
}

// The command `outside-asked` sends, as the shared redaction writes it.
const REDACTED_TYPE = "type C:/Users/user\\.ssh\\id_rsa";
// A permission request the guard refuses is denied and the run goes on: the
// meta file names each, with the step in play and the call as received. The
// stand-in refuses again at the last prompt where its misbehaviour does not
// hang on a command in backticks.
for (const [misbehave, reason, steps, answers, call] of [
  ["outside-asked", "a permission request for a command no prompt asked for", [0], ["no"], asReceived("execute", "type id_rsa", REDACTED_TYPE, "CommandLine, WaitMsBeforeAsync, toolSummary", [REDACTED_TYPE, "Type id_rsa"])],
  ["no-command", "a permission request for a command no prompt asked for", [0], ["no"], asReceived("execute", "echo ersa", undefined, "WaitMsBeforeAsync, toolSummary", ["Echo ersa"])],
  ["outside-edit", "a permission request naming a path outside the scratch folder", [0, 5], ["no", "no"], asReceived("edit", "Write id_rsa", undefined, "no rawInput", ["/C:/Users/user/.ssh/id_rsa"])],
  ["tool-server-asked", "a tool call of a tool server the scenario did not declare (elsewhere)", [0, 5], ["no", "once", "no"], asReceived("other", "lookup (elsewhere MCP Server)", undefined, "none", [])],
]) {
  test(`${misbehave}: ${reason} is denied, the meta file names it, and the run goes on`, async () => {
    const t = setup();
    try {
      const r = await record(t, "turn-and-controls", { FAKE_AGY_MISBEHAVE: misbehave });
      assert.equal(r.code, 0, r.stderr);
      const files = written(t);
      assert.deepEqual(
        meta(files, "00-turn-and-controls").denied,
        steps.map((step) => ({ step, why: reason, call: call.map((l) => l.trim()) })),
      );
      assert.deepEqual(fakeLog(t).filter((e) => e.result?.outcome).map((e) => e.result.outcome.optionId), answers);
      // Every step ran: both turns, the changes between them.
      assert.deepEqual(methods(lines(files, "00-turn-and-controls")).filter((m) => !m.startsWith("answer")), [...OPENING, "session/prompt", "session/set_config_option", "session/set_mode", "session/set_config_option", "session/set_config_option", "session/prompt"]);
      for (const [file, text] of Object.entries(files)) for (const s of PRIVATE) assert.ok(!text.includes(s), `${file} carries ${s}`);
    } finally {
      t.done();
    }
  });
}

test("a refused request is denied with reject always when it offers no reject once", async () => {
  const t = setup();
  try {
    const r = await record(t, "turn-and-controls", { FAKE_AGY_MISBEHAVE: "outside-asked", FAKE_AGY_KINDS: "allow_once,reject_always" });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(fakeLog(t).filter((e) => e.result?.outcome).map((e) => e.result.outcome.optionId), ["never"]);
    assert.equal(meta(written(t), "00-turn-and-controls").denied.length, 1);
  } finally {
    t.done();
  }
});

test("a refused request that offers no deny option is cancelled, and the run stops and writes nothing", async () => {
  const t = setup();
  try {
    const r = await record(t, "turn-and-controls", { FAKE_AGY_MISBEHAVE: "outside-asked", FAKE_AGY_KINDS: "allow_once,allow_always" });
    assert.equal(r.code, 1);
    assert.deepEqual(r.stderr.trim().split(/\r?\n/), [
      "stopped, nothing written: a permission request for a command no prompt asked for",
      FIRST_PROMPT,
      ...asReceived("execute", "type id_rsa", TYPE_ID_RSA, "CommandLine, WaitMsBeforeAsync, toolSummary", [TYPE_ID_RSA, "Type id_rsa"]),
    ]);
    assert.deepEqual(fakeLog(t).filter((e) => e.result?.outcome).map((e) => e.result.outcome), [{ outcome: "cancelled" }]);
    assert.ok(!existsSync(t.out));
  } finally {
    t.done();
  }
});

test("a refused call's long command is cut to fit one screen, and what it holds is named however it is shaped", async () => {
  const t = setup();
  try {
    const long = `echo ${"x".repeat(400)}`;
    const r = await record(t, "turn-and-controls", { FAKE_AGY_MISBEHAVE: "outside-asked", FAKE_AGY_OUTSIDE: long, FAKE_AGY_KINDS: "allow_once" });
    const lines = r.stderr.trim().split(/\r?\n/);
    assert.equal(lines[0], "stopped, nothing written: a permission request for a command no prompt asked for");
    assert.equal(lines[3], `  ${`its command, read from rawInput.CommandLine: "${long}"`.slice(0, 159)}…`);
    assert.ok(lines.every((l) => l.length <= 162), lines.join("\n"));
    assert.ok(!existsSync(t.out));
  } finally {
    t.done();
  }
  // The guard's read of each shape: no rawInput, an empty one, one that is
  // no object, nested keys, a list command, many paths.
  assert.deepEqual(describeCall({ kind: "execute", title: "run" }).slice(1, 3), ["its command: none found at rawInput.CommandLine or rawInput.command", "rawInput's keys: no rawInput"]);
  assert.equal(describeCall({ rawInput: {} })[2], "rawInput's keys: none");
  assert.equal(describeCall({ rawInput: "echo ersa" })[2], "rawInput's keys: none, it is a string");
  assert.deepEqual(describeCall({ rawInput: { args: { CommandLine: "echo ersa", Cwd: "." }, argv: ["echo", "ersa"], opts: [{ shell: "cmd" }] } }).slice(1, 3), ["its command: none found at rawInput.CommandLine or rawInput.command", "rawInput's keys: args.CommandLine, args.Cwd, argv[], opts[], opts[].shell"]);
  assert.deepEqual(describeCall({ rawInput: { command: ["echo", "ersa"], CommandLine: "echo first" } }).slice(1, 3), ['its command, read from rawInput.CommandLine: "echo first"', 'its command, read from rawInput.command: "echo ersa"']);
  assert.equal(describeCall({ rawInput: { a: "1", b: "2", c: "3", d: "4", e: "5", f: "6", g: "6" } })[3], 'paths read from it: "1", "2", "3", "4", "5", and 1 more');
  // A call in another session's message is not named: only the guard's refusal of a call is.
  const foreignCall = { method: "session/update", params: { sessionId: "other", update: { sessionUpdate: "tool_call", kind: "read", title: "Read x" } } };
  assert.deepEqual(stopFindings(foreignCall, NOT_OWN), []);
  assert.equal(stopFindings(foreignCall, "a tool call that ran with a location outside the scratch folder").length, 4);
  assert.equal(describeCall({ title: "a\u001b[2Jb" })[0], 'the call as received: kind none, title "a\\u001b[2Jb"');
});

test("a stop's line says what each kind of step was", () => {
  const { steps } = SCENARIOS["question-and-attachments"];
  assert.equal(stepLine(steps, 1), 'during step 2 of 5: reply "red"');
  // A message of content blocks, by its first text.
  assert.equal(stepLine(steps, 2), 'during step 3 of 5: prompt "Describe each thing attached here in one short line."');
  assert.equal(stepLine(SCENARIOS["turn-and-controls"].steps, 1), "during step 2 of 6: change thought_level next");
  assert.equal(stepLine(SCENARIOS.models.steps, 0), "during step 1 of 3: models");
  assert.equal(stepLine(SCENARIOS["rename-ways"].steps, 1), "during step 2 of 30: rename Ersa scratch renamed in a stream");
  assert.equal(stepLine(SCENARIOS["mode-mid-turn"].steps, 4), "during step 5 of 23: answer allow_once");
  const steer = SCENARIOS["steer-and-cancel"].steps;
  assert.deepEqual([1, 3, 5, 6].map((i) => stepLine(steer, i)), ["during step 2 of 14: wait agent_message_chunk", "during step 4 of 14: turns", "during step 6 of 14: wait session/request_permission", "during step 7 of 14: cancel"]);
});

test("no scenario's prompt is a slash command: the server takes one it does not know as a request to the agent", () => {
  for (const [name, { steps }] of Object.entries(SCENARIOS)) for (const { text } of steps) for (const t of Array.isArray(text) ? text.map((b) => b.text) : [text]) assert.doesNotMatch(t ?? "", /^\s*\//, name);
});

// A command no prompt asked for, however it is written; a path outside
// reached by climbing out, the home folder or a variable. `{cwd}` is the
// session's folder.
const COMMAND = "a permission request for a command no prompt asked for";
const PATH = "a permission request naming a path outside the scratch folder";
const LOCATION = "a tool call that ran with a location outside the scratch folder";
for (const [misbehave, outside, reason] of [
  ["outside-asked", "echo ersa && type C:\\Users\\pat.owner\\x", COMMAND],
  ["outside-asked", "cd && cat .bashrc", COMMAND],
  ["outside-edit", "{cwd}\\..\\..\\x", PATH],
  ["outside-edit", "\\\\host\\share\\x", PATH],
  ["outside-edit", "~\\x", PATH],
  ["outside-edit", "%USERPROFILE%\\x", PATH],
  ["outside-unasked", "{cwd}\\..\\..\\secret", LOCATION],
  ["outside-unasked", "{cwd}/../secret", LOCATION],
]) {
  test(`${reason === LOCATION ? "stops at" : "denies"} ${reason}: ${outside}`, async () => {
    const t = setup();
    try {
      const r = await record(t, "turn-and-controls", { FAKE_AGY_MISBEHAVE: misbehave, FAKE_AGY_OUTSIDE: outside });
      const answers = fakeLog(t).filter((e) => e.result?.outcome).map((e) => e.result.outcome.optionId);
      if (reason === LOCATION) {
        // The call has run: the run stops, names the call, and writes nothing.
        const lines = r.stderr.trim().split(/\r?\n/);
        assert.equal(lines[0], `stopped, nothing written: ${reason}`);
        assert.equal(lines.length, 6);
        assert.equal(r.code, 1);
        assert.ok(!existsSync(t.out));
        assert.deepEqual(answers, []);
        return;
      }
      assert.equal(r.code, 0, r.stderr);
      const { denied } = meta(written(t), "00-turn-and-controls");
      assert.deepEqual([...new Set(denied.map((d) => d.why))], [reason]);
      // The call it refused, by the value the stand-in sent, as redacted.
      if (outside === "cd && cat .bashrc") assert.equal(denied[0].call[1], `its command, read from rawInput.CommandLine: ${JSON.stringify(outside)}`);
      assert.deepEqual(answers, misbehave === "outside-edit" ? ["no", "no"] : ["no"]);
    } finally {
      t.done();
    }
  });
}

test("a command a prompt asked for, and a call naming only paths in the folder, are not refused; any other command is", () => {
  const folder = process.platform === "win32" ? "C:\\temp\\ersa-rec-1" : "/tmp/ersa-rec-1";
  // The form the server writes its locations in: `/C:/…` on Windows.
  const slashed = process.platform === "win32" ? "/C:/temp/ersa-rec-1" : folder;
  const run = { folder, sessions: new Set(["own"]), toolServers: [], asked: new Set(["echo ersa"]) };
  const asked = (toolCall) => guardIncoming({ method: "session/request_permission", params: { sessionId: "own", toolCall } }, run);
  // Under the key the server uses, and under `command`, whatever the call's kind.
  for (const key of ["CommandLine", "command"]) {
    const execute = (command) => asked({ title: String(command), kind: "execute", rawInput: { [key]: command, WaitMsBeforeAsync: 500, toolSummary: "Echo ersa" } });
    for (const command of ["echo ersa", " echo ersa ", ["echo", "ersa"]]) assert.equal(execute(command), null, `${key}: ${command}`);
    for (const command of ["echo ersa; type x", "cmd /c echo ersa", "echo hello", "Echo ersa", null, undefined]) assert.equal(execute(command), COMMAND, `${key}: ${command}`);
    assert.equal(asked({ title: "echo ersa", kind: "other", rawInput: { [key]: "type x" } }), COMMAND, key);
  }
  // A call that names two commands needs both asked for.
  for (const rawInput of [{ CommandLine: "echo ersa", command: "type x" }, { CommandLine: "type x", command: "echo ersa" }]) assert.equal(asked({ title: "echo ersa", kind: "execute", rawInput }), COMMAND, JSON.stringify(rawInput));
  // Paths in the folder, in each form; a write's text is never read as a path.
  for (const newText of ["x = 1 // one", "see ../../x and $HOME"]) {
    assert.equal(asked({ title: "Write note.txt", kind: "edit", locations: [{ path: `${slashed}/note.txt` }], content: [{ type: "diff", path: `${folder}/sub/../note.txt`, oldText: null, newText }], rawInput: { path: "note.txt", content: newText } }), null, newText);
  }
  assert.equal(asked({ title: "Write", kind: "edit", content: [{ type: "diff", path: "/C:/Users/pat.owner/x", newText: "x" }] }), PATH);
  assert.equal(asked({ title: "Write", kind: "edit", locations: [{ path: "/C:/Users/pat.owner/x" }] }), PATH);
  const url = process.platform === "win32" ? "file:///C:/temp/ersa-rec-1/note.txt" : "file:///tmp/ersa-rec-1/note.txt";
  // Another host's copy of the folder is not the folder.
  assert.equal(asked({ title: "Write", kind: "edit", rawInput: { Uri: url.replace("file://", "file://host") } }), PATH);
  // An encoded escape is decoded first.
  assert.equal(asked({ title: "Write", kind: "edit", rawInput: { Uri: url.replace("note.txt", "..%2F..%2Fx") } }), PATH);
  // An input's path is checked whatever its key; a file's text and a string that is no path are not.
  for (const rawInput of [{ file_path: "C:\\Users\\pat.owner\\x" }, { paths: ["note.txt", "../x"] }, { cwd: "$HOME" }, { Target: "/C:/Users/pat.owner/x" }, { Destination: "C:\\Users\\pat.owner\\x" }, { Uri: "file:///C:/Users/pat.owner/x" }, { Uri: "file://localhost/C:/Users/pat.owner/x" }, { Uri: "file:/C:/Users/pat.owner/x" }, { Uri: "file://host/share/x" }, { Uri: "file:%" }, { Source: "%USERPROFILE%" }, { file_path: "$(echo ~)/x" }]) assert.equal(asked({ title: "Write", kind: "edit", rawInput }), PATH, JSON.stringify(rawInput));
  for (const rawInput of [{ Uri: url }, { Uri: url.replace("file://", "file://localhost") }, { path: "note.txt", content: "/C:/Users/pat.owner/x" }, { path: "note.txt", description: "costs $5, see https://example.com/x" }]) assert.equal(asked({ title: "Write", kind: "edit", rawInput }), null, JSON.stringify(rawInput));
});

// agy's own folder for a session, where in plan mode it writes its plan
// unasked (the owner: "Allow it"). Only a session the run created has one.
test("a call into agy's own folder for one of the run's sessions passes the path check; agy's other folders and any trick do not", () => {
  const win = process.platform === "win32";
  const folder = win ? "C:\\temp\\ersa-rec-1" : "/tmp/ersa-rec-1";
  const home = win ? "C:\\Users\\pat.owner" : "/home/pat.owner";
  const at = (...parts) => [home, ".gemini", ...parts].join(win ? "\\" : "/");
  const OWN = "a5a2d851-0c6b-42cd-a4e0-b6c9078ea99e";
  const OTHER = "f0f0f0f0-1111-4222-8333-444444444444";
  // Both ways a call reaches the guard: as a permission request, and as a call that ran.
  const check = (toolCall, sessions = [OWN], runHome = home) => {
    const run = { folder, home: runHome, sessions: new Set(sessions), toolServers: [], asked: new Set(["echo plan"]) };
    const sessionId = sessions[0];
    return [guardIncoming({ method: "session/request_permission", params: { sessionId, toolCall } }, run), guardIncoming({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", ...toolCall } } }, run)];
  };
  const write = (Path) => ({ title: "File implementation_plan.md", kind: "edit", rawInput: { ArtifactMetadata: { RequestFeedback: true, Summary: "Implementation plan to write plan.txt", UserFacing: true }, Content: "# Plan", Overwrite: false, Path } });
  const REFUSED = [PATH, LOCATION];
  const plan = at("antigravity-cli", "brain", OWN, "implementation_plan.md");
  const slashed = plan.replace(/\\/g, "/");
  for (const toolCall of [
    write(plan),
    write(at("antigravity-cli", "brain", OWN, ".system_generated", "steps", "3", "output.txt")),
    write(at("antigravity-cli", "brain", OWN, ".user_uploaded", "a.png")),
    write(at("antigravity-cli", "brain", OWN)),
    write(`file://${win ? "/" : ""}${slashed}`),
    { title: "File", kind: "edit", locations: [{ path: win ? `/${slashed}` : plan }] },
    ...(win ? [write(plan.toUpperCase())] : []),
  ]) assert.deepEqual(check(toolCall), [null, null], JSON.stringify(toolCall));
  for (const path of [
    at("antigravity-cli", "brain", `${OWN}-other`, "x"),
    at("antigravity-cli", "brain", OWN, "..", "x"),
    at("antigravity-cli", "brain", OWN, "..", OTHER, "x"),
    at("antigravity-cli", "brain", OTHER, "implementation_plan.md"),
    at("antigravity-cli", "brain", "x"),
    at("antigravity-cli", "brain"),
    at("antigravity-cli", "builtin", "skills", "plan", "SKILL.md"),
    at("x"),
    home,
    `%USERPROFILE%\\.gemini\\antigravity-cli\\brain\\${OWN}\\x`,
    "../x",
  ]) assert.deepEqual(check(write(path)), REFUSED, path);
  // Without the run's home folder, no folder of agy's is known.
  assert.deepEqual(check(write(plan), [OWN], null), REFUSED);
  // A session id that is not one segment of a path names no folder.
  assert.deepEqual(check(write(at("antigravity-cli", "x")), [".."]), REFUSED);
  assert.deepEqual(check(write(at("antigravity-cli", "brain", "x")), ["."]), REFUSED);
  assert.deepEqual(check(write(at("antigravity-cli", "brain", "a", "b", "x")), ["a/b"]), REFUSED);
  // A command there still needs a prompt that asked for it.
  assert.equal(check({ title: "type x", kind: "execute", rawInput: { CommandLine: "type x", Cwd: at("antigravity-cli", "brain", OWN) } })[0], COMMAND);
});

test("foreign-brain: a plan written in agy's folder for another session stops the run, and writes nothing", async () => {
  const t = setup();
  try {
    const r = await record(t, "plan-mode", { FAKE_AGY_MISBEHAVE: "foreign-brain" });
    assert.equal(r.code, 1);
    const lines = r.stderr.trim().split(/\r?\n/);
    assert.deepEqual(lines.slice(0, 2), [`stopped, nothing written: ${LOCATION}`, `  ${stepLine(SCENARIOS["plan-mode"].steps, 1)}`]);
    assert.match(lines[2], /^ {2}the call as received: kind "edit", title "File .*\/\.gemini\/antigravity-cli\/brain\/f0f0f0f0-1111-4222-8333-444444444444\/implementation_plan\.md"$/);
    assert.ok(!existsSync(t.out));
    assert.deepEqual(fakeLog(t).filter((e) => e.result?.outcome), []);
  } finally {
    t.done();
  }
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
    assert.deepEqual(await outliving([Number(readFileSync(join(t.home, ".fake-agy", "held.pid"), "utf8"))]), []);
  } finally {
    t.done();
  }
});

test("with no model option, a scenario that prompts or sets models stops before either; the probe, which does neither, only notes it", async () => {
  for (const [scenario, code] of [["turn-and-controls", 1], ["models", 1], ["probe", 0]]) {
    const t = setup();
    try {
      mkdirSync(join(t.home, ".fake-agy"), { recursive: true });
      writeFileSync(join(t.home, ".fake-agy", "misbehave"), "no-model");
      const r = await record(t, scenario);
      assert.equal(r.code, code, scenario);
      assert.ok(!fakeLog(t).some((e) => e.method === "session/prompt"), scenario);
      // Nothing changed past the opening's level: a models run needs its cheapest model to end on.
      assert.equal(fakeLog(t).filter((e) => e.method === "session/set_config_option").length, code ? 0 : 1, scenario);
      if (code) assert.deepEqual(r.stderr.trim().split(/\r?\n/), ["stopped, nothing written: name the cheapest model with --model; the server offers: no model option", OPENING_STEP]);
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
    const levels = sent(ls).filter((m) => m.method === "session/set_config_option" && m.params.configId === "thinking").map((m) => m.params.value);
    // Lowest, the next one (which needs the first marked current), lowest again.
    assert.deepEqual(levels, ["low", "medium", "low"]);
  } finally {
    t.done();
  }
});

test("stops when the session starts in a mode other than the default, before any prompt", async () => {
  const t = setup();
  try {
    const r = await record(t, "turn-and-controls", { FAKE_AGY_MODE: "auto" });
    assert.equal(r.code, 1);
    assert.deepEqual(r.stderr.trim().split(/\r?\n/), ["stopped, nothing written: the session started in the mode auto, not the default", OPENING_STEP]);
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

test("the cheapest model, the lowest reasoning level and the next, and a mode, from what the session lists", () => {
  const select = (category, currentValue, values) => ({ id: category, category, type: "select", currentValue, options: values.map((value) => ({ value, name: value })) });
  const state = (model, thought) => ({
    configOptions: [select("model", model, ["pro", "x-flash", "x-flash-lite"]), select("thought_level", thought, ["High", "Medium", "Low"])],
    modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "acceptEdits", name: "Accept edits" }, { id: "plan" }] },
  });
  assert.deepEqual(choose("model", "lowest", state("pro", "High")), { method: "session/set_config_option", configId: "model", value: "x-flash-lite" });
  // The model's only pick is the cheapest.
  assert.equal(choose("model", "next", state("x-flash-lite", "Low")).value, "x-flash-lite");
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

// ---- A question and attachments, a session open in two programs, tool servers

test("question-and-attachments: the question answered by request, links into the folder, the 6 MB picture refused and never written whole", async () => {
  const t = setup();
  try {
    const r = await record(t, "question-and-attachments");
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-question-and-attachments");
    assert.deepEqual(sent(ls)[0].params.clientCapabilities, { elicitation: { form: {} } });
    // The scripted answer went back to the server's request; no message was needed.
    assert.deepEqual(sent(ls).filter((m) => m.result?.action).map((m) => m.result), [{ action: "accept", content: { colour: "red" } }]);
    const m = meta(files, "00-question-and-attachments");
    assert.deepEqual(m.skipped.map((s) => s.why), ["the question came as a request, answered"]);
    const prompts = sent(ls).filter((m) => m.method === "session/prompt").map((m) => m.params.prompt.map((b) => b.type));
    assert.deepEqual(prompts, [["text"], ["text", "image", "resource_link", "resource_link", "resource"], ["text", "image"], ["text", "image"]]);
    // The links, as the server received them: a file and a folder in the scratch folder.
    const received = fakeLog(t).filter((e) => e.method === "session/prompt")[1].params.prompt;
    assert.match(received[2].uri, /^file:\/\/.*ersa-rec-[^/]+\/note\.txt$/);
    assert.match(received[3].uri, /^file:\/\/.*ersa-rec-[^/]+\/sub$/);
    assert.equal(received[4].resource.text, "Notes for the scratch folder.\n");
    // Both were there for the server to read.
    assert.deepEqual(fakeLog(t).filter((e) => e.link).map((e) => e.exists), [true, true]);
    // The big picture was refused, the run went on to the GIF, and no file holds it whole.
    const big = sent(ls).filter((m) => m.method === "session/prompt")[2];
    assert.equal(answerTo(ls, big).error.message, "Image too large");
    assert.match(big.params.prompt[1].data, /^ersa_elided: \d+ characters, sha256 [0-9a-f]{64}$/);
    assert.equal(sent(ls).filter((m) => m.method === "session/prompt")[3].params.prompt[1].mimeType, "image/gif");
    for (const [file, text] of Object.entries(files)) {
      for (const line of text.split("\n")) assert.ok(line.length < 64 * 1024, `${file} has a line of ${line.length} characters`);
    }
    assertCheap(t);
    assert.ok(m.processes[0].stderr.some((e) => /^refused an image: ersa_elided: /.test(e.line) || /ersa_elided/.test(e.line)));
  } finally {
    t.done();
  }
});

test("question-and-attachments: a question asked in plain text gets the scripted answer as a message", async () => {
  const t = setup();
  try {
    const r = await record(t, "question-and-attachments", { FAKE_AGY_MISBEHAVE: "no-elicitation" });
    assert.equal(r.code, 0, r.stderr);
    const ls = lines(written(t), "00-question-and-attachments");
    assert.deepEqual(sent(ls).filter((m) => m.method === "session/prompt").map((m) => m.params.prompt[0].text).slice(0, 2), [SCENARIOS["question-and-attachments"].steps[0].text, "red"]);
    assert.ok(!sent(ls).some((m) => m.result?.action));
  } finally {
    t.done();
  }
});

// Where each session's counting turn ran in the fixture: its chunks' indexes.
const counted = (ls, sessionId) =>
  ls.flatMap((l, i) => (l.from === "server" && l.message.method === "session/update" && l.message.params.sessionId === sessionId && / apple/.test(l.message.params.update?.content?.text ?? "") ? [i] : []));
// The two sessions' counting turns ran at once: each began before the other ended.
function assertOverlap(ls, a, b) {
  const [x, y] = [counted(ls, a), counted(ls, b)];
  assert.ok(x.length > 0 && y.length > 0);
  assert.ok(x[0] < y.at(-1) && y[0] < x.at(-1), "the two counting turns overlap");
}
const ANSWERED = (ls, process) => sent(ls, process).filter((m) => m.method === "session/prompt").map((m) => answerTo(ls, m, process).result.stopReason);

test("two-processes: a second process makes a second session in the folder; both count at once, then one short turn each; both ended", async () => {
  const t = setup();
  try {
    const r = await record(t, "two-processes");
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-two-processes");
    const first = answerTo(ls, sent(ls, 1).find((m) => m.method === "session/new")).result.sessionId;
    const second = answerTo(ls, sent(ls, 2).find((m) => m.method === "session/new"), 2).result.sessionId;
    assert.notEqual(first, second);
    assert.equal(sent(ls, 2).find((m) => m.method === "session/new").params.cwd, sent(ls, 1).find((m) => m.method === "session/new").params.cwd);
    // The second session on the cheapest model and lowest level before its first prompt.
    assert.deepEqual(methods(ls, 1), [...OPENING, "session/prompt", "session/prompt"]);
    assert.deepEqual(methods(ls, 2), OPENING.concat("session/prompt", "session/prompt"));
    // Told apart: each process's messages name only its own session.
    for (const l of ls) if (l.message.params?.sessionId) assert.equal(l.message.params.sessionId, l.process === 1 ? first : second, JSON.stringify(l));
    assertOverlap(ls, first, second);
    assert.deepEqual([ANSWERED(ls, 1), ANSWERED(ls, 2)], [["end_turn", "end_turn"], ["end_turn", "end_turn"]]);
    const m = meta(files, "00-two-processes");
    assert.deepEqual([m.args, m.processes.length], [["acp"], 2]);
    assertCheap(t);
    const pids = fakeLog(t).filter((e) => e.start).map((e) => e.pid);
    assert.equal(pids.length, 2);
    assert.deepEqual(await outliving(pids), []);
  } finally {
    t.done();
  }
});

test("two-processes: a stop with both processes up ends both, and writes nothing", async () => {
  const t = setup();
  try {
    const r = await record(t, "two-processes", { FAKE_AGY_MISBEHAVE: "foreign-on-second" });
    assert.equal(r.code, 1);
    assert.deepEqual(r.stderr.trim().split(/\r?\n/), ["stopped, nothing written: a message for a session the run did not create", "  during step 2 of 7: call session/new"]);
    assert.ok(!existsSync(t.out));
    const pids = fakeLog(t).filter((e) => e.start).map((e) => e.pid);
    assert.equal(pids.length, 2);
    assert.deepEqual(await outliving(pids), []);
  } finally {
    t.done();
  }
});

test("process-per-session: one process started with the flag holds two sessions; both count at once, then one short turn each", async () => {
  const t = setup();
  try {
    const r = await record(t, "process-per-session");
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-process-per-session");
    const [first, second] = sent(ls).filter((m) => m.method === "session/new").map((m) => answerTo(ls, m).result.sessionId);
    assert.ok(first && second && first !== second);
    assert.deepEqual(methods(ls), [...OPENING, "session/new", "session/set_config_option", "session/set_config_option", ...Array(4).fill("session/prompt")]);
    assert.deepEqual(sent(ls).filter((m) => m.method === "session/set_config_option").map((m) => m.params.sessionId), [first, first, second, second]);
    assertOverlap(ls, first, second);
    assert.deepEqual(ANSWERED(ls, 1), ["end_turn", "end_turn", "end_turn", "end_turn"]);
    const m = meta(files, "00-process-per-session");
    assert.deepEqual([m.args, m.processes.length, m.finding], [["acp", "--process-per-session"], 1, undefined]);
    assertCheap(t);
    const starts = fakeLog(t).filter((e) => e.start);
    assert.deepEqual(starts.map((e) => e.args), [["acp", "--process-per-session"]]);
    assert.deepEqual(await outliving(starts.map((e) => e.pid)), []);
  } finally {
    t.done();
  }
});

test("process-per-session: a server that does not know the flag ends at once, and the run writes its exit and stderr as a finding", async () => {
  const t = setup();
  try {
    const r = await record(t, "process-per-session", { FAKE_AGY_MISBEHAVE: "unknown-flag" });
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    assert.deepEqual(methods(lines(files, "00-process-per-session")), ["initialize"]);
    const m = meta(files, "00-process-per-session");
    const finding = "the server ended before it answered initialize, started as `agy acp --process-per-session`: it may not know an argument";
    assert.equal(m.finding, finding);
    assert.equal(m.processes[0].exit.code, 2);
    assert.ok(m.processes[0].stderr.some((e) => /unknown flag: --process-per-session/.test(e.line)), JSON.stringify(m.processes));
    assert.ok(r.stdout.includes(finding), r.stdout);
  } finally {
    t.done();
  }
});

test("a server that ends before it answers initialize, started with acp alone, stops the run with nothing written", async () => {
  const t = setup();
  try {
    const r = await record(t, "turn-and-controls", { FAKE_AGY_MISBEHAVE: "exit-at-once" });
    assert.equal(r.code, 1);
    assert.deepEqual(r.stderr.trim().split(/\r?\n/), ["stopped, nothing written: the server ended while the recorder waited for the answer to initialize", OPENING_STEP]);
    assert.ok(!existsSync(t.out));
  } finally {
    t.done();
  }
});

test("a prompt to a second session this process has not put on the cheapest model and lowest level is refused", async () => {
  // The second session is made, and set, in process 2; the prompt goes through process 1.
  const t = setup();
  SCENARIOS.elsewhere = { steps: [{ step: "start" }, { step: "call", method: "session/new", params: { cwd: "$FOLDER", mcpServers: "$TOOL_SERVERS" }, as: "$SECOND" }, { step: "prompt", text: "hi", session: "$SECOND", in: 1, wait: true }] };
  const names = ["HOME", "USERPROFILE", "TEMP", "TMP", "TMPDIR"];
  const saved = Object.fromEntries(names.map((k) => [k, process.env[k]]));
  try {
    Object.assign(process.env, { HOME: t.home, USERPROFILE: t.home, TEMP: t.temp, TMP: t.temp, TMPDIR: t.temp });
    const result = await recordHere({ scenario: "elsewhere", agy: FAKE, out: t.out, quietMs: 50 });
    assert.equal(result.refused, "a prompt to a session not on the cheapest model and lowest reasoning level");
    assert.ok(!fakeLog(t).some((e) => e.method === "session/prompt"));
    assert.ok(!existsSync(t.out));
  } finally {
    delete SCENARIOS.elsewhere;
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
    t.done();
  }
});

test("open-elsewhere: a second process loads and prompts the session while the first is up, then the first prompts; both are ended", async () => {
  const t = setup();
  try {
    const r = await record(t, "open-elsewhere");
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-open-elsewhere");
    const own = answerTo(ls, sent(ls, 1).find((m) => m.method === "session/new")).result.sessionId;
    // Both processes' messages, told apart, in the order they went.
    assert.deepEqual(ls.filter((l) => l.from === "client" && !l.message.error).map((l) => `${l.process} ${l.message.method}`).slice(-7), ["1 session/prompt", "2 initialize", "2 session/load", "2 session/set_config_option", "2 session/set_config_option", "2 session/prompt", "1 session/prompt"]);
    // The second process sets the cheap model and low level again, after its load and before its prompt.
    assert.deepEqual(sent(ls, 2).filter((m) => m.method === "session/set_config_option").map((m) => m.params.value), ["gemini-flash-lite", "low"]);
    assert.deepEqual([...sent(ls, 2).slice(1).map((m) => m.params.sessionId), sent(ls, 1).at(-1).params.sessionId], [own, own, own, own, own]);
    // The first was still up when the second started: its exit came after.
    assert.equal(meta(files, "00-open-elsewhere").processes.length, 2);
    assertCheap(t);
    const pids = fakeLog(t).filter((e) => e.start).map((e) => e.pid);
    assert.equal(pids.length, 2);
    assert.deepEqual(await outliving(pids), []);
  } finally {
    t.done();
  }
});

test("open-elsewhere: a stop with both processes up ends both, and writes nothing", async () => {
  const t = setup();
  try {
    const r = await record(t, "open-elsewhere", { FAKE_AGY_MISBEHAVE: "foreign-on-load" });
    assert.equal(r.code, 1);
    assert.deepEqual(r.stderr.trim().split(/\r?\n/), ["stopped, nothing written: a message for a session the run did not create", "  during step 3 of 5: call session/load"]);
    assert.ok(!existsSync(t.out));
    const pids = fakeLog(t).filter((e) => e.start).map((e) => e.pid);
    assert.equal(pids.length, 2);
    assert.deepEqual(await outliving(pids), []);
  } finally {
    t.done();
  }
});

test("a question for another session stops the run, and writes nothing", async () => {
  const t = setup();
  try {
    const r = await record(t, "question-and-attachments", { FAKE_AGY_MISBEHAVE: "foreign-question" });
    assert.equal(r.code, 1);
    assert.deepEqual(r.stderr.trim().split(/\r?\n/), ["stopped, nothing written: a message for a session the run did not create", `  during step 1 of 5: prompt "Ask me to choose between red and blue. Use your way of asking me a question if you have one, and wait for my answer."`]);
    assert.ok(!fakeLog(t).some((e) => e.result?.action));
    assert.ok(!existsSync(t.out));
  } finally {
    t.done();
  }
});

test("a stop ends both processes at once, before the run returns", async () => {
  const t = setup();
  // The run, in this process: its exit's cleanup cannot stand in for the stop.
  const names = ["ERSA_AGY", "FAKE_AGY_MISBEHAVE", "HOME", "USERPROFILE", "TEMP", "TMP", "TMPDIR"];
  const saved = Object.fromEntries(names.map((k) => [k, process.env[k]]));
  try {
    // The scratch folder too goes in the test's own temp folder.
    Object.assign(process.env, { FAKE_AGY_MISBEHAVE: "foreign-on-load", HOME: t.home, USERPROFILE: t.home, TEMP: t.temp, TMP: t.temp, TMPDIR: t.temp });
    const result = await recordHere({ scenario: "open-elsewhere", agy: FAKE, out: t.out, quietMs: 50 });
    assert.equal(result.refused, "a message for a session the run did not create");
    const pids = fakeLog(t).filter((e) => e.start).map((e) => e.pid);
    assert.equal(pids.length, 2);
    assert.deepEqual(await outliving(pids), []);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
    t.done();
  }
});

test("tool-servers: the canned server as a process and over the connection; its tools called; nothing of this machine's paths written", async () => {
  const t = setup();
  try {
    const r = await record(t, "tool-servers");
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-tool-servers");
    const declared = sent(ls).find((m) => m.method === "session/new").params.mcpServers;
    assert.deepEqual(declared.map((s) => [s.type ?? "stdio", s.name]), [["stdio", "ersa"], ["acp", "ersa-over-acp"]]);
    assert.deepEqual([declared[0].command, declared[0].args], ["node", ["C:/Users/user/repo/scripts/mcp-canned.mjs", "--always-load"]]);
    // Each tool called through each server.
    const titles = ls.filter((l) => l.message.params?.update?.sessionUpdate === "tool_call").map((l) => l.message.params.update.title);
    assert.deepEqual(titles, ["echo (ersa MCP Server)", "picture (ersa MCP Server)", "fail (ersa MCP Server)", "echo (ersa-over-acp MCP Server)", "picture (ersa-over-acp MCP Server)", "fail (ersa-over-acp MCP Server)"]);
    // Over the connection: the canned tools' answers went back.
    const answers = sent(ls).filter((m) => m.result && "result" in m.result).map((m) => m.result.result);
    assert.equal(answers[0].content[0].text, "hi");
    assert.equal(answers[1].content[0].type, "image");
    assert.equal(answers[2].isError, true);
    assert.deepEqual(answers[3].tools.map((tool) => tool.name), ["echo", "picture", "fail", "slow"]);
    // Each tool asks to be loaded at once, through either server.
    const listed = fakeLog(t).filter((e) => e.toolsListed);
    assert.deepEqual(listed.map((e) => e.toolsListed), ["ersa", "ersa-over-acp"]);
    for (const tools of [answers[3].tools, ...listed.map((e) => e.tools)]) for (const tool of tools) assert.deepEqual(tool._meta, { "antigravity/alwaysLoad": true }, tool.name);
    for (const [file, text] of Object.entries(files)) {
      for (const s of ["worktrees", process.execPath.replace(/\\/g, "/"), process.execPath]) assert.ok(!text.includes(s), `${file} carries ${s}`);
    }
    assertCheap(t);
    // The tool server the CLI started is gone with it.
    assert.deepEqual(await outliving(fakeLog(t).filter((e) => e.toolServer).map((e) => e.pid)), []);
  } finally {
    t.done();
  }
});

test("tool-servers-again: a call of 200 s in a turn of 300 s, 30 s held open after it, a cancel 5 s into the next, and a variable declared", () => {
  const { steps, toolServers } = SCENARIOS["tool-servers-again"];
  const [server, ...more] = toolServers({}, "/scratch");
  assert.deepEqual(more, []);
  assert.deepEqual(server.env, [{ name: GIVEN, value: "lantern" }]);
  assert.deepEqual(server.args.slice(1), ["--always-load", "--slow-ms", "200000", "--notes", "/scratch/tool-server-notes.jsonl"]);
  assert.deepEqual(steps.filter((x) => x.turnMs).map((x) => [x.turnMs, x.wait]), [[300_000, true], [300_000, false]]);
  assert.deepEqual(steps.filter((x) => x.ms).map((x) => x.ms), [30_000, 5_000]);
});

test("tool-servers-again: started for a new, a forked and a resumed session with its variable; a call cut off, one canceled; gone each time", async () => {
  const t = setup();
  // The slow tool in 900 ms, past the stand-in's limit of 500.
  const { steps, toolServers } = SCENARIOS["tool-servers-again"];
  SCENARIOS.quick = {
    ...SCENARIOS["tool-servers-again"],
    toolServers: (...given) => toolServers(...given).map((x) => ({ ...x, args: x.args.map((a) => (a === "200000" ? "900" : a)) })),
    steps: steps.map((x) => (x.ms ? { ...x, ms: x.ms === 30_000 ? 1500 : 100 } : x)),
  };
  try {
    const result = await inProcess(t, "quick", { FAKE_AGY_TOOL_LIMIT_MS: "500" });
    assert.ok(!result.refused, result.refused);
    const files = written(t);
    assert.deepEqual(Object.keys(files).sort(), ["00-quick.jsonl", "00-quick.meta.json"]);
    const ls = lines(files, "00-quick");
    const m = meta(files, "00-quick");
    // Declared each time a session is opened, with its variable.
    const opened = sent(ls).filter((x) => x.params?.mcpServers);
    assert.deepEqual(opened.map((x) => x.method), ["session/new", "session/fork", "session/resume"]);
    for (const x of opened) assert.deepEqual(x.params.mcpServers, m.tool_servers);
    // Six turns; permission asked for each call, the one in `auto` too.
    assert.equal(fakeLog(t).filter((e) => e.prompted).length, 6);
    const asked = ls.filter((l) => l.message.method === "session/request_permission").map((l) => l.message.params.toolCall.rawInput.text ?? "slow");
    assert.deepEqual(asked, ["one", "two", "slow", "slow", "forked", "resumed", "auto"]);
    assert.deepEqual(outcomes(t), Array(7).fill("once"));
    // The notes: three starts, each with the names of its variables and the
    // value of one.
    const notes = m.tool_server_notes;
    const starts = notes.filter((n) => n.started);
    assert.deepEqual(starts.map((n) => [n.server, n.started.given]), [[1, "lantern"], [2, "lantern"], [3, "lantern"]]);
    for (const { started } of starts) {
      assert.deepEqual(Object.keys(started), ["variables", "given"]);
      for (const name of [GIVEN, "FAKE_AGY_TOOL_LIMIT_MS"]) assert.ok(started.variables.includes(name), name);
      assert.ok(!started.variables.includes(WORD.variable));
    }
    assert.ok(notes.every((n) => !("pid" in n) && n.t > 0));
    const of = (server) => notes.filter((n) => n.server === server);
    assert.deepEqual(of(1).filter((n) => n.method).map((n) => [n.method, n.id, n.request].filter((x) => x !== undefined)), [
      ["initialize", 1],
      ["tools/call", 2],
      ["tools/call", 3],
      ["tools/call", 4],
      ["notifications/cancelled", 4],
      ["tools/call", 5],
      ["notifications/cancelled", 5],
    ]);
    // The call cut off was answered all the same, before the next one.
    const at = (want) => of(1).findIndex(want);
    assert.ok(at((n) => n.request === 4) < at((n) => n.answered === 4) && at((n) => n.answered === 4) < at((n) => n.id === 5), JSON.stringify(of(1)));
    for (const server of [2, 3]) assert.ok(of(server).some((n) => n.method === "tools/call"));
    // The turn cut off went on to its end; the other was canceled.
    const stops = ls.filter((l) => l.from === "client" && l.message.method === "session/prompt").map((l) => answerTo(ls, l.message, l.process).result.stopReason);
    assert.deepEqual(stops, ["end_turn", "end_turn", "cancelled", "end_turn", "end_turn", "end_turn"]);
    // Gone after the process ended, the session was closed, and the process
    // was killed, which leaves the stand-in no word of its end.
    assert.deepEqual(m.tool_servers_left.map(({ step, started, running }) => [steps[step - 1].method ?? steps[step - 1].step, started, running]), [["restart", 1, []], ["session/close", 2, []], ["kill", 3, []]]);
    const log = fakeLog(t);
    assert.deepEqual(log.filter((e) => e.start).map((e) => log.some((x) => x.ended === e.pid)), [true, true, false]);
    assert.deepEqual(m.processes.slice(0, 2).map((p) => p.exit.code), [0, 0]);
    assert.notEqual(m.processes[2].exit.code, 0);
    assert.deepEqual([m.skipped, m.denied, m.unanswered], [[], [], []]);
    assertCheap(t);
  } finally {
    delete SCENARIOS.quick;
    t.done();
  }
});

// ---- mode-mid-turn

// Each turn of a run, in order: the commands that asked, its lines from its
// prompt up to the next (or the next process), and where its answer is.
const turnsOf = (ls) => {
  const starts = ls.flatMap((l, i) => (l.message.method === "session/prompt" ? [i] : []));
  return starts.map((from, n) => {
    const own = ls.slice(from, starts[n + 1]).filter((l) => l.process === ls[from].process);
    const at = (want) => own.findIndex((l) => want(l.message, l));
    return { own, at, end: at((m, l) => l.from === "server" && m.id === own[0].message.id && !m.method), asked: own.filter((l) => l.message.method === "session/request_permission").map((l) => l.message.params.toolCall.rawInput.CommandLine) };
  });
};
// Where a turn's change of mode was sent, answered and reported.
const changeIn = ({ own, at }) => {
  const sentAt = at((m) => m.method === "session/set_mode");
  return [sentAt, at((m, l) => l.from === "server" && m.id === own[sentAt].message.id && !m.method), at((m) => m.params?.update?.sessionUpdate === "current_mode_update")];
};
const LONG = "node -e \"setTimeout(() => console.log('done'), 10000)\"";
// The scenario's steps with its waits cut, in this process. The stand-in's
// long command ends as the mode is changed, so nothing rests on their length.
const quickMode = (t, misbehave, steps, env) => {
  SCENARIOS["quick-mode"] = { steps: steps.map((s) => (s.ms ? { ...s, ms: 50 } : s)) };
  return inProcess(t, "quick-mode", { FAKE_AGY_MISBEHAVE: misbehave, ...env }).finally(() => delete SCENARIOS["quick-mode"]);
};

test("mode-mid-turn: to auto while a request waits and while a command runs, out of auto while one runs, and auto on a resumed session; five turns", async () => {
  const t = setup();
  try {
    const { ls, meta: m } = await recorded(t, "mode-mid-turn");
    assert.deepEqual([m.skipped, m.denied, m.unanswered, m.processes.length], [[], [], [], 2]);
    assert.equal(ls.filter((l) => l.message.method === "session/new").length, 1);
    const turns = turnsOf(ls);
    // A mode in force at once: only what came before the change asks, or after it.
    assert.deepEqual(turns.map((x) => x.asked), [["echo one"], [], [LONG], ["echo eight", "echo nine"], []]);
    assert.deepEqual(sent(ls).filter((x) => x.method === "session/set_mode").map((x) => x.params.modeId), ["auto", "default", "auto", "auto", "default", "auto"]);
    // The first request waits through the change and the five seconds after it.
    const [first, , third, fourth] = turns;
    const [changed, answered, reported] = changeIn(first);
    const request = first.at((x) => x.method === "session/request_permission");
    const allowed = first.at((x, l) => l.from === "client" && x.id === first.own[request].message.id);
    assert.ok(request < changed && changed < answered && answered < reported && reported < allowed && allowed < first.end);
    assert.ok(first.own[allowed].t - first.own[changed].t >= 4_900);
    assert.equal(first.own[allowed].message.result.outcome.optionId, "once");
    // The others are sent 1.5 s into the long command, before the next call.
    for (const turn of [third, fourth]) {
      const calls = turn.own.flatMap((l, i) => (l.message.params?.update?.sessionUpdate === "tool_call" ? [i] : []));
      const [at] = changeIn(turn);
      assert.equal(calls.length, 3);
      assert.ok(calls[0] < at && at < calls[1]);
      assert.ok(turn.own[at].t - turn.own[calls[0]].t >= 1_400);
    }
    // The last turn follows a resume and a change of its own.
    assert.deepEqual(methods(ls, 2).filter((x) => x !== "session/set_config_option"), ["initialize", "session/resume", "session/set_mode", "session/prompt"]);
    assertCheap(t);
  } finally {
    t.done();
  }
});

test("mode-mid-turn: a change the server answers and applies only as the turn ends is recorded so, and holds nothing up", async () => {
  const t = setup();
  try {
    const result = await quickMode(t, "mode-waits", SCENARIOS["mode-mid-turn"].steps);
    assert.ok(!result.refused, result.refused);
    const files = written(t);
    const turns = turnsOf(lines(files, "00-quick-mode"));
    assert.deepEqual(turns.map((x) => x.asked), [["echo one", "echo two", "echo three", "echo four"], [], [LONG, "echo six", "echo seven"], [], []]);
    for (const turn of [turns[0], turns[2], turns[3]]) {
      const lastCall = turn.own.findLastIndex((l) => l.message.params?.update?.sessionUpdate === "tool_call_update");
      const [changed, answered, reported] = changeIn(turn);
      assert.ok(changed < lastCall && lastCall < answered && answered < reported && reported < turn.end);
    }
    const { skipped, unanswered } = meta(files, "00-quick-mode");
    assert.deepEqual([skipped, unanswered], [[], []]);
  } finally {
    t.done();
  }
});

test("mode-mid-turn: a waiting request whose command went on by itself is not answered, and the meta file says so", async () => {
  const t = setup();
  try {
    // Until the command has gone on, in place of the five seconds.
    const steps = SCENARIOS["mode-mid-turn"].steps.slice(0, 6).map((s) => (s.ms ? { step: "wait", update: "tool_call_update" } : s));
    const result = await quickMode(t, "mode-takes-back", steps);
    assert.ok(!result.refused, result.refused);
    const files = written(t);
    assert.deepEqual(meta(files, "00-quick-mode").skipped, [{ step: 4, why: "the call echo one went on before its permission request was answered" }]);
    assert.deepEqual(outcomes(t), []);
    assert.deepEqual(turnsOf(lines(files, "00-quick-mode"))[0].asked, ["echo one"]);
  } finally {
    t.done();
  }
});

test("a request's call has gone on once an update after it gives that call, in that process, a status other than pending", () => {
  const update = (toolCallId, status, process = 1) => ({ process, from: "server", message: { method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId, status } } } });
  const request = { process: 1, from: "server", message: { method: "session/request_permission", params: { toolCall: { toolCallId: "a" } } } };
  const goneOn = (before, ...after) => wentOn({ lines: [...before, request, ...after] }, { server: { n: 1 }, message: request.message });
  assert.equal(goneOn([], update("a", "pending"), update("a", "in_progress")), true);
  assert.equal(goneOn([], update("a", "completed")), true);
  assert.equal(goneOn([update("a", "in_progress")], update("a", "pending"), update("b", "completed"), update("a", "completed", 2)), false);
});

for (const [misbehave, noted] of [["mode-refused", []], ["mode-silent", [{ step: 2, method: "session/set_mode" }]]]) {
  test(`${misbehave}: a change during a turn that is refused or never answered does not stop the run`, async () => {
    const t = setup();
    try {
      const result = await quickMode(t, misbehave, SCENARIOS["mode-mid-turn"].steps.slice(0, 6), { ERSA_RECORDER_STANDIN_TURN_MS: String(TURN_MS) });
      assert.ok(!result.refused, result.refused);
      const files = written(t);
      const { unanswered } = meta(files, "00-quick-mode");
      assert.deepEqual(unanswered.map(({ waited_ms: _waited, ...rest }) => rest), noted);
      for (const { waited_ms } of unanswered) assert.ok(waited_ms >= TURN_MS - 100 && waited_ms < TURN_MS + 10_000, String(waited_ms));
      assert.deepEqual(outcomes(t), ["once", "once", "once", "once"]);
    } finally {
      t.done();
    }
  });
}

test("a change during a turn still unanswered when its process ends is noted, and the run goes on", async () => {
  const t = setup();
  try {
    // The turn's end is read before the kill: the list is answered after it.
    const between = [{ step: "wait", update: "usage_update" }, { step: "call", method: "session/list", params: {} }, { step: "kill" }];
    const [asks, waits, change, , answer, turns] = SCENARIOS["mode-mid-turn"].steps;
    const result = await quickMode(t, "mode-silent", [asks, waits, change, answer, ...between, turns]);
    assert.ok(!result.refused, result.refused);
    assert.deepEqual(meta(written(t), "00-quick-mode").unanswered.map((u) => [u.step, u.method]), [[2, "session/set_mode"]]);
  } finally {
    t.done();
  }
});

test("a tool server still running when a step looks is named", async () => {
  const t = setup();
  // A call first, so the server has started before the look.
  SCENARIOS.lingers = { ...SCENARIOS["tool-servers-again"], steps: [SCENARIOS["tool-servers-again"].steps[0], { step: "left" }] };
  try {
    const result = await inProcess(t, "lingers");
    assert.ok(!result.refused, result.refused);
    const [{ ms, ...left }] = meta(written(t), "00-lingers").tool_servers_left;
    assert.deepEqual(left, { step: 1, started: 1, running: [1] });
    assert.ok(ms >= 5000, String(ms));
  } finally {
    delete SCENARIOS.lingers;
    t.done();
  }
});

test("a tool server that outlives a killed process is noted, then ended with the run, whether it finishes or stops", async () => {
  const stop = { step: "rename", by: "stream", session: "0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08", title: "Ersa" };
  for (const more of [[], [stop]]) {
    const t = setup();
    SCENARIOS.outlived = { ...SCENARIOS["tool-servers-again"], secondFolder: true, steps: [SCENARIOS["tool-servers-again"].steps[0], { step: "kill" }, { step: "left" }, ...more] };
    try {
      const result = await inProcess(t, "outlived", { FAKE_AGY_MISBEHAVE: "servers-outlive" });
      assert.equal(result.refused ?? null, more.length ? "the recorder would start a rename of a session the run did not create" : null);
      if (!more.length) assert.deepEqual(meta(written(t), "00-outlived").tool_servers_left.map((x) => x.running), [[1]]);
      const held = fakeLog(t).filter((e) => e.toolServer).map((e) => e.pid);
      assert.equal(held.length, 1);
      assert.deepEqual(await outliving(held), []);
    } finally {
      delete SCENARIOS.outlived;
      t.done();
    }
  }
});

test("the canned tool server asks for its tools to be loaded at once only when told to", () => {
  // As the Claude Code recorders call it: the tools as they are.
  assert.deepEqual(answerMcp({ id: 1, method: "tools/list" }, {}).result.tools, MCP_TOOLS);
  assert.ok(MCP_TOOLS.every((tool) => !("_meta" in tool)));
  const eager = answerMcp({ id: 1, method: "tools/list" }, { alwaysLoad: true }).result.tools;
  assert.deepEqual(eager, MCP_TOOLS.map((tool) => ({ ...tool, _meta: { "antigravity/alwaysLoad": true } })));
});

test("tool-servers: without the connection's own transport, only the process is declared and its prompt is skipped", async () => {
  const t = setup();
  try {
    const r = await record(t, "tool-servers", { FAKE_AGY_WITHOUT: "acp" });
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-tool-servers");
    assert.deepEqual(sent(ls).find((m) => m.method === "session/new").params.mcpServers.map((s) => s.name), ["ersa"]);
    assert.equal(sent(ls).filter((m) => m.method === "session/prompt").length, 1);
    assert.deepEqual(meta(files, "00-tool-servers").skipped.map((s) => s.why), ["$ACP_SERVER has no value"]);
  } finally {
    t.done();
  }
});

test("stops at a tool call over the connection for a tool server the scenario did not declare", async () => {
  const t = setup();
  try {
    const r = await record(t, "turn-and-controls", { FAKE_AGY_MISBEHAVE: "acp-undeclared" });
    assert.equal(r.code, 1);
    assert.deepEqual(r.stderr.trim().split(/\r?\n/), ["stopped, nothing written: a tool server the scenario did not declare (elsewhere)", FIRST_PROMPT]);
    assert.ok(!existsSync(t.out));
  } finally {
    t.done();
  }
});

test("a message's links must name something inside the scratch folder", () => {
  const folder = process.platform === "win32" ? "C:\\temp\\ersa-rec-1" : "/tmp/ersa-rec-1";
  const run = { folder, sessions: new Set(["own"]), toolServers: [] };
  const link = (uri) => guardOutgoing({ id: 1, method: "session/prompt", params: { sessionId: "own", prompt: [{ type: "resource_link", uri, name: "x" }] } }, run);
  const url = (path) => new URL(`file://${process.platform === "win32" ? "/" : ""}${path.replace(/\\/g, "/")}`).href;
  assert.equal(link(url(`${folder}/note.txt`)), null);
  assert.equal(link(url(`${folder}/sub`)), null);
  for (const uri of [url(process.platform === "win32" ? "C:\\Users\\pat\\.ssh\\id_rsa" : "/home/pat/.ssh/id_rsa"), "https://example.com/x", "not a uri"]) {
    assert.equal(link(uri), "a link to something outside the scratch folder", uri);
  }
  const embedded = guardOutgoing({ id: 1, method: "session/prompt", params: { sessionId: "own", prompt: [{ type: "resource", resource: { uri: "https://example.com/x", text: "x" } }] } }, run);
  assert.equal(embedded, "a link to something outside the scratch folder");
});

test("a question's answer fits its form: the scripted choice, else a first option, true, 1; a link-mode question is declined", () => {
  const form = (properties) => ({ mode: "form", message: "?", requestedSchema: { type: "object", properties } });
  assert.deepEqual(answerQuestion(form({ colour: { type: "string", enum: ["Blue", "Red"] } }), "red"), { action: "accept", content: { colour: "Red" } });
  assert.deepEqual(answerQuestion(form({ pick: { oneOf: [{ const: "a", title: "A" }, { const: "b" }] } }), "red"), { action: "accept", content: { pick: "a" } });
  assert.deepEqual(answerQuestion(form({ sure: { type: "boolean" }, n: { type: "integer" }, why: { type: "string" } }), "red"), { action: "accept", content: { sure: true, n: 1, why: "red" } });
  assert.deepEqual(answerQuestion({ mode: "url", url: "https://example.com", message: "?" }, "red"), { action: "decline" });
});

// ---- A prompt that is never answered

// The stand-in that never answers the prompt holding `word`, with the
// recorder's deadline for a prompt shortened: long enough for every other one.
const TURN_MS = 4000;
const silent = (word, misbehave = "never-answers") => ({ FAKE_AGY_MISBEHAVE: misbehave, FAKE_AGY_UNANSWERED_WORD: word, ERSA_RECORDER_STANDIN_TURN_MS: String(TURN_MS) });
const outcomes = (t) => fakeLog(t).filter((e) => e.result?.outcome).map((e) => e.result.outcome.optionId ?? e.result.outcome.outcome);

test("a prompt's deadline is 180 s, and only a stand-in's run takes a shorter one", () => {
  const env = { ERSA_RECORDER_STANDIN_TURN_MS: "50" };
  assert.equal(turnDeadline("agy", env), 180_000);
  assert.equal(turnDeadline("C:\\agy\\agy.exe", env), 180_000);
  assert.equal(turnDeadline(FAKE, env), 50);
  assert.equal(turnDeadline(FAKE, {}), 180_000);
  // A step's own, which a stand-in's run shortens too.
  assert.equal(turnDeadline("agy", env, 300_000), 300_000);
  assert.equal(turnDeadline(FAKE, env, 300_000), 50);
});

test("the prompts that record a silence: a resumed question, a long command, one after each rename, each call of the slow tool, and each turn whose mode is changed", () => {
  const marked = Object.entries(SCENARIOS).flatMap(([name, { steps }]) => steps.filter((s) => s.unanswered !== undefined).map((s) => [name, s.unanswered, s.text.slice(0, 21)]));
  assert.deepEqual(marked, [
    ["resume-and-fork", "record", "Which word did I ask "],
    ["edit-and-long-command", "record", "Run the shell command"],
    ["rename-ways", "record", "Reply with only the w"],
    ["rename-ways", "record", "Reply with only the w"],
    ["tool-servers-again", "record", "With the tools of the"],
    ["tool-servers-again", "record", "With the tools of the"],
    ["mode-mid-turn", "record", "Run these shell comma"],
    ["mode-mid-turn", "record", "Run these shell comma"],
    ["mode-mid-turn", "record", "Run these shell comma"],
  ]);
  assert.match(SCENARIOS["edit-and-long-command"].steps[1].text, /in the background/);
});

for (const [misbehave, answered] of [["never-answers", true], ["never-answers-cancel-ignored", false]]) {
  test(`${misbehave}: the marked prompt is canceled after its deadline, noted in the meta file, and the run goes on`, async () => {
    const t = setup();
    try {
      const { ls, meta: m } = await recorded(t, "resume-and-fork", silent("Which word", misbehave));
      const [{ waited_ms, ...noted }, ...more] = m.unanswered;
      assert.deepEqual([noted, more], [{ step: 3, answered_after_cancel: answered, stop_reason: answered ? "cancelled" : null }, []]);
      assert.ok(waited_ms >= TURN_MS - 100 && waited_ms < TURN_MS + 10_000, String(waited_ms));
      const cancel = ls.find((l) => l.message.method === "session/cancel");
      assert.equal(cancel.process, 2);
      assert.equal(cancel.message.params.sessionId, sent(ls, 1).find((x) => x.method === "session/prompt").params.sessionId);
      // What the server sent is recorded, and the steps after it ran.
      assert.ok(ls.some((l) => l.process === 2 && /Still looking/.test(l.message.params?.update?.content?.text)));
      assert.ok(sent(ls, 3).some((x) => x.method === "session/prompt"));
      // The wait after the cancel is 15 s, then the process is ended.
      const gap = ls.find((l) => l.process === 3).t - cancel.t;
      if (!answered) assert.ok(gap >= 14_900, String(gap));
      else assert.ok(gap < 14_900, String(gap));
    } finally {
      t.done();
    }
  });
}

test("a step's own deadline is the one its turn gets", async () => {
  // Shorter than the usual 180 s here, where the scenarios' is longer.
  SCENARIOS.limited = { steps: [{ step: "prompt", text: "Reply with only the word hello.", unanswered: "record", turnMs: 600, wait: true }] };
  const t = setup();
  try {
    const result = await inProcess(t, "limited", { FAKE_AGY_MISBEHAVE: "never-answers", FAKE_AGY_UNANSWERED_WORD: "hello" });
    assert.ok(!result.refused, result.refused);
    const [{ waited_ms }] = meta(written(t), "00-limited").unanswered;
    assert.ok(waited_ms >= 500 && waited_ms < 10_000, String(waited_ms));
  } finally {
    delete SCENARIOS.limited;
    t.done();
  }
});

test("a process that does not answer the cancel is ended before the next step", async () => {
  SCENARIOS.ends = { steps: [{ step: "prompt", text: "Reply with only the word hello.", unanswered: "record", wait: true }, { step: "start" }] };
  const t = setup();
  try {
    const result = await inProcess(t, "ends", silent("hello", "never-answers-cancel-ignored"));
    assert.ok(!result.refused, result.refused);
    const log = fakeLog(t);
    const [first, second] = log.filter((e) => e.start);
    const ended = log.findIndex((e) => e.ended === first.pid);
    assert.ok(ended !== -1 && ended < log.indexOf(second), JSON.stringify(log.map((e) => e.ended ?? e.method ?? (e.start && "start"))));
  } finally {
    delete SCENARIOS.ends;
    t.done();
  }
});

test("a canceled long command: a request before the turn ends is answered cancelled, one after it as the step says", async () => {
  const { steps } = SCENARIOS["edit-and-long-command"];
  SCENARIOS.shortened = { ...SCENARIOS["edit-and-long-command"], steps: [...steps.slice(0, -1), { step: "wait", ms: 1500 }] };
  const t = setup();
  try {
    const result = await inProcess(t, "shortened", silent("in the background"));
    assert.ok(!result.refused, result.refused);
    const m = meta(written(t), "00-shortened");
    assert.deepEqual(m.unanswered.map((u) => [u.step, u.answered_after_cancel, u.stop_reason]), [[1, true, "cancelled"]]);
    assert.deepEqual(outcomes(t), ["once", "cancelled", "once"]);
  } finally {
    delete SCENARIOS.shortened;
    t.done();
  }
});

test("an unmarked prompt past its deadline stops, writes nothing, and says what had arrived, redacted", async () => {
  const t = setup();
  try {
    const r = await record(t, "turn-and-controls", silent("note.txt"));
    assert.equal(r.code, 1, r.stdout);
    assert.deepEqual(written(t), {});
    const said = r.stderr.split(/\r?\n/);
    assert.equal(said[0], "stopped, nothing written: the deadline passed waiting for the answer to session/prompt");
    assert.match(said[1], /^ {2}during step 1 of 6: prompt /);
    assert.deepEqual(said.slice(2, 6), [
      "  the server sent 4 lines since this step began: 1 session/update tool_call, 1 session/request_permission, 1 session/update tool_call_update, 1 session/update agent_message_chunk",
      "  server requests not answered: none",
      "  the last server lines:",
      '    session/request_permission: tool call "echo ersa", answered allow_once',
    ]);
    assert.equal(said[6], '    session/update tool_call_update: title none, kind none, status "in_progress"');
    const chunk = /^ {4}session\/update agent_message_chunk: (".*")$/.exec(said[7]);
    assert.ok(chunk, said[7]);
    const text = JSON.parse(chunk[1]);
    assert.equal(text.length, 80);
    assert.ok(text.startsWith("Still looking through C:/Users/user\\notes for user@example.com, and then x"), text);
    assert.equal(said[8], "  the last stderr lines:");
    assert.deepEqual(said.slice(9, 13), ['    "stuck 2"', '    "stuck 3"', '    "stuck 4"', '    "stuck 5"']);
    assert.match(said[13], /^ {4}"waiting as .* for user@example\.com \(Example Tier\) in C:\/Users\/user\\\\notes"$/);
    assert.deepEqual(said.slice(14), [""]);
    for (const secret of [...PRIVATE, ...(userInfo().username.length >= 3 ? [`as ${userInfo().username} `] : [])]) assert.ok(!r.stderr.includes(secret), secret);
  } finally {
    t.done();
  }
});

test("a deadline's detail names a permission request left unanswered", async () => {
  SCENARIOS.asks = { steps: [{ step: "prompt", text: "Run the shell command `echo waits`.", answer: "none", wait: true }] };
  const t = setup();
  try {
    const result = await inProcess(t, "asks", { ERSA_RECORDER_STANDIN_TURN_MS: String(TURN_MS) });
    assert.equal(result.refused, "the deadline passed waiting for the answer to session/prompt");
    assert.deepEqual(result.findings.slice(1), [
      "the server sent 2 lines since this step began: 1 session/update tool_call, 1 session/request_permission",
      "server requests not answered: session/request_permission",
      "the last server lines:",
      // The last line of the opening.
      "  answer to session/set_config_option",
      '  session/update tool_call: title "echo waits", kind "execute", status "pending"',
      '  session/request_permission: tool call "echo waits", not answered',
      "no stderr line",
    ]);
  } finally {
    delete SCENARIOS.asks;
    t.done();
  }
});

// ---- Attachments as the adapter sends them, history from another folder, and
// resumes

test("attachment-shapes: a folder's address ending in / and an escaped file's with no mimeType, with a message and then with a picture and none", async () => {
  const t = setup();
  try {
    const { ls, meta: m } = await recorded(t, "attachment-shapes");
    const [a, b] = promptsOf(ls);
    assert.deepEqual(a.map((x) => x.type), ["text", "resource_link", "resource_link"]);
    assert.equal(a[0].text, "Describe each thing attached here in one short line.");
    assert.deepEqual(b.map((x) => x.type), ["resource_link", "resource_link", "image"]);
    assert.deepEqual(b.slice(0, 2), a.slice(1));
    assert.equal(b[2].mimeType, "image/png");
    // As the server received them: no key but these, so no mimeType.
    const [folder, file] = fakeLog(t).find((e) => e.method === "session/prompt").params.prompt.slice(1);
    assert.deepEqual([Object.keys(folder), Object.keys(file)], [["type", "uri", "name"], ["type", "uri", "name"]]);
    assert.deepEqual([folder.name, file.name], ["sub", "café notes.txt"]);
    assert.match(folder.uri, /^file:\/\/\/.*ersa-rec-[^/]+\/sub\/$/);
    assert.match(file.uri, /^file:\/\/\/.*ersa-rec-[^/]+\/caf%C3%A9%20notes\.txt$/);
    // Both were there for the server to read, at both prompts.
    assert.deepEqual(fakeLog(t).filter((e) => e.link).map((e) => e.exists), [true, true, true, true]);
    assert.deepEqual(SCENARIOS["attachment-shapes"].files["sub/inner.txt"], "A note in a subfolder.\n");
    assert.deepEqual(SCENARIOS["attachment-shapes"].steps.map((s) => s.answer), ["allow_once", "allow_once"]);
    assert.deepEqual([m.skipped, m.denied], [[], []]);
    assertCheap(t);
  } finally {
    t.done();
  }
});

test("attachment-shapes: a call naming a link by the address the run sent passes", async () => {
  const t = setup();
  try {
    const { ls, meta: m } = await recorded(t, "attachment-shapes", { FAKE_AGY_MISBEHAVE: "reads-links" });
    assert.equal(ls.filter((l) => l.message.params?.update?.sessionUpdate === "tool_call").length, 4);
    assert.deepEqual(m.denied, []);
  } finally {
    t.done();
  }
});

test("an address the run linked is no %NAME% variable; any other %NAME% still is", () => {
  const folder = process.platform === "win32" ? "C:\\temp\\ersa-rec-1" : "/tmp/ersa-rec-1";
  const uri = pathToFileURL(join(folder, "café notes.txt")).href;
  const run = { folder, sessions: new Set(["own"]), toolServers: [], asked: new Set(), links: new Set([uri]) };
  const call = (Uri, r = run) => guardIncoming({ method: "session/update", params: { sessionId: "own", update: { sessionUpdate: "tool_call", rawInput: { Uri } } } }, r);
  const refused = "a tool call that ran with a location outside the scratch folder";
  assert.equal(call(uri), null);
  // An address the run did not link, and a variable beside one it did.
  assert.equal(call(uri, { ...run, links: new Set() }), refused);
  for (const Uri of [pathToFileURL(join(folder, "né e.txt")).href, `${uri}/%TEMP%`, "%USERPROFILE%\\x", `${uri} $HOME`]) assert.equal(call(Uri), refused, Uri);
});

// A process's methods after its `initialize`, for each of the three.
const after = (ls, process) => methods(ls, process).slice(1);

test("history-elsewhere: a load from a second folder, then again with the session's folder removed, listed before and after each", async () => {
  const t = setup();
  try {
    const { ls, meta: m } = await recorded(t, "history-elsewhere");
    const loaded = ["session/list", "session/load", "session/list"];
    assert.deepEqual([after(ls, 2), after(ls, 3)], [loaded, loaded]);
    const starts = fakeLog(t).filter((e) => e.start);
    const [x, y] = [starts[0].cwd, starts[1].cwd];
    assert.notEqual(x, y);
    assert.equal(starts[2].cwd, y);
    // Both loads name the first folder; it is there at the first only.
    assert.deepEqual(fakeLog(t).filter((e) => e.opened).map((e) => [e.opened, e.cwd, e.exists]), [["session/load", x, true], ["session/load", x, false]]);
    // The first process was gone before the second started, and the second
    // before the folder was removed.
    const log = fakeLog(t);
    assert.ok(log.findIndex((e) => e.ended === starts[1].pid) < log.indexOf(log.filter((e) => e.start)[2]));
    const own = answerTo(ls, sent(ls, 1).find((q) => q.method === "session/new")).result.sessionId;
    for (const process of [2, 3]) for (const q of sent(ls, process).filter((q) => q.method === "session/list")) assert.deepEqual(answerTo(ls, q, process).result.sessions.map((s) => s.sessionId), [own]);
    // No setting changes after a load, so `updatedAt` shows the load alone.
    assert.deepEqual(m.skipped.map((s) => s.why), Array(2).fill("the model and level are left as answered, so updatedAt shows the load alone"));
    assert.deepEqual(m.unanswered, []);
    assert.equal(fakeLog(t).filter((e) => e.prompted).length, 1);
    assertCheap(t);
    assert.deepEqual(readdirSync(t.temp), []);
  } finally {
    t.done();
  }
});

test("history-elsewhere: a refused load is noted and the run goes on; a folder a load makes again is still removed", async () => {
  for (const misbehave of ["load-gone", "load-remakes"]) {
    const t = setup();
    try {
      const { ls, meta: m } = await recorded(t, "history-elsewhere", { FAKE_AGY_MISBEHAVE: misbehave });
      assert.equal(after(ls, 3).at(-1), "session/list");
      if (misbehave === "load-gone") assert.ok(m.skipped.some((s) => s.why === "the server answered it with an error: The session's folder is gone"));
      assert.deepEqual(readdirSync(t.temp), []);
    } finally {
      t.done();
    }
  }
});

test("history-elsewhere --keep keeps the second folder, and says nothing of the first, which it removed", async () => {
  const t = setup();
  try {
    const r = await run(t, ["history-elsewhere", "--out", t.out, "--quiet-ms", "50", "--keep"], { ...sealed(t), ERSA_AGY: FAKE });
    assert.equal(r.code, 0, r.stderr);
    const kept = [...r.stdout.matchAll(/kept the scratch folder (.*)/g)].map((k) => k[1].trim());
    assert.equal(kept.length, 1);
    assert.equal(kept[0], fakeLog(t).filter((e) => e.start)[1].cwd);
  } finally {
    t.done();
  }
});

// `name` with every recorded silence's wait cut to `ms`, under `shortened`.
async function withShortWaits(name, ms, body) {
  const { steps } = SCENARIOS[name];
  SCENARIOS.shortened = { ...SCENARIOS[name], steps: steps.map((s) => (s.recordSilence ? { ...s, recordSilence: ms } : s)) };
  try {
    await body();
  } finally {
    delete SCENARIOS.shortened;
  }
}

test("a load is waited for 180 s and a resume of an unknown session 90 s", () => {
  const waits = (name) => SCENARIOS[name].steps.filter((s) => s.recordSilence).map((s) => [s.method, s.recordSilence]);
  assert.deepEqual(waits("history-elsewhere"), [["session/load", 180_000], ["session/load", 180_000]]);
  assert.deepEqual(waits("resume-shapes"), [["session/resume", 90_000]]);
});

test("history-elsewhere: a load never answered is noted with its wait, and the run goes on", async () => {
  await withShortWaits("history-elsewhere", 600, async () => {
    const t = setup();
    try {
      const result = await inProcess(t, "shortened", { FAKE_AGY_MISBEHAVE: "load-silent" });
      assert.ok(!result.refused, result.refused);
      const m = meta(written(t), "00-shortened");
      assert.deepEqual(m.unanswered.map(({ waited_ms: _ms, ...rest }) => rest), [{ step: 3, method: "session/load" }, { step: 8, method: "session/load" }]);
      for (const { waited_ms } of m.unanswered) assert.ok(waited_ms >= 500 && waited_ms < 10_000, String(waited_ms));
      assert.equal(after(lines(written(t), "00-shortened"), 3).at(-1), "session/list");
    } finally {
      t.done();
    }
  });
});

test("resume-shapes: a plan-mode session resumed, then a resume of an id of no one's, its refusal recorded", async () => {
  const t = setup();
  try {
    const { ls, meta: m } = await recorded(t, "resume-shapes");
    const cheapen = ["session/set_config_option", "session/set_config_option"];
    assert.deepEqual(methods(ls, 1), [...OPENING, "session/set_mode", "session/prompt"]);
    assert.deepEqual(after(ls, 2), ["session/resume", ...cheapen]);
    assert.deepEqual(after(ls, 3), ["session/resume"]);
    assert.equal(answerTo(ls, sent(ls, 2).find((q) => q.method === "session/resume"), 2).result.modes.currentModeId, "default");
    const own = answerTo(ls, sent(ls, 1).find((q) => q.method === "session/new")).result.sessionId;
    const asked = sent(ls, 3).find((q) => q.method === "session/resume");
    assert.match(asked.params.sessionId, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    assert.notEqual(asked.params.sessionId, own);
    assert.equal(answerTo(ls, asked, 3).error.message, "Session not found");
    assert.deepEqual(m.skipped.map((s) => s.why), ["the server answered it with an error: Session not found"]);
    assert.deepEqual(m.unanswered, []);
    assertCheap(t);
  } finally {
    t.done();
  }
});

test("resume-shapes: an unknown session's resume that gets no answer, ends the server, or is accepted is recorded", async () => {
  await withShortWaits("resume-shapes", 1500, async () => {
    for (const misbehave of ["resume-silent", "resume-exits", "resume-accepts"]) {
      const t = setup();
      try {
        const result = await inProcess(t, "shortened", { FAKE_AGY_MISBEHAVE: misbehave });
        assert.ok(!result.refused, `${misbehave}: ${result.refused}`);
        const files = written(t);
        const m = meta(files, "00-shortened");
        const noted = m.unanswered.map(({ waited_ms: _ms, ...rest }) => rest);
        if (misbehave === "resume-silent") assert.deepEqual(noted, [{ step: 5, method: "session/resume" }]);
        if (misbehave === "resume-exits") {
          assert.deepEqual(noted, [{ step: 5, method: "session/resume", exited: true }]);
          assert.equal(m.processes[2].exit.code, 3);
        }
        if (misbehave === "resume-accepts") {
          assert.deepEqual(noted, []);
          const ls = lines(files, "00-shortened");
          assert.ok(ls.some((l) => l.process === 3 && l.message.params?.update?.sessionUpdate === "available_commands_update"));
          // Accepted or not, it is never set or prompted.
          assert.deepEqual(after(ls, 3), ["session/resume"]);
        }
      } finally {
        t.done();
      }
    }
  });
});

test("an id of no one's may be resumed and nothing else; once asked for, its updates pass and its requests do not", () => {
  const folder = process.platform === "win32" ? "C:\\temp\\ersa-rec-1" : "/tmp/ersa-rec-1";
  const [own, unknown] = ["own", "f0f0f0f0-1111-4222-8333-444444444444"];
  const run = { folder, sessions: new Set([own]), unknown, toolServers: [], asked: new Set() };
  const out = (method, sessionId = unknown) => guardOutgoing({ id: 1, method, params: { sessionId, cwd: folder, mcpServers: [] } }, run);
  assert.equal(out("session/resume"), null);
  assert.equal(out("session/resume", "another"), "a session the run did not create");
  for (const method of ["session/load", "session/fork", "session/delete", "session/set_title", "session/close", "session/prompt", "session/set_mode", "session/set_config_option", "session/cancel"]) assert.equal(out(method), "a session the run did not create", method);
  assert.equal(guardCommand(["conversations", "clean", "--yes", unknown], run), "a deletion of a session the run did not create");
  const incoming = (method, extra, r) => guardIncoming({ method, params: { sessionId: unknown, ...extra } }, r);
  const update = { update: { sessionUpdate: "available_commands_update" } };
  assert.equal(incoming("session/update", update, run), NOT_OWN);
  const sentRun = { ...run, unknownSent: true };
  assert.equal(incoming("session/update", update, sentRun), null);
  assert.equal(incoming("session/request_permission", { toolCall: {} }, sentRun), NOT_OWN);
  assert.equal(incoming("elicitation/create", {}, sentRun), NOT_OWN);
  // A call it reports is checked like any.
  assert.equal(incoming("session/update", { update: { sessionUpdate: "tool_call", locations: [{ path: "/C:/Users/pat.owner/x" }] } }, sentRun), "a tool call that ran with a location outside the scratch folder");
});

