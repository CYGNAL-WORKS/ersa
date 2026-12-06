// @vitest-environment jsdom
// The rail with a shelf, in a DOM, driven by keyboard and pointer: where focus lands as the shelf opens, closes, and
// is answered (FLOW-APPROVE-PERMISSION, Opening and closing).

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropAnimations, ended, fakeAnimations, motionSetting } from "../theme/motion/testing";
import type { PermissionRequested } from "../protocol/agent-events.gen";
import type { Session } from "../protocol/core-api.gen";
import { shelfAfter } from "../session/shelf";
import { RailTree } from "./RailTree";
import { Shelf } from "./Shelf";

const request: PermissionRequested = {
  type: "permission.requested",
  request_id: "r1",
  tool_use_id: "t1",
  tool_name: "Write",
  input: { file_path: "notes.txt" },
  suggestions: [],
  flags: { default_to_no: false, suppress_always_allow: false, requires_user_interaction: false, classifier_approvable: false },
};

const session = (id: string, title: string, created_at: string, pending: Session["tile"]["pending"]): Session => ({
  id,
  title,
  workspace_id: "w",
  host_id: "local",
  backend: "claude-code",
  model: "opus",
  effort: "medium",
  permission_mode: "default",
  state: pending.length > 0 ? "waiting_user" : "idle",
  created_at,
  archived: false,
  pinned: false,
  unseen: false,
  tile: { state: pending.length > 0 ? "waiting_user" : "idle", pending },
});

const waiting = session("a", "Write the notes", "2026-11-06T09:00:00Z", [{ kind: "permission", request_id: "r1" }]);
const active = session("b", "Fix the build", "2026-11-06T10:00:00Z", []);

/** What the rail's owner holds: the sessions, and which shelf is open, changed as the window changes it. */
let list: (sessions: Session[]) => void = () => {};
const decided: string[] = [];
/** The open shelf's tone, as the window gives it. */
let tone: "accent" | "caution" = "caution";

function Rail() {
  const [sessions, setSessions] = useState([waiting, active]);
  const [open, setOpen] = useState<string>();
  list = setSessions;
  useEffect(() => setOpen((o) => shelfAfter(o, { type: "sessions", sessions, activeId: "b" })), [sessions]);
  return createElement(
    "div",
    null,
    createElement(RailTree, {
      projects: { state: "ready", projects: [{ id: "p", host_id: "local", path: "D:/code/p", name: "p", vcs: "git", trusted: true }] },
      sessions: { state: "ready", sessions },
      workspaces: { w: { project_id: "p" } },
      activeId: "b",
      onSelect: () => {},
      shelf: open
        ? {
            id: open,
            tone,
            render: (domId: string) =>
              createElement(Shelf, {
                id: domId,
                tile: { title: "Write the notes" },
                shows: { state: "permission", request },
                live: true,
                onDecide: (_: string, decision) => decided.push(String(decision)),
                onAnswer: () => {},
              }),
          }
        : undefined,
      onChevron: (id: string) => setOpen((o) => shelfAfter(o, { type: "chevron", id, activeId: "b" })),
      onCloseShelf: (id: string) => setOpen((o) => shelfAfter(o, { type: "close", id })),
    }),
    createElement("button", { type: "button" }, "Elsewhere"),
  );
}

const chevron = () => screen.getByRole("button", { name: "Request from Write the notes" });
const shelf = () => screen.queryByRole("dialog", { name: "Request from Write the notes" });

function openShelf() {
  render(createElement(Rail));
  chevron().focus();
  fireEvent.click(chevron());
  return shelf() as HTMLElement;
}

beforeEach(() => {
  // With reduced motion on, a closing shelf goes at once, so a closed one is gone from the page.
  window.matchMedia = ((query: string) => ({ matches: query.includes("reduce"), media: query })) as unknown as typeof window.matchMedia;
  // The open tile measures where its shelf joins it; jsdom lays nothing out.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  decided.length = 0;
  tone = "caution";
});

afterEach(() => {
  cleanup();
  dropAnimations();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("style");
});

/** Motion on, with the tokens a slide reads, and Web Animations that never end, so a closed shelf stays sliding back. */
function withMotion() {
  document.documentElement.style.setProperty("--motion-settle", "260ms");
  document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
  document.documentElement.style.setProperty("--space-md", "12px");
  motionSetting(false);
  return fakeAnimations();
}

describe("the shelf sliding back", () => {
  it("keeps its tile's tone, which its edge takes, while it slides back", () => {
    // With motion, the closed shelf stays on the page while it slides back.
    withMotion();
    tone = "accent";
    const open = openShelf();
    const tile = open.closest(".session-item") as HTMLElement;
    expect(tile.dataset.tone).toBe("accent");
    fireEvent.keyDown(open, { key: "Escape" });
    expect(open.isConnected).toBe(true);
    expect(tile.hasAttribute("data-shelf")).toBe(false);
    expect(tile.dataset.tone).toBe("accent");
  });
});

// DESIGN.md, Motion: Exit; RAIL.md, The shelf. The closed shelf leaves through the motion module's presence: it plays
// its arrive back toward its tile by space-md over motion-settle, then goes; opened again part-way it turns around;
// reduced motion, even turned on part-way, takes it at once.
describe("the shelf leaving", () => {
  it("slides back toward its tile by space-md over motion-settle, then goes", async () => {
    const runs = withMotion();
    const open = openShelf();
    fireEvent.keyDown(open, { key: "Escape" });
    const back = runs.filter((r) => r.el === open);
    expect(back.map((r) => [r.keyframes, r.options])).toEqual([
      [[{ opacity: 0, translate: "-12px 0" }, { opacity: 1, translate: "0 0" }], { duration: 260, easing: "ease-out", direction: "reverse", fill: "forwards" }],
    ]);
    await act(async () => {
      back[0]!.animation.finish();
      await ended();
    });
    expect(open.isConnected).toBe(false);
    expect(document.querySelector(".shelf-layer")).toBeNull();
  });

  it("turns around, in reach, when opened again part-way", () => {
    const runs = withMotion();
    const open = openShelf();
    fireEvent.keyDown(open, { key: "Escape" });
    fireEvent.click(chevron());
    expect(shelf()).toBe(open);
    expect(open.hasAttribute("inert")).toBe(false);
    expect(runs.find((r) => r.el === open)?.playbackRate).toBe(-1);
  });

  it("goes at once when reduced motion is turned on part-way", async () => {
    withMotion();
    const setting = motionSetting(false);
    const open = openShelf();
    fireEvent.keyDown(open, { key: "Escape" });
    await act(async () => {
      setting.turn(true);
      await ended();
    });
    expect(open.isConnected).toBe(false);
  });
});

describe("the shelf and keyboard focus", () => {
  // verifies: FLOW-APPROVE-PERMISSION-R05
  it("moves focus to the shelf itself as it opens, not to an answer", () => {
    const open = openShelf();
    expect(document.activeElement).toBe(open);
    expect(open.getAttribute("tabindex")).toBe("-1");
  });

  // verifies: FLOW-APPROVE-PERMISSION-R06
  it("closes on Escape in the shelf or on its chevron, or on its chevron again, with focus on the chevron", () => {
    const open = openShelf();
    fireEvent.keyDown(open, { key: "Escape" });
    expect(shelf()).toBeNull();
    expect(document.activeElement).toBe(chevron());
    expect(chevron().getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(chevron());
    fireEvent.keyDown(chevron(), { key: "Escape" });
    expect(shelf()).toBeNull();
    expect(document.activeElement).toBe(chevron());

    fireEvent.click(chevron());
    expect(shelf()).not.toBeNull();
    fireEvent.click(chevron());
    expect(shelf()).toBeNull();
    expect(document.activeElement).toBe(chevron());
  });

  // verifies: FLOW-APPROVE-PERMISSION-R07
  it("closes when the user chooses outside the shelf and its tile, leaving focus where they put it", () => {
    openShelf();
    // Inside the shelf, or on its tile, it stays.
    fireEvent.pointerDown(shelf() as HTMLElement);
    fireEvent.pointerDown(screen.getByRole("button", { name: /^(?!Request from).*Write the notes/ }));
    expect(shelf()).not.toBeNull();

    // A press that takes no focus closes it too, and gives focus to nothing: not back to the chevron.
    fireEvent.pointerDown(document.body);
    expect(shelf()).toBeNull();
    expect(document.activeElement).toBe(document.body);

    // A press on something that takes focus: the press itself places focus, so closing places none.
    fireEvent.click(chevron());
    fireEvent.pointerDown(screen.getByRole("button", { name: "Elsewhere" }));
    expect(shelf()).toBeNull();
    expect(document.activeElement).not.toBe(chevron());
  });

  // verifies: FLOW-APPROVE-PERMISSION-R07
  it("closes when keyboard focus leaves the shelf and its tile, and leaves focus where it went", () => {
    const open = openShelf();
    // To the tile, focus stays with them, and the shelf with it.
    const tile = screen.getByRole("button", { name: /^(?!Request from).*Write the notes/ });
    act(() => tile.focus());
    expect(shelf()).not.toBeNull();
    act(() => open.focus());
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    act(() => elsewhere.focus());
    expect(shelf()).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });

  // verifies: FLOW-APPROVE-PERMISSION-R08
  it("closes once nothing is pending, with focus from the shelf on the tile, since its chevron is gone", () => {
    openShelf();
    act(() => list([{ ...waiting, state: "running", tile: { state: "running", pending: [] } }, active]));
    expect(shelf()).toBeNull();
    expect(screen.queryByRole("button", { name: "Request from Write the notes" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^(?!Request from).*Write the notes/ }));
  });

  // verifies: FLOW-APPROVE-PERMISSION-R08
  it("leaves focus where it is when the shelf closes while focus is elsewhere", () => {
    openShelf();
    const tile = screen.getByRole("button", { name: /^(?!Request from).*Write the notes/ });
    act(() => tile.focus());
    act(() => list([{ ...waiting, state: "running", tile: { state: "running", pending: [] } }, active]));
    expect(shelf()).toBeNull();
    expect(document.activeElement).toBe(tile);
  });

  // verifies: FLOW-APPROVE-PERMISSION-R06
  it("puts focus on the chevron while the shelf slides back, out of reach", () => {
    withMotion();
    const open = openShelf();
    fireEvent.keyDown(open, { key: "Escape" });
    // Still on the page as it slides back, but no longer the open shelf.
    expect(open.isConnected).toBe(true);
    expect(open.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(chevron());
  });

  it("keeps focus in the shelf when an answer makes the answers unavailable", () => {
    const open = openShelf();
    const allow = screen.getByRole("button", { name: "Allow" });
    act(() => allow.focus());
    fireEvent.click(allow);
    expect(decided).toEqual(["allow"]);
    expect(document.activeElement).toBe(open);
    expect(shelf()).not.toBeNull();
  });
});

describe("the shelf of a tile beneath another", () => {
  // verifies: FLOW-APPROVE-PERMISSION-R07
  it("closes as the tile's count collapses the tiles beneath it, as a heading's collapse closes one", () => {
    const closed: string[] = [];
    const toggled: string[] = [];
    render(
      createElement(RailTree, {
        projects: { state: "ready", projects: [{ id: "p", host_id: "local", path: "D:/code/p", name: "p", vcs: "git", trusted: true }] },
        sessions: { state: "ready", sessions: [active, { ...waiting, started_by: "b" }] },
        workspaces: { w: { project_id: "p" } },
        activeId: "b",
        onSelect: () => {},
        shelf: { id: "a", tone: "caution", render: () => createElement("div", { className: "shelf" }) },
        onCloseShelf: (id: string) => closed.push(id),
        onToggleStarted: (id: string) => toggled.push(id),
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "1 started session" }));
    expect(closed).toEqual(["a"]);
    expect(toggled).toEqual(["b"]);
  });
});
