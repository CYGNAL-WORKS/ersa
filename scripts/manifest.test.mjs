// Tests for manifest.mjs's inbox switch and inbox entries, the CI step that passes the switch, its
// repeated-label, repeated-section, definition, fixture-citation and superseded-ADR checks, and the citation
// it finds outside a test file, run on a copy of docs/ so the repository's own generated files are never rewritten.
// Run: node --test scripts/manifest.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const scratch = [];
after(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })));

// A copy of docs/ and the two scripts the manifest runs, whose inbox holds
// exactly `entries`: the branch's own inbox, open lines or not, never counts.
function copy(entries = "") {
  const dir = mkdtempSync(join(tmpdir(), "ersa-manifest-"));
  scratch.push(dir);
  cpSync(join(ROOT, "docs"), join(dir, "docs"), { recursive: true });
  mkdirSync(join(dir, "scripts"));
  cpSync(join(ROOT, "scripts", "manifest.mjs"), join(dir, "scripts", "manifest.mjs"));
  writeFileSync(join(dir, "docs", "briefs", "INBOX.md"), `# Inbox\n\n## Open\n\n${entries}`);
  // A manifest that hangs fails this test rather than holding CI until the job's own timeout.
  const run = (...args) => spawnSync(process.execPath, [join(dir, "scripts", "manifest.mjs"), ...args], { encoding: "utf8", timeout: 60_000 });
  run.dir = dir;
  return run;
}

test("an open inbox entry fails the check only with --inbox", () => {
  const run = copy("- [ ] 2026-11-05 none: a gap.\n");
  assert.equal(run("--check").status, 0, "a pull request's CI stays green and its review runs");
  const queue = run("--check", "--inbox");
  assert.equal(queue.status, 1);
  assert.match(queue.stdout, /1 inbox, 1 problems/);
  assert.equal(copy()("--check", "--inbox").status, 0, "an empty inbox passes everywhere");
});

test("CI passes --inbox on the merge queue and main, never on a pull request", () => {
  const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
  const step = ci.split(/\r?\n/).find((l) => /run: node scripts\/manifest\.mjs --check/.test(l));
  assert.ok(step, "the Manifest step runs the check");
  assert.match(step, /\$\{\{ github\.event_name != 'pull_request' && '--inbox' \|\| '' \}\}/);
  assert.match(ci, /^\s+pull_request:/m);
  assert.match(ci, /^\s+merge_group:/m);
});

// A brief (LAY-SHELL unless named) with `section` inserted before its heading `before`; the check's problems.
function withSection(section, id = "LAY-SHELL", before = "## Development") {
  const run = copy();
  const brief = join(run.dir, "docs", "briefs", `${id}.md`);
  const text = readFileSync(brief, "utf8");
  assert.ok(text.includes(before), `${id} has ${before}`);
  writeFileSync(brief, text.replace(before, `${section}\n\n${before}`));
  const status = run("--check").status;
  const problems = readFileSync(join(run.dir, "docs", "MANIFEST.md"), "utf8").split("## Problems")[1];
  return { status, problems };
}

test("a bullet label repeated under one section name fails the check", () => {
  // What a union merge leaves: the old and new wording of one bullet, in a section whose heading also repeats,
  // a method whose parameters changed, and a nested bullet; a fence between them changes nothing.
  const { status, problems } = withSection(
    "- **The foot** says one thing.\n\n## The rail\n\n```sh\n# a comment\n~~~\n```\n\n- **The foot** says another.\n" +
      "- `a.b { id }`: one.\n- `a.b { id, text }`: two.\n- **P**\n  - **Q** one.\n  - **Q** two.\n" +
      "```js x```\n- **Z** one.\n- **Z** two.",
  );
  assert.equal(status, 1);
  assert.match(problems, /LAY-SHELL: \*\*Z\*\* appears twice under "The rail"/);
  assert.match(problems, /LAY-SHELL: \*\*The foot\*\* appears twice under "The rail"/);
  assert.match(problems, /LAY-SHELL: `a\.b` appears twice under "The rail"/);
  assert.match(problems, /LAY-SHELL: \*\*Q\*\* appears twice under "The rail"/);
});

test("a brief that has a Built so far section fails the check", () => {
  // Briefs carried one until 2026-12-18. A branch cut before then that rewrote its line brings the
  // section back when it merges main, since the union merge keeps the branch's side.
  const back = withSection("## Built so far\n\nThe rail lists sessions under their project.");
  assert.equal(back.status, 1);
  assert.match(back.problems, /LAY-SHELL has a Built so far section, which briefs no longer carry: delete it/);
});

test("labels in fenced code, or nested under different bullets, are not repeats", () => {
  const { status, problems } = withSection("## Spare\n\n```\n- **X**\n- **X**\n```\n\n- **P**\n  - **Q** one.\n- **R**\n  - **Q** two.\n- plain\n  - **Q** three.");
  assert.equal(status, 0, problems);
});

test("a fence closes only on a bare marker of its own kind, at least as long", () => {
  // Were a shorter marker, or one with text after it, to close the fence, the bullets would repeat
  // and the last marker would open a fence never closed.
  const { status, problems } = withSection(
    "## Spare\n\n````\n```\n- **Y**\n- **Y**\n````\n\n```\n```js\n- **W**\n- **W**\n```\n\n~~~\n```\n- **V**\n- **V**\n~~~",
  );
  assert.equal(status, 0, problems);
});

test("a fence never closed fails the check", () => {
  const { status, problems } = withSection("## Spare\n\n```\n- **U**\n- **U**");
  assert.equal(status, 1);
  assert.match(problems, /LAY-SHELL: a code fence \(```\) is never closed/);
});

test("a requirement defined inside fenced code still counts", () => {
  const { status, problems } = withSection(
    "```\n- **FLOW-APPROVE-PERMISSION-R01**: a second definition.\n```",
    "FLOW-APPROVE-PERMISSION",
    "## Open questions",
  );
  assert.equal(status, 1);
  assert.match(problems, /FLOW-APPROVE-PERMISSION: requirement FLOW-APPROVE-PERMISSION-R01 is defined 2 times/);
});

test("a section that appears twice fails the check", () => {
  // What a union merge leaves when both sides rewrote a section: both, each under its own heading.
  const { status, problems } = withSection("## Development\n\nA second copy.");
  assert.equal(status, 1);
  assert.match(problems, /LAY-SHELL: the section "Development" appears twice/);
});

test("a brief that cites a fixture nobody recorded fails the check", () => {
  // Each form a brief uses: after the word, under a version folder, and as code spans in a list,
  // where every name counts, not only the first.
  const cited = withSection(
    "## Spare\n\nShown by fixture 99-never-recorded and by 2.1.316/98-nor-this.\n\n" +
      "The fixtures `22-message-during-turn`, `97-nor-that` and `100-nor-this-one` show it.\n\n```\nfixture 96-in-a-fence\n```",
  );
  assert.equal(cited.status, 1);
  for (const name of ["99-never-recorded", "98-nor-this", "97-nor-that", "100-nor-this-one"]) {
    assert.match(cited.problems, new RegExp(`LAY-SHELL cites fixture ${name}, which is not under`));
  }
  assert.doesNotMatch(cited.problems, /96-in-a-fence|22-message-during-turn/);
  // A recorded one passes in each form, and a hyphenated number is no citation: in prose anywhere,
  // and in a code span on a line that speaks of no fixture or recording.
  const real = withSection(
    "## Spare\n\nShown by fixture 22-message-during-turn, by 2.1.316/22-message-during-turn and by the recordings `22-message-during-turn` and `23-mode-change-while-waiting`, within a 30-second limit.\n\n" +
      "A `30-second-time-out` limit on a `64-bit` host.",
  );
  assert.equal(real.status, 0, real.problems);
});

test("a brief that cites a recording by a path that is not on disk fails the check", () => {
  // A recording with no number is cited by its path under the fixtures folder, on any line.
  const cited = withSection(
    "## Spare\n\nClaude Desktop keeps its own store (`claude-desktop/sessions-never-recorded.txt`, `claude-code/9.9.9/help.txt`).\n\n```\n`claude-desktop/in-a-fence.txt`\n```",
  );
  assert.equal(cited.status, 1);
  assert.match(cited.problems, /LAY-SHELL cites fixture claude-desktop\/sessions-never-recorded\.txt, which is not under/);
  assert.match(cited.problems, /LAY-SHELL cites fixture claude-code\/9\.9\.9\/help\.txt, which is not under/);
  assert.doesNotMatch(cited.problems, /in-a-fence/);
  // A recording on disk passes, and a path whose first part is no fixtures folder is no citation.
  const real = withSection("## Spare\n\nAs `claude-desktop/fork-2026-11-08.txt` and `claude-code/2.1.302/help.txt` show; see `apps/shell/src/App.tsx`.");
  assert.equal(real.status, 0, real.problems);
});


test("a requirement is defined by its line's leading bold; its brief's IDs elsewhere on a line refer to one", () => {
  // A requirement that names another in full, and a prose bullet that names one, define nothing more.
  const { status, problems } = withSection(
    "- **FLOW-APPROVE-PERMISSION-R98**: as FLOW-APPROVE-PERMISSION-R01 says, and more.\n- **A case of its own** follows FLOW-APPROVE-PERMISSION-R01.",
    "FLOW-APPROVE-PERMISSION",
    "## Open questions",
  );
  assert.equal(status, 0, problems);
  const retired = withSection("- ~~**FLOW-APPROVE-PERMISSION-R01**~~: retired, see FLOW-APPROVE-PERMISSION-R98.", "FLOW-APPROVE-PERMISSION", "## Open questions");
  assert.match(retired.problems, /requirement FLOW-APPROVE-PERMISSION-R01 is defined 2 times/, "a struck-through line still defines its ID");
});

test("an unverified requirement cited only outside a test file names that file", () => {
  const run = copy();
  const id = "FLOW-APPROVE-PERMISSION-R01";
  mkdirSync(join(run.dir, "crates", "x", "src"), { recursive: true });
  writeFileSync(join(run.dir, "crates", "x", "src", "lib.rs"), `// verifies: ${id}\n`);
  const missed = run("--verifies", id);
  assert.equal(missed.status, 1);
  const where = /FLOW-APPROVE-PERMISSION-R01 \(cited only in crates\/x\/src\/lib\.rs, which is not a test file\)/;
  assert.match(missed.stderr, where);
  assert.match(readFileSync(join(run.dir, "docs", "MANIFEST.md"), "utf8"), where);
  mkdirSync(join(run.dir, "crates", "x", "tests"));
  writeFileSync(join(run.dir, "crates", "x", "tests", "a.rs"), `// verifies: ${id}\n`);
  const cited = run("--verifies", id);
  assert.equal(cited.status, 0, cited.stderr);
  assert.doesNotMatch(readFileSync(join(run.dir, "docs", "MANIFEST.md"), "utf8"), /cited only in/);
});

test("an inbox list item that is not an open entry fails the check", () => {
  // A finding written without its checkbox, ticked, or as a numbered item holds nothing at the merge gate.
  const run = copy(
    "- 2026-11-05 none: a gap with no checkbox.\n- [x] 2026-11-05 none: a ticked one.\n1. 2026-11-05 none: a numbered one.\n2) [ ] 2026-11-05 none: numbered with a box.\n-[x] 2026-11-05 none: ticked, no space.\n- [ ] 2026-11-05 none: an open one.\n-[ ] 2026-11-05 none: open, no space.\n",
  );
  assert.equal(run("--check").status, 1);
  const manifest = readFileSync(join(run.dir, "docs", "MANIFEST.md"), "utf8");
  assert.match(manifest, /2 open entries in docs\/briefs\/INBOX\.md/, "the gate's pattern counts an entry with no space after its dash");
  const problems = manifest.split("## Problems")[1];
  assert.equal(problems.match(/is not an open entry/g)?.length, 5, problems);
  assert.doesNotMatch(problems, /open, no space/);
  assert.doesNotMatch(problems, /an open one/);
});

test("a brief that cites a superseded ADR fails the check and is told the record in force", () => {
  // Records of the test's own, so the repository's history never decides the result:
  // 9001 gave way to 9002 and that to 9003; 9004 is superseded only in part and stays citable.
  const run = copy();
  const record = (num, status) =>
    writeFileSync(join(run.dir, "docs", "adr", `${num}-a-test-record.md`), `# ${num}: A test record\n\n- Status: ${status}\n`);
  record("9001", "superseded by 9002");
  record("9002", "superseded by 9003");
  record("9003", "accepted");
  record("9004", "accepted; superseded by 9003 in part");
  const brief = join(run.dir, "docs", "briefs", "LAY-SHELL.md");
  const citing = (list) => {
    const text = readFileSync(brief, "utf8");
    assert.match(text, /^adrs: .*$/m, "LAY-SHELL lists its ADRs");
    writeFileSync(brief, text.replace(/^adrs: .*$/m, `adrs: [${list}]`));
    const status = run("--check").status;
    return { status, problems: readFileSync(join(run.dir, "docs", "MANIFEST.md"), "utf8").split("## Problems")[1] };
  };
  const stale = citing("9001, 9004, 9999");
  assert.equal(stale.status, 1);
  assert.match(stale.problems, /LAY-SHELL cites ADR 9001, which is superseded; cite ADR 9003 instead/);
  assert.match(stale.problems, /LAY-SHELL cites ADR 9999, which does not exist/);
  assert.doesNotMatch(stale.problems, /ADR 9004/);
  const current = citing("9003, 9004");
  assert.equal(current.status, 0, current.problems);
});

test("a brief that has a Changes section fails the check and is told which lines to move", () => {
  // A brief's changes are in docs/briefs/changes/<ID>.md. A branch cut before they moved there adds
  // its line in the brief, and the union merge with main then brings the whole old section back with it.
  const run = copy();
  const brief = join(run.dir, "docs", "briefs", "LAY-SHELL.md");
  const moved = readFileSync(join(run.dir, "docs", "briefs", "changes", "LAY-SHELL.md"), "utf8").split("\n").find((l) => l.startsWith("- "));
  const withSection = (lines) => {
    writeFileSync(brief, readFileSync(brief, "utf8").split("\n## Changes\n")[0].trimEnd() + `\n\n## Changes\n\n${lines.join("\n")}\n`);
    const status = run("--check").status;
    return { status, problems: readFileSync(join(run.dir, "docs", "MANIFEST.md"), "utf8").split("## Problems")[1] };
  };
  const merged = withSection(["- 2026-12-18: a line an older branch added.", moved]);
  assert.equal(merged.status, 1);
  assert.match(merged.problems, /LAY-SHELL has a Changes section, which belongs in docs\/briefs\/changes\/LAY-SHELL\.md: move there, newest first, the 1 of its lines not yet in that file \("2026-12-18: a line an older branch added\."\), then delete the section from the brief/);
  const stale = withSection([moved]);
  assert.equal(stale.status, 1);
  assert.match(stale.problems, /LAY-SHELL has a Changes section.*every line of it is already in that file, so delete the section from the brief/);
});

test("a brief whose status the rules do not name fails the check", () => {
  // `built` was a status once; a branch that still writes it would otherwise leave the
  // unverified-requirements report without a word.
  const run = copy();
  const brief = join(run.dir, "docs", "briefs", "FLOW-SEND-MESSAGE.md");
  const text = readFileSync(brief, "utf8");
  assert.match(text, /^status: ready$/m, "FLOW-SEND-MESSAGE is ready");
  writeFileSync(brief, text.replace(/^status: ready$/m, "status: built"));
  assert.equal(run("--check").status, 1);
  const problems = readFileSync(join(run.dir, "docs", "MANIFEST.md"), "utf8").split("## Problems")[1];
  assert.match(problems, /FLOW-SEND-MESSAGE: status "built" is not draft, ready or deprecated/);
});
