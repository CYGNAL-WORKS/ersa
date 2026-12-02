// Finds the fixed pauses in the interface's browser tests: a Playwright
// `waitForTimeout` fails by chance on a busy machine, so a test waits on the
// state its next step needs instead (an element, an attribute, the end of a
// transition: apps/shell/e2e/settled.ts). scripts/fixed-pauses.test.mjs runs
// this over apps/shell/e2e and apps/shell/live, in CI and in scripts/check.mjs.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Every `file:line` under `dirs` (searched whole) whose TypeScript calls waitForTimeout.
export function fixedPauses(dirs) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const at = join(dir, entry.name);
      if (entry.isDirectory()) walk(at);
      else if (/\.tsx?$/.test(entry.name)) {
        readFileSync(at, "utf8")
          .split("\n")
          .forEach((line, i) => {
            if (/\bwaitForTimeout\s*\(/.test(line)) found.push(`${at}:${i + 1}`);
          });
      }
    }
  };
  dirs.forEach(walk);
  return found;
}
