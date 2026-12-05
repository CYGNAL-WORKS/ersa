// Keeps every motion in the motion module (docs/design/DESIGN.md, Motion; ADR 0049) as a check rather than a review:
// outside the module, the gallery and tests, the Interface's source may only name the module's motions and transition
// a component's own paint.

import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..");
const MODULE_CSS = join("theme", "motion.css");

/** Where motion may be written: the module itself, the gallery, and tests (ARCH-CORE-R26). */
const exempt = (path: string) =>
  path === MODULE_CSS || path.startsWith(join("theme", "motion") + sep) || path.startsWith("gallery" + sep) || /\.test\./.test(path);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(css|tsx?)$/.test(entry.name) ? [path] : [];
  });
}

/** The keyframe animations the module defines, which a component's stylesheet may name. */
const moduleKeyframes = (moduleCss: string) => new Set([...moduleCss.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1] as string));

// A component's own paint (DESIGN.md, Motion, the Change row): its color, background, border color, text decoration
// color, shadow, opacity, visibility, a gauge's stroke, and a transform that turns. The check can't tell a transform
// that turns from one that slides; review keeps that.
const PAINT = new Set([
  "color",
  "background",
  "background-color",
  "border-color",
  "text-decoration-color",
  "box-shadow",
  "text-shadow",
  "opacity",
  "visibility",
  "stroke",
  "stroke-dasharray",
  "stroke-dashoffset",
  "transform",
  "rotate",
]);
const paint = (property: string) => PAINT.has(property) || /^border-(top|right|bottom|left|block|inline)(-(start|end))?-color$/.test(property);

// Words in a transition that aren't a property's name: easings, and the keyword that lets `display` transition.
const NOT_A_PROPERTY = /^(ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end|allow-discrete|normal|initial|inherit|unset)$/;

/** Splits a value on its top-level commas, leaving those inside var() or another function alone. */
function items(value: string) {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++;
    else if (value[i] === ")") depth--;
    else if (value[i] === "," && depth === 0) {
      out.push(value.slice(start, i));
      start = i + 1;
    }
  }
  return [...out, value.slice(start)].map((item) => item.trim()).filter(Boolean);
}

/** The properties a transition's value names that aren't paint; a transition that names none transitions `all`. */
function unpainted(value: string, shorthand: boolean) {
  return items(value).flatMap((item) => {
    if (item === "none") return [];
    // Functions (var(), cubic-bezier(), steps()) hold durations and easings, never a property.
    const words = item.replace(/[\w-]*\([^()]*(\([^()]*\))*[^()]*\)/g, " ").split(/\s+/).filter((w) => /^[a-z-]+$/i.test(w));
    const named = shorthand ? words.filter((w) => !NOT_A_PROPERTY.test(w)) : words;
    if (named.length === 0) return ["all"];
    return named.map((w) => w.toLowerCase()).filter((p) => !paint(p));
  });
}

// What to use instead, named in each finding so the failure says how to fix it.
const USE = {
  keyframes: "define keyframes only in theme/motion.css, and name one of its motions",
  animation: (names: Set<string>) => `name one of the module's motions (${[...names].join(", ")}) or its class from theme/motion.css`,
  script: "start it through the module: Presence or usePresence, useSizeEase or SizeEase, rearrange or arrive, breatheOnce (theme/motion)",
  view: "use the module's primitives (theme/motion) instead of a view transition",
  wait: "let Presence or usePresence (theme/motion) say when an exit is over instead of waiting on its end",
  transition:
    "transition only the component's own paint; for a size use useSizeEase or SizeEase, for a move rearrange, for an element kept in the page while hidden the motion-hides class with data-hidden (theme/motion)",
};

/** Blanks comments, keeping every line where it was, so prose that names a motion isn't read as one. */
function withoutComments(text: string, css: boolean) {
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  const block = text.replace(/\/\*[\s\S]*?\*\//g, blank);
  // `//` after a colon or a backslash is part of a URL or a string, not a comment.
  return css ? block : block.replace(/(^|[^:\\])(\/\/[^\n]*)/gm, (_, before: string, comment: string) => before + blank(comment));
}

/** Every motion written in `text` that belongs in the module, as `line: what — use instead`. */
function motionOutsideModule(path: string, text: string, keyframes: Set<string>): string[] {
  const css = path.endsWith(".css");
  const source = withoutComments(text, css);
  const found: { line: number; text: string }[] = [];
  const at = (index: number, what: string, use: string) => {
    const line = source.slice(0, index).split("\n").length;
    found.push({ line, text: `${path}:${line}: ${what} — ${use}` });
  };
  const each = (pattern: RegExp, report: (m: RegExpMatchArray) => void) => {
    for (const m of source.matchAll(pattern)) report(m);
  };

  if (css) {
    each(/@keyframes\s+([\w-]+)/g, (m) => at(m.index!, `@keyframes ${m[1]}`, USE.keyframes));
    each(/(?<![\w-])(animation(?:-name)?)\s*:([^;}]*)/g, (m) => {
      const names = m[1] === "animation-name" ? items(m[2]!) : items(m[2]!).map((item) => item.split(/\s+/)[0]!);
      for (const name of names.filter((n) => n !== "none" && !keyframes.has(n))) at(m.index!, `${m[1]}: ${name}`, USE.animation(keyframes));
    });
    each(/(?<![\w-])(transition(?:-property)?)\s*:([^;}]*)/g, (m) => {
      for (const property of unpainted(m[2]!, m[1] === "transition")) at(m.index!, `transition of ${property}`, USE.transition);
    });
    each(/view-transition-name|@view-transition|::view-transition/g, (m) => at(m.index!, m[0], USE.view));
  } else {
    // Styles set from script: an inline style object's key, or an assignment to an element's style.
    each(/\b(animation(?:Name)?)\s*[:=]\s*(["'`])([^"'`]*)\2/g, (m) => {
      const names = m[1] === "animationName" ? items(m[3]!) : items(m[3]!).map((item) => item.split(/\s+/)[0]!);
      for (const name of names.filter((n) => n !== "none" && !keyframes.has(n))) at(m.index!, `${m[1]}: ${name}`, USE.animation(keyframes));
    });
    each(/\b(transition(?:Property)?)\s*[:=]\s*(["'`])([^"'`]*)\2/g, (m) => {
      for (const property of unpainted(m[3]!, m[1] === "transition")) at(m.index!, `transition of ${property}`, USE.transition);
    });
    each(/\.animate\(|\bnew\s+(Animation|KeyframeEffect)\(|\.getAnimations\(/g, (m) => at(m.index!, m[0], USE.script));
    each(/\bstartViewTransition\b/g, (m) => at(m.index!, m[0], USE.view));
  }
  // Waiting on an animation's or a transition's end, by its DOM event or React's handler, in either kind of file.
  each(/\b(?:on(?:Animation|Transition)(?:Start|End|Iteration|Run|Cancel)(?:Capture)?|(?:animation|transition)(?:start|end|iteration|run|cancel))\b/g, (m) =>
    at(m.index!, m[0], USE.wait),
  );
  // In the order they are written, line by line.
  return found.sort((a, b) => a.line - b.line).map((f) => f.text);
}

/** Every motion written outside the module under `root`, an Interface source tree. */
function motionDrift(root: string) {
  const keyframes = moduleKeyframes(readFileSync(join(root, MODULE_CSS), "utf8"));
  return sourceFiles(root)
    .map((file) => relative(root, file))
    .filter((path) => !exempt(path))
    .flatMap((path) => motionOutsideModule(path.split(sep).join("/"), readFileSync(join(root, path), "utf8"), keyframes));
}

const HOW =
  "Motion is written only in the motion module (docs/design/DESIGN.md, Motion; ADR 0049). Each line below says what to use instead:";

describe("motion", () => {
  // verifies: ARCH-CORE-R26
  it("is written only in the motion module", () => {
    expect(motionDrift(SRC), HOW).toEqual([]);
  });

  const keyframes = moduleKeyframes(readFileSync(join(SRC, MODULE_CSS), "utf8"));
  const check = (path: string, text: string) => motionOutsideModule(path, text, keyframes).map((f) => f.split(" — ")[0]);

  // verifies: ARCH-CORE-R26
  it("catches keyframes and an animation that isn't the module's", () => {
    expect(check("a.css", ".a {\n  animation: spin var(--motion-quick) linear;\n}\n@keyframes spin {\n  to { rotate: 1turn; }\n}")).toEqual([
      "a.css:2: animation: spin",
      "a.css:4: @keyframes spin",
    ]);
    expect(check("a.css", ".a { animation-name: motion-fade, glow; }")).toEqual(["a.css:1: animation-name: glow"]);
    expect(check("a.tsx", 'const style = { animation: "pulse 1s" };')).toEqual(["a.tsx:1: animation: pulse"]);
    // A component names the module's motions in its own stylesheet.
    expect(check("a.css", ".a { animation: motion-fade var(--motion-quick) var(--motion-ease-out); }")).toEqual([]);
    expect(check("a.css", ".a { animation: motion-turn var(--motion-loop-ring) var(--motion-linear) infinite; }\n.b { animation: none; }")).toEqual([]);
  });

  // verifies: ARCH-CORE-R26
  it("catches a transition of anything but the component's own paint", () => {
    expect(check("a.css", ".a { transition: height var(--motion-settle) var(--motion-ease-out); }")).toEqual(["a.css:1: transition of height"]);
    expect(check("a.css", ".a {\n  transition:\n    opacity var(--motion-quick) var(--motion-ease-out),\n    display var(--motion-quick) allow-discrete;\n}")).toEqual([
      "a.css:2: transition of display",
    ]);
    expect(check("a.css", ".a { transition: all var(--motion-quick); }")).toEqual(["a.css:1: transition of all"]);
    expect(check("a.css", ".a { transition: var(--motion-quick) var(--motion-ease-out); }")).toEqual(["a.css:1: transition of all"]);
    expect(check("a.css", ".a { transition-property: color, margin-top; }")).toEqual(["a.css:1: transition of margin-top"]);
    expect(check("a.tsx", 'el.style.transition = "width 200ms";')).toEqual(["a.tsx:1: transition of width"]);
    const paintOnly = [
      "transition: background var(--motion-quick) var(--motion-ease-out), border-color var(--motion-quick) var(--motion-ease-out)",
      "transition: color var(--motion-quick) cubic-bezier(0.2, 0, 0, 1)",
      "transition: box-shadow var(--motion-settle) var(--motion-ease-out)",
      "transition: text-decoration-color var(--motion-quick) var(--motion-ease-out)",
      "transition: opacity var(--motion-quick) var(--motion-ease-out), visibility var(--motion-quick)",
      "transition: stroke-dasharray var(--motion-settle) var(--motion-ease-out), stroke var(--motion-settle) var(--motion-ease-out)",
      "transition: transform var(--motion-quick) var(--motion-ease-out)",
      "transition: border-inline-start-color var(--motion-quick)",
      "transition: none",
    ];
    for (const declaration of paintOnly) expect(check("a.css", `.a { ${declaration}; }`)).toEqual([]);
  });

  // verifies: ARCH-CORE-R26
  it("catches an animation started, or waited on, from script, and a view transition", () => {
    expect(check("a.ts", "el.animate([{ opacity: 0 }], 200);")).toEqual(["a.ts:1: .animate("]);
    expect(check("a.ts", "new Animation(new KeyframeEffect(el, [], 1));")).toEqual(["a.ts:1: new Animation(", "a.ts:1: new KeyframeEffect("]);
    expect(check("a.ts", "for (const a of root.getAnimations()) a.cancel();")).toEqual(["a.ts:1: .getAnimations("]);
    expect(check("a.ts", "document.startViewTransition(() => draw());")).toEqual(["a.ts:1: startViewTransition"]);
    expect(check("a.css", ".a { view-transition-name: tile; }")).toEqual(["a.css:1: view-transition-name"]);
    expect(check("a.ts", 'el.addEventListener("transitionend", done);')).toEqual(["a.ts:1: transitionend"]);
    expect(check("a.tsx", "<div onAnimationEnd={done} />")).toEqual(["a.tsx:1: onAnimationEnd"]);
    // Prose about motion isn't motion.
    expect(check("a.ts", "// waits on animationend, then calls el.animate(\n/* transitionend */ const url = \"https://x\";")).toEqual([]);
    expect(check("a.css", "/* animation: spin 1s; transition: height 1s; */")).toEqual([]);
  });

  it("names what to use instead in each finding", () => {
    const [raw] = motionOutsideModule("a.css", ".a { transition: height var(--motion-settle); }", keyframes);
    expect(raw).toContain("useSizeEase");
    const [script] = motionOutsideModule("a.ts", "el.animate([], 1);", keyframes);
    expect(script).toContain("Presence");
    const [own] = motionOutsideModule("a.css", ".a { animation: spin 1s; }", keyframes);
    expect(own).toContain("motion-fade");
  });

  // verifies: ARCH-CORE-R26
  it("reads a source tree, leaving the module, the gallery and tests to themselves", () => {
    const root = mkdtempSync(join(tmpdir(), "ersa-motion-"));
    const plant = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    try {
      mkdirSync(join(root, "theme"), { recursive: true });
      copyFileSync(join(SRC, MODULE_CSS), join(root, MODULE_CSS));
      const drift = {
        css: ".p { transition: height var(--motion-settle); animation: wobble var(--motion-quick); }\n@keyframes wobble { to { rotate: 1turn; } }",
        ts: "export const go = (el: Element) => el.animate([{ opacity: 0 }], 1);",
      };
      plant("components/Planted.css", drift.css);
      plant("components/Planted.ts", drift.ts);
      for (const allowed of ["theme/motion/planted", "gallery/Planted", "components/Planted.test"]) {
        plant(`${allowed}.css`, drift.css);
        plant(`${allowed}.ts`, drift.ts);
      }
      expect(motionDrift(root).map((f) => f.split(" — ")[0])).toEqual([
        "components/Planted.css:1: animation: wobble",
        "components/Planted.css:1: transition of height",
        "components/Planted.css:2: @keyframes wobble",
        "components/Planted.ts:1: .animate(",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
