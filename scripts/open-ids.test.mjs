// Tests for open-ids.mjs: what a diff adds, which numbers collide, and the CI step that runs it.
// Run: node --test scripts/open-ids.test.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PREFIXES, added, collisions, openedBefore } from "./open-ids.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

const DIFF = [
  "diff --git a/docs/briefs/ARCH-CORE.md b/docs/briefs/ARCH-CORE.md",
  "--- a/docs/briefs/ARCH-CORE.md",
  "+++ b/docs/briefs/ARCH-CORE.md",
  "@@ -1,3 +1,5 @@",
  "-- **ARCH-CORE-R05**: the old wording.",
  "+- **ARCH-CORE-R05**: the new wording.",
  "-- **ARCH-CORE-R06**: a rule.",
  "+- ~~**ARCH-CORE-R06**~~: retired.",
  "+- **ARCH-CORE-R24**: a new rule, as ARCH-CORE-R25 will say.",
  "+  - ~~**ARCH-CORE-R26**~~: drafted and dropped on the branch.",
  "+Prose naming **ARCH-CORE-R27** defines nothing.",
  "diff --git a/docs/adr/0052-a-decision.md b/docs/adr/0052-a-decision.md",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/docs/adr/0052-a-decision.md",
  "+# 0052: A decision",
  "diff --git a/docs/adr/0051-an-old-one.md b/docs/adr/0051-an-old-one.md",
  "--- a/docs/adr/0051-an-old-one.md",
  "+++ b/docs/adr/0051-an-old-one.md",
  "+- Status: superseded by 0052",
].join("\n");

test("a diff adds the requirements it defines anew and the ADR files it creates", () => {
  const { ids, adrs } = added(DIFF);
  // A reworded or retired requirement takes no number; a new one, struck or not, does.
  assert.deepEqual([...ids].sort(), ["ARCH-CORE-R24", "ARCH-CORE-R26"]);
  // An ADR edited in place takes no number; a new file does.
  assert.deepEqual([...adrs], ["0052"]);
});

test("a number an earlier open pull request also adds collides; one it does not, does not", () => {
  const mine = added(DIFF);
  const earlier = [
    { number: 812, ids: new Set(["ARCH-CORE-R24"]), adrs: new Set() },
    { number: 813, ids: new Set(["ARCH-CORE-R30"]), adrs: new Set(["0052"]) },
  ];
  assert.deepEqual(collisions(mine, earlier), ["ARCH-CORE-R24 is also added by #812, opened first", "ADR 0052 is also added by #813, opened first"]);
  assert.deepEqual(collisions(mine, [{ number: 814, ids: new Set(["ARCH-CORE-R05"]), adrs: new Set(["0051"]) }]), []);
});

test("the pull request opened first keeps a number: only those opened before this branch's are checked", () => {
  const open = [
    { number: 810, createdAt: "2026-12-01T00:00:00Z", headRefName: "a" },
    { number: 820, createdAt: "2026-12-02T00:00:00Z", headRefName: "mine" },
    { number: 830, createdAt: "2026-12-03T00:00:00Z", headRefName: "c" },
  ];
  const numbers = (list) => list.map((p) => p.number);
  assert.deepEqual(numbers(openedBefore(open, { pr: 820, now: "2026-12-09T00:00:00Z" })), [810]);
  assert.deepEqual(numbers(openedBefore(open, { branch: "mine", now: "2026-12-09T00:00:00Z" })), [810], "found by its branch");
  assert.deepEqual(numbers(openedBefore(open, { branch: "unpushed", now: "2026-12-09T00:00:00Z" })), [810, 820, 830], "a branch with no pull request yet comes last");
});

test("the brief prefixes are the manifest's", () => {
  const manifest = readFileSync(join(ROOT, "scripts", "manifest.mjs"), "utf8");
  assert.equal(/const PREFIXES = "([^"]+)"/.exec(manifest)?.[1], PREFIXES);
});

test("CI runs the check on every pull request, naming its number", () => {
  const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
  const step = ci.split(/\r?\n/).find((l) => /run: node scripts\/open-ids\.mjs/.test(l));
  assert.ok(step, "a step runs open-ids.mjs");
  assert.match(step, /--pr "\$PR"/);
});
