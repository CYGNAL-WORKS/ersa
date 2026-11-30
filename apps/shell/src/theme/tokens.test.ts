// Holds the design rule "every colour, size, radius and duration comes from a
// token in DESIGN.md" (CLAUDE.md, Design) as a check rather than a review.

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain script without type declarations.
import { css, designTokens, withPending } from "../../scripts/gen-tokens.mjs";

const SRC = join(import.meta.dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(css|tsx?)$/.test(entry.name) && !/\.(gen|test)\./.test(entry.name) ? [path] : [];
  });
}

// Raw values a token should supply, with no exceptions: line widths and
// layout widths have tokens too.
const RAW = [
  { what: "a hex colour", pattern: /#[0-9a-f]{3,8}\b/gi },
  { what: "a colour function", pattern: /\b(rgba?|hsla?|oklch|lab|lch|color-mix)\(/gi },
  { what: "an easing", pattern: /\bcubic-bezier\(/gi },
  {
    what: "a length, duration or percentage",
    pattern: /(?<![\w.-])\d*\.?\d+(px|rem|em|vh|vw|dvh|svh|pt|ms|s|%)(?![\w-])/gi,
  },
  { what: "a font weight", pattern: /font-weight\s*:(?!\s*var\()\s*[^;]+/gi },
  { what: "a stacking order", pattern: /z-index\s*:(?!\s*var\()\s*[^;]+/gi },
];

// A token scaled by a bare number is a new size in disguise; it needs its own
// token. It reads whole declarations, so a calc wrapped across lines still
// counts, and only declarations with a calc() count, so `/` as a grid or font
// separator is left alone. A factor of 1 or -1 makes no new size (negation only flips a
// direction), so it stays allowed.
const TOKEN = String.raw`\(?\s*var\(--[\w-]+(?:\s*,[^)]*)?\)\s*\)?`;
const NUMBER = String.raw`\(?\s*(-?\d*\.?\d+)\s*\)?`;
const SCALED = new RegExp(
  String.raw`${TOKEN}\s*[*/]\s*${NUMBER}(?![\w.%(-])|(?<![\w.)-])${NUMBER}\s*\*\s*${TOKEN}`,
  "gi",
);
const scaled = (text: string) =>
  text
    .split(/[;{}]/)
    .filter((declaration) => declaration.toLowerCase().includes("calc("))
    .flatMap((declaration) => [...declaration.matchAll(SCALED)])
    .filter((m) => Math.abs(Number(m[1] ?? m[2])) !== 1)
    .map((m) => m[0].trim().replace(/\s+/g, " "));

// The file that declares the bundled fonts: its weights and ranges describe
// the font files, not the interface.
const FONT_FILES = join("theme", "fonts.css");

// A keyframe's selector, such as `50% {`, says when in its animation a step falls, not a size: the animation's
// duration is the token.
// A percentage is written one way only (digits with an optional fraction, or a bare fraction), so a line that is
// not a selector is rejected in one pass: two ways to split the same digits would be retried at every step.
const PERCENT = String.raw`(?:\d+(?:\.\d+)?|\.\d+)%`;
const KEYFRAME = new RegExp(String.raw`^\s*${PERCENT}(?:\s*,\s*${PERCENT})*\s*\{\s*$`);
const raw = (line: string) => (KEYFRAME.test(line) ? [] : RAW.flatMap(({ pattern }) => [...line.matchAll(pattern)].map((m) => m[0])));
const flagged = (text: string) => [...raw(text), ...scaled(text)];

// A var() naming a property nothing declares falls back silently, so a token
// renamed or deleted in DESIGN.md would leave the interface green. Each name
// must be a generated token or a property the same file declares itself.
const declared = (text: string) => new Set([...text.matchAll(/["']?(--[\w-]+)["']?\s*:/g)].map((m) => m[1] as string));
const undeclared = (text: string, tokens: Set<string>) => {
  const local = declared(text);
  return [...text.matchAll(/var\(\s*(--[\w-]+)/g)]
    .map((m) => m[1] as string)
    .filter((name) => !tokens.has(name) && !local.has(name));
};

describe("interface source", () => {
  it("names only declared properties in var()", () => {
    const tokens = declared(css(designTokens()));
    const found = sourceFiles(SRC).flatMap((file) =>
      undeclared(readFileSync(file, "utf8"), tokens).map((name) => `${relative(SRC, file)}: ${name}`),
    );
    expect(found).toEqual([]);
  });

  it("catches a var() naming a token that does not exist", () => {
    const tokens = new Set(["--stack-menu"]);
    expect(undeclared("  z-index: var(--stack-nonesuch);", tokens)).toEqual(["--stack-nonesuch"]);
    expect(undeclared("  z-index: var(--stack-menu);", tokens)).toEqual([]);
    expect(undeclared("  --inset: 0;\n  top: var(--inset);", tokens)).toEqual([]);
  });

  it("uses tokens for every colour, size, radius, weight and duration", () => {
    const found: string[] = [];
    for (const file of sourceFiles(SRC)) {
      if (relative(SRC, file) === FONT_FILES) continue;
      const text = readFileSync(file, "utf8");
      text.split("\n").forEach((line, i) => {
        for (const match of raw(line)) found.push(`${relative(SRC, file)}:${i + 1}: ${match}`);
      });
      for (const match of scaled(text)) found.push(`${relative(SRC, file)}: ${match}`);
    }
    expect(found).toEqual([]);
  });

  // DESIGN.md, Shapes and Layers: a floating layer, known by its shadow-transient, takes radius-lg corners, never a
  // control's radius-md (#374: the tooltips had radius-md).
  it("gives every floating layer radius-lg corners", () => {
    const found: string[] = [];
    for (const file of sourceFiles(SRC).filter((f) => f.endsWith(".css"))) {
      for (const rule of floatingLayers(readFileSync(file, "utf8"))) found.push(`${relative(SRC, file)}: ${rule}`);
    }
    expect(found).toEqual([]);
  });

  it("catches a floating layer with a control's corners", () => {
    expect(floatingLayers(".tip {\n  border-radius: var(--radius-md);\n  box-shadow: var(--shadow-transient);\n}")).toEqual([".tip"]);
    expect(floatingLayers(".shelf { border-radius: 0 var(--radius-lg) var(--radius-lg); box-shadow: var(--shadow-transient); }")).toEqual([]);
    expect(floatingLayers(".button { border-radius: var(--radius-md); }")).toEqual([]);
  });
});

/** The selectors of the rules in `text` that cast shadow-transient and name a radius other than radius-lg. */
function floatingLayers(text: string) {
  // Innermost blocks only, so a rule inside @media is read on its own.
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , body]) => body!.includes("var(--shadow-transient)"))
    .filter(([, , body]) => [...body!.matchAll(/var\(--radius-([\w-]+)\)/g)].some((m) => m[1] !== "lg"))
    .map(([, selector]) => selector!.replace(/\/\*[\s\S]*?\*\//g, "").trim());
}

describe("the raw-value check", () => {
  it("has no hairline exception", () => {
    expect(flagged("  border: 1px solid var(--color-line);")).toEqual(["1px"]);
    expect(flagged("  border: var(--line-hairline) solid var(--color-line);")).toEqual([]);
    expect(flagged("  outline-offset: 1px;")).toEqual(["1px"]);
    expect(flagged("  box-shadow: 0 0 0 1px var(--color-line);")).toEqual(["1px"]);
  });

  it("catches colours, percentages and font-weight keywords", () => {
    expect(flagged("  color: #fff;")).toEqual(["#fff"]);
    expect(flagged("  width: 22%;")).toEqual(["22%"]);
    expect(flagged("  font-weight: normal;")).toEqual(["font-weight: normal"]);
    expect(flagged("  font-weight: var(--type-heading-weight);")).toEqual([]);
    expect(flagged("  transition: opacity 160ms;")).toEqual(["160ms"]);
  });

  it("leaves a keyframe's place in its animation alone", () => {
    expect(flagged("  50% {")).toEqual([]);
    expect(flagged("  0%, 100% {")).toEqual([]);
    expect(flagged("  50% { width: 22%; }")).toEqual(["50%", "22%"]);
  });

  it("reads a keyframe selector in every number form", () => {
    expect(flagged("  .5%{")).toEqual([]);
    expect(flagged("  12.5% , 0.5%  {  ")).toEqual([]);
  });

  // A selector list with no brace after it once took time that doubled with each step: 30 steps took most of a
  // minute. Reading it now takes no measurable time, so five seconds is a limit only the old doubling reaches,
  // however busy the machine.
  it("rejects a long line that is nearly a keyframe selector without retrying it", () => {
    const line = "0%," + "00%,".repeat(30);
    const started = performance.now();
    expect(flagged(line)).toHaveLength(31);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it("catches a stacking order that is not a token", () => {
    expect(flagged("  z-index: 1;")).toEqual(["z-index: 1"]);
    expect(flagged("  z-index: auto;")).toEqual(["z-index: auto"]);
    expect(flagged("  z-index: var(--stack-menu);")).toEqual([]);
  });

  it("catches a token scaled by a bare number", () => {
    expect(flagged("  width: calc(var(--space-xxl) * 7);")).toHaveLength(1);
    expect(flagged("  width: calc(var(--size-rail) / 2);")).toHaveLength(1);
    expect(flagged("  width: calc(3 * var(--size-rail));")).toHaveLength(1);
    expect(flagged("  width: calc(0.5*var(--size-rail));")).toHaveLength(1);
    expect(flagged("  width: calc(-2 * var(--size-rail));")).toHaveLength(1);
    expect(flagged("  width: calc((var(--size-rail)) * (2));")).toHaveLength(1);
    expect(flagged("  width: calc(var(--size-rail, var(--space-xs)) * 2);")).toHaveLength(1);
    expect(flagged("  width: calc(var(--size-rail)*1.5);")).toHaveLength(1);
    expect(flagged("  width: calc(var(--space-xxl)\n    * 7);")).toHaveLength(1);
    expect(flagged("  width: Calc(var(--space-xxl) * 7);")).toHaveLength(1);
    expect(flagged("  transform: translateY(calc(-1 * var(--space-xs)));")).toEqual([]);
    expect(flagged("  transform: translateY(calc(var(--space-xs) * -1));")).toEqual([]);
    expect(flagged("  grid-column: var(--start) / 3;")).toEqual([]);
    expect(flagged("  width: calc(var(--size-rail) + var(--space-lg));")).toEqual([]);
  });
});

describe("generated tokens", () => {
  const tokens = designTokens();
  const generated = css(tokens);

  it("give light and dark the same colour names", () => {
    expect(Object.keys(tokens.colors.dark)).toEqual(Object.keys(tokens.colors.light));
  });

  it("carry every DESIGN.md colour in both themes", () => {
    for (const [name, value] of Object.entries(tokens.colors.light)) {
      expect(generated).toContain(`--color-${name}: ${value};`);
    }
    for (const [name, value] of Object.entries(tokens.colors.dark)) {
      expect(generated).toContain(`--color-${name}: ${value};`);
    }
  });

  it("resolve references between tokens", () => {
    expect(generated).not.toMatch(/\{[\w.-]+\}/);
    expect(generated).toContain(`--type-ui-small-family: ${tokens.typography.ui.fontFamily};`);
  });

  it("give light and dark the same glow and shadow names", () => {
    expect(Object.keys(tokens.glow.dark)).toEqual(Object.keys(tokens.glow.light));
    expect(Object.keys(tokens.shadow.dark)).toEqual(Object.keys(tokens.shadow.light));
  });

  // Three theme blocks: light, dark by system preference, and forced dark.
  // Each must declare every material and glow, or a dark subtree inherits
  // values already substituted with the light colors.
  it("declare every material and glow in each theme block", () => {
    const names = [
      ...Object.keys(tokens.material).map((name) => `--material-${name}:`),
      ...Object.keys(tokens.glow.light).map((name) => `--glow-${name}:`),
      ...Object.keys(tokens.shadow.light).map((name) => `--shadow-${name}:`),
    ];
    for (const name of names) expect(generated.split(name)).toHaveLength(4);
  });

  it("give the light block the light glows and shadows and both dark blocks the dark ones", () => {
    const asCss = (value: string) => value.replace(/\{colors\.([\w-]+)\}/g, "var(--color-$1)");
    for (const group of ["glow", "shadow"]) {
      for (const name of Object.keys(tokens[group].light)) {
        const declared = generated
          .split("\n")
          .map((line: string) => line.trim())
          .filter((line: string) => line.startsWith(`--${group}-${name}:`));
        const light = `--${group}-${name}: ${asCss(tokens[group].light[name])};`;
        const dark = `--${group}-${name}: ${asCss(tokens[group].dark[name])};`;
        expect(declared).toEqual([light, dark, dark]);
      }
    }
  });

  it("give stacking orders as bare numbers", () => {
    expect(Object.keys(tokens.stack).length).toBeGreaterThan(0);
    for (const [name, value] of Object.entries(tokens.stack)) {
      expect(generated).toContain(`--stack-${name}: ${value};`);
    }
  });

  it("give opacities as bare numbers", () => {
    expect(css({ ...tokens, opacity: { breath: 0.4 } })).toContain("--opacity-breath: 0.4;");
  });

  it("build materials and glows from color roles, not values", () => {
    expect(generated).toContain(
      "--material-tile: linear-gradient(to bottom, var(--color-surface-raised), var(--color-surface));",
    );
    const declarations = generated.split("\n").filter((line: string) => /--(material|glow)-/.test(line));
    for (const line of declarations) expect(line).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  it("refuse a color role that does not exist", () => {
    const broken = { ...tokens, material: { tile: "linear-gradient({colors.nonesuch}, {colors.surface})" } };
    expect(() => css(broken)).toThrow("{colors.nonesuch}");
  });

  // Tokens waiting for a planning commit are a local definition only: once DESIGN.md names one, the
  // local copy must go, so the two never disagree.
  it("refuse a pending token that DESIGN.md already defines", () => {
    const design = { size: { rail: "288px" } };
    expect(withPending(design, { size: { glyph: "8px" } })).toEqual({ size: { rail: "288px", glyph: "8px" } });
    expect(() => withPending(design, { size: { rail: "300px" } })).toThrow("size.rail");
  });

  it("refuse a pending file whose shape is not DESIGN.md's", () => {
    const design = { size: { rail: "288px" } };
    for (const pending of [["8px"], "8px", 8]) expect(() => withPending(design, pending)).toThrow("malformed");
    for (const group of [null, "8px", ["8px"]]) {
      expect(() => withPending(design, { size: group })).toThrow("tokens.pending.yaml is malformed: size");
    }
    expect(() => withPending(design, { size: { rail: { a: "1px" } } })).toThrow("malformed: size.rail");
    expect(withPending(design, { toString: "x" })).toHaveProperty("toString", "x");
  });

  it("read the pending file into the tokens", () => {
    const dir = mkdtempSync(join(tmpdir(), "ersa-tokens-"));
    try {
      const pending = join(dir, "tokens.pending.yaml");
      writeFileSync(pending, "size:\n  nonesuch: 3px\n");
      expect(designTokens(pending).size.nonesuch).toBe("3px");
      expect(designTokens(join(dir, "absent.yaml")).size.nonesuch).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
