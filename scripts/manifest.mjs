#!/usr/bin/env node
// Regenerates docs/MANIFEST.md and the ADR index table in docs/adr/README.md.
//
//   node scripts/manifest.mjs          write both files
//   node scripts/manifest.mjs --check  also exit 1 if there are problems
//   node scripts/manifest.mjs --check --inbox  count open inbox entries as a
//                                     problem too: CI does on the merge queue
//                                     and main, so none reaches main (ADR 0025)
//   node scripts/manifest.mjs --verifies ID,ID  also exit 1 if a listed ID
//                                     has no `verifies:` line in a test file,
//                                     naming the file that cites it when that
//                                     file is not a test file
//
// Both outputs are generated. Edit briefs and ADRs, not the outputs.
// Rules implemented here are those of ADR 0013 and docs/agents/briefs.md.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

// An open inbox entry is a line starting `- [ ]`. The count and the wording
// match Docket's merge gate, which holds a pull request on the same entries.
// Every other list item (bulleted or numbered, with no checkbox or a ticked
// one) reads as a finding and holds nothing at that gate.
// A line is tried as an open entry first, by the gate's own pattern, so one
// the gate holds on (`-[ ]`, with no space) is never taken for anything else.
function inboxEntries(text) {
  const isOpen = (l) => /^\s*-\s*\[ \]/.test(l);
  const isItem = (l) => /^\s*(?:[-*+]|\d+[.)])(?:\s|\[)/.test(l);
  const lines = text.split(/\r?\n/);
  return { open: lines.filter(isOpen).length, other: lines.filter((l) => isItem(l) && !isOpen(l)) };
}
const inboxHold = (n) => `${n} open inbox entr${n === 1 ? "y needs" : "ies need"} a planning pass`;

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const BRIEFS_DIR = join(ROOT, "docs", "briefs");
const ADR_DIR = join(ROOT, "docs", "adr");
const INBOX = join(BRIEFS_DIR, "INBOX.md");
const OUT = join(ROOT, "docs", "MANIFEST.md");
const ADR_README = join(ADR_DIR, "README.md");
const CHECK = process.argv.includes("--check");
const INBOX_BLOCKS = process.argv.includes("--inbox");
// The requirement IDs a ticket implements, each of which must be cited by a test.
// Every argument after the flag up to the next flag counts, so an unquoted
// "A, B" that the shell splits in two still lists both IDs.
const flag = process.argv.indexOf("--verifies");
const after = flag < 0 ? [] : process.argv.slice(flag + 1);
const end = after.findIndex((a) => a.startsWith("--"));
const REQUIRED = after.slice(0, end < 0 ? after.length : end).join(",").split(",").map((s) => s.trim()).filter(Boolean);
if ((flag >= 0 && !REQUIRED.length) || process.argv.some((a) => a.startsWith("--verifies="))) {
  console.error("--verifies needs requirement IDs: --verifies FLOW-X-R01,FLOW-X-R02");
  process.exit(2);
}

const PREFIXES = "PRD|FLOW|LAY|CMP|PROTO|ARCH";
const BRIEF_ID = new RegExp(`^(?:${PREFIXES})-[A-Z0-9]+(?:-[A-Z0-9]+)*$`);
const REQ = `(?:${PREFIXES})-[A-Z0-9]+(?:-[A-Z0-9]+)*-R\\d{2,}`;
const REQ_ID = new RegExp(`\\b(${REQ})\\b`, "g");
// A requirement is defined by the ID in its line's leading bold, struck
// through when retired. An ID anywhere else on a line refers to one.
const DEFINITION = new RegExp(`^\\s*-\\s*(~~)?\\s*\\*\\*(${REQ})\\*\\*`);
const VERIFIES = new RegExp(`verifies:\\s*(${REQ})`, "g");
const SKIP_DIRS = new Set([".git", "node_modules", "target", "dist", ".scratch", "templates", "schema", ".claude"]);
const CODE_EXT = /\.(rs|ts|tsx|js|mjs|py)$/;
// Only citations inside test files count as verification.
const TEST_PATH = /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[a-z]+$|_test\.rs$/;
const TYPES_WITH_IDS = new Set(["flow", "protocol"]);
const TYPES_BY_REVIEW = new Set(["product", "architecture"]);
const TYPES_DEFERRED = new Set(["layout", "component"]);

const rel = (p) => relative(ROOT, p).split(sep).join("/");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function parseFrontMatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v.startsWith("[") && v.endsWith("]")) {
      v = v.slice(1, -1).split(",").map((s) => s.trim()).filter(Boolean);
    }
    fm[kv[1]] = v;
  }
  return fm;
}

const problems = [];

// ---- Briefs ---------------------------------------------------------------

// The recorded fixtures by base name ("22-message-during-turn"), whatever their
// version folder and extension. A brief cites one as `fixture 22-…` or as
// `2.1.316/22-…` anywhere, and as a code span on a line that speaks of fixtures
// or recordings, which is how a list of several is written. A recording with no
// number is cited by its path under the fixtures folder, as a code span whose
// first part is one of that folder's own folders
// (`claude-desktop/fork-2026-11-08.txt`), and that file must exist. A citation of a
// recording nobody made is a claim about a vendor's behavior with nothing behind it.
const FIXTURES_DIR = join(BRIEFS_DIR, "protocol", "fixtures");
const fixtures = new Set(existsSync(FIXTURES_DIR) ? walk(FIXTURES_DIR).map((f) => basename(f).replace(/\..*$/, "")) : []);
const FIXTURE_NAME = "(\\d{2,}-[a-z][a-z0-9]*(?:-[a-z0-9]+)*)";
const FIXTURE_NAMED = new RegExp(`(?:fixtures?\\s+|\\d+\\.\\d+\\.\\d+/(?:record/)?)${FIXTURE_NAME}`, "g");
const FIXTURE_SPAN = new RegExp("`" + FIXTURE_NAME + "(?:\\.[a-z.]+)?`", "g");
const FIXTURE_FOLDERS = new Set(existsSync(FIXTURES_DIR) ? readdirSync(FIXTURES_DIR).filter((d) => statSync(join(FIXTURES_DIR, d)).isDirectory()) : []);
const FIXTURE_PATH = /`([\w.-]+(?:\/[\w.-]+)+)`/g;
const citedFixtures = (line) => [
  ...[...line.matchAll(FIXTURE_NAMED)].map((m) => m[1]),
  ...(/fixture|record/i.test(line) ? [...line.matchAll(FIXTURE_SPAN)].map((m) => m[1]) : []),
];
const missingFixturePaths = (line) =>
  [...line.matchAll(FIXTURE_PATH)].map((m) => m[1]).filter((p) => FIXTURE_FOLDERS.has(p.split("/")[0]) && !existsSync(join(FIXTURES_DIR, p)));

// A brief's changes are in docs/briefs/changes/<ID>.md, one file per brief,
// so a session that opens a brief does not load its history too. Those files
// are not briefs.
const CHANGES_DIR = join(BRIEFS_DIR, "changes");

const briefs = [];
for (const file of walk(BRIEFS_DIR)) {
  if (!file.endsWith(".md") || file.startsWith(CHANGES_DIR + sep)) continue;
  const name = basename(file);
  if (name === "README.md" || name === "INBOX.md") continue;
  const text = readFileSync(file, "utf8");
  const fm = parseFrontMatter(text);
  if (!fm || !fm.id) {
    problems.push(`${rel(file)}: missing front matter or id`);
    continue;
  }
  if (!BRIEF_ID.test(fm.id)) problems.push(`${rel(file)}: id "${fm.id}" does not match the ID convention`);
  if (basename(file, ".md") !== fm.id) problems.push(`${rel(file)}: file name does not match id ${fm.id}`);

  const active = new Set();
  const retired = new Set();
  const seen = new Map();
  // A union merge keeps both sides of a rewritten bullet, so a bullet label
  // (bold, or a code span without its `{ ... }` parameters) repeated under one
  // section name and parent bullet is two versions of one rule. Fenced code is
  // not prose.
  let section = "";
  let parent = "";
  let fence = "";
  const labels = new Set();
  // A union merge can also keep a whole section twice, heading included.
  const sections = new Set();
  const changesLines = [];
  const missing = new Set();
  for (const line of text.split(/\r?\n/)) {
    // A fence closes only on its own marker, at least as long, with nothing after it.
    const f = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (f && !fence && !(f[1][0] === "`" && f[2].includes("`"))) fence = f[1];
    else if (f && fence && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = "";
    const fenced = fence !== "";
    if (!fenced && /^#{1,6}\s/.test(line)) {
      section = line.replace(/^#+\s*/, "").trim();
      if (/^##\s/.test(line)) {
        if (sections.has(section)) problems.push(`${fm.id}: the section "${section}" appears twice; a union merge kept both, keep one`);
        sections.add(section);
      }
    } else if (section === "Changes" && !fenced && line.startsWith("- ")) changesLines.push(line);
    if (!fenced && /^(#{1,6}|[-*])\s/.test(line)) parent = line;
    const b = !fenced && /^(\s*)[-*]\s+(\*\*.+?\*\*|`[^`]+`)/.exec(line);
    if (b && !new RegExp(REQ_ID.source).test(b[2])) {
      const label = b[2].replace(/^`(\S[^{]*?)\s*\{.*$/, "`$1`");
      if (!b[1]) parent = label;
      const key = [section, b[1] ? parent : "", label].join("\n");
      if (labels.has(key)) problems.push(`${fm.id}: ${label} appears twice under "${section}"`);
      labels.add(key);
    }
    if (!fenced) for (const name of citedFixtures(line)) if (!fixtures.has(name)) missing.add(name);
    if (!fenced) for (const path of missingFixturePaths(line)) missing.add(path);
    const def = DEFINITION.exec(line);
    if (def && def[2].startsWith(fm.id + "-R")) {
      seen.set(def[2], (seen.get(def[2]) ?? 0) + 1);
      (def[1] ? retired : active).add(def[2]);
    }
  }
  // An unclosed fence would hide every bullet after it from the check above.
  if (fence) problems.push(`${fm.id}: a code fence (${fence}) is never closed`);
  // A branch cut before the changes moved out of the briefs adds its line in
  // the brief, and the union merge with main then keeps the section there.
  // Briefs carried a Built so far section until 2026-12-18; docs/MANIFEST.md
  // says which requirements a test verifies. An older branch's merge can bring
  // one back the same way.
  if (sections.has("Built so far")) problems.push(`${fm.id} has a Built so far section, which briefs no longer carry: delete it`);
  // The merge brings the whole old section back with the branch's lines in
  // it, so the problem names the lines the changes file lacks.
  if (sections.has("Changes")) {
    const log = join(CHANGES_DIR, `${fm.id}.md`);
    const there = new Set(existsSync(log) ? readFileSync(log, "utf8").split(/\r?\n/) : []);
    const fresh = changesLines.filter((l) => !there.has(l));
    const move = fresh.length
      ? `move there, newest first, the ${fresh.length} of its lines not yet in that file (${fresh.map((l) => `"${l.slice(2, 62)}"`).join(", ")}), then `
      : "every line of it is already in that file, so ";
    problems.push(`${fm.id} has a Changes section, which belongs in ${rel(log)}: ${move}delete the section from the brief`);
  }
  for (const [id, n] of seen) if (n > 1) problems.push(`${fm.id}: requirement ${id} is defined ${n} times; when a union merge kept two wordings, keep the one the newest Changes line describes (docs/briefs/changes/${fm.id}.md)`);
  for (const name of missing) problems.push(`${fm.id} cites fixture ${name}, which is not under docs/briefs/protocol/fixtures/`);

  briefs.push({
    id: fm.id,
    type: fm.type ?? "?",
    title: fm.title ?? "",
    status: fm.status ?? "?",
    verifiedBy: fm["verified-by"] ?? "",
    references: Array.isArray(fm.references) ? fm.references : [],
    adrs: Array.isArray(fm.adrs) ? fm.adrs : [],
    path: rel(file),
    active,
    retired,
  });
}
briefs.sort((a, b) => a.id.localeCompare(b.id));
const byId = new Map(briefs.map((b) => [b.id, b]));

for (const b of briefs) {
  for (const ref of b.references) {
    if (!byId.has(ref)) problems.push(`${b.id} references ${ref}, which does not exist`);
  }
  // A status the rules do not name (docs/agents/briefs.md) would drop the brief
  // from the unverified-requirements report below without a word.
  if (!["draft", "ready", "deprecated"].includes(b.status)) {
    problems.push(`${b.id}: status "${b.status}" is not draft, ready or deprecated`);
  }
  if (TYPES_DEFERRED.has(b.type) && b.status === "draft" && b.active.size > 0) {
    problems.push(`${b.id}: ${b.type} briefs carry no requirement IDs while draft (ADR 0013)`);
  }
  if (TYPES_BY_REVIEW.has(b.type) && b.verifiedBy !== "review") {
    problems.push(`${b.id}: ${b.type} briefs must declare verified-by: review`);
  }
}

// Reference cycles (depth-first search over the reference graph).
{
  const state = new Map();
  const stack = [];
  const visit = (id) => {
    if (state.get(id) === "done") return;
    if (state.get(id) === "active") {
      const cycle = stack.slice(stack.indexOf(id)).concat(id).join(" -> ");
      problems.push(`reference cycle: ${cycle}`);
      return;
    }
    state.set(id, "active");
    stack.push(id);
    for (const ref of byId.get(id)?.references ?? []) if (byId.has(ref)) visit(ref);
    stack.pop();
    state.set(id, "done");
  };
  for (const b of briefs) visit(b.id);
}

// ---- Citations from test files ---------------------------------------------

// A citation in a code file that is not a test file does not count; it is
// kept so that an unverified requirement can say where its citation sits.
const cited = new Map();
const citedElsewhere = new Map();
for (const file of walk(ROOT)) {
  if (!CODE_EXT.test(file)) continue;
  const r = rel(file);
  if (r.startsWith("docs/") || r.startsWith("scripts/")) continue;
  const into = TEST_PATH.test(r) ? cited : citedElsewhere;
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(VERIFIES)) {
    if (!into.has(m[1])) into.set(m[1], []);
    if (!into.get(m[1]).includes(r)) into.get(m[1]).push(r);
  }
}
const misplaced = (id) => (citedElsewhere.has(id) ? ` (cited only in ${citedElsewhere.get(id).join(", ")}, which is not a test file)` : "");
const allActive = new Set(briefs.flatMap((b) => [...b.active]));
const allRetired = new Set(briefs.flatMap((b) => [...b.retired]));
for (const id of cited.keys()) {
  if (allRetired.has(id)) problems.push(`tests cite retired requirement ${id}`);
  else if (!allActive.has(id)) problems.push(`tests cite ${id}, which no brief defines`);
}

// ---- Inbox -----------------------------------------------------------------

let openInbox = 0;
try {
  const inbox = inboxEntries(readFileSync(INBOX, "utf8"));
  openInbox = inbox.open;
  for (const line of inbox.other) {
    problems.push(`docs/briefs/INBOX.md: "${line.trim().slice(0, 60)}" is not an open entry (\`- [ ] …\`), so the merge gate does not hold for it`);
  }
} catch {
  problems.push("docs/briefs/INBOX.md is missing");
}
// On a pull request open entries are not a problem: the merge gate holds it
// while its inbox has any (ADR 0025), so CI stays green and the review runs.
// On the merge queue and main they are, so a merge that skips the gate (the
// owner's) still cannot carry one onto main.
if (INBOX_BLOCKS && openInbox > 0) problems.push(inboxHold(openInbox));

// ---- Vendored files ----------------------------------------------------------
// .claude/skills/VENDORED.sha256 pins every third-party file we copied (after our
// adaptations) to a SHA-256 of its text with line endings normalised to LF, so a
// Windows checkout (CRLF) and CI (LF) agree. Any change to one of those files must
// update its line here, which keeps updates deliberate and visible in review.

const VENDORED = join(ROOT, ".claude", "skills", "VENDORED.sha256");
if (existsSync(VENDORED)) {
  for (const entry of readFileSync(VENDORED, "utf8").split(/\r?\n/)) {
    const m = entry.match(/^([0-9a-f]{64})\s+(\S.*)$/);
    if (!m) continue;
    const [, expected, rel] = m;
    const file = join(ROOT, rel);
    if (!existsSync(file)) {
      problems.push(`vendored file ${rel} is missing`);
      continue;
    }
    const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const actual = createHash("sha256").update(text).digest("hex");
    if (actual !== expected) problems.push(`vendored file ${rel} changed without updating .claude/skills/VENDORED.sha256`);
  }
}

// ---- ADR index -------------------------------------------------------------

const adrs = [];
for (const name of readdirSync(ADR_DIR)) {
  const m = name.match(/^(\d{4})-(.+)\.md$/);
  if (!m || m[1] === "0000") continue;
  const text = readFileSync(join(ADR_DIR, name), "utf8");
  const title = text.match(/^#\s+\d{4}:\s*(.+)$/m)?.[1]?.trim() ?? "(untitled)";
  const status = text.match(/^-\s*Status:\s*(.+)$/m)?.[1]?.trim() ?? "?";
  adrs.push({ num: m[1], file: name, title, status });
}
adrs.sort((a, b) => a.num.localeCompare(b.num));

// A brief's front matter lists only records in force. A session building a
// ticket and the assumption-checker read the ADRs a brief lists, so a
// superseded one there sends them to a decision that no longer holds. A record
// superseded in part keeps `accepted` at the start of its status and stays
// citable.
{
  const byNum = new Map(adrs.map((a) => [a.num, a]));
  const supersededBy = (num) => byNum.get(num)?.status.match(/^superseded by (\d{4})/)?.[1];
  // The record at the end of the chain that starts at `num`, or none when the
  // chain names a record that is not there or comes back on itself.
  const inForce = (num) => {
    const seen = new Set();
    while (byNum.has(num) && !seen.has(num)) {
      seen.add(num);
      const next = supersededBy(num);
      if (!next) return num;
      num = next;
    }
    return null;
  };
  for (const b of briefs) {
    for (const num of b.adrs) {
      if (!byNum.has(num)) {
        problems.push(`${b.id} cites ADR ${num}, which does not exist`);
      } else if (supersededBy(num)) {
        const now = inForce(num);
        problems.push(`${b.id} cites ADR ${num}, which is superseded; cite ${now ? `ADR ${now}` : "the record in force"} instead`);
      }
    }
  }
}

{
  const readme = readFileSync(ADR_README, "utf8");
  const start = "<!-- adr-index:start -->";
  const end = "<!-- adr-index:end -->";
  const i = readme.indexOf(start);
  const j = readme.indexOf(end);
  if (i === -1 || j === -1) {
    problems.push("docs/adr/README.md lacks the adr-index markers");
  } else {
    const table = [
      "| # | Title | Status |",
      "|---|-------|--------|",
      ...adrs.map((a) => `| [${a.num}](${a.file}) | ${a.title} | ${a.status} |`),
    ].join("\n");
    const next = readme.slice(0, i + start.length) + "\n" + table + "\n" + readme.slice(j);
    if (next !== readme) writeFileSync(ADR_README, next);
  }
}

// ---- Manifest --------------------------------------------------------------

const lines = [];
lines.push("# Manifest");
lines.push("");
lines.push("Generated by `node scripts/manifest.mjs`. Do not edit; edit the briefs.");
lines.push("");
lines.push("| Brief | Type | Title | Status | Reqs | Verified | References |");
lines.push("|-------|------|-------|--------|-----:|----------|------------|");
for (const b of briefs) {
  let verified;
  if (b.verifiedBy === "review") verified = "review";
  else verified = String([...b.active].filter((id) => cited.has(id)).length);
  lines.push(
    `| [${b.id}](${b.path.replace(/^docs\//, "")}) | ${b.type} | ${b.title} | ${b.status} | ${b.active.size} | ${verified} | ${b.references.join(", ")} |`
  );
}
lines.push("");

const unverified = briefs
  .filter((b) => TYPES_WITH_IDS.has(b.type) && b.status === "ready")
  .flatMap((b) => [...b.active].filter((id) => !cited.has(id)));
lines.push("## Unverified requirements in ready flow and protocol briefs");
lines.push("");
lines.push(unverified.length ? unverified.map((id) => `- ${id}${misplaced(id)}`).join("\n") : "None.");
lines.push("");

lines.push("## Inbox");
lines.push("");
lines.push(openInbox ? `${openInbox} open entries in docs/briefs/INBOX.md; the merge gate holds the pull request until a planning pass closes them.` : "Empty.");
lines.push("");

lines.push("## Problems");
lines.push("");
lines.push(problems.length ? problems.map((p) => `- ${p}`).join("\n") : "None.");
lines.push("");

writeFileSync(OUT, lines.join("\n"));
console.log(
  `wrote docs/MANIFEST.md and the ADR index: ${briefs.length} briefs, ${allActive.size} requirements, ${cited.size} cited, ${adrs.length} ADRs, ${openInbox} inbox, ${problems.length} problems`
);
const uncited = REQUIRED.filter((id) => !cited.has(id));
if (uncited.length) console.error(`no test file says verifies: for ${uncited.map((id) => `${id}${misplaced(id)}`).join(", ")}`);
if ((CHECK && problems.length) || uncited.length) process.exit(1);
