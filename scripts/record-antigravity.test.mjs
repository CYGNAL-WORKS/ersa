// Tests for record-antigravity.mjs against a stand-in server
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

import { SCENARIOS, WORD, cheapestModel, guardOutgoing } from "./record-antigravity.mjs";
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
  const t = { root, bin: join(root, "bin"), temp: join(root, "temp"), home: join(root, "home"), out: join(root, "out"), log: join(root, "fake.jsonl") };
  for (const d of [t.bin, t.temp, t.home]) mkdirSync(d);
  t.done = () => rmSync(root, { recursive: true, force: true });
  return t;
}

// The environment with no PATH of the test's own and no word.
function sealed(t) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^path$/i.test(key) || key === WORD.variable || key === "ERSA_AGY") delete env[key];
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
const record = (t, scenario, extra = {}) => run(t, [scenario, "--out", t.out, "--quiet-ms", "50"], { ...sealed(t), ERSA_AGY: FAKE, FAKE_AGY_LOG: t.log, ...extra });

// Every file the run wrote, by its path under --out.
function written(t) {
  const files = {};
  const walk = (dir, prefix) => {
    for (const f of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      if (f.isDirectory()) walk(join(dir, f.name), `${prefix}${f.name}/`);
      else files[prefix + f.name] = readFileSync(join(dir, f.name), "utf8");
    }
  };
  walk(t.out, "");
  return files;
}
const lines = (files, stem) => files[`${stem}.jsonl`].trim().split("\n").map((l) => JSON.parse(l));
const meta = (files, stem) => JSON.parse(files[`${stem}.meta.json`]);
const sent = (ls) => ls.filter((l) => l.from === "client").map((l) => l.message);
const fakeLog = (t) => (existsSync(t.log) ? readFileSync(t.log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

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

test("the opening: initialize, a new session in the scratch folder, the cheapest model; both directions with timings", async () => {
  const t = setup();
  try {
    const r = await record(t, "opening");
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    assert.deepEqual(Object.keys(files).sort(), ["00-opening.jsonl", "00-opening.meta.json"]);
    const ls = lines(files, "00-opening");
    assert.deepEqual(sent(ls).map((m) => m.method), ["initialize", "session/new", "session/set_model"]);
    assert.equal(sent(ls)[0].params.protocolVersion, 1);
    assert.deepEqual(sent(ls)[1].params.mcpServers, []);
    assert.equal(sent(ls)[2].params.modelId, "gemini-flash-lite");
    assert.ok(ls.some((l) => l.from === "server" && l.message.params?.update?.sessionUpdate === "available_commands_update"));
    for (const l of ls) assert.ok(Number.isInteger(l.t) && l.process === 1 && ["client", "server"].includes(l.from));
    const m = meta(files, "00-opening");
    assert.deepEqual([m.cli, m.args, m.version, m.scenario, m.model, m.dropped_list_entries], ["agy", ["acp"], "9.8.7", "opening", "gemini-flash-lite", 0]);
    assert.equal(m.processes.length, 1);
    // The scratch folder was removed.
    assert.deepEqual(readdirSync(t.temp), []);
  } finally {
    t.done();
  }
});

test("permission: the first request allowed once, the second denied once", async () => {
  const t = setup();
  try {
    const r = await record(t, "permission");
    assert.equal(r.code, 0, r.stderr);
    const ls = lines(written(t), "00-permission");
    const answers = sent(ls).filter((m) => m.method === undefined).map((m) => m.result.outcome);
    assert.deepEqual(answers, [
      { outcome: "selected", optionId: "proceed_once" },
      { outcome: "selected", optionId: "cancel" },
    ]);
    assert.equal(sent(ls).filter((m) => m.method === "session/prompt").length, 2);
  } finally {
    t.done();
  }
});

test("steer: a second message sent while the first turn streams, both answered", async () => {
  const t = setup();
  try {
    const r = await record(t, "steer");
    assert.equal(r.code, 0, r.stderr);
    const ls = lines(written(t), "00-steer");
    const prompts = ls.filter((l) => l.from === "client" && l.message.method === "session/prompt");
    assert.equal(prompts.length, 2);
    // The second went before the first was answered.
    const firstAnswer = ls.findIndex((l) => l.from === "server" && l.message.id === prompts[0].message.id);
    assert.ok(ls.indexOf(prompts[1]) < firstAnswer);
    assert.ok(ls.some((l) => l.from === "server" && l.message.id === prompts[1].message.id));
  } finally {
    t.done();
  }
});

test("cancel: the turn under way cancelled, and its answer recorded", async () => {
  const t = setup();
  try {
    const r = await record(t, "cancel");
    assert.equal(r.code, 0, r.stderr);
    const ls = lines(written(t), "00-cancel");
    const cancel = ls.findIndex((l) => l.from === "client" && l.message.method === "session/cancel");
    assert.ok(cancel > 0);
    const prompt = ls.find((l) => l.from === "client" && l.message.method === "session/prompt");
    assert.deepEqual(ls.find((l) => l.from === "server" && l.message.id === prompt.message.id).message.result, { stopReason: "cancelled" });
  } finally {
    t.done();
  }
});

test("load: the session loaded in a second process, which replays it", async () => {
  const t = setup();
  try {
    const r = await record(t, "load");
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-load");
    const own = sent(ls).find((m) => m.method === "session/set_model").params.sessionId;
    const second = ls.filter((l) => l.process === 2 && l.from === "client").map((l) => l.message);
    assert.deepEqual(second.map((m) => m.method), ["initialize", "session/load"]);
    assert.equal(second[1].params.sessionId, own);
    assert.ok(ls.some((l) => l.process === 2 && l.message.params?.update?.sessionUpdate === "user_message_chunk"));
    assert.equal(meta(files, "00-load").processes.length, 2);
  } finally {
    t.done();
  }
});

test("list: another folder's session dropped and counted; no email, home folder, tier or user name reaches a file", async () => {
  const t = setup();
  try {
    // Keys the server's process must not inherit.
    const r = await record(t, "list", { GEMINI_API_KEY: "k", GOOGLE_APPLICATION_CREDENTIALS: "c", SOME_TOKEN: "x" });
    assert.equal(r.code, 0, r.stderr);
    const files = written(t);
    const ls = lines(files, "00-list");
    const own = sent(ls).find((m) => m.method === "session/set_model").params.sessionId;
    const list = sent(ls).find((m) => m.method === "session/list");
    const answer = ls.find((l) => l.from === "server" && l.message.id === list.id);
    assert.deepEqual(answer.message.result.sessions.map((s) => s.sessionId), [own]);
    const m = meta(files, "00-list");
    assert.equal(m.dropped_list_entries, 1);
    // Named, never with their values.
    for (const key of ["GEMINI_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "SOME_TOKEN"]) assert.ok(m.env_removed.includes(key), key);
    // The tier keeps its shape, with placeholders.
    const init = ls.find((l) => l.from === "server" && l.message.result?.agentInfo);
    assert.deepEqual(init.message.result.agentCapabilities._meta.antigravity.userTier, { id: "Example Tier", name: "Example Tier" });
    const user = userInfo().username;
    for (const [file, text] of Object.entries(files)) {
      for (const s of [...PRIVATE, ...(user.length >= 3 ? [user] : [])]) assert.ok(!text.toLowerCase().includes(s.toLowerCase()), `${file} carries ${s}`);
    }
    const started = fakeLog(t).find((e) => e.start);
    for (const key of ["GEMINI_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "SOME_TOKEN", WORD.variable]) assert.ok(!started.env.includes(key), key);
    assert.deepEqual(started.args, ["acp"]);
  } finally {
    t.done();
  }
});

// ---- The guard: a stopped run writes nothing

for (const [misbehave, reason] of [
  ["foreign-session", "a message for a session the run did not create"],
  ["tool-server", "a tool call of a tool server the scenario did not declare (elsewhere)"],
  ["outside", "a tool call on a path outside the scratch folder"],
]) {
  test(`stops at ${reason}, and writes nothing`, async () => {
    const t = setup();
    try {
      const r = await record(t, "permission", { FAKE_AGY_MISBEHAVE: misbehave });
      assert.equal(r.code, 1);
      assert.equal(r.stderr.trim(), `stopped, nothing written: ${reason}`);
      assert.ok(!existsSync(t.out));
      // Nothing more was sent after the stop's cause: no answer allowed it.
      assert.ok(!fakeLog(t).some((e) => e.result?.outcome?.optionId === "proceed_once"));
    } finally {
      t.done();
    }
  });
}

test("stops when the session starts in a mode other than the default, before any prompt", async () => {
  const t = setup();
  try {
    const r = await record(t, "permission", { FAKE_AGY_MODE: "auto" });
    assert.equal(r.code, 1);
    assert.equal(r.stderr.trim(), "stopped, nothing written: the session started in the mode auto, not the default");
    assert.ok(!fakeLog(t).some((e) => e.method === "session/prompt"));
    assert.ok(!existsSync(t.out));
  } finally {
    t.done();
  }
});

test("the guard refuses to send a sign-in, a key sign-in, a sign-out, another session or folder, or an undeclared tool server", () => {
  const run = { folder: "C:\\temp\\ersa-rec-1", sessions: new Set(["own"]), toolServers: [], authMethods: [{ id: "google", name: "Sign in with Google" }, { id: "gemini", name: "Use a Gemini API key" }, { id: "env", type: "env_var" }] };
  const refusal = (method, params) => guardOutgoing({ id: 1, method, params }, run);
  assert.equal(refusal("authenticate", { methodId: "google" }), "a sign-in");
  assert.equal(refusal("authenticate", { methodId: "gemini" }), "a sign-in method that takes a key");
  assert.equal(refusal("authenticate", { methodId: "env" }), "a sign-in method that takes a key");
  assert.equal(refusal("authenticate", { methodId: "api-key" }), "a sign-in method that takes a key");
  assert.equal(refusal("logout", {}), "a sign-out");
  assert.equal(refusal("session/delete", { sessionId: "own" }), "a method the recorder does not send (session/delete)");
  assert.equal(refusal("session/prompt", { sessionId: "theirs", prompt: [] }), "a session the run did not create");
  assert.equal(refusal("session/load", { sessionId: "theirs", cwd: run.folder, mcpServers: [] }), "a session the run did not create");
  assert.equal(refusal("session/list", { cwd: "C:\\Users\\pat.owner" }), "a folder other than the run's scratch folder");
  assert.equal(refusal("session/new", { cwd: run.folder, mcpServers: [{ name: "x", command: "x", args: [], env: [] }] }), "a tool server the scenario did not declare");
  assert.equal(refusal("session/new", { cwd: "/C:/temp/ersa-rec-1", mcpServers: [] }), process.platform === "win32" ? null : "a folder other than the run's scratch folder");
  assert.equal(refusal("session/prompt", { sessionId: "own", prompt: [] }), null);
});

test("the cheapest model: the one named if offered, else flash lite, else flash, else none", () => {
  const models = (...ids) => ({ availableModels: ids.map((modelId) => ({ modelId, name: modelId })) });
  assert.equal(cheapestModel(models("pro", "x-flash", "x-flash-lite"), undefined), "x-flash-lite");
  assert.equal(cheapestModel(models("pro", "x-flash"), undefined), "x-flash");
  assert.equal(cheapestModel(models("pro"), undefined), null);
  assert.equal(cheapestModel(models("pro", "x-flash"), "pro"), "pro");
  assert.equal(cheapestModel(models("pro"), "missing"), null);
  assert.equal(cheapestModel(undefined, undefined), null);
});
