// The rail's own CSS (docs/design/RAIL.md), for what a window test can't see in jsdom.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "RailTree.css"), "utf8").replace(/\r\n/g, "\n");

/** The declarations of the rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const head = `\n${selector} {\n`;
  const start = css.indexOf(head);
  if (start < 0) return "";
  const from = start + head.length;
  return css.slice(from, css.indexOf("\n}", from));
}

describe("the mark that leads a collapsed count", () => {
  // The motion module gives what hides motion-settle; a mark enters and leaves over motion-quick (DESIGN.md, Motion:
  // Enter), in step with the heading's or the tile's count it leads.
  it("fades over motion-quick, on a heading and on a tile, overriding the module's motion-settle", () => {
    expect(rule(".want-glyph.motion-hides")).toContain("--motion-length: var(--motion-quick);");
  });
});
