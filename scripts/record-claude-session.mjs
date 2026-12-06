#!/usr/bin/env node
// Records a Claude Code session the way Ersa runs one, as a protocol fixture
// pair: the live stream and the CLI's own session record for the same run.
//
//   node scripts/record-claude-session.mjs <name> [--keep] [--bare] [--signed-out] [--settings <json>] [--model <model>] [--brief] [--out <dir>] [--cwd <dir>] [--resume <session id> [--fork-session [--cut-original <lines>|tool-use|prompt] [--original-cwd <dir>]]] [--session-id] "<message 1>" ["<message 2>" ...]
//   node scripts/record-claude-session.mjs <name> --pair [--mode-a <permission mode>] [--mode-b <permission mode>] [--model <model>] [--brief] [--out <dir>] "a:<message>" "b:<message>" ...
//
// A message of the form `control:<json>` is sent as a host control request
// instead, with `<json>` as its `request` object, and the recorder waits for
// the CLI's `control_response` rather than a `result`. `$SESSION_ID` in it is
// replaced by the session id once `system/init` has named one; for example
// 'control:{"subtype":"rename_session","title":"x","session_id":"$SESSION_ID"}'.
//
// With --session-id, the CLI starts a new session under an id the recorder
// chooses (`--session-id <uuid>`), as Ersa starts every new session
// (PROTO-CLAUDE-CODE-STREAM, Invocation), and `$SESSION_ID` is that id from
// the start, so a control request can name the session before its first
// message.
//
// With --fork-session, the CLI forks the session --resume names, as Ersa forks
// one (PROTO-CLAUDE-CODE-STREAM, Invocation), and the meta file gains
// `fork_original`: the original's record, line count and SHA-256, before and
// after the run. --session-id may join it, to name the fork. --cut-original
// first cuts the original's record to what a process killed part way through
// a turn leaves: its first <lines> lines; with `tool-use`, everything up to
// and including the first `assistant` entry that calls a tool; with
// `prompt`, everything before the first `assistant` entry. The two words
// name the same point in any version's record, where a line count may not.
// --original-cwd names where
// the original ran, for a fork that starts in another folder.
//
// To write during a turn: `nowait:<text>` sends a user message without
// waiting for its `result`; `until:<text>` waits for a stdout line, after the
// latest user message was sent, that contains <text> (say
// `"type":"tool_use"`), so what follows lands part way through a turn; and
// `sleep:<ms>` pauses. A plain message, and the end of the run, first wait for
// every `result` owed so far.
//
// A message of the form `content:<json>` is sent as a user message whose
// content blocks are `<json>`, an array, as a message with attachments goes
// (PROTO-CLAUDE-CODE-STREAM, User message). `$PICTURE_PNG` in it is replaced
// by the base64 of the scratch repository's `picture.png`.
//
// --model and --brief are passed to the CLI as given: `--model haiku` keeps a
// recording cheap, and `--brief` asks for the CLI's tool for messaging the
// user (`claude-code/2.1.302/help.txt`). `--env KEY=VALUE` sets a variable in
// the CLI's environment, which the meta file's `env_set` then names.
//
// With --mcp, `initialize` declares one in-process MCP server, `ersa`, in
// `sdkMcpServers`, as Ersa declares its harness tools server
// (PROTO-HARNESS-TOOLS), and the recorder answers each `mcp_message` the CLI
// sends for it from a table of canned tools (scripts/mcp-canned.mjs): `echo`,
// `picture` (an image), `fail` (an error) and `slow`, which answers after the
// delays --mcp-delay gives in milliseconds, one per call in order and the
// last for every call after. An MCP `notifications/cancelled` for a call still
// waiting drops its answer. A `mcp_message` for any other server gets an
// error. The guard refuses every MCP tool but the declared server's.
//
// With --pair, two sessions run at once, A and B, each in its own scratch
// repository and each started under an id the recorder chooses. Before any
// message each is named, as Ersa names a session, with `rename_session`:
// `scratch-a-<hex>` and `scratch-b-<hex>`. Every message then names its
// session with an `a:` or `b:` prefix (`b:until:...`, `a:nowait:...` and so
// on), and `$NAME_A` and `$NAME_B` in it are replaced by the two names.
// `until:` with no message sent to that session waits from its start, so
// `b:until:"type":"result"` waits for B to start a turn of its own.
// --mode-a and --mode-b set A's and B's `--permission-mode`. The run writes two fixture pairs
// under one number, `<NN>-<name>-a` and `<NN>-<name>-b`.
//
// The guard, on every run. A session's `ListAgents` lists every Claude
// session running on the machine, the recording person's own among them, and
// `SendMessage` can reach any of them without asking. So:
//   - the CLI gets `--settings` with a PreToolUse hook on every tool call
//     (merged into any --settings given; scripts/scratch-guard-hook.mjs),
//     which allows a SendMessage only when it addresses the other session of
//     the pair, refuses any other (and any in a run of one session), and
//     refuses a call whose input reaches the CLI's own folder or the
//     messaging socket; a refusal stops the run, and so does a permission
//     prompt the recorder would refuse on the same grounds;
//   - a SendMessage the CLI writes with any other target stops the run at
//     once, and one it ran that the hook did not check stops it too;
// and a stopped run writes nothing. Before anything is written, every name,
// id and path of a session outside the pair is replaced by a placeholder,
// wherever it appears, and a run where one survives writes nothing
// (scripts/scratch-pair.mjs).
//
// It auto-allows every other tool call, and the CLI runs with the user's own
// settings loaded (`--setting-sources user,project,local`, as Ersa runs it), so
// whatever the model chooses to run, runs with the user's hooks and rules.
// Only ever run it in a scratch directory.
//
// From Git Bash, set MSYS_NO_PATHCONV=1: otherwise a message such as
// "/rename x" reaches the CLI as "C:/Program Files/Git/rename x".
//
// Starts the CLI with Ersa's command line and environment (PROTO-CLAUDE-CODE-STREAM,
// Invocation), sends `initialize` and waits for its answer, sends each message
// and waits for its `result`, then closes stdin and waits for the exit. Then
// it copies the session record the CLI kept,
// `~/.claude/projects/<encoded cwd>/<session id>.jsonl`, as it stood after the run.
//
// Without --cwd it works in a new scratch git repository under the temp
// directory, never a real project. Afterwards it deletes that repository and
// the session record and registry file the run left in the real ~/.claude,
// unless --keep is given: then it prints the repository's path, so a later run
// can resume there with --cwd and --resume (and that run cleans up). It
// deletes nothing for a --cwd that is not one of its scratch directories.
// Never point --cwd at a real project. Writes, under --out or else
// docs/briefs/protocol/fixtures/claude-code/<version>/:
//   <NN>-<name>.jsonl          the CLI's stdout
//   <NN>-<name>.meta.json      command line, environment changes, stdin lines, timings
//   record/<NN>-<name>.jsonl   the session record after the run
//
// Everything passes through redact() (scripts/redact.mjs) before it is written,
// and the OS user name is replaced wherever it appears, since streamed tool
// input can split a path mid-name. The record keeps verbatim the entries the
// adapter reads (READ_ENTRIES), which hold a message from the other session
// of a --pair run too; every other entry is cut to
// its kind and its chain links (`uuid`, `parentUuid`, `logicalParentUuid`,
// `isSidechain`) and marked `"ersa_elided": true`, because those bodies are
// internal to the CLI and carry its system prompt and the recording machine's
// configuration. Set ERSA_CLAUDE to the claude executable if it is not on PATH.
//
// With --bare, the CLI also gets `--bare`, its minimal mode, which Ersa never
// passes: the recording shows what a session looks like if a future CLI starts
// that way by default (PROTO-CLAUDE-CODE-STREAM, Bare mode).
//
// With --signed-out, the CLI runs against a new scratch configuration folder
// (CLAUDE_CONFIG_DIR), signed in nowhere, so the run shows a signed-out
// session; the folder holds the session record and is deleted afterwards.
// With --settings <json>, the CLI also gets that JSON in its `--settings`, say
// '{"autoMemoryEnabled":false}' for a user who turned auto-memory off.
//
// With --trust, `initialize` attests the user's trust in the working
// directory (`workspaceTrust`), as Ersa does for a trusted project's session,
// and the CLI runs against a new scratch configuration folder
// (CLAUDE_CONFIG_DIR), so the trust it records never reaches the real one.
// That folder is logged in nowhere, so give no messages: the recording is the
// `initialize` exchange alone. The folder is deleted afterwards.

import { randomBytes, randomUUID, createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { READ_ENTRIES, SHOWN_ENTRIES, nextFixtureNumber, writeRecording } from "./redact.mjs";
import { ENV_REMOVED, ENV_SET, ERSA_ARGS, PICTURE, cliVersion, encodeCwd, keepFolder, recordingRun, removeScratch, scratchEnv, scratchFolder, scratchRepo } from "./claude-invocation.mjs";
import { MCP_SERVER, MCP_TOOLS, answerMcp } from "./mcp-canned.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const CLAUDE = process.env.ERSA_CLAUDE || "claude";

const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

const argv = process.argv.slice(2);
const option = (flag) => {
  const i = argv.indexOf(flag);
  if (i === -1) return undefined;
  const [, value] = argv.splice(i, 2);
  return value;
};
const flag = (name) => {
  const i = argv.indexOf(name);
  if (i !== -1) argv.splice(i, 1);
  return i !== -1;
};
const keep = flag("--keep");
const trust = flag("--trust");
const bare = flag("--bare");
const signedOut = flag("--signed-out");
const brief = flag("--brief");
const pairRun = flag("--pair");
const mcp = flag("--mcp");
const mcpDelayGiven = option("--mcp-delay");
// The slow tool's delays, one per call in order, the last for every call after.
const mcpDelays = mcpDelayGiven === undefined ? [] : mcpDelayGiven.split(",").map(Number);
const settings = option("--settings");
const model = option("--model");
const modes = { a: option("--mode-a"), b: option("--mode-b") };
const out = option("--out");
// `--env KEY=VALUE`, as often as needed: set in the CLI's environment and in
// the meta file's `env_set`.
const extraEnv = {};
for (let given; (given = option("--env")) !== undefined; ) {
  const at = given.indexOf("=");
  if (at < 1) {
    console.error(`--env takes KEY=VALUE, not ${given}`);
    process.exit(1);
  }
  extraEnv[given.slice(0, at)] = given.slice(at + 1);
}
const givenCwd = option("--cwd");
const resume = option("--resume");
const chooseId = flag("--session-id");
const fork = flag("--fork-session");
const cutOriginal = option("--cut-original");
const originalCwd = option("--original-cwd");
const [name, ...messages] = argv;
// What is left is the name and the messages. No message starts with `--`,
// so a flag this recorder does not know is a mistake, never a message.
const unknownFlag = messages.some((m) => m.startsWith("--"));
const CUT_POINTS = new Set(["tool-use", "prompt"]);
const singleOnly = keep || trust || signedOut || givenCwd || resume || chooseId || fork;
if (
  !name || !/^[a-z0-9-]+$/.test(name) || unknownFlag ||
  (cutOriginal !== undefined && !CUT_POINTS.has(cutOriginal) && !/^\d+$/.test(cutOriginal)) ||
  (messages.length === 0) !== trust ||
  (chooseId && resume && !fork) || (fork && !resume) || (cutOriginal !== undefined && !fork) || (originalCwd !== undefined && !fork) ||
  (pairRun && (singleOnly || messages.some((m) => !/^[ab]:/.test(m)))) || ((modes.a || modes.b) && !pairRun) ||
  (mcpDelayGiven !== undefined && (!mcp || mcpDelays.some((ms) => !Number.isInteger(ms) || ms < 0)))
) {
  console.error('usage: node scripts/record-claude-session.mjs <name> [--model <m>] [--brief] [--mcp [--mcp-delay <ms>[,<ms>...]]] [--out <dir>] [--cwd <dir>] [--resume <id> [--fork-session [--cut-original <lines>|tool-use|prompt] [--original-cwd <dir>]]] [--session-id] "<message>" [...]');
  console.error('       node scripts/record-claude-session.mjs <name> --pair [--mode-a <mode>] [--mode-b <mode>] [--model <m>] [--brief] [--out <dir>] "a:<message>" "b:<message>" [...]');
  console.error("       node scripts/record-claude-session.mjs <name> --trust");
  process.exit(1);
}

const version = cliVersion(CLAUDE);
if (!version) {
  console.error(`could not run ${CLAUDE} --version`);
  process.exit(1);
}

const dir = out ?? join(ROOT, "docs", "briefs", "protocol", "fixtures", "claude-code", version);
const number = existsSync(dir) ? nextFixtureNumber(dir) : "00";
const labels = pairRun ? ["a", "b"] : [null];
const stemOf = (label) => `${number}-${name}${label ? "-" + label : ""}`;
for (const label of labels) {
  if (existsSync(join(dir, stemOf(label) + ".jsonl"))) {
    console.error(`fixture ${stemOf(label)} already exists`);
    process.exit(1);
  }
}

// Only a directory this script makes may be deleted by it.
const isScratch = (cwd) => basename(cwd).startsWith("ersa-rec-") && resolve(dirname(cwd)) === resolve(tmpdir());

// The pair's names, and the sessions' ids the recorder chooses.
const hex = () => randomBytes(3).toString("hex");
const pairNames = pairRun ? { a: `scratch-a-${hex()}`, b: `scratch-b-${hex()}` } : {};
const chosenIds = Object.fromEntries(labels.map((label) => [label ?? "", chooseId || pairRun ? randomUUID() : null]));
// The guard reads the in-process servers the run declared beside the pair: an
// MCP tool of any other server is refused.
const pair = { names: Object.values(pairNames), ids: pairRun ? Object.values(chosenIds) : [], mcpServers: mcp ? [MCP_SERVER] : [] };
// How long a turn may take: five minutes, and the slow tool's longest delay.
const TURN_MS = 300_000 + Math.max(0, ...mcpDelays);
let mcpCalls = 0;
const nextDelay = () => mcpDelays[Math.min(mcpCalls++, mcpDelays.length - 1)] ?? 0;

// A scratch configuration (and the trust it records) goes however the run ends.
const configDir = trust || signedOut ? scratchFolder("ersa-rec-config-") : null;
const env = scratchEnv({ set: { ...extraEnv, ...(configDir && { CLAUDE_CONFIG_DIR: configDir }) } });

// The guard, the CLIs and their stop: scripts/claude-invocation.mjs. This
// recorder alone lets a tool call the guard allows ask and run.
const run = recordingRun({ claude: CLAUDE, pair, settings, allowTools: true });
const sessions = [];
const waitFor = (want, ms, s) => s.cli.next(want, ms);

// One CLI process, started as Ersa starts one.
function startSession(label, { cwd, args }) {
  const cli = run.start(args, { cwd, env });
  const s = {
    label,
    cwd,
    cli,
    // Turns owed: user messages sent, against `result` lines seen. Counted
    // here, not in a wait, since a `result` may come while nothing waits.
    messagesSent: 0,
    resultsSeen: 0,
    lastResult: null,
    // Where in stdout the latest user message was sent, for `until:`.
    sinceMessage: 0,
    turns: [],
    chosenId: null,
    // The in-process server's answers still to come, by the CLI's request id.
    mcpPending: new Map(),
  };
  s.sendMessage = (text) => {
    const content = text.startsWith("content:") ? JSON.parse(text.slice("content:".length).replaceAll("$PICTURE_PNG", PICTURE.toString("base64"))) : [{ type: "text", text }];
    s.sinceMessage = cli.stdout.length;
    s.messagesSent++;
    cli.send({ type: "user", message: { role: "user", content } });
  };
  // Waits until every turn owed so far has its `result`; false on the deadline.
  s.drain = async () => {
    while (s.resultsSeen < s.messagesSent) {
      const res = await waitFor((m) => m.type === "result" && s.resultsSeen >= s.messagesSent, TURN_MS, s);
      if (!res) return false;
    }
    return true;
  };
  s.init = () => cli.stdout.map((l) => parse(l.line)).find((m) => m?.type === "system" && m?.subtype === "init");
  cli.on((msg) => {
    if (msg.type === "result") {
      s.resultsSeen++;
      s.lastResult = msg;
    }
    if (msg.type === "control_request" && msg.request?.subtype === "mcp_message") answerMcpMessage(s, msg);
  });
  sessions.push(s);
  return s;
}

// The in-process server's side of an `mcp_message` the CLI sent: the canned
// answer, under the request's own id, as `response.mcp_response`. A server
// the run did not declare gets an error and no answer of the canned server's.
function answerMcpMessage(s, msg) {
  const { request_id: requestId, request } = msg;
  if (!mcp || request.server_name !== MCP_SERVER) {
    s.cli.send({ type: "control_response", response: { subtype: "error", request_id: requestId, error: `no in-process MCP server named ${request.server_name}` } });
    return;
  }
  // The CLI withdraws a call it no longer waits for (an interrupt, say) with
  // an MCP `notifications/cancelled` naming the call's JSON-RPC id (fixture
  // 2.1.330/11-mcp-slow-call): its answer, if still to come, never goes.
  const { message } = request;
  if (message?.method === "notifications/cancelled") {
    for (const pending of [...s.mcpPending.values()]) if (pending.rpcId === message.params?.requestId) pending.cancel();
  }
  let timer = null;
  let dropped = false;
  const cancel = () => {
    dropped = true;
    clearTimeout(timer);
    s.mcpPending.delete(requestId);
  };
  s.mcpPending.set(requestId, { cancel, rpcId: message?.id });
  const context = { picture: PICTURE, delayFor: nextDelay, wait: (ms) => new Promise((resolve) => (timer = setTimeout(resolve, ms))) };
  Promise.resolve(answerMcp(request.message, context)).then((answer) => {
    s.mcpPending.delete(requestId);
    if (dropped || run.refused) return;
    s.cli.send({ type: "control_response", response: { subtype: "success", request_id: requestId, response: { mcp_response: answer } } });
  });
}

// The command line for a session: Ersa's, then the run's own flags; the
// guard's `--settings` follows (claude-invocation.mjs).
function argsFor({ chosenId, mode }) {
  const base = mode ? ERSA_ARGS.map((a, i) => (ERSA_ARGS[i - 1] === "--permission-mode" ? mode : a)) : ERSA_ARGS;
  return [
    ...base,
    ...(resume ? ["--resume", resume] : []),
    ...(fork ? ["--fork-session"] : []),
    ...(chosenId ? ["--session-id", chosenId] : []),
    ...(bare ? ["--bare"] : []),
    ...(model ? ["--model", model] : []),
    ...(brief ? ["--brief"] : []),
  ];
}

// The original's record, as a fork must leave it.
const originalPath = fork ? join(homedir(), ".claude", "projects", encodeCwd(originalCwd ?? givenCwd ?? ""), `${resume}.jsonl`) : null;
function recordState(path) {
  const text = readFileSync(path, "utf8");
  return { lines: text.split("\n").filter((l) => l.trim()).length, sha256: createHash("sha256").update(text).digest("hex") };
}

// Start the sessions. A kept repository outlives the run, for a later --cwd.
for (const label of labels) {
  let cwd = givenCwd;
  if (cwd === undefined) {
    cwd = scratchRepo();
    if (keep) keepFolder(cwd);
  }
  const chosenId = chosenIds[label ?? ""];
  const s = startSession(label, { cwd, args: argsFor({ chosenId, mode: modes[label] }) });
  s.chosenId = chosenId;
}
// How many of the original's lines --cut-original keeps.
function cutTo(lines) {
  if (!CUT_POINTS.has(cutOriginal)) return Number(cutOriginal);
  const entries = lines.map((l) => parse(l));
  const isAnswer = (e) => e?.type === "assistant";
  const callsTool = (e) => isAnswer(e) && Array.isArray(e.message?.content) && e.message.content.some((b) => b?.type === "tool_use");
  const at = entries.findIndex(cutOriginal === "tool-use" ? callsTool : isAnswer);
  if (at === -1) throw new Error(`--cut-original ${cutOriginal}: the original's record has no such entry`);
  return cutOriginal === "tool-use" ? at + 1 : at;
}
let originalBefore = null;
let cutLines = null;
if (originalPath) {
  if (cutOriginal !== undefined) {
    const lines = readFileSync(originalPath, "utf8").split("\n").filter((l) => l.trim());
    cutLines = cutTo(lines);
    writeFileSync(originalPath, lines.slice(0, cutLines).join("\n") + "\n");
  }
  originalBefore = recordState(originalPath);
}

// `initialize`, then each pair member's name.
let initialized = true;
for (const s of sessions) {
  const answer = waitFor((m) => m.type === "control_response" && m.response?.request_id === "ersa-init-1", 60_000, s);
  const initialize = { subtype: "initialize", hooks: {} };
  if (trust) initialize.workspaceTrust = { accepted: true, directory: s.cwd };
  if (mcp) initialize.sdkMcpServers = [MCP_SERVER];
  s.cli.send({ type: "control_request", request_id: "ersa-init-1", request: initialize });
  s.initialized = !!(await answer);
  initialized &&= s.initialized;
}
const bySession = Object.fromEntries(sessions.map((s) => [s.label ?? "", s]));
const controlsSent = new Map();
async function control(s, request, turn) {
  const n = (controlsSent.get(s) ?? 0) + 1;
  controlsSent.set(s, n);
  const id = `ersa-${request.subtype ?? "control"}-${n}`;
  const answer = waitFor((m) => m.type === "control_response" && m.response?.request_id === id, 60_000, s);
  s.cli.send({ type: "control_request", request_id: id, request });
  const res = await answer;
  s.turns.push({ turn, control: request.subtype ?? null, got_response: !!res, subtype: res?.response?.subtype ?? null });
  return !!res;
}
if (initialized && pairRun) {
  for (const s of sessions) {
    // As Ersa names a session: before its first message, by its id.
    if (!(await control(s, { subtype: "rename_session", title: pairNames[s.label], source: "host", session_id: s.chosenId }, 0))) initialized = false;
  }
}

if (initialized) {
  for (const [n, raw] of messages.entries()) {
    if (run.refused) break;
    const label = pairRun ? raw[0] : "";
    let text = pairRun ? raw.slice(2) : raw;
    const s = bySession[label];
    text = text.replaceAll("$NAME_A", pairNames.a ?? "").replaceAll("$NAME_B", pairNames.b ?? "");
    const turn = n + 1;
    if (text.startsWith("control:")) {
      const sessionId = s.init()?.session_id ?? s.chosenId;
      const request = JSON.parse(text.slice("control:".length).replaceAll("$SESSION_ID", sessionId ?? ""));
      if (!(await control(s, request, turn))) break;
      continue;
    }
    if (text.startsWith("sleep:")) {
      await new Promise((r) => setTimeout(r, Number(text.slice("sleep:".length))));
      continue;
    }
    if (text.startsWith("until:")) {
      const needle = text.slice("until:".length);
      const seen = s.cli.stdout.slice(s.sinceMessage).some((l) => l.line.includes(needle));
      const res = seen || (await waitFor((m) => JSON.stringify(m).includes(needle), TURN_MS, s));
      s.turns.push({ turn, until: needle, seen: !!res });
      if (!res) break;
      continue;
    }
    if (text.startsWith("nowait:")) {
      s.sendMessage(text.slice("nowait:".length));
      s.turns.push({ turn, text: text.slice("nowait:".length), waited: false });
      continue;
    }
    if (!(await s.drain())) break;
    s.sendMessage(text);
    const ok = await s.drain();
    // The latest `result`: this message's own.
    const res = ok ? s.lastResult : null;
    s.turns.push({ turn, text, got_result: !!res, subtype: res?.subtype ?? null, is_error: res?.is_error ?? null });
    if (!res) break;
  }
  for (const s of sessions) if (!run.refused) await s.drain();
}

// Close each CLI, then wait for its exit, so nothing is still writing the
// record when it is read; stop the whole tree of one that does not go. An
// answer still to come goes nowhere now.
for (const s of sessions) for (const { cancel } of [...s.mcpPending.values()]) cancel();
for (const s of sessions) {
  let exit;
  try {
    exit = await s.cli.end(run.refused ? 10_000 : 30_000);
  } catch (error) {
    console.error(`${error.message}; its record is not copied`);
    process.exit(1);
  }
  // Stopped by the guard's kill, or stopped here after the wait.
  s.killed = exit.killed || (!!run.refused && exit.signal === null && exit.code !== 0);
  s.exit = exit.killed ? { code: null, signal: "timeout" } : { code: exit.code, signal: exit.signal };
}
const elapsed_ms = Date.now() - run.started;
run.finish();

// The session records: the init line names the session and the directory the
// CLI keyed it by.
// The id names a file this script reads and deletes, so it must be one.
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
for (const s of sessions) {
  const init = s.init();
  s.recordLines = null;
  s.recordPath = null;
  // A run that sends no message has no `init`; a chosen id still names its record.
  s.recordId = init?.session_id ?? s.chosenId;
  const recordCwd = typeof init?.cwd === "string" ? init.cwd : s.cwd;
  if (SESSION_ID_RE.test(s.recordId ?? "")) {
    s.recordPath = join(configDir ?? join(homedir(), ".claude"), "projects", encodeCwd(recordCwd), `${s.recordId}.jsonl`);
    if (existsSync(s.recordPath)) s.recordLines = readFileSync(s.recordPath, "utf8");
  }
}

// Leave nothing behind in the real ~/.claude or the temp directory, unless a
// resume run follows. Only a scratch directory's sessions are deleted: their
// project folder in ~/.claude holds the recorder's runs and nothing else.
function cleanUp() {
  for (const s of sessions) {
    if (!keep && isScratch(s.cwd)) {
      // And only the folder named after this scratch directory, whatever the CLI said.
      const projectDir = s.recordPath && dirname(s.recordPath);
      if (projectDir && basename(projectDir).endsWith(encodeCwd(basename(s.cwd)))) {
        rmSync(projectDir, { recursive: true, force: true });
      }
      removeScratch(s.cwd);
    }
    // A killed CLI cannot remove its registry file; one that exited removed its
    // own. The file is named by the CLI's pid, which is not the spawned pid when
    // a shim started it, so it is found by the session it names; killed before
    // `init` named a session, by the spawned pid.
    if (s.killed) {
      const registry = join(homedir(), ".claude", "sessions");
      for (const file of existsSync(registry) ? readdirSync(registry) : []) {
        if (!file.endsWith(".json")) continue;
        try {
          const entry = JSON.parse(readFileSync(join(registry, file), "utf8"));
          const ours = s.recordId ? entry?.sessionId === s.recordId : entry?.pid === s.cli.child.pid;
          if (ours) rmSync(join(registry, file), { force: true });
        } catch {
          // Not ours to judge.
        }
      }
    }
  }
}

if (run.refused) {
  cleanUp();
  console.error(`stopped: ${run.refused}. Nothing was written.`);
  process.exit(2);
}

// What each session's meta file holds, before the redaction.
const checked = run.checked();
const metaOf = (s) => {
  const init = s.init();
  return JSON.stringify(
    {
      recorded_at: new Date(run.started).toISOString(),
      claude_code_version: version,
      executable: CLAUDE,
      args: s.cli.args,
      env_set: { ...ENV_SET, ...extraEnv },
      env_removed: ENV_REMOVED,
      bidirectional: true,
      scratch_config_dir: trust || signedOut,
      cwd_was_scratch_git_repo: givenCwd === undefined,
      session_id: init?.session_id ?? null,
      ...(pairRun && { pair: { this_session: s.label, names: pairNames } }),
      ...(mcp && { mcp: { servers: [MCP_SERVER], tools: MCP_TOOLS.map((t) => t.name), delays_ms: mcpDelays } }),
      guard: { hook: "PreToolUse, every tool (scripts/scratch-guard-hook.mjs)", send_targets_allowed: pair.names, calls_checked: checked.filter((e) => s.cli.stdout.some((l) => l.line.includes(e.tool_use_id))).length },
      ...(originalBefore && {
        fork_original: { session_id: resume, cut_to_lines: cutLines, before: originalBefore, after: recordState(originalPath) },
      }),
      session_record: s.recordLines === null ? null : `record/${stemOf(s.label)}.jsonl`,
      session_record_verbatim_entries: [...READ_ENTRIES, ...SHOWN_ENTRIES],
      exit_code: s.exit.code,
      signal: s.exit.signal,
      elapsed_ms,
      stderr: s.cli.stderr,
      stdout_lines: s.cli.stdout.length,
      stdout_timing_ms: s.cli.stdout.map((l) => l.t),
      sent: s.cli.sent,
      turns: s.turns,
    },
    null,
    2,
  ) + "\n";
};

// Everything passes the shared redaction and checks before it is written
// (redact.mjs, writeRecording), or nothing is.
const result = writeRecording(
  {
    streams: sessions.map((s) => ({ path: join(dir, stemOf(s.label) + ".jsonl"), lines: s.cli.stdout.map((l) => l.line) })),
    records: sessions.filter((s) => s.recordLines !== null).map((s) => ({ path: join(dir, "record", stemOf(s.label) + ".jsonl"), text: s.recordLines })),
    others: sessions.map((s) => ({ path: join(dir, stemOf(s.label) + ".meta.json"), text: metaOf(s) })),
  },
  { pair },
);
cleanUp();
if (result.refused) {
  console.error(`stopped: ${result.refused}${result.findings.length ? `:\n  ${result.findings.join("\n  ")}` : ""}`);
  process.exit(2);
}

for (const s of sessions) {
  const init = s.init();
  console.log(`recorded ${stemOf(s.label)} (${version}) in ${s.cwd}${keep ? " (kept)" : " (cleaned up)"}${s.label ? ` as ${pairNames[s.label]}` : ""}`);
  console.log(`  session ${init?.session_id ?? s.chosenId ?? "?"}: exit ${s.exit.code ?? s.exit.signal}, ${s.cli.stdout.length} lines out, ${s.cli.sent.length} in, ${elapsed_ms} ms, record ${s.recordLines === null ? "NOT FOUND" : "copied"}`);
  for (const t of s.turns) {
    if (t.until !== undefined) console.log(`  turn ${t.turn}: until ${t.until} ${t.seen ? "seen" : "NOT SEEN"}`);
    else if (t.waited === false) console.log(`  turn ${t.turn}: written without waiting`);
    else if (t.control) console.log(`  turn ${t.turn}: ${t.control} ${t.got_response ? t.subtype : "NO RESPONSE"}`);
    else console.log(`  turn ${t.turn}: ${t.got_result ? t.subtype : "NO RESULT"}${t.is_error ? " (error)" : ""}`);
  }
  if (s.cli.stderr) console.log("stderr:", s.cli.stderr.trim().slice(0, 400));
}
console.log(`other sessions blanked: ${result.peers.blanked_rows} row(s), ${result.peers.blanked_values} value(s), from ${result.peers.list_calls} ListAgents call(s)`);
