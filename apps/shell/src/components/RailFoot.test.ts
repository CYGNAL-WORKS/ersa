import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CoreHelloResult } from "../protocol/core-api.gen";
import { RailFoot } from "./RailFoot";

const hello = { core_version: "0.1.0", api_version: 1, host: { id: "local", name: "PC" } } as unknown as CoreHelloResult;
const draw = (view: Parameters<typeof RailFoot>[0]["view"], retried = false) => renderToStaticMarkup(createElement(RailFoot, { view, retried, onRetry: () => {} }));

// LAY-SHELL, The foot; issue #155: assistive technology is told of a problem.
describe("what the rail's foot tells assistive technology", () => {
  it("keeps an empty status region while all is well, so a problem arriving in it is announced", () => {
    const html = draw({ phase: "connecting" });
    expect(html).toMatch(/^<div class="rail-foot-quiet"><div class="heard-only" role="status"><\/div><\/div>$/);
  });

  // Issue #482: the reason can be a failed launch's last ten lines, so it is not read out each time it changes.
  it("puts the trying-again line alone in that status region, its reason beside it", () => {
    const html = draw({ phase: "lost", reason: "The connection closed.", hello });
    expect(html).toMatch(/^<div class="rail-foot"><div role="status"><p [^>]*>Ersa can&#x27;t reach your sessions\. It&#x27;s trying again\.<\/p><\/div><p [^>]*>The connection closed\.<\/p><\/div>$/);
  });

  // Issue #483: after Retry, the try under way is the ring and the trying-again line, in the status region.
  it("puts the trying-again line, with its ring, in that status region while a Retry connects", () => {
    const html = draw({ phase: "connecting" }, true);
    expect(html).toMatch(/^<div class="rail-foot"><div role="status"><p class="problem rail-foot-trying">Ersa can&#x27;t reach your sessions\. It&#x27;s trying again\.<\/p><\/div><\/div>$/);
  });

  it("raises an alert once Ersa has stopped trying, saying only that, with the reason and Retry beside it", () => {
    const html = draw({ phase: "failed", message: "The connection closed." });
    expect(html).toMatch(/<div class="rail-foot"><p class="problem" role="alert">Ersa can&#x27;t reach your sessions\.<\/p><p [^>]*>The connection closed\.<\/p><button[^>]*>Retry<\/button><\/div>$/);
    // The status region stays, empty.
    expect(html).toMatch(/^<div class="rail-foot-quiet"><div class="heard-only" role="status"><\/div><\/div>/);
  });

  // A failed launch's log, up to ten lines, as the reason (issue #482).
  const log = Array.from({ length: 10 }, (_, i) => `line ${i + 1} of the failed launch`).join("\n");
  it("keeps a ten-line reason out of both live regions, and Retry after it", () => {
    for (const view of [{ phase: "failed" as const, message: log }, { phase: "lost" as const, reason: log, hello }]) {
      const html = draw(view);
      expect(html).toContain(log);
      // Nothing between a live region's tags but its headline.
      const live = [...html.matchAll(/<(div|p)[^>]*role="(?:status|alert)"[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => m[2]);
      // The headline is a region (the status's p is inside its div; the alert is the p itself), so there are regions to read.
      expect(live.length).toBeGreaterThan(0);
      for (const text of live) expect(text).not.toContain("line 1 of");
    }
    const html = draw({ phase: "failed", message: log });
    expect(html.indexOf(log)).toBeLessThan(html.indexOf("<button"));
  });

  it("lets the keyboard scroll a reason taller than its cap", () => {
    expect(draw({ phase: "failed", message: log })).toMatch(/<p class="rail-foot-reason" tabindex="0">/);
  });
});

describe("the foot's reason in the stylesheet", () => {
  const css = readFileSync(join(import.meta.dirname, "RailFoot.css"), "utf8").replace(/\r\n/g, "\n");
  const start = css.indexOf("\n.rail-foot-reason {\n");
  const rule = css.slice(start, css.indexOf("\n}", start));
  it("stops at card-max high and scrolls past it, so Retry stays in view", () => {
    expect(rule).toContain("max-height: var(--size-card-max);");
    expect(rule).toContain("overflow-y: auto;");
    // Room inside its edge for the focus ring drawn inside it.
    expect(rule).toContain("padding: var(--space-xs);");
    // So its text still starts under the note's words.
    expect(css).toContain(".rail-foot > .rail-foot-reason {\n  margin-inline-start: calc(var(--size-glyph) + var(--space-sm) - var(--space-xs));");
  });

  // The gallery shows the focus ring by forcing it, so the stylesheet draws it for the forced state as for a real one.
  it("draws its focus ring for the forced state as for keyboard focus", () => {
    expect(css).toContain(".rail-foot-reason:focus-visible,\n.rail-foot-reason[data-force=\"focus\"] {");
    expect(renderToStaticMarkup(createElement(RailFoot, { view: { phase: "failed", message: "x" }, onRetry: () => {}, forceReasonFocus: true }))).toContain('data-force="focus"');
  });
});
