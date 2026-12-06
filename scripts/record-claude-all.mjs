#!/usr/bin/env node
// Records the whole Claude Code fixture set (scripts/claude-cases.mjs) against
// the installed CLI, case by case, with the recorders and their guard
// (scripts/record-claude-<recorder>.mjs), so a new CLI version is one run.
// Then compare it with the tested version's (scripts/compare-claude-shapes.mjs).
//
//   node scripts/record-claude-all.mjs [--only <recorder>[,<recorder>...]] [--list] [--out <dir>]
//
// Writes under docs/briefs/protocol/fixtures/claude-code/<version>/, where
// <version> is what `claude --version` answers (or under --out): session
// recordings in the folder itself, sign-in recordings in sign-in/ and
// structure fixtures in structure/. It runs the real CLI only on the owner's
// word for that run (docs/agents/live-checks.md); ERSA_CLAUDE names a
// stand-in, which needs none.
//
// --only runs the cases of the named recorders alone (session, sign-in,
// structure). --list prints each recorder command the run would start, and
// starts nothing.
//
// A case already recorded at this version (a fixture of its name in the
// folder) is not recorded again, so a run that stopped part way picks up where
// it left off, and a run at a version that holds some cases records the rest.
// Cases that share a scratch folder (a session and its resumes or forks) run
// together: all of them, or none when all are recorded; when only some are,
// none runs, and the summary says which to remove. A case that fails stops
// the cases that need it, and the run goes on with the others. Every session
// case runs on the cheapest model (SESSION_MODEL).
//
// A scratch folder a case keeps for a later one, and the record folder the
// CLI made for it, are removed when the run ends, however it ends.
//
// Exit 0 when every case was recorded or already was; 1 when any failed or
// did not run; 2 on a usage error.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { CASES, SESSION_MODEL } from "./claude-cases.mjs";
import { cliVersion, encodeCwd, removeAtExit } from "./claude-invocation.mjs";

const HERE = join(fileURLToPath(import.meta.url), "..");
const FIXTURES = join(HERE, "..", "docs", "briefs", "protocol", "fixtures", "claude-code");
export const RECORDERS = ["session", "sign-in", "structure"];
const PLACEHOLDER = /^\{(cwd|id|worktree):([a-z0-9-]+)\}$/;

// The cases a case's arguments name.
const needs = (c) => [...new Set(c.args.map((a) => PLACEHOLDER.exec(a)?.[2]).filter(Boolean))];

// The subfolder of the version folder a recorder writes in.
const subfolder = { session: "", "sign-in": "sign-in", structure: "structure" };

// Whether a case is already recorded in the version folder.
export function isRecorded(c, dir) {
  const at = join(dir, subfolder[c.recorder]);
  if (!existsSync(at)) return false;
  const stem = c.recorder === "structure" ? `${c.name}\\.json` : `${c.name}(-a)?\\.meta\\.json`;
  const re = new RegExp(`^\\d{2,}-${stem}$`);
  return readdirSync(at).some((f) => re.test(f));
}

// Groups of cases that share a scratch folder: each case with the cases it
// names, and the cases those name, in table order.
export function groupsOf(cases) {
  const group = new Map(cases.map((c) => [c.name, [c.name]]));
  for (const c of cases) {
    for (const name of needs(c)) {
      const into = group.get(name);
      for (const n of group.get(c.name)) if (!into.includes(n)) into.push(n);
      for (const n of into) group.set(n, into);
    }
  }
  return [...new Set(group.values())].map((names) => cases.filter((c) => names.includes(c.name)));
}

// Whether a later case in the group uses the folder of `owner`.
const usedLater = (group, i, owner) => group.slice(i + 1).some((c) => needs(c).includes(owner));

// A recorder's command line for a case, with what earlier cases left filled in.
function recorderArgv(c, { group, i, out, kept }) {
  // Without what earlier cases left (a list), each placeholder stays as written.
  const fill = (a) => {
    const m = PLACEHOLDER.exec(a);
    if (!m || !kept) return a;
    const k = kept.get(m[2]);
    return m[1] === "id" ? k?.id : m[1] === "cwd" ? k?.cwd : k?.worktree;
  };
  const args = c.args.map(fill);
  // The folder this case runs in (its --cwd, else its own) is kept while a
  // later case still needs it.
  const cwdArg = c.args.includes("--cwd") ? PLACEHOLDER.exec(c.args[c.args.indexOf("--cwd") + 1]) : null;
  const owner = cwdArg?.[1] === "cwd" ? cwdArg[2] : c.name;
  if (c.recorder === "session" && usedLater(group, i, owner)) args.unshift("--keep");
  if (c.recorder === "session" && !args.includes("--model")) args.unshift("--model", SESSION_MODEL);
  const at = out && join(out, subfolder[c.recorder]);
  return [
    join(HERE, `record-claude-${c.recorder}.mjs`),
    ...(c.recorder === "sign-in" ? [] : [c.name]),
    ...(at ? ["--out", at] : []),
    ...args,
  ];
}

// Only a scratch folder a recorder made, under the temp folder, is ever removed.
const isScratch = (dir) => typeof dir === "string" && basename(dir).startsWith("ersa-rec-") && resolve(dirname(dir)) === resolve(tmpdir());

// A kept folder goes when the run ends, with the CLI's record folder for it.
function removeKeptAtExit(dir) {
  removeAtExit(join(homedir(), ".claude", "projects", encodeCwd(dir)));
  removeAtExit(dir);
}

// Runs one recorder, its output shown as it comes; answers its exit code and stdout.
function runRecorder(argv, env) {
  return new Promise((done) => {
    const child = spawn(process.execPath, argv, { env, stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
    let stdout = "";
    child.stdout.on("data", (d) => {
      stdout += d;
      process.stdout.write(d);
    });
    child.on("close", (code) => done({ code, stdout }));
  });
}

// A new git worktree of a kept folder, beside it under the temp folder.
function worktreeOf(dir) {
  const tree = `${dir}-wt`;
  const r = spawnSync("git", ["-C", dir, "worktree", "add", "--detach", "--quiet", tree], { encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error(`git worktree add failed: ${r.stderr.trim()}`);
  removeKeptAtExit(tree);
  return tree;
}

/** Records `cases` in order; answers what became of each. */
export async function recordAll(cases, { out, version, list = false, env = process.env } = {}) {
  const dir = list ? null : out ?? join(FIXTURES, version);
  const result = { recorded: [], already: [], failed: [], notRun: [], partly: [], commands: [] };
  for (const group of groupsOf(cases)) {
    const done = group.filter((c) => !list && isRecorded(c, dir));
    if (done.length === group.length) {
      result.already.push(...done.map((c) => c.name));
      continue;
    }
    if (done.length) {
      result.partly.push(group.map((c) => c.name));
      continue;
    }
    const kept = new Map();
    const broken = new Set();
    for (const [i, c] of group.entries()) {
      const missing = needs(c).filter((n) => broken.has(n));
      if (missing.length) {
        result.notRun.push({ name: c.name, needs: missing });
        broken.add(c.name);
        continue;
      }
      if (list) {
        result.commands.push({ recorder: c.recorder, argv: recorderArgv(c, { group, i, out, kept: null }).slice(1) });
        continue;
      }
      try {
        for (const name of needs(c)) {
          if (c.args.includes(`{worktree:${name}}`)) kept.get(name).worktree = worktreeOf(kept.get(name).cwd);
        }
        const argv = recorderArgv(c, { group, i, out, kept });
        console.log(`\n== ${c.name} (${c.recorder})`);
        const { code, stdout } = await runRecorder(argv, env);
        if (code !== 0) throw new Error(`exit ${code}`);
        if (argv.includes("--keep")) {
          // The recorder names the folder it kept and the session it ran.
          const cwd = /^recorded \S+ \(\S+\) in (.+) \(kept\)$/m.exec(stdout)?.[1];
          const id = /^ {2}session ([0-9a-f-]{36}):/m.exec(stdout)?.[1];
          if (!isScratch(cwd) || !id) throw new Error("the recorder named no scratch folder or session it kept");
          removeKeptAtExit(cwd);
          kept.set(c.name, { cwd, id });
        }
        result.recorded.push(c.name);
      } catch (error) {
        result.failed.push({ name: c.name, why: error.message });
        broken.add(c.name);
      }
    }
  }
  return result;
}

// The summary a person reads at the end.
export function summary(r, where) {
  const lines = [`\nClaude Code fixtures in ${where}:`];
  const line = (label, items) => items.length && lines.push(`  ${label} (${items.length}): ${items.join(", ")}`);
  line("recorded", r.recorded);
  line("already recorded", r.already);
  line("failed", r.failed.map((f) => `${f.name} (${f.why})`));
  line("not run", r.notRun.map((n) => `${n.name} (needs ${n.needs.join(", ")})`));
  line("partly recorded, so not run: remove these cases' recordings and run again", r.partly.map((g) => g.join(" + ")));
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const option = (flag) => {
    const i = argv.indexOf(flag);
    return i === -1 ? undefined : argv.splice(i, 2)[1];
  };
  const only = option("--only");
  const out = option("--out");
  const list = argv.includes("--list") && !!argv.splice(argv.indexOf("--list"), 1);
  const recorders = only === undefined ? RECORDERS : only.split(",");
  if (argv.length || out === "" || !recorders.every((r) => RECORDERS.includes(r))) {
    console.error(`usage: node scripts/record-claude-all.mjs [--only <recorder>[,<recorder>...]] [--list] [--out <dir>]\nrecorders: ${RECORDERS.join(", ")}`);
    process.exit(2);
  }
  const cases = CASES.filter((c) => recorders.includes(c.recorder));
  if (list) {
    const r = await recordAll(cases, { out, list: true });
    const quote = (a) => (/[\s"{}$'<>|&]/.test(a) ? JSON.stringify(a) : a);
    for (const { recorder, argv: args } of r.commands) console.log(`node scripts/record-claude-${recorder}.mjs ${args.map(quote).join(" ")}`);
    process.exit(0);
  }
  // The real CLI runs on the owner's word alone, as the live checks do
  // (docs/agents/live-checks.md); a stand-in a test names needs none.
  if (!process.env.ERSA_CLAUDE && process.env.ERSA_OWNER_ALLOWS_REAL_CLAUDE !== "1") {
    console.error("not run: this records with the real Claude Code, which runs only on the owner's word: ERSA_OWNER_ALLOWS_REAL_CLAUDE=1, set by him for one run (docs/agents/live-checks.md). A stand-in named in ERSA_CLAUDE needs no word.");
    process.exit(1);
  }
  const claude = process.env.ERSA_CLAUDE || "claude";
  const version = cliVersion(claude);
  if (!version) {
    console.error(`could not run ${claude} --version`);
    process.exit(1);
  }
  const r = await recordAll(cases, { out, version });
  console.log(summary(r, out ?? join(FIXTURES, version)));
  process.exitCode = r.failed.length || r.notRun.length || r.partly.length ? 1 : 0;
}
