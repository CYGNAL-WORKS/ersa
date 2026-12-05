#!/usr/bin/env node
// Fails when this branch adds a requirement ID or an ADR number that another
// open pull request, opened before this one, also adds. Each branch takes the
// next free number from what it sees on `main`, so two planning passes running
// at once take the same one, and nothing else notices until both have merged.
//
//   node scripts/open-ids.mjs [--base <ref>] [--pr <n>]
//
// What this branch adds is read from `git diff <base>...HEAD` (default
// origin/main). What each other open pull request adds is read from
// `gh pr diff`. A requirement is added when a line defining it (its ID in the
// line's leading bold, struck through or not) is added and no removed line
// defines it, so a rewording or a retirement takes no number. An ADR number is
// added with a new file under docs/adr/. The pull request opened first keeps
// the number (a pull request that adds a number after a later one's CI has
// passed is caught when either pushes again); --pr names this branch's pull request, else it is the open one
// whose branch is checked out here, else this branch counts as opened now.
// CI runs it on every pull request.

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The brief prefixes are manifest.mjs's PREFIXES; a test holds the two lists equal.
export const PREFIXES = "PRD|FLOW|LAY|CMP|PROTO|ARCH";
const REQ = new RegExp(String.raw`^[+-]\s*-\s*(?:~~)?\s*\*\*((?:${PREFIXES})-[A-Z0-9]+(?:-[A-Z0-9]+)*-R\d{2,})\*\*`);

/** The requirement IDs and ADR numbers a unified diff adds. */
export function added(diff) {
  const plus = new Set();
  const minus = new Set();
  const adrs = new Set();
  let fresh = false;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("--- ")) {
      fresh = line === "--- /dev/null";
      continue;
    }
    if (line.startsWith("+++ ")) {
      const adr = /^\+\+\+ b\/docs\/adr\/(\d{4})-[^/]+\.md$/.exec(line);
      if (fresh && adr) adrs.add(adr[1]);
      continue;
    }
    const req = REQ.exec(line);
    if (req) (line[0] === "+" ? plus : minus).add(req[1]);
  }
  return { ids: new Set([...plus].filter((id) => !minus.has(id))), adrs };
}

/**
 * The other open pull requests opened before this branch's, which keep a
 * number both add. This branch's is the one `pr` names, else the one whose
 * branch is `branch`; with neither, this branch counts as opened `now`.
 */
export function openedBefore(open, { pr, branch, now }) {
  const own = pr ? open.find((p) => p.number === pr) : open.find((p) => p.headRefName === branch);
  const opened = own ? own.createdAt : now;
  return open.filter((p) => p !== own && p.createdAt < opened);
}

/** Each number `mine` adds that a pull request in `earlier` also adds, as a sentence. */
export function collisions(mine, earlier) {
  const found = [];
  for (const pr of earlier) {
    for (const id of mine.ids) if (pr.ids.has(id)) found.push(`${id} is also added by #${pr.number}, opened first`);
    for (const num of mine.adrs) if (pr.adrs.has(num)) found.push(`ADR ${num} is also added by #${pr.number}, opened first`);
  }
  return found;
}

// A git or gh call's output. One that fails stops the check, unless it is
// `optional`: then it is null.
function run(cmd, args, optional = false) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 2 * 60 * 1000 });
  if (r.status !== 0) {
    if (optional) return null;
    process.stderr.write(`${cmd} ${args.join(" ")} failed: ${(r.stderr ?? "").trim() || r.error?.message}\n`);
    process.exit(2);
  }
  return r.stdout;
}

function main() {
  const option = (name) => {
    const at = process.argv.indexOf(name);
    return at < 0 ? undefined : process.argv[at + 1];
  };
  const base = option("--base") ?? "origin/main";
  const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  const open = JSON.parse(run("gh", ["pr", "list", "--state", "open", "--limit", "200", "--json", "number,createdAt,headRefName"]));
  const mine = added(run("git", ["diff", `${base}...HEAD`]));
  if (!mine.ids.size && !mine.adrs.size) process.exit(0);
  const earlier = [];
  const pr = Number(option("--pr")) || undefined;
  for (const p of openedBefore(open, { pr, branch, now: new Date().toISOString() })) {
    // GitHub refuses the diff of a very large pull request (a screenshot
    // baseline update); one is named and passed over rather than failing
    // every other pull request's CI while it is open.
    const diff = run("gh", ["pr", "diff", String(p.number)], true);
    if (diff === null) process.stdout.write(`#${p.number}'s diff could not be read; its numbers are not checked.\n`);
    else earlier.push({ number: p.number, ...added(diff) });
  }
  const found = collisions(mine, earlier);
  if (!found.length) process.exit(0);
  process.stdout.write(
    `${found.join("\n")}\n` +
      "Take the next number free on main and on every open pull request, in the brief or ADR and everything that cites it. " +
      "Briefs and ADRs are planning-only: an implementing session sends this to the session that started it.\n",
  );
  process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
