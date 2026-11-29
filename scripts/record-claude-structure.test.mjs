// Tests for record-claude-structure.mjs, against records made for the test
// with text, titles, ids, paths and account details in them. They show the
// recorder writes structure only and counts and pairs records right; they show
// nothing of what the real CLI writes, which the recordings under
// docs/briefs/protocol/fixtures/claude-code/<version>/structure/ show.
// Run: node --test scripts/record-claude-structure.test.mjs

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { encodeCwd } from "./claude-invocation.mjs";
import { cleanUp, runCli, running, scratchFolders, structureOf } from "./record-claude-structure.mjs";

const HERE = join(fileURLToPath(import.meta.url), "..");
const RECORDER = join(HERE, "record-claude-structure.mjs");

// The records' ids. A copy names its original only in a field of its own.
const ORIGINAL = "0a1b2c3d-1111-4111-8111-111111111111";
const COPY = "0a1b2c3d-2222-4222-8222-222222222222";
const OTHER = "0a1b2c3d-3333-4333-8333-333333333333";
// A session no record of the folder holds, as a deleted original would be.
const GONE = "0a1b2c3d-4444-4444-8444-444444444444";
// What no written byte may hold: text, titles, ids, paths, account details.
const TEXTS = ["Quillon asked about the turnip ledger", "Here is the turnip ledger", "Second question about marmalade", "Unrelated pumpkin message", "The last prompt said zebra"];
const TITLES = ["Turnip ledger plan", "Pumpkin title"];
const CWD = "C:\\Users\\quillon\\Projects\\secret-farm";
const ACCOUNT = { accountUuid: "9f9f9f9f-aaaa-4aaa-8aaa-aaaaaaaaaaaa", organizationUuid: "9f9f9f9f-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };
const EMAIL = "quillon.doe@example.org";
// A tool input's key is the model's text, not the CLI's field name.
const TEXT_KEY = "Keys can be prose too";

const at = (minute) => `2026-11-28T10:${String(minute).padStart(2, "0")}:00.000Z`;
const conv = (type, uuid, parentUuid, sessionId, minute, text, extra = {}) => ({
  parentUuid,
  isSidechain: false,
  type,
  message: { role: type, content: [{ type: "text", text }] },
  uuid,
  timestamp: at(minute),
  entrypoint: "cli",
  cwd: CWD,
  sessionId,
  version: "2.1.330",
  gitBranch: "main",
  ...extra,
});
const lines = (...entries) => entries.map((e) => JSON.stringify(e)).join("\n") + "\n";

// The original: two entries, a custom title, a last prompt, its owner.
const originalText = lines(
  { type: "session-owner", ...ACCOUNT, sessionId: ORIGINAL },
  conv("user", "u1", null, ORIGINAL, 1, TEXTS[0], { userEmail: EMAIL }),
  conv("assistant", "a1", "u1", ORIGINAL, 2, TEXTS[1], { requestSessionId: ORIGINAL }),
  { type: "custom-title", customTitle: TITLES[0], sessionId: ORIGINAL },
  { type: "last-prompt", lastPrompt: TEXTS[4], leafUuid: "a1", sessionId: ORIGINAL },
);
// The copy: repeats both under the same ids and its own session id, the
// assistant entry still naming the original's session; then two of its own.
const copyText = lines(
  { type: "session-owner", ...ACCOUNT, sessionId: COPY },
  conv("user", "u1", null, COPY, 1, TEXTS[0]),
  conv("assistant", "a1", "u1", COPY, 2, TEXTS[1], { requestSessionId: ORIGINAL }),
  conv("user", "u2", "a1", COPY, 5, TEXTS[2]),
  conv("assistant", "a2", "u2", COPY, 6, TEXTS[1], { requestSessionId: COPY }),
  { type: "custom-title", customTitle: TITLES[0], sessionId: COPY },
);
// Another conversation: a compaction, a generated title, a tool input keyed by
// text whose value happens to be an entry id of the original, an entrypoint that is not a plain word, and a session field naming a
// session the folder does not hold.
const otherText = lines(
  conv("user", "x1", null, OTHER, 3, TEXTS[3], { entrypoint: "Not An Entrypoint!" }),
  { type: "system", subtype: "compact_boundary", uuid: "x2", parentUuid: null, logicalParentUuid: "x1", sessionId: OTHER, timestamp: at(4) },
  conv("assistant", "x3", "x2", OTHER, 4, TEXTS[3], { forkedFromSessionId: GONE }),
  { ...conv("assistant", "x4", "x3", OTHER, 7, TEXTS[3]), message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Edit", input: { [TEXT_KEY]: "a1" } }] } },
  { type: "ai-title", aiTitle: TITLES[1], sessionId: OTHER },
) + "this line does not parse\n";
const RECORDS = [
  { id: OTHER, text: otherText },
  { id: COPY, text: copyText },
  { id: ORIGINAL, text: originalText },
];

// Every value the records hold that no written byte may carry.
function assertNothingLeaks(written) {
  for (const s of [...TEXTS, ...TITLES, TEXT_KEY, CWD, CWD.replace(/\\/g, "/"), "quillon", "secret-farm", EMAIL, ACCOUNT.accountUuid, ACCOUNT.organizationUuid, ORIGINAL, COPY, OTHER, GONE]) {
    assert.ok(!written.includes(s), `the output carries ${JSON.stringify(s)}`);
  }
  // Nor any part of an id long enough to find it by.
  for (const id of [ORIGINAL, COPY, OTHER, GONE]) assert.ok(!written.includes(id.slice(-12)), `the output carries part of ${id}`);
}

const byName = (structure) => Object.fromEntries(structure.records.map((r) => [r.name, r]));
const pair = (structure, record, other) => structure.pairs.find((p) => p.record === record && p.other === other);

test("writes no text, title, session id, path or account detail", () => {
  assertNothingLeaks(JSON.stringify(structureOf(RECORDS)));
});

test("names records by stand-ins in the order their conversations start", () => {
  const s = structureOf(RECORDS);
  // ORIGINAL and COPY both start at minute 1; the longer record comes later.
  assert.deepEqual(s.records.map((r) => r.name), ["r1", "r2", "r3"]);
  const { r1, r2, r3 } = byName(s);
  assert.equal(r1.first_conversation_at, at(1));
  assert.equal(r1.latest_conversation_at, at(2));
  assert.equal(r2.latest_conversation_at, at(6));
  assert.equal(r3.first_conversation_at, at(3));
  assert.equal(r3.latest_conversation_at, at(7));
});

test("counts each record's entries by kind, and reads its entrypoints, versions and compaction", () => {
  const { r1, r2, r3 } = byName(structureOf(RECORDS));
  assert.deepEqual(r1.entries, { "session-owner": 1, user: 1, assistant: 1, "custom-title": 1, "last-prompt": 1 });
  assert.equal(r1.conversation_entries, 2);
  assert.deepEqual(r2.entries, { "session-owner": 1, user: 2, assistant: 2, "custom-title": 1 });
  assert.equal(r2.conversation_entries, 4);
  assert.deepEqual(r3.entries, { user: 1, "system/compact_boundary": 1, assistant: 2, "ai-title": 1, unparsable: 1 });
  assert.deepEqual(r1.entrypoints, ["cli"]);
  // A value that is not a plain word is not copied out.
  assert.deepEqual(r3.entrypoints, ["cli", "other"]);
  assert.deepEqual(r1.versions, ["2.1.330"]);
  assert.equal(r1.compact_boundary, false);
  assert.equal(r3.compact_boundary, true);
});

test("gives records listed under one title one group, and says where each title comes from", () => {
  const { r1, r2, r3 } = byName(structureOf(RECORDS));
  assert.equal(r1.title_group, "A");
  assert.equal(r2.title_group, "A");
  assert.equal(r3.title_group, "B");
  assert.equal(r1.title_from, "custom-title");
  assert.equal(r3.title_from, "ai-title");
});

test("titles an untitled record by its last prompt, as the listing does", () => {
  const id = (n) => `0a1b2c3d-5555-4555-8555-00000000000${n}`;
  const prompt = (n, uuid, minute, text, lastPrompt) =>
    lines(
      conv("user", uuid, null, id(n), minute, text),
      // A tool result is a `user` entry the person did not write, though it
      // may carry text beside the result.
      { ...conv("user", `${uuid}r`, uuid, id(n), minute, ""), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "x" }, { type: "text", text: TEXTS[1] }] } },
      ...(lastPrompt ? [{ type: "last-prompt", lastPrompt, sessionId: id(n) }] : []),
    );
  const s = structureOf([
    { id: id(1), text: prompt(1, "p1", 1, TEXTS[0], TEXTS[4]) },
    { id: id(2), text: prompt(2, "p2", 2, TEXTS[2], TEXTS[4]) },
    { id: id(3), text: prompt(3, "p3", 3, TEXTS[4]) },
    { id: id(4), text: prompt(4, "p4", 4, TEXTS[3]) },
  ]);
  const { r1, r2, r3, r4 } = byName(s);
  assert.deepEqual([r1.title_from, r2.title_from, r3.title_from, r4.title_from], ["last-prompt", "last-prompt", "last-prompt", "last-prompt"]);
  // From the entry, else from the last prompt the person wrote: the first
  // three list under one title, the fourth under its own.
  assert.deepEqual([r1.title_group, r2.title_group, r3.title_group, r4.title_group], ["A", "A", "A", "B"]);
  assertNothingLeaks(JSON.stringify(s));
});

test("leaves sidechain entries out of the conversation", () => {
  const id = "0a1b2c3d-6666-4666-8666-666666666666";
  const s = structureOf([
    {
      id,
      text: lines(
        conv("user", "m1", null, id, 1, TEXTS[0]),
        conv("assistant", "m2", "m1", id, 2, TEXTS[1]),
        conv("user", "s1", null, id, 3, TEXTS[2], { isSidechain: true }),
        conv("assistant", "s2", "s1", id, 4, TEXTS[2], { isSidechain: true }),
      ),
    },
  ]);
  assert.equal(s.records[0].conversation_entries, 2);
  assert.equal(s.records[0].latest_conversation_at, at(2));
  assert.deepEqual(s.records[0].entries, { user: 2, assistant: 2 });
});

test("says whether a record's entries ran in the folder asked about", () => {
  const ran = (folder) => byName(structureOf(RECORDS, { folder })).r1.ran_in_folder;
  // Written either way, in any letter case, with or without a closing slash.
  assert.equal(ran(CWD), "all");
  assert.equal(ran(CWD.replace(/\\/g, "/").toLowerCase() + "/"), "all");
  assert.equal(ran("C:\\Users\\quillon\\Projects\\other-farm"), "none");
  assert.equal(byName(structureOf(RECORDS)).r1.ran_in_folder, undefined);
  const mixed = `${originalText}${lines(conv("user", "u9", "a1", ORIGINAL, 8, TEXTS[2], { cwd: "C:\\elsewhere" }))}`;
  assert.equal(structureOf([{ id: ORIGINAL, text: mixed }], { folder: CWD }).records[0].ran_in_folder, "some");
});

test("finds the entries a copy repeats, from each side", () => {
  const s = structureOf(RECORDS);
  // The original is wholly in the copy.
  assert.deepEqual(
    { first: pair(s, "r1", "r2").first_there, latest: pair(s, "r1", "r2").latest_there, n: pair(s, "r1", "r2").conversation_entries_there },
    { first: true, latest: true, n: 2 },
  );
  // The copy's first entry is in the original, its latest is not.
  assert.deepEqual(
    { first: pair(s, "r2", "r1").first_there, latest: pair(s, "r2", "r1").latest_there, n: pair(s, "r2", "r1").conversation_entries_there },
    { first: true, latest: false, n: 2 },
  );
});

test("names each field that holds the other record's session id or entry ids, apart for shared and own entries", () => {
  const s = structureOf(RECORDS);
  const fields = (record, other) => Object.fromEntries(pair(s, record, other).fields_naming_other.map((f) => [f.field, [f.in_shared, f.in_own]]));
  // The copy names the original's session in the entry it repeats; the
  // repeated entries' own ids and links are the shared ones.
  assert.deepEqual(fields("r2", "r1"), {
    "user.uuid": [1, 0],
    "assistant.uuid": [1, 0],
    "assistant.parentUuid": [1, 0],
    "assistant.requestSessionId": [1, 0],
    // Its own first entry follows on from the last one it repeats.
    "user.parentUuid": [0, 1],
  });
  // The original names the copy nowhere but in the entries both hold.
  assert.deepEqual(fields("r1", "r2"), {
    "user.uuid": [1, 0],
    "assistant.uuid": [1, 0],
    "assistant.parentUuid": [1, 0],
    "last-prompt.leafUuid": [0, 1],
  });
});

test("leaves out a pair that shares nothing, and names a session field that points outside the folder", () => {
  const s = structureOf(RECORDS);
  assert.equal(pair(s, "r1", "r3"), undefined);
  assert.equal(pair(s, "r2", "r3"), undefined);
  const { r1, r3 } = byName(s);
  assert.deepEqual(r3.session_fields_naming_no_record, { "assistant.forkedFromSessionId": 1 });
  assert.deepEqual(r1.session_fields_naming_no_record, {});
  // The copy names its original, which is a record of the folder.
  assert.deepEqual(byName(s).r2.session_fields_naming_no_record, {});
});

test("writes a key that is not a plain field name as a star", () => {
  const p = pair(structureOf(RECORDS), "r3", "r1");
  assert.deepEqual(
    { first: p.first_there, latest: p.latest_there, n: p.conversation_entries_there },
    { first: false, latest: false, n: 0 },
  );
  assert.deepEqual(p.fields_naming_other, [{ field: "assistant.message.content[].input.*", in_shared: 0, in_own: 1 }]);
});

test("reads a project's folder in the CLI's configuration and writes only structure", () => {
  const root = mkdtempSync(join(tmpdir(), "ersa-structure-test-"));
  try {
    const config = join(root, "config");
    const folder = join(root, "quillon-project");
    const records = join(config, "projects", encodeCwd(folder));
    mkdirSync(records, { recursive: true });
    for (const { id, text } of RECORDS) writeFileSync(join(records, `${id}.jsonl`), text);
    // A record's own folder (its subagents) is not a record of the folder.
    mkdirSync(join(records, ORIGINAL));
    writeFileSync(join(records, ORIGINAL, "agent-1.jsonl"), lines(conv("user", "s1", null, ORIGINAL, 9, TEXTS[0])));
    const fake = join(root, "fake-claude.mjs");
    writeFileSync(fake, 'console.log("9.9.9 (Claude Code)");\n');
    const out = join(root, "out");
    const run = spawnSync(process.execPath, [RECORDER, "test-run", "--project", folder, "--out", out], {
      env: { ...process.env, CLAUDE_CONFIG_DIR: config, ERSA_CLAUDE: fake },
      encoding: "utf8",
      timeout: 60_000,
    });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(readdirSync(out), ["00-test-run.json"]);
    const written = readFileSync(join(out, "00-test-run.json"), "utf8");
    assertNothingLeaks(written + run.stdout + run.stderr);
    assert.ok(!written.includes("quillon-project") && !written.includes(root), "the output carries the folder's path");
    const fixture = JSON.parse(written);
    assert.equal(fixture.claude_code_version, "9.9.9");
    assert.equal(fixture.records.length, 3);
    assert.equal(fixture.pairs.length, 4);
    // The records' entries name another folder than the one asked about.
    assert.deepEqual(fixture.records.map((r) => r.ran_in_folder), ["none", "none", "none"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Runs the command on one record whose entrypoint (written as it is) is
// also a value that must not be written, and answers the run.
function runOnRecord(entrypoint, extra = []) {
  const root = mkdtempSync(join(tmpdir(), "ersa-structure-test-"));
  try {
    const config = join(root, "config");
    const folder = join(root, "project");
    const records = join(config, "projects", encodeCwd(folder));
    mkdirSync(records, { recursive: true });
    writeFileSync(join(records, `${ORIGINAL}.jsonl`), lines(conv("user", "u1", null, ORIGINAL, 1, TEXTS[0], { entrypoint }), ...extra));
    const fake = join(root, "fake-claude.mjs");
    writeFileSync(fake, 'console.log("9.9.9 (Claude Code)");\n');
    const out = join(root, "out");
    const run = spawnSync(process.execPath, [RECORDER, "test-run", "--project", folder, "--out", out], {
      env: { ...process.env, CLAUDE_CONFIG_DIR: config, ERSA_CLAUDE: fake },
      encoding: "utf8",
      timeout: 60_000,
    });
    return { ...run, written: existsSync(out) ? readdirSync(out) : [] };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("writes nothing when a title would reach the fixture after all", () => {
  const run = runOnRecord("turnip-mirror", [{ type: "custom-title", customTitle: "turnip-mirror", sessionId: ORIGINAL }]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /not written: the fixture would carry a title/);
  assert.ok(!run.stderr.includes("turnip-mirror"));
  assert.deepEqual(run.written, []);
});

test("writes nothing when a session id would reach the fixture after all", () => {
  const run = runOnRecord(ORIGINAL);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /not written: the fixture would carry a session id/);
  assert.ok(!run.stderr.includes(ORIGINAL));
  assert.deepEqual(run.written, []);
});

test("puts the shorter record first when two conversations start together", () => {
  // The longer one's id sorts first, so only the length can order them.
  const longer = "0a1b2c3d-0000-4000-8000-000000000001";
  const shorter = "0a1b2c3d-ffff-4fff-8fff-ffffffffffff";
  const s = structureOf([
    { id: longer, text: lines(conv("user", "g1", null, longer, 1, TEXTS[0]), conv("assistant", "g2", "g1", longer, 2, TEXTS[1]), conv("user", "g3", "g2", longer, 3, TEXTS[2])) },
    { id: shorter, text: lines(conv("user", "h1", null, shorter, 1, TEXTS[0])) },
  ]);
  assert.deepEqual(s.records.map((r) => r.conversation_entries), [1, 3]);
});

test("stops a CLI that does not end, and what it started", async () => {
  const root = mkdtempSync(join(tmpdir(), "ersa-structure-test-"));
  const pidFile = join(root, "started.pid");
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  let pid = null;
  try {
    // A stand-in CLI that answers `initialize`, starts a process of its own
    // and keeps running after its stdin ends, as one stuck in a tool would.
    const fake = join(root, "fake-claude.mjs");
    writeFileSync(
      fake,
      [
        'import { spawn } from "node:child_process";',
        'import { writeFileSync } from "node:fs";',
        'import { createInterface } from "node:readline";',
        'const started = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
        `writeFileSync(${JSON.stringify(pidFile)}, String(started.pid));`,
        'createInterface({ input: process.stdin }).on("line", (line) => {',
        '  const m = JSON.parse(line);',
        '  if (m.type === "control_request") console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id } }));',
        "});",
        "setInterval(() => {}, 1000);",
      ].join("\n") + "\n",
    );
    await runCli({ cwd: root, env: process.env, args: [], messages: [], claude: fake, exitWaitMs: 500 });
    pid = Number(readFileSync(pidFile, "utf8"));
    // The kill is asynchronous on some systems: wait for it, up to a limit.
    for (let waited = 0; alive(pid) && waited < 10_000; waited += 100) await new Promise((r) => setTimeout(r, 100));
    assert.ok(!alive(pid), "a process the CLI started outlived it");
  } finally {
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
    rmSync(root, { recursive: true, force: true });
  }
});

test("orders stand-ins by when each conversation started, not when it ended, and writes a prose kind as other", () => {
  const late = "0a1b2c3d-7777-4777-8777-777777777777";
  const early = "0a1b2c3d-8888-4888-8888-888888888888";
  const s = structureOf([
    { id: late, text: lines(conv("user", "l1", null, late, 2, TEXTS[0]), conv("assistant", "l2", "l1", late, 3, TEXTS[1])) },
    { id: early, text: lines(conv("user", "e1", null, early, 1, TEXTS[0]), conv("assistant", "e2", "e1", early, 9, TEXTS[1]), { type: TITLES[0] }) },
  ]);
  assert.equal(s.records[0].first_conversation_at, at(1));
  assert.equal(s.records[0].latest_conversation_at, at(9));
  assert.deepEqual(s.records[0].entries, { user: 1, assistant: 1, other: 1 });
  assertNothingLeaks(JSON.stringify(s));
});

test("names each field that holds the record's own session id", () => {
  const { r1, r2 } = byName(structureOf(RECORDS));
  assert.deepEqual(r1.fields_naming_own_session, {
    "session-owner.sessionId": 1,
    "user.sessionId": 1,
    "assistant.sessionId": 1,
    "assistant.requestSessionId": 1,
    "custom-title.sessionId": 1,
    "last-prompt.sessionId": 1,
  });
  // The copy's repeated assistant entry names the original instead.
  assert.deepEqual(r2.fields_naming_own_session, {
    "session-owner.sessionId": 1,
    "user.sessionId": 2,
    "assistant.sessionId": 2,
    "assistant.requestSessionId": 1,
    "custom-title.sessionId": 1,
  });
});

test(
  "ends on Ctrl+C with the CLI stopped and its scratch folders gone",
  { skip: process.platform === "win32" && "a process on Windows cannot be sent SIGINT" },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "ersa-structure-test-"));
    const temp = join(root, "temp");
    mkdirSync(temp);
    const pidFile = join(root, "cli.pid");
    const alive = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    let pid = null;
    const until = async (ok, ms) => {
      for (let waited = 0; !ok() && waited < ms; waited += 100) await new Promise((r) => setTimeout(r, 100));
      return ok();
    };
    try {
      // A stand-in CLI that answers `initialize`, then never answers a
      // message and keeps writing into its working folder (the scratch
      // repository, a failed write included, so the recorder is waiting on it
      // when Ctrl+C comes, and it ends only when the recorder stops it.
      const fake = join(root, "fake-claude.mjs");
      writeFileSync(
        fake,
        [
          'import { writeFileSync } from "node:fs";',
          'import { createInterface } from "node:readline";',
          'if (process.argv.includes("--version")) { console.log("9.9.9 (Claude Code)"); process.exit(0); }',
          `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
          'createInterface({ input: process.stdin }).on("line", (line) => {',
          "  const m = JSON.parse(line);",
          '  if (m.type === "control_request") console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id } }));',
          "});",
          "let n = 0;",
          'setInterval(() => { try { writeFileSync(`busy-${n++}.txt`, "x"); } catch {} }, 5);',
        ].join("\n") + "\n",
      );
      const recorder = spawn(process.execPath, [RECORDER, "test-run", "--scratch", "--out", join(root, "out")], {
        env: { ...process.env, ERSA_CLAUDE: fake, TMPDIR: temp, TEMP: temp, TMP: temp },
        stdio: "ignore",
      });
      const exited = new Promise((r) => recorder.on("exit", (code, signal) => r({ code, signal })));
      assert.ok(await until(() => existsSync(pidFile), 30_000), "the stand-in CLI never started");
      pid = Number(readFileSync(pidFile, "utf8"));
      recorder.kill("SIGINT");
      assert.deepEqual(await exited, { code: 130, signal: null });
      assert.ok(await until(() => !alive(pid), 10_000), "the CLI outlived the recorder");
      assert.deepEqual(readdirSync(temp).filter((n) => n.startsWith("ersa-rec-")), []);
    } finally {
      if (pid && alive(pid)) process.kill(pid, "SIGKILL");
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("stops every running CLI before it removes the scratch folders, once", () => {
  const dirs = [mkdtempSync(join(tmpdir(), "ersa-structure-test-")), mkdtempSync(join(tmpdir(), "ersa-structure-test-"))];
  try {
    // A stop sees whether the folders are still there when it runs.
    const seen = [];
    running.add(() => seen.push(dirs.map((d) => existsSync(d))));
    running.add(() => seen.push(dirs.map((d) => existsSync(d))));
    scratchFolders.push(...dirs);
    cleanUp();
    assert.deepEqual(seen, [[true, true], [true, true]]);
    assert.deepEqual(dirs.map((d) => existsSync(d)), [false, false]);
    // The handler the process runs at exit finds nothing left to do.
    cleanUp();
    assert.equal(seen.length, 2);
  } finally {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  }
});
