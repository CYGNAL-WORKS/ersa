// Tests for fixed-pauses.mjs, and the check itself over the interface's browser tests.
// Run: node --test scripts/fixed-pauses.test.mjs

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import { fixedPauses } from "./fixed-pauses.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const base = mkdtempSync(join(tmpdir(), "fixed-pauses-test-"));
after(() => rmSync(base, { recursive: true, force: true }));

test("a waitForTimeout in a test file, nested or not, is found by file and line", () => {
  mkdirSync(join(base, "nested"));
  writeFileSync(join(base, "a.live.ts"), "await page.click();\n  await page.waitForTimeout(300);\n");
  writeFileSync(join(base, "nested", "b.spec.ts"), "await page.waitForTimeout (500);\n");
  writeFileSync(join(base, "notes.md"), "page.waitForTimeout(1)\n");
  assert.deepEqual(fixedPauses([base]).sort(), [join(base, "a.live.ts:2"), join(base, "nested", "b.spec.ts:1")].sort());
});

test("the interface's browser tests wait on state, never a fixed pause", () => {
  const found = fixedPauses([join(ROOT, "apps", "shell", "e2e"), join(ROOT, "apps", "shell", "live")]);
  assert.deepEqual(found, [], "Wait on the state the next step needs (an element, an attribute, settled() from apps/shell/e2e/settled.ts) instead of page.waitForTimeout");
});
