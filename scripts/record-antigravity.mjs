#!/usr/bin/env node
// Records Antigravity's Agent Client Protocol server (`agy acp`, newline-
// delimited JSON-RPC on stdio) playing one named scenario, as a protocol
// fixture for PROTO-ANTIGRAVITY-ACP (ADR 0055).
//
//   node scripts/record-antigravity.mjs <scenario> [--model <id>] [--out <dir>] [--keep] [--quiet-ms <ms>]
//
// A scenario is a scripted exchange (SCENARIOS, below) against one server
// process, or two for `load`, in a new scratch folder: the opening
// (`initialize`, `session/new`, the cheapest model), then its steps. Writes,
// under --out or else docs/briefs/protocol/fixtures/antigravity/<version>/:
//   <NN>-<scenario>.jsonl       every message both ways: { t, process, from, message }
//   <NN>-<scenario>.meta.json   the command line, the variables removed, the
//                               steps, the model, each process's exit and
//                               stderr, and the session list entries dropped
// The version is the one the server names in its `initialize` answer.
//
// The owner's word. The installed `agy` starts only when the owner set
// ERSA_OWNER_ALLOWS_REAL_ANTIGRAVITY to exactly 1 for the run; ERSA_AGY names
// a `.mjs` stand-in to run instead, which needs no word. The word is asked
// for before anything else, so a run without it starts nothing and makes
// nothing.
//
// The guard. A run is stopped, and writes nothing, when it would reach
// outside its scratch folder (guardOutgoing, guardIncoming). A tool call that
// asks no permission has run by the time the server reports it: the guard
// then stops the run and its writing, not the call. It stops at a method it
// does not send (a sign-in, a sign-in method that takes a key, a sign-out
// among them), a session it did not create, a folder other than its own, a
// tool call on a path outside its folder or of a tool server the scenario
// did not declare, or a permission request it did not expect. The server's
// process gets this one's variables less the word and less every key, token
// or credential, so no sign-in by key rides in on the environment.
//
// Redaction. Every value under a key naming a tier or subscription becomes a
// placeholder of its type; a session list keeps only the run's own sessions
// and the meta file counts the entries dropped; then the shared redaction
// and its checks (scripts/redact.mjs, writeRecording) run on every file.
//
// A real run leaves each session it made in the owner's Antigravity
// history: the server offers no way to delete one that the recorder knows of.

import { mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { nextFixtureNumber, writeRecording } from "./redact.mjs";
import { eachLine, keepFolder, ownerWordRefusal, scratchFolder, startProcess, stopTree, within } from "./recorder-process.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

// ---- The owner's word

export const WORD = {
  variable: "ERSA_OWNER_ALLOWS_REAL_ANTIGRAVITY",
  refusal:
    "not run: this starts the real Antigravity CLI, which runs only on the owner's word: ERSA_OWNER_ALLOWS_REAL_ANTIGRAVITY=1, set by him for one run. A stand-in named in ERSA_AGY (a .mjs script) needs no word.",
};
// The CLI the recorder names: ERSA_AGY, else `agy` on PATH.
export const namedAgy = () => process.env.ERSA_AGY || "agy";

// ---- Scenarios

// A step of a scenario. `turn` sends a prompt and waits for its answer;
// `send` sends one and goes on; `until` waits for a session update of a kind;
// `cancel` cancels the turn under way; `turns` waits for every prompt owed an
// answer; `load` ends the process and loads the session in a second one;
// `list` asks for the folder's sessions. A permission the prompt is expected
// to ask is `{ expect, answer }`: the tool call must match `expect`, and the
// option of kind `answer` is chosen.
const turn = (text, permission) => ({ step: "turn", text, ...(permission && { permission }) });
const send = (text) => ({ step: "send", text });
const until = (update) => ({ step: "until", update });
const step = (name) => ({ step: name });

const COUNT = "Count from 1 to 40, one number per line, with a short word after each number.";
const HELLO = "Reply with only the word hello.";
const runEcho = (word) => `Run the shell command \`echo ${word}\` and tell me what it printed.`;

// Each scenario: its steps after the opening, and the tool servers it
// declares (none yet). A new scenario is one more entry.
export const SCENARIOS = {
  opening: { steps: [] },
  permission: {
    steps: [turn(runEcho("ersa-allowed"), { expect: "echo ersa-allowed", answer: "allow_once" }), turn(runEcho("ersa-denied"), { expect: "echo ersa-denied", answer: "reject_once" })],
  },
  steer: { steps: [send(COUNT), until("agent_message_chunk"), send("Stop counting now and reply with only the word done."), step("turns")] },
  cancel: { steps: [send(COUNT), until("agent_message_chunk"), step("cancel"), step("turns")] },
  load: { steps: [turn(HELLO), step("load")] },
  list: { steps: [turn(HELLO), step("list")] },
};

// How long a run waits, in milliseconds.
const DEADLINE = { response: 60_000, turn: 180_000, until: 120_000, run: 600_000, quietCap: 15_000, exitGrace: 10_000 };

// ---- The guard

// The methods a run sends. Anything else is refused before it is written.
const METHODS = new Set(["initialize", "session/new", "session/set_model", "session/prompt", "session/cancel", "session/load", "session/list"]);

// A path in the forms the server writes (`C:\x`, `/C:/x`), comparable.
const normal = (path) => {
  const p = String(path).replace(/\\/g, "/").replace(/^\/([A-Za-z]:)/, "$1").replace(/\/+$/, "");
  return process.platform === "win32" ? p.toLowerCase() : p;
};
const inside = (path, folder) => {
  const p = normal(isAbsolute(String(path)) || /^\/[A-Za-z]:/.test(String(path)) ? path : resolve(folder, String(path)));
  const f = normal(folder);
  return p === f || p.startsWith(f + "/");
};

// What a tool call names as its tool server, if anything: `mcp__<server>__`
// or `(<server> MCP Server)` in its title, id or `_meta`.
function toolServerOf(toolCall) {
  const text = JSON.stringify([toolCall?.title, toolCall?.toolCallId, toolCall?._meta]);
  return /mcp__([A-Za-z0-9_-]+?)__/.exec(text)?.[1] ?? /\(([^()"]+?) MCP Server\)/i.exec(text)?.[1] ?? null;
}

// Why a tool call (an update's or a permission request's) reaches outside
// the run, or null.
function toolCallRefusal(toolCall, run) {
  for (const { path } of toolCall?.locations ?? []) {
    if (!inside(path, run.folder)) return "a tool call on a path outside the scratch folder";
  }
  const server = toolServerOf(toolCall);
  if (server && !run.toolServers.some((s) => s.name === server)) return `a tool call of a tool server the scenario did not declare (${server})`;
  return null;
}

// Why the run may not send `message`, or null. `run` holds the scratch
// folder, the sessions it created, the tool servers it declared and the
// sign-in methods the server listed.
export function guardOutgoing(message, run) {
  const { method, params = {} } = message;
  if (method === undefined) return null; // an answer to the server
  if (method === "authenticate") {
    const listed = run.authMethods?.find((m) => m.id === params.methodId);
    const takesKey = /key/i.test(String(params.methodId)) || /key/i.test(JSON.stringify(listed ?? {})) || listed?.type === "env_var";
    return takesKey ? "a sign-in method that takes a key" : "a sign-in";
  }
  if (/log.?out|sign.?out/i.test(method)) return "a sign-out";
  if (!METHODS.has(method)) return `a method the recorder does not send (${method})`;
  if (params.sessionId !== undefined && !run.sessions.has(params.sessionId)) return "a session the run did not create";
  if (params.cwd !== undefined && normal(params.cwd) !== normal(run.folder)) return "a folder other than the run's scratch folder";
  if (params.mcpServers !== undefined && JSON.stringify(params.mcpServers) !== JSON.stringify(run.toolServers)) return "a tool server the scenario did not declare";
  return null;
}

// Why a message from the server stops the run, or null.
export function guardIncoming(message, run) {
  const { method, params = {} } = message;
  if (method !== "session/update" && method !== "session/request_permission") return null;
  if (!run.sessions.has(params.sessionId)) return "a message for a session the run did not create";
  const toolCall = method === "session/request_permission" ? params.toolCall : /^tool_call/.test(params.update?.sessionUpdate ?? "") ? params.update : null;
  return toolCall ? toolCallRefusal(toolCall, run) : null;
}

// ---- Redaction this backend adds

const TIER = "Example Tier";
// `value` with every value under a key naming a tier or subscription made a
// placeholder of its type, deep, so its shape stays.
export function redactTiers(value, under = false) {
  if (Array.isArray(value)) return value.map((v) => redactTiers(v, under));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactTiers(v, under || /tier|subscription/i.test(k))]));
  if (!under) return value;
  return typeof value === "string" ? TIER : typeof value === "number" ? 0 : value;
}

// ---- A run

class Stop extends Error {}

// One server process: its requests, notifications and waits. `run` collects
// every line both ways.
function startServer(run, n) {
  const child = startProcess(run.agy, ["acp"], WORD, { cwd: run.folder, env: run.env });
  const server = { n, child, stderr: [], pending: new Map(), waits: new Set(), owed: new Set(), nextId: 0 };
  server.exited = new Promise((resolve) => {
    child.on("error", (error) => resolve({ code: null, signal: `spawn error: ${error.code ?? error.message}` }));
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });
  server.exited.then(() => {
    server.closed = true;
    for (const w of [...server.waits]) w.done(null);
  });

  const record = (from, message) => run.lines.push({ t: Date.now() - run.started, process: n, from, message });
  server.write = (message) => {
    const refusal = guardOutgoing(message, run);
    // Refused before a byte of it reaches the server.
    if (refusal) return run.stop(`the recorder would send ${refusal}`);
    const full = { jsonrpc: "2.0", ...message };
    record("client", full);
    child.stdin.write(JSON.stringify(full) + "\n");
  };
  // A request, answered with its response, or a stop after `ms`.
  server.request = (method, params, ms = DEADLINE.response) => {
    const id = server.nextId++;
    const answer = new Promise((resolve) => server.pending.set(id, resolve));
    server.write({ id, method, params });
    return server.wait(answer, ms, `the answer to ${method}`);
  };
  server.notify = (method, params) => server.write({ method, params });
  // `promise`'s value, or a stop when the run is stopped, the process ends,
  // or `ms` passes.
  server.wait = async (promise, ms, what) => {
    const value = await within(Promise.race([promise, run.stopped, server.exited.then(() => null)]), ms);
    if (run.refused) throw new Stop(run.refused);
    if (value === null || value === undefined) run.stop(server.closed ? `the server ended while the recorder waited for ${what}` : `the deadline passed waiting for ${what}`);
    if (run.refused) throw new Stop(run.refused);
    return value;
  };
  // The next server message `want` accepts.
  server.next = (want, ms, what) => {
    let wait;
    const seen = new Promise((resolve) => {
      wait = { want, done: (m) => (server.waits.delete(wait), resolve(m)) };
      server.waits.add(wait);
    });
    return server.wait(seen, ms, what);
  };

  const onMessage = (message) => {
    record("server", message);
    const refusal = guardIncoming(message, run);
    if (refusal) return run.stop(refusal);
    if (message.method === undefined && server.pending.has(message.id)) {
      server.pending.get(message.id)(message);
      server.pending.delete(message.id);
    } else if (message.method === "session/request_permission") {
      answerPermission(server, message, run);
    } else if (message.method !== undefined && message.id !== undefined) {
      // A request the recorder does not serve: answered with an error, which
      // reaches nothing, and recorded.
      server.write({ id: message.id, error: { code: -32601, message: "not offered by this client" } });
    }
    for (const w of [...server.waits]) if (w.want(message)) w.done(message);
  };
  eachLine(child.stdout, (line) => {
    run.lastHeard = Date.now();
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return record("server", line);
    }
    onMessage(message);
  });
  eachLine(child.stderr, (line) => server.stderr.push({ t: Date.now() - run.started, line }));

  // Closes stdin and gives the server a grace period, then stops its tree.
  server.end = async () => {
    child.stdin.end();
    const exit = (await within(server.exited, DEADLINE.exitGrace)) ?? (stopTree(child), await within(server.exited, DEADLINE.exitGrace));
    return exit ?? { code: null, signal: "not stopped" };
  };
  run.servers.push(server);
  return server;
}

// Answers a permission request: the next one the scenario expects, if the
// tool call matches; otherwise denied, and the run stopped.
function answerPermission(server, message, run) {
  const { toolCall, options = [] } = message.params ?? {};
  const expected = run.permissions.shift();
  const matches = expected && JSON.stringify(toolCall ?? {}).includes(expected.expect);
  const chosen = options.find((o) => o.kind === (matches ? expected.answer : "reject_once"));
  const outcome = chosen ? { outcome: "selected", optionId: chosen.optionId } : { outcome: "cancelled" };
  server.write({ id: message.id, result: { outcome } });
  if (!matches) run.stop("a permission request the scenario did not expect");
  else if (!chosen) run.stop(`a permission request with no ${expected.answer} option`);
}

// Waits until the server has been quiet for `run.quietMs`, at most quietCap,
// so trailing notifications (a title, the command list) are recorded.
async function settle(run) {
  const until = Date.now() + DEADLINE.quietCap;
  while (Date.now() < until && !run.refused && Date.now() - run.lastHeard < run.quietMs) {
    await new Promise((r) => setTimeout(r, Math.min(run.quietMs, 100)));
  }
  if (run.refused) throw new Stop(run.refused);
}

// The opening, on a new process: `initialize`, then a new session or a load.
async function open(run, n, { load } = {}) {
  const server = startServer(run, n);
  const init = await server.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "ersa-recorder", version: "0" },
  });
  if (init.error) run.stop(`initialize failed: ${init.error.message}`);
  run.version ??= init.result?.agentInfo?.version;
  run.authMethods = init.result?.authMethods ?? [];
  if (load) {
    const loaded = await server.request("session/load", { sessionId: run.sessionId, cwd: run.folder, mcpServers: run.toolServers }, DEADLINE.turn);
    if (loaded.error) run.stop(`session/load failed: ${loaded.error.message}`);
  } else {
    const created = await server.request("session/new", { cwd: run.folder, mcpServers: run.toolServers });
    if (created.error || !created.result?.sessionId) run.stop(`session/new failed: ${created.error?.message ?? "no session id"}`);
    run.sessionId = created.result.sessionId;
    run.sessions.add(run.sessionId);
    // A permission is asked only in the default mode; in another a command
    // the scenario means to deny would run.
    const mode = created.result.modes?.currentModeId;
    if (!/^default$/i.test(String(mode))) run.stop(`the session started in the mode ${mode ?? "(none named)"}, not the default`);
    if (run.refused) throw new Stop(run.refused);
    run.model = cheapestModel(created.result.models, run.wantModel);
    if (!run.model) run.stop(`name the cheapest model with --model; the server offers: ${(created.result.models?.availableModels ?? []).map((m) => m.modelId).join(", ") || "none"}`);
    if (run.refused) throw new Stop(run.refused);
    const set = await server.request("session/set_model", { sessionId: run.sessionId, modelId: run.model });
    if (set.error) run.stop(`session/set_model failed: ${set.error.message}`);
  }
  if (run.refused) throw new Stop(run.refused);
  await settle(run);
  return server;
}

// The model to record on: `wanted` when the server offers it, else the first
// whose id or name says flash lite, else flash. Null when none is known cheap.
export function cheapestModel(models, wanted) {
  const offered = models?.availableModels ?? [];
  const named = (re) => offered.find((m) => re.test(m.modelId) || re.test(m.name ?? ""))?.modelId;
  if (wanted) return offered.some((m) => m.modelId === wanted) ? wanted : null;
  return named(/flash.?lite/i) ?? named(/flash/i) ?? null;
}

// Plays the scenario's steps on `server`.
async function play(run, server, steps) {
  const owed = new Set();
  const prompt = (text, permission) => {
    if (permission) run.permissions.push(permission);
    const answer = server.request("session/prompt", { sessionId: run.sessionId, prompt: [{ type: "text", text }] }, DEADLINE.turn);
    owed.add(answer);
    return answer;
  };
  for (const s of steps) {
    if (s.step === "turn") {
      await prompt(s.text, s.permission);
      if (run.permissions.length) run.stop("the turn ended without the permission request the scenario expected");
    }
    if (s.step === "send") {
      // Waited for later, by `turns`; a stop it ends in shows there.
      prompt(s.text).catch(() => {});
      run.sentAt = run.lines.length;
    }
    if (s.step === "until") {
      const from = run.lines.length;
      // The update may have come before the wait began: look back to the
      // latest prompt first.
      const already = run.lines.slice(run.sentAt ?? from).some((l) => l.from === "server" && l.message?.params?.update?.sessionUpdate === s.update);
      if (!already) await server.next((m) => m.method === "session/update" && m.params?.update?.sessionUpdate === s.update, DEADLINE.until, `a ${s.update}`);
    }
    if (s.step === "cancel") server.notify("session/cancel", { sessionId: run.sessionId });
    if (s.step === "turns") await Promise.all([...owed]);
    if (s.step === "list") {
      const listed = await server.request("session/list", { cwd: run.folder });
      if (listed.error) run.stop(`session/list failed: ${listed.error.message}`);
      if (!Array.isArray(listed.result?.sessions)) run.stop("a session list answer without a sessions array, which the recorder cannot redact");
    }
    if (s.step === "load") {
      run.exits.push(await server.end());
      server = await open(run, run.servers.length + 1, { load: true });
    }
    if (run.refused) throw new Stop(run.refused);
    // A quiet wait only once nothing is under way: during a turn the server
    // is never quiet, and the next step must land inside it.
    if (!["send", "until", "cancel"].includes(s.step)) await settle(run);
  }
  return server;
}

// Every session list answer cut to the run's own sessions. Answers the lines
// and what was dropped.
export function dropForeignListEntries(lines, sessions) {
  const listIds = new Set(lines.filter((l) => l.from === "client" && l.message?.method === "session/list").map((l) => `${l.process}:${l.message.id}`));
  const dropped = [];
  const kept = lines.map((l) => {
    const m = l.message;
    if (l.from !== "server" || m?.method !== undefined || !listIds.has(`${l.process}:${m?.id}`) || !Array.isArray(m?.result?.sessions)) return l;
    const own = m.result.sessions.filter((s) => sessions.has(s?.sessionId));
    dropped.push(...m.result.sessions.filter((s) => !sessions.has(s?.sessionId)));
    return { ...l, message: { ...m, result: { ...m.result, sessions: own } } };
  });
  return { lines: kept, dropped };
}

// The strings a dropped entry carries that are long enough to find again.
const droppedStrings = (entries) => {
  const out = new Set();
  const walk = (v) => {
    if (typeof v === "string" && v.length >= 4) {
      out.add(v);
      out.add(JSON.stringify(v).slice(1, -1));
    } else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  entries.forEach(walk);
  return [...out];
};

// The variables the server's process does not get: the word, and every key,
// token or credential, so no sign-in by key rides in on the environment.
export const KEY_VARIABLE = /API_?KEY|CREDENTIALS|TOKEN/i;
function serverEnv(env = process.env) {
  const kept = {};
  const removed = [];
  for (const [k, v] of Object.entries(env)) {
    if (k === WORD.variable) continue;
    if (KEY_VARIABLE.test(k)) removed.push(k);
    else kept[k] = v;
  }
  return { env: kept, removed: removed.sort() };
}

// Records `scenario`. Answers the files written, or why nothing was.
export async function record({ scenario, agy = namedAgy(), wantModel, out, keep = false, quietMs = 2000 }) {
  const { steps, toolServers = [] } = SCENARIOS[scenario];
  const made = scratchFolder();
  if (keep) keepFolder(made);
  // The long form of the path (no 8.3 names), as the server reports it.
  const folder = realpathSync.native(made);
  const { env, removed } = serverEnv();
  const run = { agy, folder, env, toolServers, wantModel, quietMs, started: Date.now(), lastHeard: Date.now(), lines: [], servers: [], exits: [], sessions: new Set(), permissions: [], refused: null };
  let stopped;
  run.stopped = new Promise((resolve) => (stopped = resolve));
  run.stop = (reason) => {
    if (!run.refused) run.refused = reason;
    for (const s of run.servers) stopTree(s.child);
    stopped(null);
  };
  const deadline = setTimeout(() => run.stop("the run's deadline passed"), DEADLINE.run);
  deadline.unref();
  try {
    const server = await open(run, 1);
    const last = await play(run, server, steps);
    run.exits.push(await last.end());
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
  } finally {
    clearTimeout(deadline);
  }
  if (run.refused) {
    for (const s of run.servers) stopTree(s.child);
    return { written: [], refused: run.refused, folder };
  }

  const { lines, dropped } = dropForeignListEntries(run.lines, run.sessions);
  const jsonl = lines.map((l) => JSON.stringify({ ...l, message: redactTiers(l.message) }));
  const meta = {
    cli: "agy",
    args: ["acp"],
    version: run.version ?? "unknown",
    scenario,
    steps,
    model: run.model,
    env_removed: removed,
    processes: run.servers.map((s, i) => ({ exit: run.exits[i], stderr: s.stderr })),
    dropped_list_entries: dropped.length,
  };
  const metaText = JSON.stringify(redactTiers(meta), null, 2) + "\n";
  // A dropped entry's value found in a file, unless the run itself carries
  // it too (its own prompt as a title, its own entry's time): only another
  // session's own values are its to hide.
  const own = JSON.stringify([lines.filter((l) => l.from === "client"), lines.filter((l) => Array.isArray(l.message?.result?.sessions)).map((l) => l.message.result.sessions)]);
  const strays = droppedStrings(dropped).filter((s) => !own.includes(s) && (jsonl.some((l) => l.includes(s)) || metaText.includes(s)));
  if (strays.length) return { written: [], refused: `${strays.length} value(s) of a dropped session list entry appear elsewhere in the run; nothing was written`, folder };

  const dir = out ?? join(ROOT, "docs", "briefs", "protocol", "fixtures", "antigravity", run.version ?? "unknown");
  mkdirSync(dir, { recursive: true });
  const stem = join(dir, `${nextFixtureNumber(dir)}-${scenario}`);
  const result = writeRecording({ streams: [{ path: `${stem}.jsonl`, lines: jsonl }], others: [{ path: `${stem}.meta.json`, text: metaText }] });
  return { ...result, folder };
}

// ---- The command line

const USAGE = `usage: node scripts/record-antigravity.mjs <${Object.keys(SCENARIOS).join("|")}> [--model <id>] [--out <dir>] [--keep] [--quiet-ms <ms>]`;

async function main() {
  // The word first: without it nothing starts and nothing is made, whatever
  // the rest of the command line says.
  const agy = namedAgy();
  const refusal = ownerWordRefusal(agy, WORD);
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  const argv = process.argv.slice(2);
  const option = (flag) => {
    const i = argv.indexOf(flag);
    return i === -1 ? undefined : argv.splice(i, 2)[1];
  };
  const keep = argv.includes("--keep") && argv.splice(argv.indexOf("--keep"), 1).length > 0;
  const wantModel = option("--model");
  const out = option("--out");
  const quiet = option("--quiet-ms");
  const quietMs = quiet === undefined ? 2000 : Number(quiet);
  if (argv.length !== 1 || !Object.hasOwn(SCENARIOS, argv[0]) || !Number.isFinite(quietMs) || quietMs < 0) {
    console.error(USAGE);
    process.exit(1);
  }
  const result = await record({ scenario: argv[0], agy, wantModel, out, keep, quietMs });
  if (result.refused) {
    console.error(`stopped, nothing written: ${result.refused}`);
    for (const f of result.findings ?? []) console.error(`  ${f}`);
    process.exitCode = 1;
  } else {
    for (const f of result.written) console.log(f);
  }
  if (keep) console.log(`kept the scratch folder ${result.folder}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
