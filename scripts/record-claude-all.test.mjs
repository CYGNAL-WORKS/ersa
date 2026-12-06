// Tests for the command that records the whole Claude Code fixture set
// (record-claude-all.mjs) and for the set itself (claude-cases.mjs). They run
// the recorders against the session stand-in (scripts/fixtures/
// fake-claude-session.mjs) and against a CLI that is not there; they show
// nothing of what the real CLI does.
// Run: node --test scripts/record-claude-all.test.mjs

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { CASES, NOT_RECORDED } from "./claude-cases.mjs";
import { groupsOf, recordAll } from "./record-claude-all.mjs";
import { sealGit } from "./test-support.mjs";

sealGit();

const HERE = join(fileURLToPath(import.meta.url), "..");
const FIXTURES = join(HERE, "..", "docs", "briefs", "protocol", "fixtures", "claude-code");
const FAKE = join(HERE, "fixtures", "fake-claude-session.mjs");
const RUNNER = pathToFileURL(join(HERE, "record-claude-all.mjs")).href;

// The recordings of a version folder, by case name: each meta file's or
// structure fixture's name without its number, under its subfolder.
function committed(version) {
  const names = [];
  for (const sub of ["", "sign-in", "structure"]) {
    const dir = join(FIXTURES, version, sub);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      const m = /^\d{2,}-(.+?)(\.meta)?\.json$/.exec(f);
      if (m && (sub === "structure" || m[2])) names.push(`${version}/${sub ? sub + "/" : ""}${m[1]}`);
    }
  }
  return names;
}

// Whether a case of the set records the recording `name` (as `committed` names it).
function recordedBy(name) {
  const [, sub, rest] = /^[^/]+\/(?:(sign-in|structure)\/)?(.+)$/.exec(name);
  return CASES.some((c) => {
    if (sub === "sign-in") return c.recorder === "sign-in" && (rest === c.name || rest.startsWith(`${c.name}-`));
    if (sub === "structure") return c.recorder === "structure" && rest === c.name;
    return c.recorder === "session" && (rest === c.name || (c.args.includes("--pair") && [`${c.name}-a`, `${c.name}-b`].includes(rest)));
  });
}

test("every recording of 2.1.316 and 2.1.330 is a case of the set, or is named as not recorded with why", () => {
  const notRecorded = NOT_RECORDED.flatMap((n) => n.fixtures);
  const missed = [...committed("2.1.316"), ...committed("2.1.330")].filter((name) => {
    if (recordedBy(name)) return false;
    // A sign-in ending names its files' common stem.
    return !notRecorded.some((n) => name === n || name.startsWith(`${n}-`));
  });
  assert.deepEqual(missed, []);
  assert.ok(NOT_RECORDED.every((n) => n.why.length > 20));
});

test("every case is named once, and each placeholder names an earlier case of the same recorder", () => {
  const names = CASES.map((c) => c.name);
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
  for (const [i, c] of CASES.entries()) {
    assert.ok(["session", "sign-in", "structure"].includes(c.recorder), c.name);
    assert.ok(c.from.length > 5, c.name);
    for (const a of c.args) {
      const m = /^\{(cwd|id|worktree):(.+)\}$/.exec(a);
      if (!m) continue;
      const earlier = CASES.slice(0, i).find((e) => e.name === m[2]);
      assert.ok(earlier?.recorder === "session", `${c.name}: ${a}`);
    }
  }
});

test("the set holds the two parallel-tool cases and the compaction the CLI makes by itself (#751)", () => {
  const byName = (n) => CASES.find((c) => c.name === n);
  assert.match(byName("parallel-tools-second-finishes-first").args.join(" "), /two tool calls in parallel: first a Bash call .* second a Read/);
  assert.deepEqual(byName("parallel-tools-interrupt-between-results").args.slice(1), ['until:"type":"tool_result"', 'control:{"subtype":"interrupt"}']);
  assert.deepEqual(byName("scratch-compacted-by-itself").args, ["--scratch", "--signed-in", "--compacted-by-itself"]);
});

test("every case's command line passes its recorder's own argument check", async () => {
  // A CLI that is not there: each recorder checks its arguments first, then
  // fails to reach the CLI, so "usage:" means the arguments are wrong.
  const root = mkdtempSync(join(tmpdir(), "ersa-all-args-"));
  try {
    const out = join(root, "out");
    const { commands } = await recordAll(CASES, { list: true, out });
    assert.equal(commands.length, CASES.length);
    // Each recorder writes in its own part of the version folder.
    const outOf = (recorder) => new Set(commands.filter((c) => c.recorder === recorder).map((c) => c.argv[c.argv.indexOf("--out") + 1]));
    assert.deepEqual([...outOf("session")], [out]);
    assert.deepEqual([...outOf("sign-in")], [join(out, "sign-in")]);
    assert.deepEqual([...outOf("structure")], [join(out, "structure")]);
    const filled = (a) => a.replace(/^\{(cwd|worktree):.+\}$/, join(root, "ersa-rec-x")).replace(/^\{id:.+\}$/, "11111111-2222-4333-8444-555555555555");
    const env = { ...process.env, ERSA_CLAUDE: join(root, "no-claude-here.mjs"), TEMP: root, TMP: root, TMPDIR: root };
    const runs = await Promise.all(
      commands.map(({ recorder, argv }) =>
        new Promise((done) => {
          const child = spawn(process.execPath, [join(HERE, `record-claude-${recorder}.mjs`), ...argv.map(filled)], { env, stdio: ["ignore", "ignore", "pipe"] });
          let stderr = "";
          child.stderr.on("data", (d) => (stderr += d));
          child.on("close", (code) => done({ argv, code, stderr }));
        }),
      ),
    );
    for (const r of runs) {
      assert.notEqual(r.code, 0, r.argv.join(" "));
      assert.doesNotMatch(r.stderr, /usage:/, r.argv.join(" "));
      assert.match(r.stderr, /could not run .* --version|not recorded: the CLI is signed out/, r.argv.join(" "));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cases that share a folder run as one group, in table order", () => {
  const groups = groupsOf(CASES).map((g) => g.map((c) => c.name));
  assert.deepEqual(groups.find((g) => g.includes("fork-original")), ["fork-original", "fork-session", "fork-named-no-message", "fork-named-before-first-message", "fork-record-ends-at-tool-use", "fork-record-ends-at-prompt"]);
  assert.deepEqual(groups.find((g) => g.includes("fork-into-worktree-renamed")), ["fork-of-worktree-original", "fork-into-worktree-renamed"]);
  assert.deepEqual(groups.find((g) => g.includes("parallel-tools")), ["parallel-tools"]);
});

// Runs recordAll over `cases` in a child process whose home and temp folders
// are the test's, against the session stand-in.
function runAll(t, cases) {
  const run = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", `import { recordAll } from ${JSON.stringify(RUNNER)}; const r = await recordAll(${JSON.stringify(cases)}, { out: ${JSON.stringify(t.out)}, version: "x" }); console.log("RESULT " + JSON.stringify(r));`],
    { env: { ...process.env, ERSA_CLAUDE: FAKE, FAKE_SESSION_LOG: t.log, TEMP: t.temp, TMP: t.temp, TMPDIR: t.temp, USERPROFILE: t.home, HOME: t.home }, encoding: "utf8", timeout: 240_000 },
  );
  const line = run.stdout.split("\n").find((l) => l.startsWith("RESULT "));
  assert.ok(line, run.stdout + run.stderr);
  return JSON.parse(line.slice("RESULT ".length));
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "ersa-all-test-"));
  const t = { root, temp: join(root, "temp"), home: join(root, "home"), out: join(root, "out"), log: join(root, "fake.jsonl") };
  for (const d of [t.temp, t.home, t.out]) mkdirSync(d);
  return t;
}

test("records every case of a set against the stand-in: one alone, a session with its resume and fork, and a pair", async (t) => {
  const s = setup();
  t.after(() => rmSync(s.root, { recursive: true, force: true }));
  const cases = [
    { name: "alone", recorder: "session", args: ["Say hello"], from: "test" },
    { name: "original", recorder: "session", args: ["--session-id", "Say one"], from: "test" },
    { name: "resumed", recorder: "session", args: ["--cwd", "{cwd:original}", "--resume", "{id:original}", "Say two"], from: "test" },
    { name: "forked", recorder: "session", args: ["--cwd", "{cwd:original}", "--resume", "{id:original}", "--fork-session", "Say three"], from: "test" },
    { name: "into-tree", recorder: "session", args: ["--cwd", "{worktree:original}", "--resume", "{id:original}", "--fork-session", "--original-cwd", "{cwd:original}", "Say four"], from: "test" },
    { name: "two", recorder: "session", args: ["--pair", "a:Say hi", "b:Say hi"], from: "test" },
  ];
  const r = runAll(s, cases);
  assert.deepEqual(r.recorded, ["alone", "original", "resumed", "forked", "into-tree", "two"]);
  assert.deepEqual([r.failed, r.notRun, r.partly, r.already], [[], [], [], []]);
  const written = readdirSync(s.out).filter((f) => f.endsWith(".meta.json")).sort();
  assert.deepEqual(written, ["00-alone.meta.json", "01-original.meta.json", "02-resumed.meta.json", "03-forked.meta.json", "04-into-tree.meta.json", "05-two-a.meta.json", "05-two-b.meta.json"]);
  // The resume and the forks ran on the original's session, the last in a
  // git worktree of its folder; every session on the cheapest model.
  const log = readFileSyncLines(s.log).filter((e) => e.start);
  const starts = log.map((e) => e.start);
  const originalId = starts[1][starts[1].indexOf("--session-id") + 1];
  for (const i of [2, 3, 4]) assert.equal(starts[i][starts[i].indexOf("--resume") + 1], originalId);
  assert.equal(log[2].cwd, log[1].cwd);
  assert.equal(log[3].cwd, log[1].cwd);
  assert.equal(log[4].cwd, `${log[1].cwd}-wt`);
  const tree = JSON.parse(readFileSync(join(s.out, "04-into-tree.meta.json"), "utf8"));
  assert.equal(tree.fork_original.session_id, originalId);
  assert.equal(tree.cwd_was_scratch_git_repo, false);
  assert.ok(starts.every((a) => a[a.indexOf("--model") + 1] === "haiku"));
  // Nothing kept is left: no scratch folder, no record folder.
  assert.deepEqual(readdirSync(s.temp), []);
  const projects = join(s.home, ".claude", "projects");
  assert.deepEqual(existsSync(projects) ? readdirSync(projects) : [], []);
});

test("skips a case already recorded, and runs nothing of a group recorded only in part", async (t) => {
  const s = setup();
  t.after(() => rmSync(s.root, { recursive: true, force: true }));
  writeFileSync(join(s.out, "07-alone.meta.json"), "{}");
  writeFileSync(join(s.out, "08-original.meta.json"), "{}");
  const cases = [
    { name: "alone", recorder: "session", args: ["Say hello"], from: "test" },
    { name: "original", recorder: "session", args: ["--session-id", "Say one"], from: "test" },
    { name: "resumed", recorder: "session", args: ["--cwd", "{cwd:original}", "--resume", "{id:original}", "Say two"], from: "test" },
    { name: "other", recorder: "session", args: ["Say hello"], from: "test" },
  ];
  const r = runAll(s, cases);
  assert.deepEqual(r.already, ["alone"]);
  assert.deepEqual(r.partly, [["original", "resumed"]]);
  assert.deepEqual(r.recorded, ["other"]);
  assert.equal(readFileSyncLines(s.log).filter((e) => e.start).length, 1);
});

test("a case that fails is reported, the cases that need it do not run, and the rest still do", async (t) => {
  const s = setup();
  t.after(() => rmSync(s.root, { recursive: true, force: true }));
  const cases = [
    // A pair message without its a: or b: is a usage error.
    { name: "broken", recorder: "session", args: ["--pair", "Say hi"], from: "test" },
    // Kept for the case after it, a pair is a usage error too (--keep is for one session).
    { name: "original", recorder: "session", args: ["--pair", "a:Say one", "b:Say one"], from: "test" },
    { name: "resumed", recorder: "session", args: ["--cwd", "{cwd:original}", "--resume", "{id:original}", "Say two"], from: "test" },
    { name: "after", recorder: "session", args: ["Say hello"], from: "test" },
  ];
  const r = runAll(s, cases);
  assert.deepEqual(r.failed.map((f) => f.name), ["broken", "original"]);
  assert.deepEqual(r.notRun, [{ name: "resumed", needs: ["original"] }]);
  assert.deepEqual(r.recorded, ["after"]);
  assert.deepEqual(readdirSync(s.temp), []);
});

test("without a stand-in named, runs nothing unless the owner's word is set for the run", (t) => {
  const s = setup();
  t.after(() => rmSync(s.root, { recursive: true, force: true }));
  // No stand-in, no word, and a PATH that holds no CLI: were the refusal
  // broken, the run would still reach no real program.
  const env = { ...process.env, PATH: dirname(process.execPath), Path: dirname(process.execPath), TEMP: s.temp, TMP: s.temp, TMPDIR: s.temp };
  delete env.ERSA_CLAUDE;
  delete env.ERSA_OWNER_ALLOWS_REAL_CLAUDE;
  const run = spawnSync(process.execPath, [join(HERE, "record-claude-all.mjs"), "--out", s.out], { env, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^not run: this records with the real Claude Code, which runs only on the owner's word: ERSA_OWNER_ALLOWS_REAL_CLAUDE=1, set by him for one run \(docs\/agents\/live-checks\.md\)\. A stand-in script named in ERSA_CLAUDE needs no word.$/m);
  assert.doesNotMatch(run.stderr, /could not run/);
  assert.deepEqual(readdirSync(s.out), []);
  // ERSA_CLAUDE naming a program, as the recorders say to name the real CLI
  // when it is not on PATH, is no stand-in: the word is still needed.
  const named = spawnSync(process.execPath, [join(HERE, "record-claude-all.mjs"), "--out", s.out], { env: { ...env, ERSA_CLAUDE: join(s.temp, "claude.exe") }, encoding: "utf8" });
  assert.equal(named.status, 1);
  assert.match(named.stderr, /^not run: this records with the real Claude Code/m);
  assert.deepEqual(readdirSync(s.out), []);
  // Listing the commands starts nothing, so it needs no word.
  const list = spawnSync(process.execPath, [join(HERE, "record-claude-all.mjs"), "--list"], { env, encoding: "utf8" });
  assert.equal(list.status, 0, list.stderr);
});

// The stand-in's log, one entry a line.
function readFileSyncLines(file) {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
}
