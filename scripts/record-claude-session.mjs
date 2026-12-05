#!/usr/bin/env node
// Records a Claude Code session the way Ersa runs one, as a protocol fixture
// pair: the live stream and the CLI's own session record for the same run.
//
//   node scripts/record-claude-session.mjs <name> [--keep] [--bare] [--signed-out] [--settings <json>] [--model <model>] [--brief] [--out <dir>] [--cwd <dir>] [--resume <session id> [--fork-session [--cut-original <lines>] [--original-cwd <dir>]]] [--session-id] "<message 1>" ["<message 2>" ...]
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
// first cuts the original's record to its first <lines> lines, which is what
// a process killed part way through a turn leaves. --original-cwd names where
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

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

import { CHECKOUT, PLACEHOLDER_REPO, checkWritten, nextFixtureNumber, redact, scrubUserName } from "./redact.mjs";
import { ENV_REMOVED, ENV_SET, ERSA_ARGS, commandFor, encodeCwd } from "./claude-invocation.mjs";
import { SEND_TOOL, guardTool, guardedSettings, readGuardLog, redactPeers } from "./scratch-pair.mjs";
import { MCP_SERVER, MCP_TOOLS, answerMcp } from "./mcp-canned.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const CLAUDE = process.env.ERSA_CLAUDE || "claude";

// The session record entries the adapter reads (PROTO-CLAUDE-CODE-STREAM, Session record).
// A `system` entry is read only for the subtypes named here, as "system/<subtype>",
// and an `attachment` only for the types named, as "attachment/<type>": a
// message a turn takes in part way is read from its `queue-operation` and its
// `queued_command` attachment, which holds only the message the recording sent.
const READ_ENTRIES = new Set([
  "user",
  "assistant",
  "custom-title",
  "ai-title",
  "last-prompt",
  "system/local_command",
  "queue-operation",
  "attachment/queued_command",
]);
// Entries the adapter does not read yet but a recording is made to show, kept
// verbatim too: a compaction's boundary. It carries neither the CLI's system
// prompt nor the machine's configuration.
const SHOWN_ENTRIES = new Set(["system/compact_boundary"]);
const VERBATIM = (entry) =>
  [READ_ENTRIES, SHOWN_ENTRIES].some(
    (set) =>
      set.has(entry.type) ||
      set.has(`${entry.type}/${entry.subtype}`) ||
      set.has(`${entry.type}/${entry.attachment?.type}`),
  );

const USER_NAME = userInfo().username;
// The checkout's own path first: a worktree sits inside the repository, whose
// rule would leave the worktree's folder name (the guard hook's path names it).
// And this Node's own path, in the guard hook's command, is written as `node`.
const NODE = process.execPath.replace(/\\/g, "/");
const scrub = (text) => scrubUserName(redact(text.split(CHECKOUT).join(PLACEHOLDER_REPO).split(NODE).join("node")), USER_NAME);

// Every line of the record that is not an entry the adapter reads becomes a
// marker; nothing else passes through, not even a line that does not parse.
function elide(recordText) {
  return recordText
    .split("\n")
    .map((line) => {
      if (!line.trim()) return line;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        return JSON.stringify({ type: "unparsable", ersa_elided: true });
      }
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        return JSON.stringify({ type: "not-an-object", ersa_elided: true });
      }
      if (VERBATIM(entry)) return line;
      const kept = { type: entry.type };
      if (entry.subtype !== undefined) kept.subtype = entry.subtype;
      // The links that make the conversation's chain, which runs through
      // these entries too.
      for (const key of ["uuid", "parentUuid", "logicalParentUuid", "isSidechain"]) {
        if (entry[key] !== undefined) kept[key] = entry[key];
      }
      if (entry.attachment?.type !== undefined) kept.attachment = { type: entry.attachment.type };
      kept.ersa_elided = true;
      return JSON.stringify(kept);
    })
    .join("\n");
}

// A `get_context_usage` answer also lists the recording machine's own setup:
// its agents, skills, MCP tools, memory files and the context grid drawn from
// them. Keep the figures and the per-category totals; every other field
// becomes `"ersa_elided"`, so the answer's shape still shows.
const CONTEXT_USAGE_KEPT = new Set([
  "totalTokens",
  "maxTokens",
  "rawMaxTokens",
  "model",
  "percentage",
  "autocompactSource",
  "autoCompactThreshold",
  "isAutoCompactEnabled",
  "apiUsage",
  "categories",
]);
function elideStdoutLine(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return line;
  }
  const answer = message?.type === "control_response" ? message.response?.response : undefined;
  if (!String(message?.response?.request_id ?? "").startsWith("ersa-get_context_usage-") || !answer) return line;
  for (const key of Object.keys(answer)) {
    if (!CONTEXT_USAGE_KEPT.has(key)) answer[key] = "ersa_elided";
  }
  return JSON.stringify(message);
}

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
const singleOnly = keep || trust || signedOut || givenCwd || resume || chooseId || fork;
if (
  !name || !/^[a-z0-9-]+$/.test(name) ||
  (messages.length === 0) !== trust ||
  (chooseId && resume && !fork) || (fork && !resume) || (cutOriginal !== undefined && !fork) || (originalCwd !== undefined && !fork) ||
  (pairRun && (singleOnly || messages.some((m) => !/^[ab]:/.test(m)))) || ((modes.a || modes.b) && !pairRun) ||
  (mcpDelayGiven !== undefined && (!mcp || mcpDelays.some((ms) => !Number.isInteger(ms) || ms < 0)))
) {
  console.error('usage: node scripts/record-claude-session.mjs <name> [--model <m>] [--brief] [--mcp [--mcp-delay <ms>[,<ms>...]]] [--out <dir>] [--cwd <dir>] [--resume <id> [--fork-session [--cut-original <lines>] [--original-cwd <dir>]]] [--session-id] "<message>" [...]');
  console.error('       node scripts/record-claude-session.mjs <name> --pair [--mode-a <mode>] [--mode-b <mode>] [--model <m>] [--brief] [--out <dir>] "a:<message>" "b:<message>" [...]');
  console.error("       node scripts/record-claude-session.mjs <name> --trust");
  process.exit(1);
}

const [program, programArgs] = commandFor(CLAUDE);
const version = spawnSync(program, [...programArgs, "--version"], { encoding: "utf8" }).stdout?.trim().split(/\s+/)[0];
if (!version) {
  console.error(`could not run ${CLAUDE} --version`);
  process.exit(1);
}

const dir = out ?? join(ROOT, "docs", "briefs", "protocol", "fixtures", "claude-code", version);
mkdirSync(join(dir, "record"), { recursive: true });
const number = nextFixtureNumber(dir);
const labels = pairRun ? ["a", "b"] : [null];
const stemOf = (label) => `${number}-${name}${label ? "-" + label : ""}`;
for (const label of labels) {
  if (existsSync(join(dir, stemOf(label) + ".jsonl"))) {
    console.error(`fixture ${stemOf(label)} already exists`);
    process.exit(1);
  }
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
const PICTURE = picturePng();

function scratchRepo() {
  const repo = mkdtempSync(join(tmpdir(), "ersa-rec-"));
  const git = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "--quiet");
  // The CLI quotes the git user in its prompt; keep the owner's out of it.
  git("config", "user.name", "Ersa recorder");
  git("config", "user.email", "recorder@example.com");
  writeFileSync(join(repo, "README.md"), "Scratch repository for an Ersa protocol recording.\n");
  // A second file, so a recording can read two at once.
  writeFileSync(join(repo, "NOTES.md"), "Notes for the scratch repository.\n");
  // A picture, so a recording can attach one or read one.
  writeFileSync(join(repo, "picture.png"), PICTURE);
  git("add", "README.md", "NOTES.md", "picture.png");
  git("commit", "--quiet", "-m", "Scratch");
  return repo;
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

// Removals first, then Ersa's own entrypoint.
const env = { ...process.env };
for (const key of ENV_REMOVED) delete env[key];
Object.assign(env, ENV_SET, extraEnv);
const configDir = trust || signedOut ? mkdtempSync(join(tmpdir(), "ersa-rec-config-")) : null;
if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
// However this script ends, the scratch configuration (and the trust it
// records) goes. Registered before any CLI starts, so it runs after the kills
// registered below, when no CLI holds its files open.
const cleanups = [];
process.on("exit", () => {
  for (const session of sessions) session.kill();
  for (const clean of cleanups) clean();
});
if (configDir) cleanups.push(() => rmSync(configDir, { recursive: true, force: true }));
// What the guard hook reads and writes (scratch-guard-hook.mjs).
const guardDir = mkdtempSync(join(tmpdir(), "ersa-rec-guard-"));
cleanups.push(() => rmSync(guardDir, { recursive: true, force: true }));
const guardLog = join(guardDir, "guard.jsonl");
env.ERSA_GUARD_PAIR = JSON.stringify(pair);
env.ERSA_GUARD_LOG = guardLog;

const started = Date.now();
// Set when the guard stops the run: why. A stopped run writes nothing.
let refused = null;
// Every wait in progress, so a stop ends them at once.
const waits = new Set();
const sessions = [];

function stop(reason) {
  if (!refused) refused = reason;
  for (const session of sessions) session.kill();
  for (const done of [...waits]) done(null);
}

function waitFor(want, ms, owner) {
  return new Promise((resolve) => {
    if (refused) return resolve(null);
    const done = (msg) => {
      clearTimeout(timer);
      waits.delete(done);
      owner.waiting = null;
      resolve(msg);
    };
    const timer = setTimeout(() => done(null), ms);
    waits.add(done);
    owner.waiting = { want, resolve: done };
  });
}

// One CLI process, started as Ersa starts one.
function startSession(label, { cwd, args }) {
  // On POSIX the CLI leads its own process group, so a kill reaches whatever
  // it started too (tool shells, MCP servers).
  const detached = process.platform !== "win32";
  const child = spawn(program, [...programArgs, ...args], { cwd, env, detached, stdio: ["pipe", "pipe", "pipe"] });
  const s = {
    label,
    cwd,
    args,
    child,
    childExited: false,
    stdoutLines: [],
    sent: [],
    stderr: "",
    waiting: null,
    // Turns owed: user messages sent, against `result` lines seen. Counted
    // here, not in a wait, since a `result` may come while nothing waits.
    messagesSent: 0,
    resultsSeen: 0,
    lastResult: null,
    // Where in stdout the latest user message was sent, for `until:`.
    sinceMessage: 0,
    // The SendMessage calls the CLI wrote.
    sendUses: new Set(),
    turns: [],
    chosenId: null,
    // The in-process server's answers still to come, by the CLI's request id.
    mcpPending: new Map(),
  };
  child.on("exit", () => (s.childExited = true));
  s.exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  s.kill = () => {
    if (s.childExited) return;
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
    } else {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  };
  // A CLI that exits early closes its stdin; a write then fails here, not as a crash.
  child.stdin.on("error", () => {});
  s.send = (obj) => {
    const line = JSON.stringify(obj);
    s.sent.push({ t: Date.now() - started, line });
    child.stdin.write(line + "\n");
  };
  s.sendMessage = (text) => {
    const content = text.startsWith("content:") ? JSON.parse(text.slice("content:".length).replaceAll("$PICTURE_PNG", PICTURE.toString("base64"))) : [{ type: "text", text }];
    s.sinceMessage = s.stdoutLines.length;
    s.messagesSent++;
    s.send({ type: "user", message: { role: "user", content } });
  };
  // Waits until every turn owed so far has its `result`; false on the deadline.
  s.drain = async () => {
    while (s.resultsSeen < s.messagesSent) {
      const res = await waitFor((m) => m.type === "result" && s.resultsSeen >= s.messagesSent, TURN_MS, s);
      if (!res) return false;
    }
    return true;
  };
  s.init = () => s.stdoutLines.map((l) => parse(l.line)).find((m) => m?.type === "system" && m?.subtype === "init");

  let buffer = "";
  child.stderr.on("data", (d) => (s.stderr += d.toString()));
  child.stdout.on("data", (d) => {
    buffer += d.toString();
    let i;
    while ((i = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, i).replace(/\r$/, "");
      buffer = buffer.slice(i + 1);
      if (!line) continue;
      s.stdoutLines.push({ t: Date.now() - started, line });
      const msg = parse(line);
      if (!msg || typeof msg !== "object") continue;
      if (msg.type === "result") {
        s.resultsSeen++;
        s.lastResult = msg;
      }
      watchMessages(s, msg);
      if (msg.type === "control_request" && msg.request?.subtype === "can_use_tool") {
        const { tool_name: tool, input } = msg.request;
        const reason = guardTool(tool, input, pair);
        // Allow with the input as asked, the way Ersa answers an unedited
        // allow; or deny, and stop the run.
        s.send({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: msg.request_id,
            response: reason ? { behavior: "deny", message: reason } : { behavior: "allow", updatedInput: input },
          },
        });
        if (reason) stop(`a permission prompt: ${reason}`);
      }
      if (msg.type === "control_request" && msg.request?.subtype === "mcp_message") answerMcpMessage(s, msg);
      if (s.waiting?.want(msg)) s.waiting.resolve(msg);
    }
  });
  sessions.push(s);
  return s;
}

// The guard's watch on what the CLI writes: a SendMessage it means to make to
// a target outside the pair stops the run at once, and one it ran without
// asking means the ask rule did not hold, so the run stops too.
function watchMessages(s, msg) {
  const blocks = Array.isArray(msg.message?.content) ? msg.message.content : [];
  if (msg.type === "assistant") {
    for (const b of blocks.filter((b) => b?.type === "tool_use" && b.name === SEND_TOOL)) {
      s.sendUses.add(b.id);
      const reason = guardTool(SEND_TOOL, b.input, pair);
      if (reason) stop(`the CLI's tool call: ${reason}`);
    }
  }
  if (msg.type === "user") {
    for (const b of blocks.filter((b) => b?.type === "tool_result" && s.sendUses.has(b.tool_use_id))) {
      // The hook runs before the tool, so its line is in the log by now.
      if (!readGuardLog(guardLog).some((e) => e.tool_use_id === b.tool_use_id)) stop("the CLI ran a SendMessage the guard hook did not check");
    }
  }
}

// The in-process server's side of an `mcp_message` the CLI sent: the canned
// answer, under the request's own id, as `response.mcp_response`. A server
// the run did not declare gets an error and no answer of the canned server's.
function answerMcpMessage(s, msg) {
  const { request_id: requestId, request } = msg;
  if (!mcp || request.server_name !== MCP_SERVER) {
    s.send({ type: "control_response", response: { subtype: "error", request_id: requestId, error: `no in-process MCP server named ${request.server_name}` } });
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
    if (dropped || refused) return;
    s.send({ type: "control_response", response: { subtype: "success", request_id: requestId, response: { mcp_response: answer } } });
  });
}

// A refusal of the hook's stops the run; the log is read as the run goes.
const guardWatch = setInterval(() => {
  const refusal = readGuardLog(guardLog).find((e) => e.refused);
  if (refusal) stop(`the guard hook: ${refusal.refused}`);
}, 200);

// The command line for a session: Ersa's, then the run's own flags.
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
    "--settings",
    guardedSettings(settings),
  ];
}

// The original's record, as a fork must leave it.
const originalPath = fork ? join(homedir(), ".claude", "projects", encodeCwd(originalCwd ?? givenCwd ?? ""), `${resume}.jsonl`) : null;
function recordState(path) {
  const text = readFileSync(path, "utf8");
  return { lines: text.split("\n").filter((l) => l.trim()).length, sha256: createHash("sha256").update(text).digest("hex") };
}

// Start the sessions.
for (const label of labels) {
  const cwd = givenCwd ?? scratchRepo();
  const chosenId = chosenIds[label ?? ""];
  const s = startSession(label, { cwd, args: argsFor({ chosenId, mode: modes[label] }) });
  s.chosenId = chosenId;
}
let originalBefore = null;
if (originalPath) {
  if (cutOriginal !== undefined) {
    const lines = readFileSync(originalPath, "utf8").split("\n").filter((l) => l.trim());
    writeFileSync(originalPath, lines.slice(0, Number(cutOriginal)).join("\n") + "\n");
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
  s.send({ type: "control_request", request_id: "ersa-init-1", request: initialize });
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
  s.send({ type: "control_request", request_id: id, request });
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
    if (refused) break;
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
      const seen = s.stdoutLines.slice(s.sinceMessage).some((l) => l.line.includes(needle));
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
  for (const s of sessions) if (!refused) await s.drain();
}

// Close each CLI, then wait for its exit, so nothing is still writing the
// record when it is read; kill the whole tree of one that does not go. An
// answer still to come goes nowhere now.
for (const s of sessions) for (const { cancel } of [...s.mcpPending.values()]) cancel();
for (const s of sessions) s.child.stdin.end();
for (const s of sessions) {
  let exit = await Promise.race([s.exited, new Promise((r) => setTimeout(() => r(null), refused ? 10_000 : 30_000))]);
  s.killed = false;
  if (exit === null) {
    s.kill();
    s.killed = true;
    const gone = await Promise.race([s.exited, new Promise((r) => setTimeout(() => r(null), 10_000))]);
    if (gone === null) {
      console.error(`could not stop the CLI (pid ${s.child.pid}); its record is not copied`);
      process.exit(1);
    }
    exit = { code: null, signal: "timeout" };
  } else if (refused && exit.signal === null && exit.code !== 0) {
    // Stopped by the guard's kill.
    s.killed = true;
  }
  s.exit = exit;
}
const elapsed_ms = Date.now() - started;
clearInterval(guardWatch);
// A refusal logged as the run ended still stops it.
const lateRefusal = readGuardLog(guardLog).find((e) => e.refused);
if (lateRefusal && !refused) refused = `the guard hook: ${lateRefusal.refused}`;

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
      rmSync(s.cwd, { recursive: true, force: true });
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
          const ours = s.recordId ? entry?.sessionId === s.recordId : entry?.pid === s.child.pid;
          if (ours) rmSync(join(registry, file), { force: true });
        } catch {
          // Not ours to judge.
        }
      }
    }
  }
}

if (refused) {
  cleanUp();
  console.error(`stopped: ${refused}. Nothing was written.`);
  process.exit(2);
}

// What each session's files would hold, before the redaction.
const metaOf = (s) => {
  const init = s.init();
  return JSON.stringify(
    {
      recorded_at: new Date(started).toISOString(),
      claude_code_version: version,
      executable: CLAUDE,
      args: s.args,
      env_set: { ...ENV_SET, ...extraEnv },
      env_removed: ENV_REMOVED,
      bidirectional: true,
      scratch_config_dir: trust || signedOut,
      cwd_was_scratch_git_repo: givenCwd === undefined,
      session_id: init?.session_id ?? null,
      ...(pairRun && { pair: { this_session: s.label, names: pairNames } }),
      ...(mcp && { mcp: { servers: [MCP_SERVER], tools: MCP_TOOLS.map((t) => t.name), delays_ms: mcpDelays } }),
      guard: { hook: "PreToolUse, every tool (scripts/scratch-guard-hook.mjs)", send_targets_allowed: pair.names, calls_checked: readGuardLog(guardLog).filter((e) => e.tool_use_id && s.stdoutLines.some((l) => l.line.includes(e.tool_use_id))).length },
      ...(originalBefore && {
        fork_original: { session_id: resume, cut_to_lines: cutOriginal === undefined ? null : Number(cutOriginal), before: originalBefore, after: recordState(originalPath) },
      }),
      session_record: s.recordLines === null ? null : `record/${stemOf(s.label)}.jsonl`,
      session_record_verbatim_entries: [...READ_ENTRIES, ...SHOWN_ENTRIES],
      exit_code: s.exit.code,
      signal: s.exit.signal,
      elapsed_ms,
      stderr: s.stderr,
      stdout_lines: s.stdoutLines.length,
      stdout_timing_ms: s.stdoutLines.map((l) => l.t),
      sent: s.sent,
      turns: s.turns,
    },
    null,
    2,
  ) + "\n";
};

let redacted;
try {
  const withRecords = sessions.filter((s) => s.recordLines !== null);
  redacted = redactPeers(
    {
      streams: sessions.map((s) => s.stdoutLines.map((l) => elideStdoutLine(l.line))),
      records: withRecords.map((s) => elide(s.recordLines)),
      others: sessions.map(metaOf),
    },
    pair,
  );
  redacted.recordOf = new Map(withRecords.map((s, i) => [s, redacted.records[i]]));
} catch (e) {
  cleanUp();
  console.error(`stopped: ${e.message}`);
  process.exit(2);
}

const written = [];
sessions.forEach((s, i) => {
  const stem = stemOf(s.label);
  const files = [
    [join(dir, stem + ".jsonl"), redacted.streams[i].join("\n") + "\n"],
    [join(dir, stem + ".meta.json"), redacted.others[i]],
    ...(redacted.recordOf.has(s) ? [[join(dir, "record", stem + ".jsonl"), redacted.recordOf.get(s)]] : []),
  ];
  for (const [file, text] of files) {
    writeFileSync(file, scrub(text));
    written.push(file);
  }
});

// The scrub matches the user name as a word; say so if it survives elsewhere.
for (const file of written) {
  if (USER_NAME.length >= 3 && readFileSync(file, "utf8").toLowerCase().includes(USER_NAME.toLowerCase())) {
    console.error(`WARNING: ${file} still contains the user name; redact it before committing`);
  }
}
// The redactor has run; an account detail it missed fails the recording here.
checkWritten(written);
cleanUp();

for (const s of sessions) {
  const init = s.init();
  console.log(`recorded ${stemOf(s.label)} (${version}) in ${s.cwd}${keep ? " (kept)" : " (cleaned up)"}${s.label ? ` as ${pairNames[s.label]}` : ""}`);
  console.log(`  session ${init?.session_id ?? s.chosenId ?? "?"}: exit ${s.exit.code ?? s.exit.signal}, ${s.stdoutLines.length} lines out, ${s.sent.length} in, ${elapsed_ms} ms, record ${s.recordLines === null ? "NOT FOUND" : "copied"}`);
  for (const t of s.turns) {
    if (t.until !== undefined) console.log(`  turn ${t.turn}: until ${t.until} ${t.seen ? "seen" : "NOT SEEN"}`);
    else if (t.waited === false) console.log(`  turn ${t.turn}: written without waiting`);
    else if (t.control) console.log(`  turn ${t.turn}: ${t.control} ${t.got_response ? t.subtype : "NO RESPONSE"}`);
    else console.log(`  turn ${t.turn}: ${t.got_result ? t.subtype : "NO RESULT"}${t.is_error ? " (error)" : ""}`);
  }
  if (s.stderr) console.log("stderr:", s.stderr.trim().slice(0, 400));
}
console.log(`other sessions blanked: ${redacted.blanked_rows} row(s), ${redacted.blanked_values} value(s), from ${redacted.list_calls} ListAgents call(s)`);
