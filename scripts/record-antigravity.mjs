#!/usr/bin/env node
// Records Antigravity's Agent Client Protocol server (`agy acp`, newline-
// delimited JSON-RPC on stdio) playing one named scenario, as a protocol
// fixture for PROTO-ANTIGRAVITY-ACP (ADR 0055).
//
//   node scripts/record-antigravity.mjs <scenario> [--model <value>] [--out <dir>] [--keep] [--quiet-ms <ms>]
//
// A scenario (SCENARIOS, below) runs against one server process at a time in
// a new scratch folder: the opening (`initialize`, `session/new`, the
// cheapest model and lowest reasoning level the server lists), then its
// steps. A step is a prompt, a wait (for a message, or a time), a named
// method with its params, or an answer to a permission request by the kind
// of option, or none at all. A method the server's `initialize` answer does
// not offer is skipped, and the meta file says so. Writes, under --out or
// else docs/briefs/protocol/fixtures/antigravity/<version>/:
//   <NN>-<scenario>.jsonl       every message both ways: { t, process, from, message }
//   <NN>-<scenario>.meta.json   the command line, the variables removed, the
//                               steps, the model, what was skipped, each
//                               process's exit and stderr, the session list
//                               entries dropped, and the probe's commands
// The version is the one the server names in its `initialize` answer.
// Method names are the protocol's pages' (agentclientprotocol.com, read
// 2026-12-16).
//
// The owner's word. The installed `agy` starts only when the owner set
// ERSA_OWNER_ALLOWS_REAL_ANTIGRAVITY to exactly 1 for the run; ERSA_AGY names
// a `.mjs` stand-in to run instead, which needs no word. The word is asked
// for before anything else, so a run without it starts nothing and makes
// nothing.
//
// The guard. A run is stopped, and writes nothing, when it would reach
// outside its scratch folder (guardOutgoing, guardIncoming): a method it
// does not send (a sign-in, a sign-in method that takes a key, a sign-out
// among them), a session it did not create (a fork it made is its own; a
// session of an earlier run never is), a folder other than its own, a tool
// server the scenario did not declare, a message for another session, a
// permission request whose call names a path outside its folder (denied
// first), or a tool call that ran unasked with a location outside it (by
// then the call has run: the guard stops the run and its writing, not the
// call). It declares no client capabilities, so the CLI does its own file
// and command work; any other request from the server is answered with
// JSON-RPC error -32601. The server's process gets this one's variables less
// the word and less every key, token or credential, so no sign-in by key
// rides in on the environment; `probe` gets only a minimal environment.
//
// Redaction. Every value under a key naming a tier or subscription becomes a
// placeholder of its type; a session list keeps only the run's own sessions
// and the meta file counts the entries dropped; then the shared redaction
// and its checks (scripts/redact.mjs, writeRecording) run on every file.

import { mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, posix, resolve } from "node:path";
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

// ---- Steps and scenarios

// A prompt to the run's session (or `session`, a `$` name), waited for
// unless `wait` is false. `answer` is how each permission request during it
// is answered: an option kind, or "none" to leave it waiting. A prompt with
// no `answer` expects none, and a request then stops the run.
const prompt = (text, { answer, session, wait = true } = {}) => ({ step: "prompt", text, ...(answer && { answer }), ...(session && { session }), wait });
// A wait for a session update of a kind, a request of a method (each since
// the latest prompt), or a time.
const waitFor = (what) => ({ step: "wait", ...what });
// A named method with its params, a notification when `notify` is set. In
// params, a string `$NAME` is the run's value of that name (`$SESSION`,
// `$FORK`, `$FOLDER` and its spellings, `$TOOL_SERVERS`). A method's answer
// holding a new session id stores it under `as`.
const call = (method, params, { as, notify } = {}) => ({ step: "call", method, params, ...(as && { as }), ...(notify && { notify }) });
// A change of the session's model, reasoning level or mode: `pick` names
// which of the server's choices (see choose()).
const change = (setting, pick) => ({ step: "change", setting, pick });
const cancel = () => ({ step: "cancel" });
// Waits for every prompt still owed an answer.
const turns = () => ({ step: "turns" });
// Ends the process and starts a second in the same folder: `initialize` only.
const restart = () => ({ step: "restart" });

const COUNT = "Count from 1 to 40, one number per line, with a short word after each number.";
const HELLO = "Reply with only the word hello.";
const runEcho = (word) => `Run the shell command \`echo ${word}\` and tell me what it printed.`;
const OWN = { cwd: "$FOLDER", mcpServers: "$TOOL_SERVERS" };

// Each scenario: its steps after the opening, the tool servers it declares
// (none yet), the environment its process gets, and the one-shot commands
// run beside it. A new scenario is one more entry.
export const SCENARIOS = {
  probe: {
    minimalEnv: true,
    commands: [["--version"], ["login", "--status"]],
    steps: [call("session/close", { sessionId: "$SESSION" }), call("session/list", { cwd: "$FOLDER" })],
  },
  "turn-and-controls": {
    steps: [
      prompt("Run the shell command `echo ersa`, then, with your file tools and no shell command, write the word ersa to a file named note.txt in this folder and read note.txt back, and tell me what it holds.", { answer: "allow_once" }),
      change("model", "next"),
      change("thought_level", "next"),
      change("mode", "accept_edits"),
      // Back to the cheapest model and lowest level for the turn after.
      change("model", "lowest"),
      change("thought_level", "lowest"),
      prompt(HELLO),
      prompt("/rename Ersa scratch session"),
    ],
  },
  "permissions-and-modes": {
    steps: [
      prompt(runEcho("first"), { answer: "allow_always" }),
      prompt(runEcho("second"), { answer: "allow_once" }),
      prompt(runEcho("third"), { answer: "reject_once" }),
      prompt(runEcho("fourth"), { answer: "reject_always" }),
      ...["accept_edits", "auto", "plan"].flatMap((mode) => [
        change("mode", mode),
        prompt(`In this folder, with your file tools and no shell command, write the word ${mode} to a file named ${mode}.txt, then run the shell command \`echo ${mode}\`.`, { answer: "allow_once" }),
      ]),
    ],
  },
  "steer-and-cancel": {
    steps: [
      // A message during a turn.
      prompt(COUNT, { wait: false }),
      waitFor({ update: "agent_message_chunk" }),
      prompt("Stop counting now and reply with only the word done.", { wait: false }),
      turns(),
      // A cancel while a permission request waits unanswered.
      prompt(runEcho("cancelled"), { answer: "none", wait: false }),
      waitFor({ request: "session/request_permission" }),
      cancel(),
      turns(),
      // A cancel while text arrives.
      prompt(COUNT, { wait: false }),
      waitFor({ update: "agent_message_chunk" }),
      cancel(),
      turns(),
    ],
  },
  "history-and-list": {
    steps: [
      prompt(runEcho("history"), { answer: "allow_once" }),
      restart(),
      ...["$FOLDER", "$FOLDER_LOWER", "$FOLDER_SLASH", "$FOLDER_URL"].map((cwd) => call("session/list", { cwd })),
      call("session/list", {}),
      call("session/load", { sessionId: "$SESSION", ...OWN }),
      call("session/resume", { sessionId: "$SESSION", ...OWN }),
      prompt(HELLO),
      call("session/fork", { sessionId: "$SESSION", ...OWN }, { as: "$FORK" }),
      prompt(HELLO, { session: "$FORK" }),
      call("session/set_title", { sessionId: "$SESSION", title: "Ersa scratch original" }),
      call("session/set_title", { sessionId: "$FORK", title: "Ersa scratch fork" }),
      call("session/delete", { sessionId: "$SESSION" }),
      call("session/delete", { sessionId: "$FORK" }),
      call("session/list", { cwd: "$FOLDER" }),
    ],
  },
};

// How long a run waits, in milliseconds.
const DEADLINE = { response: 60_000, turn: 180_000, wait: 120_000, run: 900_000, quietCap: 15_000, exitGrace: 10_000, command: 30_000, denial: 2_000 };

// The variables `probe`'s process gets, matched without regard to case. On
// Windows, Node's start of a process copies a further few from this one
// whenever they are missing (libuv's required variables), so they are kept
// here too and the meta file says what the process really got. Elsewhere the
// home and temp folders have POSIX names.
const MINIMAL_ENV = ["PATH", "SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", ...(process.platform === "win32" ? ["HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "SYSTEMDRIVE", "USERDOMAIN", "USERNAME", "WINDIR"] : ["HOME", "TMPDIR"])];

// ---- Offered methods

// Whether the server's `initialize` answer offers `method`; the opening's
// methods and the ones every server has are always offered.
export function offers(init, method) {
  const caps = init?.agentCapabilities ?? {};
  const session = caps.sessionCapabilities ?? {};
  const named = { "session/load": caps.loadSession, "session/list": session.list, "session/resume": session.resume, "session/fork": session.fork, "session/close": session.close, "session/delete": session.delete, "session/set_title": session.title };
  return method in named ? Boolean(named[method]) : true;
}

// ---- Choosing the model, reasoning level and mode

// A select config option's choices, groups flattened.
const choicesOf = (option) => (option?.options ?? []).flatMap((o) => o.options ?? [o]);
const label = (c) => `${c.value} ${c.name ?? ""}`;
// How cheap a model is by its name (lower is cheaper), or undefined.
const modelRank = (c) => (/flash.?lite/i.test(label(c)) ? 0 : /flash/i.test(label(c)) ? 1 : undefined);
// How low a reasoning level is by its name; an unknown one after the known.
const LEVELS = ["none", "off", "minimal", "low", "medium", "high", "max"];
const levelRank = (c) => {
  const i = LEVELS.findIndex((l) => new RegExp(`\\b${l}\\b`, "i").test(label(c)));
  return i === -1 ? LEVELS.length : i;
};
const MODES = { default: /\bdefault\b/i, accept_edits: /accept.?edits/i, auto: /\bauto\b/i, plan: /\bplan\b/i };

// The value to set for `setting` (`model`, `thought_level`, `mode`) from the
// session's config options and modes: `pick` is "lowest" (the cheapest
// model, the lowest level), "next" (the one after the current, cheap models
// only) or a mode's name. `wanted` overrides the cheapest model. Null when
// the server lists no such choice.
export function choose(setting, pick, { configOptions = [], modes } = {}, wanted) {
  if (setting === "mode") {
    const found = (modes?.availableModes ?? []).find((m) => MODES[pick]?.test(`${m.id} ${m.name ?? ""}`));
    return found ? { method: "session/set_mode", value: found.id } : null;
  }
  const option = configOptions.find((o) => o.category === setting);
  if (!option) return null;
  const choices = choicesOf(option);
  const rank = setting === "model" ? modelRank : levelRank;
  const ranked = choices.filter((c) => rank(c) !== undefined).sort((a, b) => rank(a) - rank(b));
  let value;
  if (setting === "model" && pick === "lowest" && wanted) value = choices.find((c) => c.value === wanted)?.value;
  else if (pick === "lowest") value = ranked[0]?.value;
  else value = ranked.find((c) => c.value !== option.currentValue)?.value;
  return value === undefined ? null : { method: "session/set_config_option", configId: option.id, value };
}

// ---- The guard

// The methods a run sends. Anything else is refused before it is written.
const METHODS = new Set(["initialize", "session/new", "session/prompt", "session/cancel", "session/set_config_option", "session/set_mode", "session/load", "session/resume", "session/fork", "session/list", "session/close", "session/set_title", "session/delete"]);

// A path in the forms the server writes (`C:\x`, `c:/x`, `/C:/x`), comparable,
// with its `.` and `..` segments collapsed.
const normal = (path) => {
  const p = posix.normalize(String(path).replace(/\\/g, "/").replace(/^\/([A-Za-z]:)/, "$1")).replace(/\/+$/, "");
  return process.platform === "win32" ? p.toLowerCase() : p;
};
// Absolute on any platform: a Windows path is one wherever the recorder runs,
// and one from the drive's root (`\x`, `/x`) is outside any folder on it.
const isPathLike = (path) => isAbsolute(String(path)) || /^(?:\/?[A-Za-z]:[\\/]|[\\/]|~[\\/])/.test(String(path));
const inside = (path, folder) => {
  const p = normal(isPathLike(path) ? path : resolve(folder, String(path)));
  const f = normal(folder);
  return p === f || p.startsWith(f + "/");
};

// The paths a tool call names in its structure: its locations, its
// content's (a diff's), and every string of its input but a file's text
// (`text`, `newText`, `oldText`, `content`), whatever its key. A string that
// is no path resolves inside the folder, so only one that leads out counts.
const FILE_TEXT = /^(?:(?:new|old)?text|content)$/i;
function pathsOf(toolCall) {
  const input = [];
  const walk = (value, key) => {
    if (typeof value === "string") {
      if (key === undefined || !FILE_TEXT.test(key)) input.push(value);
    } else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, Array.isArray(value) ? key : k);
  };
  walk(toolCall?.rawInput);
  return [...(toolCall?.locations ?? []).map((l) => l?.path), ...(Array.isArray(toolCall?.content) ? toolCall.content : []).map((c) => c?.path), ...input].filter((p) => typeof p === "string");
}
// A file URL's path, in any of its forms (`file:///C:/x`, `file:/x`,
// `file://localhost/x`; another host is a network path), or `p` itself. One
// that does not parse leads nowhere known, so it counts as outside.
function fromFileUrl(p) {
  if (!/^file:/i.test(p)) return p;
  try {
    const url = new URL(p);
    return url.host ? `//${url.host}${url.pathname}` : decodeURIComponent(url.pathname);
  } catch {
    return "//";
  }
}
// The command a tool call runs, if it names one: its input's `command`, a
// list's words joined.
const commandOf = (toolCall) => {
  const command = toolCall?.rawInput?.command;
  return Array.isArray(command) ? command.join(" ") : command;
};

// What a tool call names as its tool server, if anything: `mcp__<server>__`
// or `(<server> MCP Server)` in its title, id or `_meta`.
function toolServerOf(toolCall) {
  const text = JSON.stringify([toolCall?.title, toolCall?.toolCallId, toolCall?._meta]);
  return /mcp__([A-Za-z0-9_-]+?)__/.exec(text)?.[1] ?? /\(([^()"]+?) MCP Server\)/i.exec(text)?.[1] ?? null;
}

// Why a tool call reaches outside the run, or null. A command the server asks
// to run must be one a prompt of this run asked for, word for word: what a
// command touches cannot be read from its text. Any call is checked for the
// paths it names in its structure.
function toolCallRefusal(toolCall, run, asked) {
  const command = commandOf(toolCall);
  if (asked && (toolCall?.kind === "execute" || command !== undefined) && !(typeof command === "string" && run.asked.has(command.trim()))) return "a permission request for a command no prompt asked for";
  // A path holding a variable or a substitution leads wherever it does.
  if (pathsOf(toolCall).some((p) => /%\w+%|\$[{(A-Za-z_]/.test(p) || !inside(fromFileUrl(p), run.folder))) return asked ? "a permission request naming a path outside the scratch folder" : "a tool call that ran with a location outside the scratch folder";
  const server = toolServerOf(toolCall);
  if (server && !run.toolServers.some((s) => s.name === server)) return `a tool call of a tool server the scenario did not declare (${server})`;
  return null;
}

// Why the run may not send `message`, or null. `run` holds the scratch
// folder, the sessions it created (forks included), the tool servers it
// declared and the sign-in methods the server listed.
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
export const NOT_OWN = "a message for a session the run did not create";
export function guardIncoming(message, run) {
  const { method, params = {} } = message;
  if (method !== "session/update" && method !== "session/request_permission") return null;
  if (!run.sessions.has(params.sessionId)) return NOT_OWN;
  if (method === "session/request_permission") return toolCallRefusal(params.toolCall, run, true);
  return /^tool_call/.test(params.update?.sessionUpdate ?? "") ? toolCallRefusal(params.update, run, false) : null;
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

// The strings under a key naming a tier or subscription anywhere in
// `value`, so they can be replaced where else they appear (a status
// command's text).
export function tierValues(value, under = false, found = new Set()) {
  if (typeof value === "string" && under && value.length >= 4 && value !== TIER) found.add(value);
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) tierValues(v, under || (!Array.isArray(value) && /tier|subscription/i.test(k)), found);
  return found;
}
const replaceAll = (text, values) => [...values].sort((a, b) => b.length - a.length).reduce((t, v) => t.split(v).join(TIER).split(JSON.stringify(v).slice(1, -1)).join(TIER), text);

// Every session list answer cut to the run's own sessions. Answers the lines
// and what was dropped.
export function dropForeignListEntries(lines, sessions) {
  const listIds = new Set(lines.filter((l) => l.from === "client" && l.message?.method === "session/list").map((l) => `${l.process}:${l.message.id}`));
  const dropped = [];
  const kept = lines.map((l) => {
    const m = l.message;
    if (l.from !== "server" || m?.method !== undefined || !listIds.has(`${l.process}:${m?.id}`) || !Array.isArray(m?.result?.sessions)) return l;
    dropped.push(...m.result.sessions.filter((s) => !sessions.has(s?.sessionId)));
    return { ...l, message: { ...m, result: { ...m.result, sessions: m.result.sessions.filter((s) => sessions.has(s?.sessionId)) } } };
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

// ---- The server's environment

// The variables the server's process does not get: the word, and every key,
// token or credential, so no sign-in by key rides in on the environment.
// With `minimal`, only MINIMAL_ENV's.
export const KEY_VARIABLE = /API_?KEY|CREDENTIALS|TOKEN/i;
export function serverEnv(env = process.env, { minimal = false } = {}) {
  const kept = {};
  const removed = [];
  for (const [k, v] of Object.entries(env)) {
    if (k === WORD.variable) continue;
    if (KEY_VARIABLE.test(k) || (minimal && !MINIMAL_ENV.some((m) => m.toLowerCase() === k.toLowerCase()))) removed.push(k);
    else kept[k] = v;
  }
  return { env: kept, removed: removed.sort() };
}

// ---- A run

class Stop extends Error {}

// One server process: its requests, notifications and waits. `run` collects
// every line both ways.
function startServer(run) {
  const n = run.servers.length + 1;
  const child = startProcess(run.agy, ["acp"], WORD, { cwd: run.folder, env: run.env });
  const server = { n, child, stderr: [], pending: new Map(), waits: new Set(), nextId: 0 };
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
    // A stopping run allows nothing: a permission request still coming is denied.
    if (run.refused) {
      if (message.method === "session/request_permission") answerPermission(run, server, message, "reject_once");
      for (const w of [...server.waits]) if (w.want(message)) w.done(message);
      return;
    }
    const refusal = guardIncoming(message, run);
    // An update may come before the answer that names the session it is for
    // (session/new, session/fork): held until that answer, then checked.
    if (refusal === NOT_OWN && run.creating && message.method === "session/update") {
      run.unclaimed.push(message);
    } else if (refusal) {
      // A permission request is denied before the run stops, and the stop
      // waits for the server's next message or its end, at most a short
      // grace: a stop at once can end it with the denial unread in its pipe.
      if (message.method === "session/request_permission") {
        answerPermission(run, server, message, "reject_once");
        run.denial = within(
          new Promise((resolve) => {
            const wait = { want: () => true, done: (m) => (server.waits.delete(wait), resolve(m)) };
            server.waits.add(wait);
          }),
          DEADLINE.denial,
        );
      }
      return run.stop(refusal);
    }
    if (message.method === undefined && server.pending.has(message.id)) {
      server.pending.get(message.id)(message);
      server.pending.delete(message.id);
    } else if (message.method === "session/request_permission") {
      const answer = run.answer;
      if (answer === "none") run.waiting.push({ server, message });
      else {
        answerPermission(run, server, message, answer ?? "reject_once");
        if (!answer) run.stop("a permission request during a prompt that expected none");
      }
    } else if (message.method !== undefined && message.id !== undefined) {
      // A request the scenario does not answer: answered with an error, which
      // reaches nothing, and recorded.
      server.write({ id: message.id, error: { code: -32601, message: "Method not found" } });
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
    run.exits[n - 1] = exit ?? { code: null, signal: "not stopped" };
  };
  run.servers.push(server);
  return server;
}

// Answers a permission request with the option of `kind`, or `cancelled`.
// A kind the request does not offer stops the run.
function answerPermission(run, server, message, kind) {
  const chosen = kind === "cancelled" ? null : (message.params?.options ?? []).find((o) => o.kind === kind);
  server.write({ id: message.id, result: { outcome: chosen ? { outcome: "selected", optionId: chosen.optionId } : { outcome: "cancelled" } } });
  if (kind !== "cancelled" && !chosen) run.stop(`a permission request with no ${kind} option`);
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

// A step's params with each `$NAME` string replaced by the run's value, or
// null when one has none (a fork the server did not offer).
function resolveParams(params, run) {
  const folder = run.folder;
  const values = {
    $SESSION: run.names.$SESSION,
    $FORK: run.names.$FORK,
    $FOLDER: folder,
    $FOLDER_LOWER: folder.replace(/^[A-Z]:/, (d) => d.toLowerCase()),
    $FOLDER_SLASH: folder.replace(/\\/g, "/"),
    $FOLDER_URL: /^[A-Za-z]:/.test(folder) ? `/${folder.replace(/\\/g, "/")}` : folder,
    $TOOL_SERVERS: run.toolServers,
  };
  let missing = null;
  const walk = (v) => {
    if (typeof v === "string" && v.startsWith("$")) {
      if (values[v] === undefined) missing = v;
      return values[v];
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const resolved = walk(params);
  return missing ? { missing } : { params: resolved };
}

// Stops the run when a request was answered with an error.
const answered = (run, response, what) => {
  if (response.error) run.stop(`${what} failed: ${response.error.message}`);
  if (run.refused) throw new Stop(run.refused);
  return response.result ?? {};
};

// A request that makes a session (session/new, session/fork): the session
// is the run's own, and the updates held while it was made must be its.
async function createSession(run, server, method, params) {
  run.creating = true;
  const result = answered(run, await server.request(method, params, DEADLINE.turn), method);
  run.creating = false;
  if (result.sessionId) run.sessions.add(result.sessionId);
  for (const held of run.unclaimed.splice(0)) {
    const refusal = guardIncoming(held, run);
    if (refusal) run.stop(refusal);
  }
  if (run.refused) throw new Stop(run.refused);
  return result;
}

// `initialize` on a new process.
async function initialize(run) {
  const server = startServer(run);
  // No client capabilities: the CLI does its own file and command work.
  const init = answered(run, await server.request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "ersa-recorder", version: "0" } }), "initialize");
  run.version ??= init.agentInfo?.version;
  run.init = init;
  run.authMethods = init.authMethods ?? [];
  return server;
}

// Sets `setting` to the choice `pick` names, or notes it skipped.
async function changeSetting(run, server, setting, pick, at, sessionId = run.names.$SESSION) {
  const choice = choose(setting, pick, run.state, setting === "model" ? run.wantModel : undefined);
  if (!choice) {
    run.skipped.push({ step: at, setting, pick, why: `the server lists no ${pick} ${setting}` });
    return null;
  }
  const params = choice.method === "session/set_mode" ? { sessionId, modeId: choice.value } : { sessionId, configId: choice.configId, value: choice.value };
  const result = answered(run, await server.request(choice.method, params), choice.method);
  // The answer's options, or the one set marked current when it has none.
  if (result.configOptions) run.state.configOptions = result.configOptions;
  else if (choice.configId) run.state.configOptions = run.state.configOptions.map((o) => (o.id === choice.configId ? { ...o, currentValue: choice.value } : o));
  if (choice.method === "session/set_mode" && run.state.modes) run.state.modes = { ...run.state.modes, currentModeId: choice.value };
  // What this process has set on this session, for the check before a prompt.
  if (choice.configId) {
    const key = `${server.n} ${sessionId}`;
    run.settings.set(key, { ...run.settings.get(key), [setting]: choice.value });
  }
  return choice.value;
}

// Whether this process has put `sessionId` on the cheapest model and lowest
// reasoning level the server lists: the owner's limit for a real run, so no
// prompt goes to a session that is not.
function onCheapest(run, server, sessionId) {
  const set = run.settings.get(`${server.n} ${sessionId}`) ?? {};
  const model = choose("model", "lowest", run.state, run.wantModel)?.value;
  const level = choose("thought_level", "lowest", run.state)?.value;
  return model !== undefined && set.model === model && (level === undefined || set.thought_level === level);
}

// The opening: `initialize`, a new session, which must start in the default
// mode, then the cheapest model and lowest reasoning level.
async function open(run, scenario) {
  const server = await initialize(run);
  const created = await createSession(run, server, "session/new", { cwd: run.folder, mcpServers: run.toolServers });
  if (!created.sessionId) run.stop("session/new answered no session id");
  if (run.refused) throw new Stop(run.refused);
  run.names.$SESSION = created.sessionId;
  run.state = { configOptions: created.configOptions ?? [], modes: created.modes };
  // A permission is asked only in the default mode; in another, a command
  // the scenario means to deny would run.
  const mode = created.modes?.currentModeId;
  if (!MODES.default.test(String(mode))) run.stop(`the session started in the mode ${mode ?? "(none named)"}, not the default`);
  if (run.refused) throw new Stop(run.refused);
  run.model = await changeSetting(run, server, "model", "lowest", "opening");
  // Never a prompt on a model not known to be cheap; a scenario with none
  // only notes it.
  if (!run.model && scenario.steps.some((s) => s.step === "prompt")) {
    run.stop(`name the cheapest model with --model; the server offers: ${choicesOf((run.state.configOptions ?? []).find((o) => o.category === "model")).map((c) => c.value).join(", ") || "no model option"}`);
  }
  if (run.refused) throw new Stop(run.refused);
  await changeSetting(run, server, "thought_level", "lowest", "opening");
  await settle(run);
  return server;
}

// Plays the scenario's steps on `server`.
async function play(run, server, steps) {
  const owed = new Set();
  let since = run.lines.length;
  for (const [i, s] of steps.entries()) {
    const skip = (why) => run.skipped.push({ step: i, ...(s.method && { method: s.method }), why });
    if (s.step === "prompt") {
      const resolved = resolveParams({ sessionId: s.session ?? "$SESSION" }, run);
      if (resolved.missing) {
        skip(`${resolved.missing} has no value`);
        continue;
      }
      if (!onCheapest(run, server, resolved.params.sessionId)) run.stop("a prompt to a session not on the cheapest model and lowest reasoning level");
      if (run.refused) throw new Stop(run.refused);
      run.answer = s.answer;
      since = run.lines.length;
      for (const [, command] of s.text.matchAll(/`([^`]+)`/g)) run.asked.add(command.trim());
      const answer = server.request("session/prompt", { ...resolved.params, prompt: [{ type: "text", text: s.text }] }, DEADLINE.turn);
      owed.add(answer);
      // Waited for by `turns` when not here; a stop it ends in shows there.
      if (s.wait) await answer;
      else answer.catch(() => {});
    }
    if (s.step === "wait") {
      const want = (m) => (s.update ? m.method === "session/update" && m.params?.update?.sessionUpdate === s.update : m.method === s.request);
      // What came before the wait began counts: look back to the latest prompt.
      if (s.ms) await new Promise((r) => setTimeout(r, s.ms));
      else if (!run.lines.slice(since).some((l) => l.from === "server" && want(l.message))) await server.next(want, DEADLINE.wait, s.update ?? s.request);
    }
    if (s.step === "call") {
      const resolved = resolveParams(s.params, run);
      if (!offers(run.init, s.method)) skip("the server's initialize answer does not offer it");
      else if (resolved.missing) skip(`${resolved.missing} has no value`);
      else if (s.notify) server.notify(s.method, resolved.params);
      else {
        const result = s.as ? await createSession(run, server, s.method, resolved.params) : answered(run, await server.request(s.method, resolved.params, DEADLINE.turn), s.method);
        if (s.method === "session/list" && !Array.isArray(result.sessions)) run.stop("a session list answer without a sessions array, which the recorder cannot redact");
        // A session the run made (a fork) is its own, under a name.
        if (s.as && result.sessionId) run.names[s.as] = result.sessionId;
        // A session this process loads, resumes or forks may come back on
        // another model: the cheapest model and lowest level again, set here
        // so no scenario can leave them out.
        if (["session/load", "session/resume", "session/fork"].includes(s.method)) {
          if (result.configOptions) run.state.configOptions = result.configOptions;
          const id = s.method === "session/fork" ? result.sessionId : resolved.params.sessionId;
          await changeSetting(run, server, "model", "lowest", i, id);
          await changeSetting(run, server, "thought_level", "lowest", i, id);
        }
      }
    }
    if (s.step === "change") await changeSetting(run, server, s.setting, s.pick, i);
    if (s.step === "cancel") {
      server.notify("session/cancel", { sessionId: run.names.$SESSION });
      // The protocol: the client answers every request still waiting with
      // the cancelled outcome.
      for (const w of run.waiting.splice(0)) answerPermission(run, w.server, w.message, "cancelled");
    }
    if (s.step === "turns") {
      await Promise.all([...owed]);
      owed.clear();
    }
    if (s.step === "restart") {
      await server.end();
      server = await initialize(run);
    }
    if (run.refused) throw new Stop(run.refused);
    // A quiet wait only once nothing is under way: during a turn the server
    // is never quiet, and the next step must land inside it.
    if (s.step !== "wait" && !(s.step === "prompt" && !s.wait) && s.step !== "cancel") await settle(run);
  }
  return server;
}

// One of the probe's one-shot commands, in the scratch folder with the
// run's environment: its exit and output. One still running after its
// deadline is stopped with everything it started (a sign-in it opened among
// them), and says so.
async function oneShot(run, args) {
  const child = startProcess(run.agy, args, WORD, { cwd: run.folder, env: run.env });
  child.stdin.end();
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise((resolve) => {
    child.on("error", (error) => resolve({ code: null, signal: `spawn error: ${error.code ?? error.message}` }));
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });
  let exit = await within(exited, DEADLINE.command);
  if (!exit) {
    stopTree(child);
    exit = { ...((await within(exited, DEADLINE.exitGrace)) ?? { code: null }), stopped: `still running after ${DEADLINE.command} ms` };
  }
  // Only the version's text is kept: the sign-in status's names the account
  // and its plan, and its exit code says what the brief needs.
  const output = args[0] === "--version" ? { stdout, stderr } : {};
  return { args, exit: exit.code, ...(exit.signal && { signal: exit.signal }), ...(exit.stopped && { stopped: exit.stopped }), ...output };
}

// Records `scenario`. Answers the files written, or why nothing was.
export async function record({ scenario: name, agy = namedAgy(), wantModel, out, keep = false, quietMs = 2000 }) {
  const scenario = SCENARIOS[name];
  const { env, removed } = serverEnv(process.env, { minimal: scenario.minimalEnv });
  const made = scratchFolder();
  if (keep) keepFolder(made);
  // The long form of the path (no 8.3 names), as the server reports it.
  const folder = realpathSync.native(made);
  const run = {
    agy,
    folder,
    env,
    toolServers: scenario.toolServers ?? [],
    wantModel,
    quietMs,
    started: Date.now(),
    lastHeard: Date.now(),
    lines: [],
    servers: [],
    exits: [],
    sessions: new Set(),
    names: {},
    settings: new Map(),
    skipped: [],
    waiting: [],
    creating: false,
    unclaimed: [],
    // The commands the run's prompts asked for, in backticks.
    asked: new Set(),
    refused: null,
  };
  let stopped;
  run.stopped = new Promise((resolve) => (stopped = resolve));
  const stopAll = () => {
    for (const s of run.servers) stopTree(s.child);
  };
  run.stop = (reason) => {
    if (!run.refused) run.refused = reason;
    stopped(null);
    if (run.denial) run.denial.then(stopAll);
    else stopAll();
  };
  const deadline = setTimeout(() => run.stop("the run's deadline passed"), DEADLINE.run);
  deadline.unref();
  const commands = [];
  try {
    const server = await open(run, scenario);
    const last = await play(run, server, scenario.steps);
    await last.end();
    for (const args of scenario.commands ?? []) commands.push(await oneShot(run, args));
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
  } finally {
    clearTimeout(deadline);
  }
  if (run.refused) {
    await run.denial;
    stopAll();
    return { written: [], refused: run.refused, folder };
  }

  const { lines, dropped } = dropForeignListEntries(run.lines, run.sessions);
  const tiers = tierValues(lines.map((l) => l.message));
  const jsonl = lines.map((l) => replaceAll(JSON.stringify({ ...l, message: redactTiers(l.message) }), tiers));
  const meta = {
    cli: "agy",
    args: ["acp"],
    version: run.version ?? "unknown",
    scenario: name,
    steps: scenario.steps,
    model: run.model ?? null,
    skipped: run.skipped,
    env: scenario.minimalEnv ? "minimal" : "inherited",
    env_removed: removed,
    commands,
    processes: run.servers.map((s, i) => ({ exit: run.exits[i], stderr: s.stderr })),
    dropped_list_entries: dropped.length,
  };
  const metaText = replaceAll(JSON.stringify(redactTiers(meta), null, 2) + "\n", tiers);
  // A dropped entry's value found in a file, unless the run itself carries
  // it too (its own prompt as a title, its own entry's time): only another
  // session's own values are its to hide.
  const own = JSON.stringify([lines.filter((l) => l.from === "client"), lines.filter((l) => Array.isArray(l.message?.result?.sessions)).map((l) => l.message.result.sessions)]);
  const strays = droppedStrings(dropped).filter((s) => !own.includes(s) && (jsonl.some((l) => l.includes(s)) || metaText.includes(s)));
  if (strays.length) return { written: [], refused: `${strays.length} value(s) of a dropped session list entry appear elsewhere in the run; nothing was written`, folder };

  const dir = out ?? join(ROOT, "docs", "briefs", "protocol", "fixtures", "antigravity", run.version ?? "unknown");
  mkdirSync(dir, { recursive: true });
  const stem = join(dir, `${nextFixtureNumber(dir)}-${name}`);
  const result = writeRecording({ streams: [{ path: `${stem}.jsonl`, lines: jsonl }], others: [{ path: `${stem}.meta.json`, text: metaText }] });
  return { ...result, folder };
}

// ---- The command line

const USAGE = `usage: node scripts/record-antigravity.mjs <${Object.keys(SCENARIOS).join("|")}> [--model <value>] [--out <dir>] [--keep] [--quiet-ms <ms>]`;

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
