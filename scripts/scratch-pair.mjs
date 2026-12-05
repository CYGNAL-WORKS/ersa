// What keeps a recording of the CLI's own cross-session messaging to the
// recorder's own sessions (the "scratch pair"), for record-claude-session.mjs.
//
// A scratch session's `ListAgents` lists every Claude session running on the
// machine, the recording person's own among them. The owner allowed such a
// recording on two conditions (2026-12-04): every session name, id and path
// that is not one of the scratch pair is blanked before anything is written
// into the repository, and no message is sent to a target outside the pair.
// `guardTool` decides the second; `redactPeers` does the first and refuses
// (throws) when it cannot show that nothing is left.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// --- The refusal -----------------------------------------------------------

// The CLI's tool for messaging another session, and the one that lists them.
export const SEND_TOOL = "SendMessage";
export const LIST_TOOL = "ListAgents";

// The guard runs as a PreToolUse hook on every tool call, whatever the
// session's permission mode: SendMessage needs no permission, so no prompt
// would ever show it to the recorder, and a hook leaves no line on the stream.
// The hook (scratch-guard-hook.mjs) reads the pair from ERSA_GUARD_PAIR and
// logs each call it checked to ERSA_GUARD_LOG, one JSON line each.
export const GUARD_HOOK = fileURLToPath(new URL("./scratch-guard-hook.mjs", import.meta.url));

// The hook's command line, run by the CLI's hook shell (bash on Windows too):
// this Node and the hook script, both by full path, with forward slashes.
export function guardCommand(node = process.execPath, hook = GUARD_HOOK) {
  const quote = (p) => `"${p.replace(/\\/g, "/")}"`;
  return `${quote(node)} ${quote(hook)}`;
}

// `given`, a `--settings` JSON text or nothing, with the guard hook added.
export function guardedSettings(given, command = guardCommand()) {
  const settings = given ? JSON.parse(given) : {};
  const hooks = settings.hooks ?? {};
  const entry = { matcher: "*", hooks: [{ type: "command", command }] };
  return JSON.stringify({ ...settings, hooks: { ...hooks, PreToolUse: [...(hooks.PreToolUse ?? []), entry] } });
}

// The hook's log: each tool call it checked, `{ tool_use_id, tool_name, refused }`.
export function readGuardLog(path) {
  if (!path || !existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

// A SendMessage target as the model writes it, without a trailing ` [ref]`.
const bareTarget = (to) => String(to ?? "").replace(/\s*\[[^\]]*\]\s*$/, "").trim();

// Whether a tool input reaches the CLI's own data or the messaging sockets:
// the `.claude` folder (other sessions' records and registry), a named pipe,
// or the messaging socket's variables.
function touchesClaudeData(input) {
  const leaves = [];
  const walk = (v) => {
    if (typeof v === "string") leaves.push(v);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(input);
  return leaves.some(
    (s) => /\.claude(?![A-Za-z0-9])/i.test(s) || /[\\/]{2}\.[\\/]pipe/i.test(s) || /CLAUDE_CODE_MESSAGING/i.test(s),
  );
}

// An MCP tool's name: `mcp__<server>__<tool>`.
const MCP_TOOL = /^mcp__(.*?)__/;
// The CLI's own tools that read an MCP server's resources, by the server's name.
const MCP_RESOURCE_TOOLS = new Set(["ListMcpResourcesTool", "ReadMcpResourceTool"]);

// The recorder's answer to a tool call it is asked about: `null` to allow,
// else the reason it refuses (and stops the run). `pair` holds the names and
// session ids a SendMessage may address; a run of one session has none. Its
// `mcpServers` names the in-process MCP servers the run declared (--mcp).
export function guardTool(toolName, input, pair) {
  // The CLI also loads the recording person's own MCP servers, connectors to
  // their accounts among them: a call to one would use the account in a way
  // the recording was not allowed to, so only the run's own servers pass.
  // The CLI's own resource tools reach a server by the `server` they name, or
  // every server when they name none.
  const server = String(toolName).startsWith("mcp__") ? MCP_TOOL.exec(toolName)?.[1] : MCP_RESOURCE_TOOLS.has(toolName) ? input?.server : undefined;
  if (String(toolName).startsWith("mcp__") || MCP_RESOURCE_TOOLS.has(toolName)) {
    if (!server || !(pair.mcpServers ?? []).includes(server)) return `an MCP tool of a server that is not one the recording declared (${toolName}${server ? ` on ${server}` : ""}) was refused`;
  }
  if (toolName === SEND_TOOL) {
    const to = bareTarget(input?.to);
    const allowed = [...pair.names, ...pair.ids];
    if (!to || !allowed.includes(to)) return `a message to a target outside the scratch pair (${allowed.length ? "allowed: " + pair.names.join(", ") : "this run has no pair"}) was refused`;
    return null;
  }
  if (touchesClaudeData(input)) return `a ${toolName} call that reaches the CLI's own data or messaging socket was refused`;
  return null;
}

// --- The redaction ---------------------------------------------------------

export const PLACEHOLDER_REF = "000000";
export const BLANKED = "ersa_redacted";
const placeholderName = (n) => `other-session-${n}`;

// Fields of a ListAgents row, or values of its structured result, that name
// no one: kinds, states and hosts. Anything else of a foreign row is replaced
// wherever it appears in the run.
const GENERIC = /^(?:interactive|headless|background|idle|busy|working|waiting|local|remote|cloud|(?:(?:peer|other|local|cloud|remote control|claude desktop) )?(?:sessions?|peers?|agents?)|subagents?|teammates?|started .* ago|\d+\s*[smhd](?: ago)?|true|false|null)$/i;
// A row: `<name> [<ref>]  ·  <field>  ·  ...` (read from 2.1.330's ListAgents).
const ROW = /^(\s*)(.+?) \[([0-9a-f]{4,16})\](.*)$/i;
// Lines that name no session: a count's heading, a bracketed notice, a heading
// of words alone ending in a colon.
const TEMPLATES = [/^\s*$/, /^\s*Peer sessions \(\d+\):\s*$/, /^\s*\[[^\]·]*\]\s*$/, /^\s*[A-Za-z][A-Za-z ]*(?:\(\d+\))?:\s*$/];

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Every spelling a value takes in the written text: as is, JSON-escaped once
// (a string field) and twice (a stdin line kept as a string in a meta file).
const spellings = (s) => {
  const once = JSON.stringify(s).slice(1, -1);
  const twice = JSON.stringify(once).slice(1, -1);
  return [...new Set([s, once, twice])];
};
// A value as a whole word: not part of a longer run of letters and digits.
const wordRe = (s) => new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(s)}(?![A-Za-z0-9])`, "g");

// Collects what a run's ListAgents results name that is not the pair, and
// rewrites those results. One per run: both sessions' files share it, so a
// session gets the same placeholder in both.
export class PeerRedactor {
  constructor(pair) {
    this.pair = pair;
    // Foreign value -> placeholder.
    this.foreign = new Map();
    this.rows = 0;
    // Row text -> its placeholder row.
    this.seen = new Map();
  }

  namesPair(text) {
    return [...this.pair.names, ...this.pair.ids].some((id) => id && text.includes(id));
  }

  addForeign(value, placeholder) {
    const v = String(value).trim();
    // Too short to replace without wrecking other text, or a part of the
    // pair's own names, which must stay.
    if (v.length < 3 || GENERIC.test(v) || this.namesPair(v) || [...this.pair.names, ...this.pair.ids].some((p) => p.includes(v))) return;
    if (!this.foreign.has(v)) this.foreign.set(v, placeholder);
  }

  // One line of ListAgents' text: kept when it names a pair member or no one,
  // else replaced by a placeholder row, its values collected.
  line(text) {
    if (this.namesPair(text) || TEMPLATES.some((re) => re.test(text))) return text;
    // The same row in the stream and the record gets the same placeholder.
    if (!this.seen.has(text)) this.seen.set(text, this.blankRow(text));
    return this.seen.get(text);
  }

  blankRow(text) {
    const n = ++this.rows;
    const name = placeholderName(n);
    const row = ROW.exec(text);
    if (row) {
      this.addForeign(row[2], name);
      this.addForeign(row[3], PLACEHOLDER_REF);
      for (const field of row[4].split(/·|\|/)) this.addForeign(field, BLANKED);
    } else {
      // An unknown shape: every part of it is foreign.
      for (const part of text.split(/·|\||—|\s{2,}|\t/)) this.addForeign(part, BLANKED);
    }
    return `${row ? row[1] : text.match(/^\s*/)[0]}${name} [${PLACEHOLDER_REF}]  ·  ${BLANKED}`;
  }

  text(text) {
    return text.split("\n").map((l) => this.line(l)).join("\n");
  }

  // A structured result: the strings of an object that names no pair member
  // are blanked and collected; an object that names one keeps its own, but a
  // string of several lines in it (the listing's text again) is read line by
  // line like the text. Words that name no one stay.
  structured(value) {
    if (typeof value === "string") return this.text(value);
    const leaf = (keep) => (v) => (typeof v !== "string" ? this.structured(v) : v.includes("\n") ? this.text(v) : keep ? v : this.blank(v));
    if (Array.isArray(value)) {
      const keep = value.some((v) => typeof v === "string" && this.namesPair(v));
      return value.map(leaf(keep));
    }
    if (value && typeof value === "object") {
      const keep = Object.values(value).some((v) => typeof v === "string" && this.namesPair(v));
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, leaf(keep)(v)]));
    }
    return value;
  }

  blank(s) {
    if (GENERIC.test(s.trim())) return s;
    this.addForeign(s, BLANKED);
    return BLANKED;
  }

  // A tool_result block's content: a string or text blocks.
  content(content) {
    if (typeof content === "string") return this.text(content);
    if (Array.isArray(content)) return content.map((b) => (b?.type === "text" && typeof b.text === "string" ? { ...b, text: this.text(b.text) } : b));
    return content;
  }

  // Every foreign value in `text` replaced, longest first, in each spelling.
  replace(text) {
    const values = [...this.foreign.keys()].sort((a, b) => b.length - a.length);
    for (const v of values) {
      const placeholder = this.foreign.get(v);
      for (const s of spellings(v)) text = text.replace(wordRe(s), placeholder);
    }
    return text;
  }

  // The foreign values `text` still holds (for the final check).
  leftIn(text) {
    return [...this.foreign.keys()].filter((v) => spellings(v).some((s) => wordRe(s).test(text)));
  }
}

const parse = (line) => {
  try {
    const v = JSON.parse(line);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
};

// The ids of every ListAgents call in stream lines or record entries.
function listCalls(objects) {
  const ids = new Set();
  for (const o of objects) {
    for (const block of Array.isArray(o?.message?.content) ? o.message.content : []) {
      if (block?.type === "tool_use" && block.name === LIST_TOOL) ids.add(block.id);
    }
  }
  return ids;
}

// A stream line or record entry with its ListAgents results rewritten, or
// the line itself when it holds none.
function rewriteResults(line, object, calls, redactor) {
  const blocks = Array.isArray(object?.message?.content) ? object.message.content : [];
  const results = blocks.filter((b) => b?.type === "tool_result" && calls.has(b.tool_use_id));
  if (!results.length) return line;
  for (const b of results) b.content = redactor.content(b.content);
  // The structured result: `tool_use_result` on the stream, `toolUseResult` in a record.
  for (const key of ["tool_use_result", "toolUseResult"]) {
    if (object[key] !== undefined) object[key] = redactor.structured(object[key]);
  }
  return JSON.stringify(object);
}

// Streamed pieces of one content block, joined: a foreign name split across
// two deltas is found only here. A block whose joined text holds one is
// rewritten whole into its first delta, the others left empty.
const DELTA_FIELDS = ["text", "thinking", "partial_json"];
function deltaBlocks(lines) {
  const blocks = new Map();
  const messages = new Map();
  lines.forEach((line, i) => {
    const o = parse(line);
    if (o?.type !== "stream_event") return;
    const parent = o.parent_tool_use_id ?? "";
    if (o.event?.type === "message_start") messages.set(parent, (messages.get(parent) ?? 0) + 1);
    if (o.event?.type !== "content_block_delta") return;
    const field = DELTA_FIELDS.find((f) => typeof o.event.delta?.[f] === "string");
    if (!field) return;
    const key = `${parent}|${messages.get(parent) ?? 0}|${o.event.index}`;
    if (!blocks.has(key)) blocks.set(key, []);
    blocks.get(key).push({ i, o, field });
  });
  return [...blocks.values()];
}

// Redacts a run's files: `streams` (each an array of stdout lines) and
// `others` (record texts and meta texts), all sharing one redactor. Returns
// the rewritten `{ streams, others }`. Throws when a foreign value survives,
// so nothing is written.
export function redactPeers({ streams, records, others = [] }, pair) {
  const redactor = new PeerRedactor(pair);
  const recordObjects = records.map((r) => r.split("\n").map(parse));
  const calls = listCalls([...streams.flat().map(parse), ...recordObjects.flat()]);

  // 1. The ListAgents results themselves, which also collects what they name.
  streams = streams.map((lines) => lines.map((line) => rewriteResults(line, parse(line), calls, redactor)));
  records = records.map((text, r) =>
    text
      .split("\n")
      .map((line, i) => (recordObjects[r][i] ? rewriteResults(line, recordObjects[r][i], calls, redactor) : line))
      .join("\n"),
  );

  // 2. Streamed pieces whose joined text names a foreign session.
  streams = streams.map((lines) => {
    lines = [...lines];
    for (const block of deltaBlocks(lines)) {
      const joined = block.map((d) => d.o.event.delta[d.field]).join("");
      if (!redactor.leftIn(joined).length) continue;
      const whole = redactor.replace(joined);
      block.forEach((d, n) => {
        d.o.event.delta[d.field] = n === 0 ? whole : "";
        lines[d.i] = JSON.stringify(d.o);
      });
    }
    return lines;
  });

  // 3. Everywhere else: assistant text, the record, the meta file.
  streams = streams.map((lines) => lines.map((l) => redactor.replace(l)));
  records = records.map((t) => redactor.replace(t));
  others = others.map((t) => redactor.replace(t));

  // 4. The check: nothing foreign in any file, nor in any joined block.
  const left = new Set();
  for (const text of [...streams.map((l) => l.join("\n")), ...records, ...others]) redactor.leftIn(text).forEach((v) => left.add(v));
  for (const lines of streams) for (const block of deltaBlocks(lines)) redactor.leftIn(block.map((d) => d.o.event.delta[d.field]).join("")).forEach((v) => left.add(v));
  if (left.size) throw new Error(`${left.size} value(s) of sessions outside the scratch pair survived the redaction; nothing was written`);

  return { streams, records, others, blanked_rows: redactor.rows, blanked_values: redactor.foreign.size, list_calls: calls.size };
}
