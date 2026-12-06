#!/usr/bin/env node
// Compares the shapes of two Claude Code fixture folders, an older version's
// and a newer one's, for the planning pass that decides whether the adapter
// can raise its tested range to the newer version (PROTO-CLAUDE-CODE-STREAM,
// Versioning).
//
//   node scripts/compare-claude-shapes.mjs <older version folder> <newer version folder>
//
// say docs/briefs/protocol/fixtures/claude-code/2.1.316 and .../2.1.330.
//
// A case is a recording's name without its number (`02-parallel-tools` is
// `parallel-tools`), in the folder itself or under `sign-in/`; when a name
// repeats, its highest number counts. Only the cases both folders recorded
// are compared, so a case one version lacks never shows as a shape it lost;
// the others are listed.
//
// For each case it reads every line of the stream (`<NN>-<name>.jsonl`) and
// every entry of the session record (`record/<NN>-<name>.jsonl`), and takes
// each line's kind (its `type`, and its `subtype`, a stream event's
// `event.type`, a control message's `subtype`, or an attachment's `type`) and
// every key path under it with the JSON types its values held. An array's
// items are `[]`, and a key that is not an identifier, such as a model's name
// used as a key, is `*`, so values do not read as keys. A record entry the
// recorder elided (`ersa_elided`) gives its kind alone. It prints, as
// Markdown, the kinds added and removed and, for each kind, the key paths
// added, removed or changed in type, each with one case that shows it.
//
// Then it checks the newer folder for minimal mode (PROTO-CLAUDE-CODE-STREAM,
// Bare mode; R53, R54): every recording started with Ersa's own invocation
// must have, in its first `system/init`, at least one of `scratchpad_path`,
// `memory_paths` and `messaging_socket_path`. Ersa's own invocation is a
// command line whose flags, without the ones Ersa adds for one session and
// without the recorders' guard (`--settings` holding only the hook that runs
// scripts/scratch-guard-hook.mjs), are the flags Ersa passes (ERSA_ARGS).
//
// Exit 0 when that check passes, whatever the differences; 1 when a session
// started with Ersa's own invocation is in minimal mode, or when no session
// was counted, so the check proved nothing; 2 on a usage error.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { ERSA_ARGS } from "./claude-invocation.mjs";
import { GUARD_HOOK } from "./scratch-pair.mjs";

// The guard script's file name, as its hook command names it.
const GUARD_SCRIPT = basename(GUARD_HOOK);

// The flags Ersa adds for one session rather than for every one, as the
// adapter's conformance test sets them aside (PROTO-CLAUDE-CODE-STREAM-R54).
const PER_SESSION_FLAGS = new Set(["--resume", "--fork-session", "--session-id", "--name", "--model", "--effort"]);
// What a session in minimal mode lacks, all three together (R53).
const MINIMAL_MODE_MISSING = ["scratchpad_path", "memory_paths", "messaging_socket_path"];
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};
const linesOf = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map(parse) : []);
const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

// The cases of a version folder: name → { stem, at } (the folder it sits in),
// the highest-numbered recording of each name.
function casesOf(dir) {
  const cases = new Map();
  for (const r of recordingsOf(dir)) cases.set(r.name, r);
  return cases;
}

// Every recording of a version folder, in the folder and under sign-in/,
// lowest number first: { name, stem, at, label }.
function recordingsOf(dir) {
  const all = [];
  for (const sub of ["", "sign-in"]) {
    const at = join(dir, sub);
    if (!existsSync(at)) continue;
    const found = readdirSync(at)
      .map((f) => /^(\d{2,})-(.+)\.jsonl$/.exec(f))
      .filter(Boolean)
      .sort((a, b) => Number(a[1]) - Number(b[1]));
    for (const [file, , name] of found) {
      const stem = file.slice(0, -".jsonl".length);
      all.push({ name: sub ? `${sub}/${name}` : name, stem, at, label: sub ? `${sub}/${stem}` : stem });
    }
  }
  return all;
}

// A stream line's kind.
function streamKind(m) {
  if (typeOf(m) !== "object") return `(${typeOf(m)})`;
  const sub =
    m.type === "stream_event" ? m.event?.type :
    m.type === "control_request" ? m.request?.subtype :
    m.type === "control_response" ? m.response?.subtype :
    m.subtype;
  return typeof sub === "string" ? `${m.type}/${sub}` : String(m.type);
}

// A record entry's kind, as the recorder names the entries it keeps (redact.mjs).
function recordKind(e) {
  if (typeOf(e) !== "object") return `(${typeOf(e)})`;
  const sub = typeof e.subtype === "string" ? e.subtype : e.attachment?.type;
  return typeof sub === "string" ? `${e.type}/${sub}` : String(e.type);
}

// Every key path under a value, with the types it held, into `paths`.
function walk(value, path, paths) {
  if (path) {
    if (!paths.has(path)) paths.set(path, new Set());
    paths.get(path).add(typeOf(value));
  }
  if (Array.isArray(value)) for (const item of value) walk(item, `${path}[]`, paths);
  else if (typeOf(value) === "object") {
    for (const [key, item] of Object.entries(value)) walk(item, `${path}${path ? "." : ""}${IDENTIFIER.test(key) ? key : "*"}`, paths);
  }
}

// The shapes of one side: kind → { example case, paths: path → { types, example } }.
function shapesOf(items) {
  const shapes = new Map();
  for (const { name, value, kind, keys } of items) {
    if (!shapes.has(kind)) shapes.set(kind, { example: name, paths: new Map() });
    if (!keys) continue;
    const paths = new Map();
    walk(value, "", paths);
    const into = shapes.get(kind).paths;
    for (const [path, types] of paths) {
      if (!into.has(path)) into.set(path, { types: new Set(), example: name });
      for (const t of types) into.get(path).types.add(t);
    }
  }
  return shapes;
}

const sorted = (set) => [...set].sort().join(" or ");

// The differences between two sides' shapes, as Markdown lines.
function differences(title, older, newer) {
  const kinds = [];
  const perKind = [];
  for (const [kind, { example }] of newer) if (!older.has(kind)) kinds.push(`- Kind added: \`${kind}\` (${example})`);
  for (const [kind, { example }] of older) if (!newer.has(kind)) kinds.push(`- Kind removed: \`${kind}\` (${example})`);
  for (const [kind, now] of [...newer].sort(([a], [b]) => a.localeCompare(b))) {
    const before = older.get(kind);
    if (!before) continue;
    const lines = [];
    // A path whose parent the other side lacks too is in the parent's line.
    const parentOf = (path) => path.replace(/(\.[^.[\]]+|\[\])$/, "");
    const underNew = (path, other) => parentOf(path) !== path && parentOf(path) !== "" && !other.paths.has(parentOf(path));
    for (const [path, { types, example }] of now.paths) {
      const was = before.paths.get(path);
      if (!was) {
        if (!underNew(path, before)) lines.push(`- Added \`${path}\` (${sorted(types)}) (${example})`);
      } else if (sorted(was.types) !== sorted(types)) lines.push(`- Changed \`${path}\`: ${sorted(was.types)} to ${sorted(types)} (${example})`);
    }
    for (const [path, { types, example }] of before.paths) {
      if (!now.paths.has(path) && !underNew(path, now)) lines.push(`- Removed \`${path}\` (${sorted(types)}) (${example})`);
    }
    if (lines.length) perKind.push("", `### \`${kind}\``, ...lines);
  }
  if (!kinds.length && !perKind.length) return [];
  return ["", `## ${title}`, ...kinds, ...perKind];
}

// The items of one side's cases: each stream line and record entry, with its kind.
function itemsOf(cases, names) {
  const stream = [];
  const record = [];
  for (const name of names) {
    const { stem, at } = cases.get(name);
    for (const value of linesOf(join(at, `${stem}.jsonl`))) stream.push({ name, value, kind: streamKind(value), keys: true });
    for (const value of linesOf(join(at, "record", `${stem}.jsonl`))) record.push({ name, value, kind: recordKind(value), keys: value?.ersa_elided !== true });
  }
  return { stream: shapesOf(stream), record: shapesOf(record) };
}

// The flags of a command line, without the per-session ones and without the
// recorders' guard, as a sorted list.
function invocationFlags(args) {
  const flags = [];
  for (const [i, arg] of args.entries()) {
    if (!arg.startsWith("-") || PER_SESSION_FLAGS.has(arg)) continue;
    if (arg === "--settings" && isGuardOnly(args[i + 1])) continue;
    flags.push(arg);
  }
  return flags.sort().join(" ");
}

// The recorders' guard: settings that hold a PreToolUse hook running
// scratch-guard-hook.mjs and nothing else (claude-invocation.mjs).
function isGuardOnly(json) {
  const settings = parse(json ?? "");
  if (typeOf(settings) !== "object" || Object.keys(settings).join() !== "hooks") return false;
  const hooks = settings.hooks;
  if (typeOf(hooks) !== "object" || Object.keys(hooks).join() !== "PreToolUse" || !Array.isArray(hooks.PreToolUse)) return false;
  return hooks.PreToolUse.every((m) => Array.isArray(m?.hooks) && m.hooks.every((h) => typeof h?.command === "string" && h.command.includes(GUARD_SCRIPT)));
}

// The newer folder's sessions started with Ersa's own invocation, and those in minimal mode.
// Every recording counts here, not only the latest of each name: an earlier
// one in minimal mode is still evidence against the version.
function minimalMode(dir) {
  const ours = invocationFlags(ERSA_ARGS);
  const minimal = [];
  let counted = 0;
  for (const { stem, at, label } of recordingsOf(dir)) {
    const meta = parse(existsSync(join(at, `${stem}.meta.json`)) ? readFileSync(join(at, `${stem}.meta.json`), "utf8") : "");
    const args = Array.isArray(meta?.args) ? meta.args.filter((a) => typeof a === "string") : [];
    if (invocationFlags(args) !== ours) continue;
    counted++;
    const init = linesOf(join(at, `${stem}.jsonl`)).find((m) => m?.type === "system" && m?.subtype === "init");
    if (init && MINIMAL_MODE_MISSING.every((key) => !(key in init))) minimal.push(label);
  }
  return { minimal, counted };
}

/** Compares two version folders; answers the report's text and whether the minimal-mode check failed. */
export function compareShapes(olderDir, newerDir) {
  const [older, newer] = [olderDir, newerDir].map((d) => basename(resolve(d)));
  const olderCases = casesOf(olderDir);
  const newerCases = casesOf(newerDir);
  const both = [...newerCases.keys()].filter((n) => olderCases.has(n)).sort();
  const onlyOlder = [...olderCases.keys()].filter((n) => !newerCases.has(n)).sort();
  const onlyNewer = [...newerCases.keys()].filter((n) => !olderCases.has(n)).sort();

  const before = itemsOf(olderCases, both);
  const now = itemsOf(newerCases, both);
  const changes = [...differences("Stream", before.stream, now.stream), ...differences("Session record", before.record, now.record)];

  const { minimal, counted } = minimalMode(newerDir);
  const failed = minimal.length > 0 || counted === 0;
  const out = [
    `# Claude Code shapes: ${older} to ${newer}`,
    "",
    `Cases compared: ${both.length}.`,
    ...(onlyOlder.length ? [`Only in ${older}: ${onlyOlder.join(", ")}.`] : []),
    ...(onlyNewer.length ? [`Only in ${newer}: ${onlyNewer.join(", ")}.`] : []),
    ...(changes.length ? changes : ["", "No shape changed in the cases compared."]),
    "",
    "## Minimal mode",
    minimal.length
      ? `Started in minimal mode, which Ersa can't use, with Ersa's own invocation: ${minimal.join(", ")}.`
      : "No session started with Ersa's own invocation is in minimal mode.",
    counted ? `Sessions counted: ${counted}.` : `Sessions counted: 0: no session in ${newer} was started with Ersa's own invocation.`,
  ];
  return { text: out.join("\n") + "\n", failed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dirs = process.argv.slice(2);
  if (dirs.length !== 2 || !dirs.every((d) => existsSync(d))) {
    console.error("usage: node scripts/compare-claude-shapes.mjs <older version folder> <newer version folder>");
    process.exit(2);
  }
  const { text, failed } = compareShapes(...dirs);
  process.stdout.write(text);
  process.exitCode = failed ? 1 : 0;
}
