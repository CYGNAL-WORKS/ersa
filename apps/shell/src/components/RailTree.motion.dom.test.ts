// @vitest-environment jsdom
// The rail's motion (docs/design/DESIGN.md, Motion; docs/design/RAIL.md): a working session's glyph breathes, a session
// that comes to need the user breathes once where it is, and a new session's tile slides in while the others make
// room. A design rule, so no requirement IDs. jsdom runs no CSS animation: these check what the stylesheet animates
// (the marks) and what the rail asks the page to animate (the slides); the gallery checks the stylesheet itself.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeRun, dropAnimations, ended, fakeAnimations, motionSetting } from "../theme/motion/testing";
import type { Project, Session } from "../protocol/core-api.gen";
import { RailTree } from "./RailTree";

const session = (id: string, title: string, created_at: string, tile: Session["tile"] = { state: "idle", pending: [] }, workspace_id = "w"): Session => ({
  id,
  title,
  workspace_id,
  host_id: "local",
  backend: "claude-code",
  model: "opus",
  effort: "medium",
  permission_mode: "default",
  state: tile.state,
  created_at,
  archived: false,
  pinned: false,
  unseen: false,
  tile,
});

const working: Session["tile"] = { state: "running", pending: [] };
const asking: Session["tile"] = { state: "waiting_user", pending: [{ kind: "permission", request_id: "r" }] };

const project: Project = { id: "p", host_id: "local", path: "D:/p", name: "p", vcs: "git", trusted: true };

const rail = (sessions: Session[], activeId?: string, more: Partial<Parameters<typeof RailTree>[0]> = {}) =>
  createElement(RailTree, {
    projects: { state: "ready", projects: [project] },
    workspaces: { w: { project_id: "p" } },
    sessions: { state: "ready", sessions },
    activeId,
    onSelect: () => {},
    ...more,
  });

afterEach(cleanup);

describe("a working session's glyph", () => {
  it("breathes while the session works and stops when it stops", () => {
    const { container, rerender } = render(rail([session("a", "Fix the build", "2026-11-06T09:00:00Z", working)]));
    expect(container.querySelector(".session-glyph")?.getAttribute("data-breath")).toBe("loop");
    rerender(rail([session("a", "Fix the build", "2026-11-06T09:00:00Z", { state: "disconnected", pending: [] })]));
    expect(container.querySelector(".session-glyph")?.hasAttribute("data-breath")).toBe(false);
  });
});

describe("a session that comes to need the user", () => {
  // Motion on, with the cue's tokens, and Web Animations stood in: with reduced motion, or where the window can't say,
  // the chevron never breathes.
  let runs: FakeRun[] = [];
  beforeEach(() => {
    document.documentElement.style.setProperty("--motion-breathe-once", "2400ms");
    document.documentElement.style.setProperty("--motion-ease-in-out", "ease-in-out");
    document.documentElement.style.setProperty("--opacity-breath", "0.4");
    motionSetting(false);
    runs = fakeAnimations();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });
  const chevron = (container: HTMLElement) => container.querySelector<HTMLElement>(".session-chevron-button > *, .session-chevron");
  const cues = () => runs.map((r) => [r.el, r.keyframes, r.options]);
  const breath = [{ opacity: 1 }, { opacity: 0.4 }, { opacity: 1 }];
  const once = { duration: 2400, easing: "ease-in-out" };

  it("breathes its chevron once, where the tile is, and never again as the rail re-sorts", () => {
    const { container, rerender } = render(rail([session("b", "Write", "2026-11-06T08:00:00Z"), session("a", "Fix", "2026-11-06T09:00:00Z", working)]));
    const order = () => [...container.querySelectorAll<HTMLElement>("[data-session-id]")].map((el) => el.dataset.sessionId);
    const before = order();
    rerender(rail([session("b", "Write", "2026-11-06T08:00:00Z"), session("a", "Fix", "2026-11-06T09:00:00Z", asking)]));
    expect(cues()).toEqual([[chevron(container), breath, once]]);
    expect(order()).toEqual(before);
    // Another session's turn ends and the rail re-sorts by last activity: the tile moves, its chevron doesn't breathe.
    rerender(rail([session("b", "Write", "2026-11-06T08:00:00Z", working), session("a", "Fix", "2026-11-06T09:00:00Z", asking)]));
    rerender(rail([session("b", "Write", "2026-11-06T10:00:00Z"), session("a", "Fix", "2026-11-06T09:00:00Z", asking)]));
    expect(runs).toHaveLength(1);
  });

  it("breathes the active tile's chevron mark too", () => {
    const { container, rerender } = render(rail([session("a", "Fix", "2026-11-06T09:00:00Z", working)], "a"));
    rerender(rail([session("a", "Fix", "2026-11-06T09:00:00Z", asking)], "a"));
    expect(cues()).toEqual([[chevron(container), breath, once]]);
  });

  it("doesn't breathe again when the tile is made active partway through, so the chevron drawn there holds still", () => {
    const { container, rerender } = render(rail([session("a", "Fix", "2026-11-06T09:00:00Z", working)]));
    rerender(rail([session("a", "Fix", "2026-11-06T09:00:00Z", asking)]));
    rerender(rail([session("a", "Fix", "2026-11-06T09:00:00Z", asking)], "a"));
    expect(container.querySelector(".session-chevron")).not.toBeNull();
    expect(runs).toHaveLength(1);
  });

  it("doesn't breathe a tile first drawn needing the user, nor with reduced motion on", () => {
    render(rail([session("a", "Fix", "2026-11-06T09:00:00Z", asking)]));
    cleanup();
    motionSetting(true);
    const { rerender } = render(rail([session("a", "Fix", "2026-11-06T09:00:00Z", working)]));
    rerender(rail([session("a", "Fix", "2026-11-06T09:00:00Z", asking)]));
    expect(runs).toEqual([]);
  });
});


describe("a new session's tile", () => {
  const slid: { slide: string | undefined; keyframes: Keyframe[]; options: KeyframeAnimationOptions }[] = [];
  let reduced = false;
  beforeEach(() => {
    slid.length = 0;
    reduced = false;
    document.documentElement.style.setProperty("--motion-slow", "400ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    document.documentElement.style.setProperty("--motion-settle", "260ms");
    document.documentElement.style.setProperty("--motion-ease-in-out", "ease-in-out");
    window.matchMedia = ((query: string) => ({ matches: reduced && query.includes("reduce") })) as never;
    // jsdom lays nothing out: each tile shown sits at its order among the tiles shown, 10 apart and 10 high.
    const shown = () => [...document.querySelectorAll<HTMLElement>("[data-slide]")].filter((el) => el.style.display !== "none");
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return shown().indexOf(this) * 10;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(10);
    HTMLElement.prototype.animate = function (this: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
      slid.push({ slide: this.dataset.slide, keyframes, options });
      return { finished: Promise.resolve() } as unknown as Animation;
    } as never;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
    delete (window as { matchMedia?: unknown }).matchMedia;
    document.documentElement.removeAttribute("style");
  });

  const older = session("a", "Fix", "2026-11-06T08:00:00Z");
  const newer = session("b", "Write", "2026-11-06T09:00:00Z");

  it("draws the first listing in place", () => {
    render(rail([older, newer]));
    expect(slid).toEqual([]);
  });

  it("slides in at its place over motion-slow with motion-ease-out, while the others make room over the same", () => {
    const { rerender } = render(rail([older]));
    // Newest first: the new tile takes the top, and the older one moves down a place.
    rerender(rail([older, newer]));
    const options = { duration: 400, easing: "ease-out" };
    expect(slid).toEqual([
      { slide: "session:b", keyframes: [{ opacity: 0, transform: "translateY(-10px)" }, { opacity: 1, transform: "none" }], options },
      { slide: "session:a", keyframes: [{ transform: "translateY(-10px)" }, { transform: "none" }], options },
    ]);
  });

  it("slides in once it is drawn when it had to wait to be placed", () => {
    const placed = session("b", "Write", "2026-11-06T09:00:00Z", undefined, "w2");
    const known = { workspaces: { w: { project_id: "p" }, w2: { project_id: "p" } } };
    const { rerender } = render(rail([older]));
    // Its workspace is still being read: it isn't drawn, so nothing slides yet.
    rerender(rail([older, placed], undefined, { placing: true }));
    expect(slid).toEqual([]);
    rerender(rail([older, placed], undefined, known));
    expect(slid.map((s) => s.slide)).toEqual(["session:b", "session:a"]);
    expect(slid[0]?.keyframes[0]).toEqual({ opacity: 0, transform: "translateY(-10px)" });
    // Spent: another drawing brings nothing new.
    slid.length = 0;
    rerender(rail([older, placed], "a", known));
    expect(slid).toEqual([]);
  });

  it("waits for the read of its workspace, while a tile already drawn at the rail's end stays where it is", () => {
    const lost = session("c", "Lost", "2026-11-06T07:00:00Z", undefined, "w-lost");
    const fresh = session("b", "Write", "2026-11-06T09:00:00Z", undefined, "w2");
    const { container, rerender } = render(rail([older, lost]));
    const drawn = container.querySelector('[data-session-id="c"]');
    expect(drawn).not.toBeNull();
    rerender(rail([older, lost, fresh], undefined, { reading: true }));
    expect(container.querySelector('[data-session-id="b"]')).toBeNull();
    // Drawn again while the read is out, as any change to the rail does: it still waits.
    rerender(rail([older, lost, fresh], undefined, { reading: true }));
    expect(container.querySelector('[data-session-id="b"]')).toBeNull();
    expect(container.querySelector('[data-session-id="c"]')).toBe(drawn);
    expect(slid).toEqual([]);
    rerender(rail([older, lost, fresh]));
    expect(slid[0]?.slide).toBe("session:b");
  });

  it("stays drawn through a read that comes after it has slid in", () => {
    const lost = session("b", "Write", "2026-11-06T09:00:00Z", undefined, "w2");
    const { container, rerender } = render(rail([older]));
    rerender(rail([older, lost]));
    const drawn = container.querySelector('[data-session-id="b"]');
    expect(drawn).not.toBeNull();
    rerender(rail([older, lost], undefined, { reading: true }));
    expect(container.querySelector('[data-session-id="b"]')).toBe(drawn);
  });

  it("brings its project's heading with it when the project had none, sliding in above it", () => {
    const elsewhere = session("b", "Write", "2026-11-06T09:00:00Z", undefined, "w-q");
    const projects = { state: "ready" as const, projects: [project, { ...project, id: "q", name: "q" }] };
    const more = { projects, workspaces: { w: { project_id: "p" }, "w-q": { project_id: "q" } } };
    const { rerender } = render(rail([older], undefined, more));
    expect(document.querySelector('[data-slide="heading:q"]')).toBeNull();
    rerender(rail([older, elsewhere], undefined, more));
    // q's heading and tile come in below p's, each from above by its own height; p's heading and tile stay put.
    const options = { duration: 400, easing: "ease-out" };
    const enters = [{ opacity: 0, transform: "translateY(-10px)" }, { opacity: 1, transform: "none" }];
    expect(slid).toEqual([
      { slide: "heading:q", keyframes: enters, options },
      { slide: "session:b", keyframes: enters, options },
    ]);
  });

  it("slides in at the rail's end when no project will hold it", () => {
    const lost = session("b", "Write", "2026-11-06T09:00:00Z", undefined, "w2");
    const { rerender } = render(rail([older]));
    rerender(rail([older, lost]));
    expect(slid.map((s) => s.slide)).toEqual(["session:b"]);
  });

  it("makes room by its offset on a tile with its shelf open, so the shelf stays on its anchor", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const shelf = { id: "a", tone: "caution" as const, render: () => createElement("div", { className: "shelf" }) };
    const { container, rerender } = render(rail([older], undefined, { shelf }));
    expect(container.querySelector(".shelf")).not.toBeNull();
    rerender(rail([older, newer], undefined, { shelf }));
    expect(slid.map((s) => [s.slide, s.keyframes])).toEqual([
      ["session:b", [{ opacity: 0, transform: "translateY(-10px)" }, { opacity: 1, transform: "none" }]],
      ["session:a", [{ top: "-10px" }, { top: "0" }]],
    ]);
  });

  it("brings nothing new when a session listed before comes back, as an unarchived one does", () => {
    const { rerender } = render(rail([older, newer]));
    rerender(rail([older]));
    rerender(rail([older, newer]));
    expect(slid).toEqual([]);
  });

  it("brings nothing new when a session first listed archived is unarchived: its tile fades in where it lands (#480)", () => {
    const { rerender } = render(rail([older]));
    rerender(rail([older, { ...newer, archived: true }]));
    rerender(rail([older, newer]));
    // Not a new session's slide in from above, over motion-slow: the rail rearranges, fading it in in place.
    expect(slid.find((s) => s.slide === "session:b")).toEqual({ slide: "session:b", keyframes: [{ opacity: 0 }, { opacity: 1 }], options: { duration: 260, easing: "ease-in-out" } });
  });

  describe("when a tile changes place in the sort", () => {
    const settle = { duration: 260, easing: "ease-in-out" };
    const sorted = (sessions: Session[], sortBy: "created" | "last_activity" | "name") => rail(sessions, undefined, { sortBy });
    const ended = { ...older, last_activity_at: "2026-11-06T10:00:00Z" };
    // The tiles swap: the project's heading is first, then the two tiles, each 10 high.
    const swapped = [
      { slide: "session:a", keyframes: [{ transform: "translateY(10px)" }, { transform: "none" }], options: settle },
      { slide: "session:b", keyframes: [{ transform: "translateY(-10px)" }, { transform: "none" }], options: settle },
    ];

    // verifies: FLOW-ORGANIZE-SESSIONS-R31
    it("slides each tile over motion-settle when Core reports a later last activity while sorted by last activity", () => {
      const { rerender } = render(sorted([older, newer], "last_activity"));
      rerender(sorted([ended, newer], "last_activity"));
      expect(slid).toEqual(swapped);
    });

    // verifies: FLOW-ORGANIZE-SESSIONS-R31
    it("moves nothing as a session works, or when a turn ends under another sort", () => {
      const { container, rerender } = render(sorted([older, newer], "last_activity"));
      const order = () => [...container.querySelectorAll<HTMLElement>("[data-session-id]")].map((el) => el.dataset.sessionId);
      rerender(sorted([{ ...older, state: "running", last_event_seq: 9, tile: working }, newer], "last_activity"));
      expect(order()).toEqual(["b", "a"]);
      expect(slid).toEqual([]);
      const { rerender: again } = render(sorted([older, newer], "created"));
      again(sorted([ended, newer], "created"));
      expect(slid).toEqual([]);
    });

    it("slides each tile when the user chooses another sort", () => {
      const { rerender } = render(sorted([older, newer], "last_activity"));
      expect(slid).toEqual([]);
      rerender(sorted([older, newer], "name"));
      expect(slid).toEqual(swapped);
    });

    it("slides a tile a new title moves while sorted by name", () => {
      const { rerender } = render(sorted([older, newer], "name"));
      rerender(sorted([older, { ...newer, title: "Ask" }], "name"));
      expect(slid).toEqual([
        { slide: "session:b", keyframes: [{ transform: "translateY(10px)" }, { transform: "none" }], options: settle },
        { slide: "session:a", keyframes: [{ transform: "translateY(-10px)" }, { transform: "none" }], options: settle },
      ]);
    });

    // verifies: FLOW-ORGANIZE-SESSIONS-R31
    it("slides a tile with no last activity yet when Core corrects its date created", () => {
      const { rerender } = render(sorted([older, newer], "last_activity"));
      rerender(sorted([{ ...older, created_at: "2026-11-06T10:00:00Z" }, newer], "last_activity"));
      expect(slid).toEqual(swapped);
    });

    it("moves a tile already on the page where it is, so its menu, focus and animations hold", () => {
      const insert = Node.prototype.insertBefore;
      const moved: (string | undefined)[] = [];
      const put = vi.spyOn(Node.prototype, "insertBefore");
      // As the real method does, it refuses a node not on the page.
      Element.prototype.moveBefore = function (this: Element, node: Node, before: Node | null) {
        if (!node.isConnected) throw new DOMException("not connected", "HierarchyRequestError");
        moved.push((node as HTMLElement).dataset.sessionId);
        insert.call(this, node, before);
      } as never;
      try {
        const third = session("z", "Third", "2026-11-06T07:00:00Z");
        const { rerender } = render(sorted([newer, older, third], "last_activity"));
        put.mockClear();
        rerender(sorted([newer, older, { ...third, last_activity_at: "2026-11-06T10:00:00Z" }], "last_activity"));
        expect(moved).toEqual(["b", "a"]);
        expect(put.mock.calls.filter(([node]) => (node as HTMLElement).dataset?.sessionId !== undefined)).toEqual([]);
        // A new session's tile is not on the page yet, so it is inserted.
        rerender(sorted([newer, older, { ...third, last_activity_at: "2026-11-06T10:00:00Z" }, session("n", "New", "2026-11-06T11:00:00Z")], "last_activity"));
        expect(put.mock.calls.map(([node]) => (node as HTMLElement).dataset?.sessionId)).toContain("n");
        expect(moved).not.toContain("n");
      } finally {
        delete (Element.prototype as { moveBefore?: unknown }).moveBefore;
      }
    });

    it("slides a tile with its menu open by its offset, so the menu stays on its anchor", () => {
      const { rerender } = render(rail([older, newer], undefined, { sortBy: "last_activity", initialTileMenu: "a", onRename: () => Promise.resolve(true) }));
      rerender(rail([ended, newer], undefined, { sortBy: "last_activity", initialTileMenu: "a", onRename: () => Promise.resolve(true) }));
      expect(slid.find((s) => s.slide === "session:a")?.keyframes).toEqual([{ top: "10px" }, { top: "0" }]);
      expect(slid.find((s) => s.slide === "session:b")?.keyframes).toEqual([{ transform: "translateY(-10px)" }, { transform: "none" }]);
    });

    it("slides a project's heading with its More menu open by its offset, so the menu stays on its anchor", () => {
      const second: Project = { ...project, id: "q", path: "D:/q", name: "q" };
      const more: Partial<Parameters<typeof RailTree>[0]> = { projects: { state: "ready", projects: [project, second] }, workspaces: { w: { project_id: "p" }, x: { project_id: "q" } }, initialMenu: "q", onSetTrust: () => {} };
      const below = session("c", "Below", "2026-11-06T07:00:00Z", undefined, "x");
      const { container, rerender } = render(rail([newer, below], undefined, more));
      expect(container.querySelector(".rail-heading .menu")).not.toBeNull();
      rerender(rail([older, newer, below], undefined, more));
      expect(slid.filter((s) => s.slide?.includes("q")).map((s) => s.keyframes)).toEqual([[{ top: "-10px" }, { top: "0" }]]);
      // `top` moves only what is positioned.
      expect(readFileSync(join(import.meta.dirname, "RailTree.css"), "utf8")).toMatch(/\.rail-heading:has\(\.menu\) \{\s*position: relative;/);
    });

    it("slides untitled tiles when a corrected date created swaps their tie under Name", () => {
      const { rerender } = render(sorted([{ ...older, title: "" }, { ...newer, title: "" }], "name"));
      rerender(sorted([{ ...older, title: "", created_at: "2026-11-06T10:00:00Z" }, { ...newer, title: "" }], "name"));
      expect(slid).toEqual(swapped);
    });

    it("draws tiles coming back after Core was lost in place", () => {
      const { rerender } = render(sorted([older, newer], "last_activity"));
      rerender(rail([], undefined, { sortBy: "last_activity", sessions: { state: "loading" } }));
      rerender(sorted([ended, newer], "last_activity"));
      expect(slid).toEqual([]);
    });

    it("keeps keyboard focus on a tile another session's move makes React put back in the page", () => {
      const first = session("x", "First", "2026-11-06T09:00:00Z");
      const second = session("y", "Second", "2026-11-06T08:00:00Z");
      const third = session("z", "Third", "2026-11-06T07:00:00Z");
      const { container, rerender } = render(sorted([first, second, third], "last_activity"));
      const order = () => [...container.querySelectorAll<HTMLElement>("[data-session-id]")].map((el) => el.dataset.sessionId);
      expect(order()).toEqual(["x", "y", "z"]);
      const tile = container.querySelector<HTMLElement>('[data-session-id="x"] .session');
      tile?.focus();
      const item = container.querySelector('[data-session-id="x"]');
      // z comes first, so React keeps z's element where it is and moves x's and y's after it.
      rerender(sorted([first, second, { ...third, last_activity_at: "2026-11-06T10:00:00Z" }], "last_activity"));
      expect(order()).toEqual(["z", "x", "y"]);
      expect(container.querySelector('[data-session-id="x"]')).toBe(item);
      expect(document.activeElement).toBe(tile);
    });

    it("takes the new places at once with reduced motion on", () => {
      reduced = true;
      const { rerender } = render(sorted([older, newer], "last_activity"));
      rerender(sorted([ended, newer], "last_activity"));
      expect(slid).toEqual([]);
    });
  });

  it("appears in place with reduced motion on", () => {
    reduced = true;
    const { container, rerender } = render(rail([older]));
    rerender(rail([older, newer]));
    expect(slid).toEqual([]);
    // Measured and put back: nothing is left hidden.
    expect([...container.querySelectorAll<HTMLElement>("[data-slide]")].every((el) => el.style.display === "")).toBe(true);
  });
});

// What leaves the rail fades out where it sat, decided from the commit that took it away (DESIGN.md: nothing pops
// in; things leave the same way they come in, and at once with reduced motion).
describe("what leaves the rail as it rearranges", () => {
  const runs: { el: HTMLElement; slide: string | undefined; keyframes: Keyframe[] }[] = [];
  let reduced = false;
  beforeEach(() => {
    runs.length = 0;
    reduced = false;
    document.documentElement.style.setProperty("--motion-settle", "260ms");
    document.documentElement.style.setProperty("--motion-ease-in-out", "ease-in-out");
    window.matchMedia = ((query: string) => ({ matches: reduced && query.includes("reduce") })) as never;
    // jsdom lays nothing out: each marked element sits at its order among those marked, 10 apart.
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return [...document.querySelectorAll<HTMLElement>("[data-slide]")].indexOf(this) * 10;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(10);
    HTMLElement.prototype.animate = function (this: HTMLElement, keyframes: Keyframe[]) {
      runs.push({ el: this, slide: this.dataset.slide, keyframes });
      // Never finishes, so a faded element stays on the page to be found.
      return { finished: new Promise(() => {}) } as unknown as Animation;
    } as never;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
    delete (window as { matchMedia?: unknown }).matchMedia;
    document.documentElement.removeAttribute("style");
  });

  const out = [{ opacity: 1 }, { opacity: 0 }];
  const fadeIn = [{ opacity: 0 }, { opacity: 1 }];
  /** What an element shows: a heading's name, or a tile's text. */
  const named = (el: Element) => (el.querySelector(".rail-heading-name") ?? el).textContent;
  /** What each element that faded out shows, in order. */
  const fadedOut = () => runs.filter((r) => JSON.stringify(r.keyframes) === JSON.stringify(out)).map((r) => named(r.el));
  const fadedIn = () => runs.filter((r) => JSON.stringify(r.keyframes) === JSON.stringify(fadeIn)).map((r) => r.slide);
  /** What fades out on the page: each element put back with `data-leaving`. */
  const ghosts = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[data-leaving]")].map(named);

  // Local times, as the date groups count from the local date of now.
  const now = new Date(2026, 10, 6, 12);
  const today = new Date(2026, 10, 6, 9).toISOString();
  const lastMonth = new Date(2026, 9, 1, 9).toISOString();
  const byDate = (sessions: Session[], more: Partial<Parameters<typeof RailTree>[0]> = {}) => rail(sessions, undefined, { groupBy: "date", now, ...more });

  it("fades out each project heading and fades in each date heading as the rail regroups by date", () => {
    const fix = session("a", "Fix", today);
    const { container, rerender } = render(rail([fix], undefined, { now }));
    rerender(byDate([fix]));
    expect(fadedOut()).toEqual(["p"]);
    expect(fadedIn()).toContain("heading:today");
    expect(ghosts(container)).toEqual(["p"]);
  });

  it("fades out a group's heading when pinning its last session empties it", () => {
    const fix = session("a", "Fix", today);
    const old = session("b", "Old", lastMonth);
    const { container, rerender } = render(byDate([fix, old], { moving: {} }));
    rerender(byDate([fix, old], { moving: { a: { state: "sending", change: "pin" } } }));
    expect(runs).toEqual([]);
    // Core has the pin: the tile moves to Pinned, and Today has nothing left.
    rerender(byDate([{ ...fix, pinned: true }, old], { moving: {} }));
    expect(fadedOut()).toEqual(["Today"]);
    expect(ghosts(container)).toEqual(["Today"]);
    expect(runs.some((r) => r.slide === "session:a" && JSON.stringify(r.keyframes) !== JSON.stringify(out))).toBe(true);
  });

  it("never brings back a session archived while a pin saves", () => {
    const fix = session("a", "Fix", today);
    const gone = session("c", "Gone", today);
    const old = session("b", "Old", lastMonth);
    const { container, rerender } = render(byDate([fix, gone, old], { moving: {} }));
    rerender(byDate([fix, gone, old], { moving: { a: { state: "sending", change: "pin" } } }));
    // Archived while the pin saves: showing active sessions, its tile goes.
    rerender(byDate([fix, { ...gone, archived: true }, old], { moving: { a: { state: "sending", change: "pin" } } }));
    expect(container.querySelector('[data-session-id="c"]')).toBeNull();
    // Its own commit faded it out, once.
    expect(fadedOut()).toEqual(["Gone"]);
    runs.length = 0;
    rerender(byDate([{ ...fix, pinned: true }, { ...gone, archived: true }, old], { moving: {} }));
    // Only what the pin's own commit took away fades: Today's heading, never the archived tile again.
    expect(fadedOut()).toEqual(["Today"]);
    expect(ghosts(container).filter((text) => text?.includes("Gone"))).toHaveLength(1);
  });

  it("fades out a tile archived while showing active sessions, where it sat, as the tiles below slide up (#480)", () => {
    const fix = session("a", "Fix", today);
    const gone = session("c", "Gone", today);
    const old = session("b", "Old", today);
    const { container, rerender } = render(byDate([fix, gone, old]));
    rerender(byDate([fix, { ...gone, archived: true }, old]));
    expect(container.querySelector('[data-session-id="c"]')).toBeNull();
    expect(fadedOut()).toEqual(["Gone"]);
    expect(ghosts(container)).toEqual(["Gone"]);
    // Old sat below Gone: it slides up from where it sat.
    expect(runs.find((r) => r.slide === "session:b")?.keyframes).toEqual([{ transform: "translateY(10px)" }, { transform: "none" }]);
  });

  it("fades out a tile unarchived while showing archived sessions, as Show archived takes it away", () => {
    const shut = { ...session("c", "Shut", today), archived: true };
    const other = { ...session("d", "Other", today), archived: true };
    const { container, rerender } = render(byDate([shut, other], { show: "archived" }));
    rerender(byDate([{ ...shut, archived: false }, other], { show: "archived" }));
    expect(fadedOut()).toEqual(["Shut"]);
    expect(ghosts(container)).toEqual(["Shut"]);
  });

  it("fades out a tile the new Show takes away, and never a folded one", () => {
    const fix = session("a", "Fix", today);
    const shut = { ...session("b", "Shut", today, undefined, "x"), archived: true };
    const second: Project = { ...project, id: "q", path: "D:/q", name: "q" };
    const more = { projects: { state: "ready" as const, projects: [project, second] }, workspaces: { w: { project_id: "p" }, x: { project_id: "q" } }, collapsed: new Set(["q"]) };
    const { container, rerender } = render(rail([fix, shut], undefined, { ...more, show: "all" }));
    rerender(rail([fix, shut], undefined, { ...more, show: "archived" }));
    // Fix leaves with its project, which has nothing archived; Shut stays, folded under q.
    expect(fadedOut()).toEqual(["p", "Fix"]);
    runs.length = 0;
    rerender(rail([fix, shut], undefined, { ...more, show: "active" }));
    // Shut leaves folded out of sight: it never shows.
    expect(fadedOut().some((text) => text?.includes("Shut"))).toBe(false);
    expect(ghosts(container).some((text) => text?.includes("Shut"))).toBe(false);
  });

  it("fades out Today's heading and fades in Yesterday's when the day turns", () => {
    const fix = session("a", "Fix", today);
    const { rerender } = render(byDate([fix]));
    rerender(byDate([fix], { now: new Date(2026, 10, 7, 0, 1) }));
    expect(fadedOut()).toEqual(["Today"]);
    expect(fadedIn()).toContain("heading:yesterday");
  });

  it("takes it all away at once with reduced motion on", () => {
    reduced = true;
    const fix = session("a", "Fix", today);
    const old = session("b", "Old", lastMonth);
    const { container, rerender } = render(byDate([fix, old]));
    rerender(byDate([{ ...fix, pinned: true }, old]));
    rerender(rail([{ ...fix, pinned: true }, old], undefined, { now }));
    expect(runs).toEqual([]);
    expect(ghosts(container)).toEqual([]);
  });
});

describe("a region of the rail that opens and closes", () => {
  const plain = HTMLElement.prototype.getBoundingClientRect;
  let runs: FakeRun[];
  beforeEach(() => {
    motionSetting(false);
    runs = fakeAnimations();
    document.documentElement.style.setProperty("--motion-settle", "260ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    // Open, a region is as tall as what it holds; closed, its stylesheet gives it no height.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const closed = this.matches(".rail-fold[data-folded]");
      return { height: closed ? 0 : 64, width: 0 } as DOMRect;
    };
  });
  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = plain;
    document.documentElement.removeAttribute("style");
    dropAnimations();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const eases = (el: Element) => runs.filter((r) => r.el === el).map((r) => [r.keyframes, r.options]);
  const settle = { duration: 260, easing: "ease-out" };
  const letGo = (el: HTMLElement) => [el.getAttribute("style"), el.dataset.easing];

  it("eases a project's tiles closed as it collapses and open as it expands, letting go once each ease ends", async () => {
    const fix = [session("a", "Fix", "2026-11-01T09:00:00Z")];
    const { container, rerender } = render(rail(fix));
    // The project's group, not the closed Pinned group above it.
    const tiles = container.querySelector<HTMLElement>("li.rail-project .rail-group-tiles")!;
    rerender(rail(fix, undefined, { collapsed: new Set(["p"]) }));
    expect(eases(tiles)).toEqual([[[{ height: "64px" }, { height: "0px" }], settle]]);
    runs.at(-1)!.animation.finish();
    await ended();
    expect(letGo(tiles)).toEqual([null, undefined]);
    rerender(rail(fix, undefined, { collapsed: new Set() }));
    expect(eases(tiles).at(-1)).toEqual([[{ height: "0px" }, { height: "64px" }], settle]);
    runs.at(-1)!.animation.finish();
    await ended();
    expect(letGo(tiles)).toEqual([null, undefined]);
  });

  it("eases a project's note open as it has something to say, and closed as it stops", async () => {
    const fix = [session("a", "Fix", "2026-11-01T09:00:00Z")];
    const { container, rerender } = render(rail(fix));
    const note = container.querySelector<HTMLElement>(".rail-project-note")!;
    rerender(rail(fix, undefined, { backendTrusts: ["p"] }));
    expect(eases(note)).toEqual([[[{ height: "0px" }, { height: "64px" }], settle]]);
    runs.at(-1)!.animation.finish();
    await ended();
    rerender(rail(fix));
    expect(eases(note).at(-1)).toEqual([[{ height: "64px" }, { height: "0px" }], settle]);
    runs.at(-1)!.animation.finish();
    await ended();
    expect(letGo(note)).toEqual([null, undefined]);
  });

  it("eases the Pinned group open as the first session is pinned and closed as the last is unpinned", async () => {
    const fix = session("a", "Fix", "2026-11-01T09:00:00Z");
    const { container, rerender } = render(rail([fix]));
    const pinned = container.querySelector<HTMLElement>(".rail-pinned")!;
    rerender(rail([{ ...fix, pinned: true }]));
    expect(eases(pinned)).toEqual([[[{ height: "0px" }, { height: "64px" }], settle]]);
    runs.filter((r) => r.el === pinned)[0]!.animation.finish();
    await ended();
    rerender(rail([fix]));
    expect(eases(pinned).at(-1)).toEqual([[{ height: "64px" }, { height: "0px" }], settle]);
    runs.filter((r) => r.el === pinned).at(-1)!.animation.finish();
    await ended();
    expect(letGo(pinned)).toEqual([null, undefined]);
  });

  it("is held at the height it had when the rail measures for its slide, so what lies below it doesn't jump", () => {
    document.documentElement.style.setProperty("--motion-ease-in-out", "ease-in-out");
    const fix = session("a", "Fix", "2026-11-01T09:00:00Z");
    const old = session("b", "Old", "2026-11-01T08:00:00Z");
    const { container, rerender } = render(rail([fix, old]));
    const pinned = container.querySelector<HTMLElement>(".rail-pinned")!;
    // The project's heading sits beneath Pinned, as far down as Pinned is tall now: the start of its ease while one
    // runs, otherwise the height its stylesheet gives it.
    const pinnedHeight = () => {
      const easing = runs.find((r) => r.el === pinned && r.state === "running");
      return easing ? parseFloat(String(easing.keyframes[0]!.height)) : pinned.hasAttribute("data-folded") ? 0 : 64;
    };
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return this.matches("li.rail-project > .rail-heading") ? pinnedHeight() : 0;
    });
    rerender(rail([{ ...fix, pinned: true }, old]));
    const heading = container.querySelector("li.rail-project > .rail-heading");
    expect(runs.filter((r) => r.el === pinned).map((r) => r.keyframes)).toEqual([[{ height: "0px" }, { height: "64px" }]]);
    expect(runs.filter((r) => r.el === heading)).toEqual([]);
  });
});

// The rail's notes (#480; DESIGN.md, Motion: Enter, Exit, Resize; RAIL.md, notes): a note arrives by fading in while
// the room it sits in eases open, and leaves the way it came, fading where it sat, out of reach and unheard, while its
// room eases closed around it; with reduced motion it comes and goes at once.
describe("a note in the rail", () => {
  let runs: FakeRun[] = [];
  let setting: ReturnType<typeof motionSetting>;
  beforeEach(() => {
    document.documentElement.style.setProperty("--motion-settle", "260ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    document.documentElement.style.setProperty("--motion-ease-in-out", "ease-in-out");
    setting = motionSetting(false);
    runs = fakeAnimations();
    // jsdom lays nothing out: a notes' room is 20 high for each note in its flow; one leaving is out of it.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const height = this.classList.contains("rail-notes") ? [...this.children].filter((note) => !note.hasAttribute("inert")).length * 20 : 0;
      return { height, width: 0, top: 0, left: 0, right: 0, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });

  const fix = session("a", "Fix", "2026-11-06T09:00:00Z");
  const settle = { duration: 260, easing: "ease-out" };
  /** The runs on one element, with their keyframes and how they play. */
  const on = (el: Element | null | undefined) => runs.filter((r) => r.el === el).map((r) => ({ keyframes: r.keyframes, direction: r.options.direction, duration: r.options.duration, easing: r.options.easing }));
  const refusal = { a: { state: "failed" as const, message: "Core said no." } };

  it("leaves a refusal beneath a tile the way it came: fading where it sat, out of reach and unheard, as its room closes, then goes", async () => {
    const { container, rerender } = render(rail([fix], undefined, { archiving: refusal }));
    const box = container.querySelector('[data-session-id="a"] .rail-notes');
    const note = box?.querySelector(".rail-note");
    expect(note?.textContent).toContain("Core said no.");
    runs.length = 0;
    rerender(rail([fix], undefined, { archiving: {} }));
    // Still drawn, out of reach and hidden from assistive technology, playing its fade back over motion-settle.
    expect(note?.isConnected).toBe(true);
    expect([note?.hasAttribute("inert"), note?.getAttribute("aria-hidden")]).toEqual([true, "true"]);
    expect(on(note)).toEqual([{ keyframes: [{ opacity: 0 }, { opacity: 1 }], direction: "reverse", ...settle }]);
    // Its room eases closed around it as it fades.
    expect(on(box)).toEqual([{ keyframes: [{ height: "20px" }, { height: "0px" }], direction: undefined, ...settle }]);
    for (const r of runs) r.animation.finish();
    await ended();
    rerender(rail([fix], undefined, { archiving: {} }));
    expect(note?.isConnected).toBe(false);
  });

  it("takes a refusal away at once with reduced motion on", () => {
    setting.turn(true);
    const { container, rerender } = render(rail([fix], undefined, { archiving: refusal }));
    rerender(rail([fix], undefined, { archiving: {} }));
    expect(container.querySelector(".rail-note")).toBeNull();
    expect(runs).toEqual([]);
  });

  it("opens the arrangement note's room as the note fades in, so what is below moves down by the ease, and closes it as it leaves", async () => {
    const problem = { kind: "save" as const, message: "disk full" };
    const { container, rerender } = render(rail([fix]));
    const box = container.querySelector(".rail-tree > .rail-notes");
    expect(box?.children).toHaveLength(0);
    rerender(rail([fix], undefined, { arrangeProblem: problem }));
    const note = box?.querySelector(".rail-note");
    expect(note?.textContent).toContain("disk full");
    expect(on(box)).toEqual([{ keyframes: [{ height: "0px" }, { height: "20px" }], direction: undefined, ...settle }]);
    for (const r of runs) r.animation.finish();
    await ended();
    runs.length = 0;
    rerender(rail([fix]));
    expect([note?.isConnected, note?.hasAttribute("inert")]).toEqual([true, true]);
    expect(on(note)).toEqual([{ keyframes: [{ opacity: 0 }, { opacity: 1 }], direction: "reverse", ...settle }]);
    expect(on(box)).toEqual([{ keyframes: [{ height: "20px" }, { height: "0px" }], direction: undefined, ...settle }]);
  });

  it("leaves a refusal to change a project's trust the way it came", () => {
    const { container, rerender } = render(rail([fix], undefined, { onSetTrust: () => {}, trusting: { p: { state: "failed", message: "Core said no." } } }));
    const note = container.querySelector(".rail-project > .rail-notes .rail-note");
    expect(note?.textContent).toContain("Core said no.");
    rerender(rail([fix], undefined, { onSetTrust: () => {}, trusting: {} }));
    expect([note?.isConnected, note?.hasAttribute("inert")]).toEqual([true, true]);
  });

  it("keeps the trust note's words drawn while it folds away, and empties only what is heard", () => {
    const sending = { p: { state: "sending" as const } };
    const { container, rerender } = render(rail([fix], undefined, { onSetTrust: () => {}, trusting: sending }));
    const words = () => container.querySelector(".rail-project-note-text")?.textContent;
    const heard = () => container.querySelector(".rail-project-note [role=status]")?.textContent;
    expect([words(), heard()]).toEqual(["Saving…", "Saving…"]);
    rerender(rail([fix], undefined, { onSetTrust: () => {}, trusting: {} }));
    expect(container.querySelector(".rail-project-note")?.hasAttribute("data-folded")).toBe(true);
    expect([words(), heard()]).toEqual(["Saving…", ""]);
  });
});

// The rail's trust question leaves the way it came (#101; DESIGN.md, Motion: Exit): back up toward its heading over
// motion-quick, with focus already on the heading's More.
describe("the rail's trust question as it closes", () => {
  beforeEach(() => {
    document.documentElement.style.setProperty("--motion-quick", "120ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    document.documentElement.style.setProperty("--space-xs", "4px");
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });
  const card = () => document.querySelector<HTMLElement>(".trust-question");
  const more = () => screen.getByRole("button", { name: "More for p" });
  const ask = () => {
    fireEvent.click(more());
    fireEvent.click(screen.getByRole("menuitem", { name: /^Trust/ }));
  };
  const open = (reduce = false) => {
    motionSetting(reduce);
    const runs = fakeAnimations();
    // A session in it, so the project has a heading (LAY-SHELL, Projects).
    render(rail([session("a", "Fix", "2026-11-06T09:00:00Z")], undefined, { projects: { state: "ready", projects: [{ ...project, trusted: false }] }, onSetTrust: () => {} }));
    ask();
    return () => runs.filter((r) => r.el.classList.contains("trust-question"));
  };
  const cancel = () => fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  it("stays, out of reach, sliding back up as it fades, then goes; focus is on More at once", async () => {
    const exits = open();
    cancel();
    expect(document.activeElement).toBe(more());
    expect([card()?.hasAttribute("inert"), card()?.getAttribute("aria-hidden")]).toEqual([true, "true"]);
    expect(exits().map((r) => [r.keyframes, r.options])).toEqual([
      [
        [{ opacity: 0, translate: "0 -4px" }, { opacity: 1, translate: "0 0" }],
        { duration: 120, easing: "ease-out", direction: "reverse", fill: "forwards" },
      ],
    ]);
    await act(async () => {
      exits()[0]!.animation.finish();
      await ended();
    });
    expect(card()).toBeNull();
  });

  it("asked again part-way, turns around with focus on Cancel", () => {
    const exits = open();
    cancel();
    const leaving = card();
    ask();
    expect(document.querySelectorAll(".trust-question")).toHaveLength(1);
    expect(card()).toBe(leaving);
    expect(exits()[0]!.playbackRate).toBe(-1);
    expect(card()?.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
  });

  it("goes at once with reduced motion", () => {
    open(true);
    cancel();
    expect(card()).toBeNull();
  });
});
