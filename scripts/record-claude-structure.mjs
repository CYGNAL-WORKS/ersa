#!/usr/bin/env node
// Records the structure of the Claude Code CLI's session records for one
// folder, and nothing else: how the records of one conversation are tied
// (FLOW-RESUME-SESSION, Waiting on a recording; ADR 0042).
//
//   node scripts/record-claude-structure.mjs <name> --project <folder> [--out <dir>]
//   node scripts/record-claude-structure.mjs <name> --scratch [--signed-in] [--out <dir>]
//
// --project reads every record file directly in the CLI's folder for
// <folder>, `<config>/projects/<encoded folder>/*.jsonl`, where <config> is
// CLAUDE_CONFIG_DIR or ~/.claude. It only reads: it starts no CLI session and
// changes no file there.
//
// --scratch makes the records itself, with the real CLI, in a new scratch
// configuration folder (CLAUDE_CONFIG_DIR, signed in nowhere) and a new
// scratch git repository under the temp folder, then records that folder and
// deletes both. The CLI runs with Ersa's command line (PROTO-CLAUDE-CODE-STREAM,
// Invocation) and with every CLAUDE_* and ANTHROPIC_* variable removed from
// the environment it inherits, so nothing of the account that started this
// script reaches it. Signed out, it answers every message with its own
// "Not logged in" reply, which it still writes to the record. The cases are
// in signedOutCases below; what could not be made is written into the fixture.
//
// --scratch --signed-in makes the signed-in cases (signedInCases: forks of
// conversations the CLI compacted) with the configuration of whoever runs it,
// so it spends their model turns, on the cheapest model (`--model haiku`).
// It first asks `claude auth status`, and when the CLI is signed out it
// writes "not recorded" and starts nothing; it never signs in. Its records
// land in the CLI's own folder for the new scratch repository, and however
// the run ends it removes that one folder and the repository. It lists,
// reads and removes nothing else of the CLI's configuration (the CLI's own
// per-session files outside `projects/` stay, as for any session).
//
// Writes docs/briefs/protocol/fixtures/claude-code/<version>/structure/<NN>-<name>.json,
// or <NN>-<name>.json under --out, where <version> is what `claude --version`
// answers. Set ERSA_CLAUDE to the claude executable if it is not on PATH (a
// `.mjs` file runs under Node).
//
// The fixture holds structure only: for each record a stand-in name (r1, r2,
// … in the order their conversations start), its entries counted by kind,
// the `entrypoint` and CLI `version` values its entries carry, the times of
// its first and latest conversation entries, whether it holds a compaction's
// boundary, which of its fields carry its own session id, a letter shared by
// the records the CLI's list would title alike and where that title comes
// from; and, for each pair of records that share
// anything, whether the one's first and latest conversation entries appear in
// the other under the same id, how many of its conversation entries do, and
// the name of each field of the one whose value is the other's session id or
// one of the other's entries' ids. For each record, each `derived-from`
// entry in the file's order: which side of the first conversation entry it
// sits on, its byte offset, and a stand-in (r3, self, no-record, time, other)
// for what each `sessions` item's `id` and `started` hold. And for each entry
// kind only some records hold, a letter for each value of a field that two or
// more records share. Every time is cut to its day. Never message text, a title, a session id,
// a path or an account detail: every value written is a count, a flag, a
// stand-in, a time, or a name that matches a pattern below. Before it writes,
// it checks the text for every record's session id and title, and writes
// nothing if one is there.

import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ENV_REMOVED, ENV_SET, ERSA_ARGS, commandFor, encodeCwd } from "./claude-invocation.mjs";
import { checkWritten, nextFixtureNumber } from "./redact.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const FIXTURES = join(ROOT, "docs", "briefs", "protocol", "fixtures", "claude-code");

// What may leave the records. A name that does not match is written as `*`
// (a field) or `other` (a kind, an entrypoint), so prose used as a key, as a
// tool's input may be, never reaches the fixture.
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const ENTRYPOINT_RE = /^[a-z0-9._-]{1,40}$/;
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Deeper than any entry the CLI writes; a guard, not a limit anything meets.
const MAX_DEPTH = 64;

// Marks a line that does not parse; a symbol, so no record's field is it.
const UNPARSABLE = Symbol("unparsable");

const safeName = (name, fallback) => (typeof name === "string" && NAME_RE.test(name) ? name : fallback);

// An entry's kind: its `type`, and for a `system` entry its subtype too.
function kindOf(entry) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return "not-an-object";
  const type = safeName(entry.type, "other");
  return type === "system" && entry.subtype !== undefined ? `system/${safeName(entry.subtype, "other")}` : type;
}

// The conversation's own entries: `user` and `assistant`, not a subagent's
// (PROTO-CLAUDE-CODE-STREAM, Session record: sidechain entries are not the
// conversation).
const isConversation = (entry) =>
  (entry?.type === "user" || entry?.type === "assistant") && entry.isSidechain !== true && typeof entry.uuid === "string";

// A prompt the person wrote: a `user` entry with text, not a tool's result
// and not one the CLI wrote for itself.
function promptText(entry) {
  if (entry?.type !== "user" || entry.isMeta || entry.isSidechain === true) return null;
  const content = entry.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.some((b) => b?.type === "tool_result")) return null;
  const text = content.find((b) => b?.type === "text" && typeof b.text === "string");
  return text ? text.text : null;
}

// The title the CLI's list gives a record, and where it comes from, as the
// adapter's listing reads it (PROTO-CLAUDE-CODE-STREAM, Listing): the latest
// custom title, else the latest generated one, else the last prompt (its
// entry, else the last one the person wrote; the listing reads the first
// prompt only when the file's tail holds none, and this reads the whole
// file). Used only to group records; never written.
function titleOf(entries) {
  const latest = (type, field) => entries.filter((e) => e?.type === type && typeof e[field] === "string").at(-1)?.[field];
  const prompts = entries.map(promptText).filter((t) => t !== null);
  const found = [
    ["custom-title", latest("custom-title", "customTitle")],
    ["ai-title", latest("ai-title", "aiTitle")],
    ["last-prompt", latest("last-prompt", "lastPrompt") ?? prompts.at(-1)],
  ].find(([, title]) => typeof title === "string" && title.trim());
  if (!found) return { from: null, title: null };
  // One line, cut at 200 characters, as the listing shows it.
  return { from: found[0], title: found[1].trim().split(/\r?\n/)[0].slice(0, 200) };
}

// Calls visit(path, value) for every string in `value`. A path is the
// entry's kind, then each key (`*` for one that is not a plain name), with
// `[]` for each array level.
function walkStrings(value, path, visit, depth = 0) {
  if (typeof value === "string") return visit(path, value);
  if (value === null || typeof value !== "object" || depth > MAX_DEPTH) return;
  if (Array.isArray(value)) {
    for (const item of value) walkStrings(item, `${path}[]`, visit, depth + 1);
    return;
  }
  for (const [key, item] of Object.entries(value)) walkStrings(item, `${path}.${safeName(key, "*")}`, visit, depth + 1);
}

// As walkStrings, for every string, number and boolean.
function walkScalars(value, path, visit, depth = 0) {
  if (["string", "number", "boolean"].includes(typeof value)) return visit(path, value);
  if (value === null || typeof value !== "object" || depth > MAX_DEPTH) return;
  if (Array.isArray(value)) {
    for (const item of value) walkScalars(item, `${path}[]`, visit, depth + 1);
    return;
  }
  for (const [key, item] of Object.entries(value)) walkScalars(item, `${path}.${safeName(key, "*")}`, visit, depth + 1);
}

const samePath = (a, b) => {
  const norm = (p) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
};

// Stand-ins: r1, r2, … ; title groups: A … Z, AA, AB, ….
const groupLetter = (n) => (n < 26 ? String.fromCharCode(65 + n) : groupLetter(Math.floor(n / 26) - 1) + groupLetter(n % 26));

// records: [{ id, text, made_as? }], each a record's session id (its file's
// name) and its JSONL text. With `folder`, each record also says whether its
// conversation entries ran there (`ran_in_folder`: all, some or none), since
// several folders can share one of the CLI's record folders.
export function structureOf(records, { folder } = {}) {
  const parsed = records.map(({ id, text, made_as }) => {
    // Each entry, and how many bytes into the file its line starts.
    const entries = [];
    const offsets = [];
    let offset = 0;
    for (const line of text.split("\n")) {
      if (line.trim()) {
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          entry = { [UNPARSABLE]: true };
        }
        entries.push(entry);
        offsets.push(offset);
      }
      // The line and the "\n" the split took off.
      offset += Buffer.byteLength(line, "utf8") + 1;
    }
    const conversation = entries.filter(isConversation);
    return { id, made_as, entries, offsets, conversation, uuids: new Set(entries.map((e) => e?.uuid).filter((u) => typeof u === "string")) };
  });

  // Stand-ins in the order the conversations start; the shorter first when
  // two start together, then by id, which orders but is never written.
  const startOf = (r) => (TIME_RE.test(r.conversation[0]?.timestamp ?? "") ? r.conversation[0].timestamp : "~");
  parsed.sort((a, b) => startOf(a).localeCompare(startOf(b)) || a.conversation.length - b.conversation.length || a.id.localeCompare(b.id));
  parsed.forEach((r, i) => (r.name = `r${i + 1}`));
  const nameOf = new Map(parsed.map((r) => [r.id, r.name]));

  // Which records hold each value as their session id or an entry's id, so
  // each record is walked once, not once for every other record.
  const owners = new Map();
  const own = (value, record) => {
    if (!owners.has(value)) owners.set(value, new Set());
    owners.get(value).add(record);
  };
  for (const r of parsed) {
    own(r.id, r);
    for (const u of r.uuids) own(u, r);
  }
  const sessionIds = new Set(parsed.map((r) => r.id));

  const groups = new Map();
  const pairs = new Map(); // "rA rB" -> pair
  const pairOf = (a, b) => {
    const key = `${a.name} ${b.name}`;
    if (!pairs.has(key)) pairs.set(key, { a, b, fields: new Map() });
    return pairs.get(key);
  };

  const out = parsed.map((r) => {
    const entries = {};
    for (const e of r.entries) {
      const kind = e?.[UNPARSABLE] ? "unparsable" : kindOf(e);
      entries[kind] = (entries[kind] ?? 0) + 1;
    }
    const values = (field, re) => [...new Set(r.entries.map((e) => e?.[field]).filter((v) => typeof v === "string"))].map((v) => (re.test(v) ? v : "other")).filter((v, i, all) => all.indexOf(v) === i).sort();
    const { from, title } = titleOf(r.entries);
    if (title !== null && !groups.has(title)) groups.set(title, groupLetter(groups.size));
    const time = (e) => (TIME_RE.test(e?.timestamp ?? "") ? dayOf(e.timestamp) : null);

    // Every string any entry holds that is another record's session id or
    // entry id, by field, apart for entries both records hold and its own.
    // A conversation entry's own `uuid` is among them, so this also makes
    // the pair of every two records that share a conversation entry.
    const elsewhere = {};
    const ownSession = {};
    for (const e of r.entries) {
      if (e?.[UNPARSABLE]) continue;
      const root = kindOf(e);
      walkStrings(e, root, (path, value) => {
        for (const other of owners.get(value) ?? []) {
          if (other === r) continue;
          const shared = typeof e.uuid === "string" && other.uuids.has(e.uuid);
          const fields = pairOf(r, other).fields;
          const counts = fields.get(path) ?? { in_shared: 0, in_own: 0 };
          counts[shared ? "in_shared" : "in_own"]++;
          fields.set(path, counts);
        }
        if (value === r.id) ownSession[path] = (ownSession[path] ?? 0) + 1;
        // A session's id that names no record here, as a deleted
        // original's would.
        const last = path.split(".").at(-1);
        if (/session/i.test(last) && UUID_RE.test(value) && value !== r.id && !sessionIds.has(value)) elsewhere[path] = (elsewhere[path] ?? 0) + 1;
      });
    }
    const record = {
      name: r.name,
      ...(r.made_as !== undefined && { made_as: r.made_as }),
      title_group: title === null ? null : groups.get(title),
      title_from: from,
      entrypoints: values("entrypoint", ENTRYPOINT_RE),
      versions: values("version", VERSION_RE),
      first_conversation_at: time(r.conversation[0]),
      latest_conversation_at: time(r.conversation.at(-1)),
      conversation_entries: r.conversation.length,
      compact_boundary: r.entries.some((e) => e?.type === "system" && e.subtype === "compact_boundary"),
      entries,
      derived_from: derivedFrom(r, nameOf),
      fields_naming_own_session: ownSession,
      session_fields_naming_no_record: elsewhere,
    };
    if (folder !== undefined) {
      const cwds = r.conversation.map((e) => e.cwd).filter((c) => typeof c === "string");
      const here = cwds.filter((c) => samePath(c, folder)).length;
      record.ran_in_folder = cwds.length === 0 || here === 0 ? "none" : here === cwds.length ? "all" : "some";
    }
    return record;
  });

  const pairList = [...pairs.values()].map(({ a, b, fields }) => {
    const there = new Set(b.conversation.map((e) => e.uuid));
    return {
      record: a.name,
      other: b.name,
      first_there: a.conversation.length > 0 && there.has(a.conversation[0].uuid),
      latest_there: a.conversation.length > 0 && there.has(a.conversation.at(-1).uuid),
      conversation_entries_there: a.conversation.filter((e) => there.has(e.uuid)).length,
      fields_naming_other: [...fields.entries()].map(([field, counts]) => ({ field, ...counts })).sort((x, y) => x.field.localeCompare(y.field)),
    };
  });
  const order = (name) => Number(name.slice(1));
  pairList.sort((x, y) => order(x.record) - order(y.record) || order(x.other) - order(y.other));
  return { records: out, pairs: pairList, shared_values: sharedValues(parsed) };
}

// A time cut to its day (UTC), as every time the fixture holds is written.
const dayOf = (time) => time.slice(0, 10);

// A stand-in for a value a derived-from item holds: `self`, another record's
// stand-in, `no-record` for a session id no record of the folder has,
// `time`, `other`, or null when the item has no such field.
function standIn(value, r, nameOf) {
  if (value === undefined || value === null) return null;
  if (value === r.id) return "self";
  if (nameOf.has(value)) return nameOf.get(value);
  if (typeof value === "string" && UUID_RE.test(value)) return "no-record";
  if (typeof value === "string" && TIME_RE.test(value)) return "time";
  return "other";
}

// Each `derived-from` entry of a record, in the file's order: which side of
// the record's first conversation entry it sits on, how many bytes into the
// file its line starts, and a stand-in for each item's `id` and `started`.
function derivedFrom(r, nameOf) {
  const first = r.conversation.length ? r.entries.indexOf(r.conversation[0]) : Infinity;
  const list = [];
  r.entries.forEach((e, i) => {
    if (e?.type !== "derived-from") return;
    const items = Array.isArray(e.sessions) ? e.sessions : [];
    list.push({
      position: i < first ? "before-first-conversation" : "after-first-conversation",
      byte_offset: r.offsets[i],
      sessions: items.map((item) => ({ id: standIn(item?.id, r, nameOf), started: standIn(item?.started, r, nameOf) })),
    });
  });
  return list;
}

// Values records share in the entry kinds only some of them hold: for each
// such kind, each field path whose same value (a string, number or boolean)
// two or more records hold, with a letter per value and the records holding
// it. The root `type` is the kind itself and is left out. Never the value.
function sharedValues(parsed) {
  const kindsOf = parsed.map((r) => new Set(r.entries.filter((e) => !e?.[UNPARSABLE]).map(kindOf)));
  const kinds = [...new Set(kindsOf.flatMap((held) => [...held]))].filter((k) => !kindsOf.every((held) => held.has(k))).sort();
  const out = [];
  for (const kind of kinds) {
    // field path -> value -> the records holding it, in stand-in order,
    // since `parsed` is sorted by stand-in.
    const fields = new Map();
    for (const r of parsed) {
      for (const e of r.entries) {
        if (e?.[UNPARSABLE] || kindOf(e) !== kind) continue;
        walkScalars(e, kind, (path, value) => {
          if (path === `${kind}.type`) return;
          if (!fields.has(path)) fields.set(path, new Map());
          const values = fields.get(path);
          const key = `${typeof value}:${value}`;
          if (!values.has(key)) values.set(key, []);
          if (!values.get(key).includes(r.name)) values.get(key).push(r.name);
        });
      }
    }
    const first = (names) => Number(names[0].slice(1));
    for (const [field, values] of [...fields.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const shared = [...values.values()].filter((names) => names.length >= 2).sort((a, b) => first(a) - first(b));
      if (shared.length) out.push({ kind, field, values: shared.map((records, i) => ({ value: groupLetter(i), records })) });
    }
  }
  return out;
}

// What the fixture says it holds, for whoever reads it next.
const READING = {
  records: "One per record file directly in the folder, by stand-in, in the order their conversations start. Conversation entries are the `user` and `assistant` entries that are not a subagent's (`isSidechain`), in the record's order.",
  title_group: "Records the CLI's list would give one title share a letter (the latest custom-title, else ai-title, else the last prompt). title_from says which one titled it. The title itself is not written.",
  times: "Every time is cut to its day (UTC): first_conversation_at, latest_conversation_at and recorded_at name a day, never an hour.",
  entries: "Each record's entries counted by `type`, and by `system/<subtype>` for a system entry, listing the kinds in the order they first appear in the record.",
  counts: "The count beside a field path counts values, not entries: an entry whose array holds the value three times counts three.",
  fields_naming_own_session: "Each field path of the record's entries whose value is its own session id, with how many times a value there is it.",
  session_fields_naming_no_record: "Fields whose name holds 'session' and whose value is a session id that is neither the record's own nor any record's in the folder, with how many times a value there is such an id.",
  derived_from: "Each `derived-from` entry of the record, in the file's order: whether it comes before or after the record's first conversation entry, how many bytes into the file its line starts, and for each item of its `sessions` array a stand-in for what `id` and `started` hold: a record's stand-in (r3), self (the record's own session id), no-record (a session id no record of the folder has), time, other (anything else), or null (the item has no such field). Never the value.",
  shared_values: "For each entry kind that some but not all of the records hold, each field path (not the kind's own `type`) whose same value two or more records hold: a letter per such value, scoped to the field, with the records that hold it. Never the value.",
  ran_in_folder: "Whether the record's conversation entries name the folder asked about as their working folder (all, some, none).",
  pairs: "For each record (record) against another (other) that shares anything with it: whether its first and latest conversation entries are among the other's under the same `uuid`, how many of its conversation entries are, and each field path of its entries whose value is the other's session id or the `uuid` of one of the other's entries, counted as values in entries both records hold (same `uuid`) and in its own. A path is the entry's kind, then each key (`*` for a key that is not a plain name), with [] for each array level. Pairs not listed share nothing.",
};

// --- The command line -------------------------------------------------------

const CLAUDE = process.env.ERSA_CLAUDE || "claude";
const [EXE, EXE_ARGS] = commandFor(CLAUDE);

// The environment the scratch CLI runs with: the inherited one without
// anything of the CLI or the account that started this script, then Ersa's
// own changes, then the configuration folder, last, so nothing removes it:
// the scratch one, or for a signed-in run the runner's own (CLAUDE_CONFIG_DIR
// as it is set, else none, so the CLI uses ~/.claude).
function scratchEnv(configDir) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(CLAUDE|ANTHROPIC)/i.test(key) || ENV_REMOVED.includes(key) || key === "AI_AGENT" || key === "BAGGAGE") continue;
    env[key] = value;
  }
  return { ...env, ...ENV_SET, ...(configDir !== undefined && { CLAUDE_CONFIG_DIR: configDir }) };
}

// Whether the CLI is signed in, asked as `claude auth status` answers it
// (JSON with `loggedIn`), in the environment the run's CLIs get, so a login
// held only in a variable this script removes does not count. Starts no
// session and spends no model turn.
function signedIn(env) {
  const run = spawnSync(EXE, [...EXE_ARGS, "auth", "status"], { encoding: "utf8", env, windowsHide: true, timeout: 60_000 });
  try {
    return JSON.parse(run.stdout).loggedIn === true;
  } catch {
    return false;
  }
}

function versionOf(env) {
  return spawnSync(EXE, [...EXE_ARGS, "--version"], { encoding: "utf8", env, windowsHide: true, timeout: 60_000 }).stdout?.trim().split(/\s+/)[0];
}

// Every record file directly in a record folder, as structureOf takes them.
function readRecords(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl") && statSync(join(dir, f)).isFile())
    .map((f) => ({ id: f.slice(0, -".jsonl".length), text: readFileSync(join(dir, f), "utf8") }));
}

// Writes the fixture, or nothing if a record's id, its title or the user's
// name is in the text: the patterns above should make that impossible, and
// this makes sure.
function writeFixture(outDir, name, fixture, records) {
  const text = JSON.stringify(fixture, null, 2) + "\n";
  const leaks = [];
  for (const { id, text: recordText } of records) {
    if (text.includes(id) || (id.length >= 12 && text.includes(id.slice(-12)))) leaks.push("a session id");
    const { title } = titleOf(recordText.split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }));
    if (title && title.length >= 4 && text.includes(title)) leaks.push("a title");
  }
  const user = userInfo().username;
  if (user.length >= 3 && text.toLowerCase().includes(user.toLowerCase())) leaks.push("the user name");
  if (leaks.length) {
    console.error(`not written: the fixture would carry ${[...new Set(leaks)].join(", ")}`);
    process.exit(1);
  }
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${nextFixtureNumber(outDir, ".json")}-${name}.json`);
  writeFileSync(file, text);
  checkWritten([file]);
  return file;
}

// What a run leaves to stop and remove however it ends: the stops of the CLIs
// still running, and the scratch folders. One `exit` handler does both, in
// that order, since a folder a CLI still writes into cannot be removed, and
// a removal that fails says so and stops nothing else. (Node runs `exit`
// handlers in the order they were added, and one that throws ends the rest.)
// Exported for the tests, which hand them a stop and a folder of their own.
export const running = new Set();
export const scratchFolders = [];
export function cleanUp() {
  for (const stop of running) stop();
  running.clear();
  for (const dir of scratchFolders.splice(0)) {
    try {
      // A killed process lets go of its files a moment after it dies.
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch (error) {
      console.error(`could not remove the scratch folder ${dir} (${error.code ?? error.message}); remove it by hand`);
    }
  }
}
process.on("exit", cleanUp);

// One CLI process as Ersa runs one: `initialize`, then each message in turn,
// waiting for its `result`, then stdin closed. A CLI still running
// `exitWaitMs` after that is stopped with everything it started. Answers the
// session ids its `system/init` lines named, in order.
export async function runCli({ cwd, env, args, messages, claude = CLAUDE, exitWaitMs = 30_000 }) {
  const [exe, exeArgs] = commandFor(claude);
  // On POSIX the CLI leads its own process group, so a kill of the group
  // reaches whatever it started too (tool shells, MCP servers); on Windows
  // taskkill /T walks the tree instead.
  const detached = process.platform !== "win32";
  const child = spawn(exe, [...exeArgs, ...ERSA_ARGS, ...args], { cwd, env, detached, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const stopTree = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
      return;
    }
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  };
  running.add(stopTree);
  child.stdin.on("error", () => {});
  const ids = [];
  const results = [];
  let waiting = null;
  let buffer = "";
  child.stderr.resume();
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString();
    let i;
    while ((i = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.type === "system" && message.subtype === "init" && !ids.includes(message.session_id)) ids.push(message.session_id);
      if (message.type === "result") results.push({ subtype: message.subtype, is_error: message.is_error ?? null, text: typeof message.result === "string" ? message.result : null });
      if (waiting?.want(message)) waiting.resolve(message);
    }
  });
  const exited = new Promise((r) => child.on("exit", r));
  const waitFor = (want, ms) =>
    new Promise((resolveWait) => {
      const timer = setTimeout(() => ((waiting = null), resolveWait(null)), ms);
      waiting = { want, resolve: (m) => (clearTimeout(timer), (waiting = null), resolveWait(m)) };
    });
  const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");
  const initialized = waitFor((m) => m.type === "control_response" && m.response?.request_id === "ersa-init-1", 60_000);
  send({ type: "control_request", request_id: "ersa-init-1", request: { subtype: "initialize", hooks: {} } });
  let ok = !!(await initialized);
  for (const text of ok ? messages : []) {
    const result = waitFor((m) => m.type === "result", 180_000);
    send({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
    if (!(await result)) {
      ok = false;
      break;
    }
  }
  child.stdin.end();
  if ((await Promise.race([exited, new Promise((r) => setTimeout(() => r("late"), exitWaitMs))])) === "late") {
    stopTree();
    await exited;
  }
  running.delete(stopTree);
  if (!ok) throw new Error(`the CLI did not answer (${args.join(" ") || "a new session"})`);
  return { ids, results };
}

// A planted record: the committed fixture of a conversation compacted by a
// signed-in CLI, since a signed-out one cannot compact.
const PLANTED = join(FIXTURES, "2.1.316", "record", "27-compact-between-turns.jsonl");

// Makes the records for --scratch, then records the folder they are in and
// removes it with the scratch repository. Signed out (the default), in a new
// scratch configuration folder; with `live`, in the configuration of whoever
// runs it, signed in, on the cheapest model.
async function scratch(name, outDir, { live = false } = {}) {
  // A signed-in run keeps the runner's own configuration folder; only the
  // CLI's record folder for the new scratch repository is ever removed.
  const configDir = live ? process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude") : mkdtempSync(join(tmpdir(), "ersa-rec-config-"));
  if (!live) scratchFolders.push(configDir);
  const env = scratchEnv(live ? process.env.CLAUDE_CONFIG_DIR : configDir);
  if (live && !signedIn(env)) {
    // Never a sign-in: that is the runner's to make.
    console.error("not recorded: the CLI is signed out");
    process.exit(1);
  }
  const version = versionOf(env);
  if (!version) throw new Error(`could not run ${CLAUDE} --version`);

  const repo = mkdtempSync(join(tmpdir(), "ersa-rec-"));
  // However the run ends, the scratch folders go, after any CLI is stopped.
  scratchFolders.push(repo);
  const projectDir = join(configDir, "projects", encodeCwd(repo));
  if (live) {
    // The repository is new, so the CLI holds no records for it yet; if it
    // does, they are not this run's, and the run stops before it could
    // remove them.
    if (existsSync(projectDir)) throw new Error("the CLI already holds a record folder for the new scratch repository; nothing was run");
    scratchFolders.push(projectDir);
  }
  const git = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
  git("init", "--quiet");
  git("config", "user.name", "Ersa recorder");
  git("config", "user.email", "recorder@example.com");
  writeFileSync(join(repo, "README.md"), "Scratch repository for an Ersa recording.\n");
  git("add", "README.md");
  git("commit", "--quiet", "-m", "Scratch");

  // The cheapest model the CLI offers, for a run that spends the runner's
  // turns (PROTO-CLAUDE-CODE-STREAM, Invocation: --model when the session
  // names one).
  const model = live ? ["--model", "haiku"] : [];
  const cli = (args, ...messages) => runCli({ cwd: repo, env, args: [...args, ...model], messages });
  // New sessions and copies start under an id Ersa chooses, as Ersa starts them
  // (PROTO-CLAUDE-CODE-STREAM, Invocation).
  const start = async (...messages) => {
    const id = randomUUID();
    const run = await cli(["--session-id", id], ...messages);
    return { id, ...run };
  };
  const copy = async (original, ...messages) => {
    const id = randomUUID();
    await cli(["--resume", original, "--fork-session", "--session-id", id], ...messages);
    return id;
  };
  const say = (n) => `Reply with the single word ${n}.`;
  const compacted = (id) => {
    const file = join(projectDir, `${id}.jsonl`);
    return existsSync(file) && readFileSync(file, "utf8").includes('"compact_boundary"');
  };
  const made = await (live ? signedInCases : signedOutCases)({ cli, start, copy, say, compacted, projectDir, version });

  const records = readRecords(projectDir).map((r) => ({ ...r, made_as: made.madeAs.get(r.id) ?? "not made by a case: written by the CLI on its own" }));
  const fixture = {
    recorded_at: dayOf(new Date().toISOString()),
    claude_code_version: version,
    source: live
      ? "scratch, signed in: records made by this recorder's --scratch --signed-in run, in the configuration of whoever ran it (signed in) and a scratch git repository, with Ersa's command line and --model haiku; the CLI's record folder for that repository and the repository were removed after"
      : "scratch: records made by this recorder's --scratch run, in a scratch configuration folder signed in nowhere and a scratch git repository, with Ersa's command line",
    not_made: made.notMade,
    reading: READING,
    ...structureOf(records, { folder: repo }),
  };
  return { file: writeFixture(outDir ?? join(FIXTURES, version, "structure"), name, fixture, records), count: records.length };
}

const NO_PICKER = "The CLI's own list of these sessions (its picker): it needs a terminal. In stream mode /resume answers that it isn't available in this environment, and `claude --resume` with no terminal turns into print mode and asks for a session id. No terminal was opened, so as to put no window on the screen.";

async function signedOutCases({ cli, start, copy, say, compacted, projectDir, version }) {
  const madeAs = new Map();
  const notMade = [];
  // 1. A session, alone.
  madeAs.set((await start(say("one"), say("two"))).id, "case 1: a session with two messages, nothing else");
  // 2. A copy whose original is not touched again.
  const o2 = (await start(say("three"))).id;
  madeAs.set(o2, "case 2: the original, not touched after the copy was made");
  madeAs.set(await copy(o2, say("four")), "case 2: its copy, by --resume <original> --fork-session --session-id <new>, with one message");
  // 3. A copy whose original went on.
  const o3 = (await start(say("five"))).id;
  madeAs.set(o3, "case 3: the original, resumed after the copy was made, with one more message");
  madeAs.set(await copy(o3, say("six")), "case 3: its copy, by --resume <original> --fork-session --session-id <new>, with one message");
  await cli(["--resume", o3], say("seven"));
  // 4. A compacted conversation and a copy of it. Compaction needs the model,
  // so a signed-out CLI cannot make one: try, and plant one if it fails.
  const o4 = (await start(say("eight"))).id;
  await cli(["--resume", o4], "/compact");
  const wasCompacted = compacted(o4);
  madeAs.set(o4, wasCompacted ? "case 4: a session compacted by /compact" : "case 4: a session where /compact was sent; signed out, the CLI answered that compaction failed and wrote no boundary");
  if (wasCompacted) {
    madeAs.set(await copy(o4, say("nine")), "case 4: a copy of the compacted session, by --resume --fork-session --session-id, with one message");
  } else {
    const plantedId = JSON.parse(readFileSync(PLANTED, "utf8").split("\n").find((l) => l.includes('"sessionId"'))).sessionId;
    copyFileSync(PLANTED, join(projectDir, `${plantedId}.jsonl`));
    madeAs.set(plantedId, "case 4: planted, not made here: the committed fixture 2.1.316/record/27-compact-between-turns, a conversation a signed-in 2.1.316 compacted, whose entries the recorder of that day cut to their kind except user, assistant, title, last-prompt and compact_boundary entries");
    madeAs.set(await copy(plantedId, say("nine")), `case 4: a copy of the planted record, made by ${version} with --resume --fork-session --session-id, with one message`);
    notMade.push(`A compaction by ${version}: compaction needs a signed-in CLI, and the scratch configuration is signed in nowhere (the CLI answered /compact with "Error during compaction: Not logged in"). Case 4 copies a planted record compacted by 2.1.316 instead, so it shows what ${version} repeats of that record, not what a ${version} compaction writes.`);
  }
  // 5. A session cleared with /clear, which starts another.
  const o5 = await start(say("ten"), "/clear", say("eleven"));
  madeAs.set(o5.id, "case 5: a session cleared with /clear (sent as a message) after one message");
  for (const id of o5.ids.filter((i) => i !== o5.id)) madeAs.set(id, "case 5: the session /clear started, under the id the CLI gave it, with one message");

  notMade.push(NO_PICKER);
  notMade.push("Anything signed in: every message here was answered by the CLI's own 'Not logged in' reply, which it writes to the record as a synthetic assistant entry, so no record holds a model's reply, a tool call or a generated title.");
  return { madeAs, notMade };
}

// The signed-in cases (#768): forks of conversations this CLI compacted, to
// tell a fork's records from a continued conversation's. A case whose
// compaction wrote no boundary stops the run: no case is tried again.
async function signedInCases({ cli, start, copy, say, compacted, projectDir }) {
  const madeAs = new Map();
  const notMade = [];
  const compactedOrStop = (id, n) => {
    // The records must be where the CLI keeps them for the repository; the
    // run never looks for them anywhere else.
    if (!existsSync(projectDir)) throw new Error(`case ${n}: the CLI wrote no record folder where one was expected for the scratch repository`);
    if (!compacted(id)) throw new Error(`case ${n}: /compact wrote no compaction boundary`);
  };
  // 1. A session with a few messages, compacted, then one more message.
  const a = (await start(say("one"), say("two"), "/compact", say("three"))).id;
  compactedOrStop(a, 1);
  madeAs.set(a, "case 1: a session with two messages, then /compact (sent as a message), then one more message; not written to after case 2's fork was made");
  // 2. A fork of it, the original not touched again.
  madeAs.set(await copy(a, say("four")), "case 2: a fork of case 1's session, by --resume <original> --fork-session --session-id <new>, with one message");
  // 3. A second such session and a fork of it, the original written to after.
  const b = (await start(say("five"), say("six"), "/compact", say("seven"))).id;
  compactedOrStop(b, 3);
  madeAs.set(b, "case 3: a session with two messages, then /compact, then one more message; resumed after its fork was made, with one more message");
  madeAs.set(await copy(b, say("eight")), "case 3: a fork of that session, by --resume <original> --fork-session --session-id <new>, with one message");
  await cli(["--resume", b], say("nine"));
  // 4. /branch sent as a message to a compacted session.
  const c = await start(say("ten"), "/compact", "/branch", say("eleven"));
  compactedOrStop(c.id, 4);
  madeAs.set(c.id, "case 4: a session with one message, then /compact, then /branch sent as a message, then one more message");
  const branched = c.ids.filter((i) => i !== c.id);
  for (const id of branched) madeAs.set(id, "case 4: the session the CLI started on /branch, under the id it gave it");
  if (branched.length === 0) {
    // The CLI's own answer to the command: /branch is the third message,
    // and its result is the third.
    const answer = c.results[2]?.text;
    notMade.push(`/branch as a message to a compacted session in stream mode: the CLI started no other session${typeof answer === "string" ? `, and answered "${answer.trim().split(/\r?\n/)[0].slice(0, 200)}"` : ""}.`);
  }
  notMade.push(NO_PICKER);
  notMade.push("A fork made from Claude Desktop's menu: only the owner can make one.");
  return { madeAs, notMade };
}

function project(name, folder, outDir) {
  const config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const dir = join(config, "projects", encodeCwd(resolve(folder)));
  const records = readRecords(dir);
  if (records.length === 0) {
    console.error("no record files in the CLI's folder for that folder");
    process.exit(1);
  }
  const version = versionOf(process.env);
  if (!version) {
    console.error(`could not run ${CLAUDE} --version`);
    process.exit(1);
  }
  const fixture = {
    recorded_at: dayOf(new Date().toISOString()),
    claude_code_version: version,
    source: "a project's folder: the CLI's records for it, read as they were; claude_code_version is the CLI installed when they were read, and each record's own versions are under it",
    reading: READING,
    ...structureOf(records, { folder: resolve(folder) }),
  };
  return { file: writeFixture(outDir ?? join(FIXTURES, version, "structure"), name, fixture, records), count: records.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Ctrl+C and a closed terminal end the run through `exit`, whose handlers
  // stop the CLI and remove the scratch folders: on POSIX the CLI leads its
  // own process group, so the terminal's signal never reaches it.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, () => process.exit(130));
  const argv = process.argv.slice(2);
  const option = (flag) => {
    const i = argv.indexOf(flag);
    return i === -1 ? undefined : argv.splice(i, 2)[1];
  };
  const flag = (name) => argv.includes(name) && !!argv.splice(argv.indexOf(name), 1);
  const isScratch = flag("--scratch");
  const live = flag("--signed-in");
  const folder = option("--project");
  const outDir = option("--out");
  const [name, ...rest] = argv;
  if (!name || rest.length || !/^[a-z0-9-]+$/.test(name) || isScratch === (folder !== undefined) || (live && !isScratch)) {
    console.error("usage: node scripts/record-claude-structure.mjs <name> --project <folder> [--out <dir>]");
    console.error("       node scripts/record-claude-structure.mjs <name> --scratch [--signed-in] [--out <dir>]");
    process.exit(1);
  }
  const { file, count } = isScratch ? await scratch(name, outDir, { live }) : project(name, folder, outDir);
  // The path written, and how many records: nothing from the records.
  console.log(`wrote ${file} (${count} records)`);
}
