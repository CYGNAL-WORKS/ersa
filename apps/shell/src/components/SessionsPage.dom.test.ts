// @vitest-environment jsdom
// Where keyboard focus goes when every row leaves at once.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Session } from "../protocol/core-api.gen";
import { type FakeRun, dropAnimations, fakeAnimations, motionSetting } from "../theme/motion/testing";
import { SessionsPage } from "./SessionsPage";

afterEach(cleanup);

const session: Session = {
  id: "s1",
  title: "Fix the build",
  workspace_id: "w1",
  host_id: "local",
  backend: "claude-code",
  permission_mode: "default",
  state: "idle",
  created_at: "2026-11-01T09:00:00Z",
  archived: false,
  pinned: false,
  unseen: false,
  tile: { state: "idle", pending: [] },
};

const page = (more: Partial<Parameters<typeof SessionsPage>[0]>) =>
  createElement(SessionsPage, { sessions: { state: "ready", sessions: [session] }, workspaces: {}, onOpen: () => {}, onNewSession: () => {}, ...more });

const focusRow = () => document.querySelector<HTMLElement>(".sessions-page-row .session")?.focus();

describe("focus when every row leaves", () => {
  it("goes to New session while it is available", () => {
    const { rerender } = render(page({}));
    focusRow();
    rerender(page({ sessions: { state: "ready", sessions: [] } }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "New session" }));
  });

  it("goes to the chosen tab when Ersa loses Core and New session is unavailable", () => {
    const { rerender } = render(page({}));
    focusRow();
    rerender(page({ sessions: { state: "unavailable" }, offline: true }));
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Active" }));
  });

  // The rail's rule (docs/design/RAIL.md), shared with the rail: a press on something that takes no focus gives focus
  // to the user, and a row leaving later takes nothing back.
  it("takes nothing back once the user pressed somewhere that takes no focus", async () => {
    const { rerender } = render(page({}));
    focusRow();
    fireEvent.pointerDown(document.body);
    (document.activeElement as HTMLElement | null)?.blur();
    await act(() => Promise.resolve());
    rerender(page({ sessions: { state: "ready", sessions: [] } }));
    expect(document.activeElement).toBe(document.body);
  });
});

// A row's project name, read after the row is drawn, comes in as a note does (#480; DESIGN.md, Motion: Enter and
// Resize): it fades in while its width eases open from nothing, its gap held inside it, so the mark beside it moves
// aside by the ease rather than jumping. Read before the row is drawn, it is simply there.
describe("a row's project name", () => {
  let runs: FakeRun[] = [];
  let setting: ReturnType<typeof motionSetting>;
  beforeEach(() => {
    document.documentElement.style.setProperty("--motion-settle", "260ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    setting = motionSetting(false);
    runs = fakeAnimations();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const width = this.classList.contains("sessions-page-project") ? 60 : 0;
      return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });

  const projects: Project[] = [{ id: "p", host_id: "local", path: "D:/ersa", name: "ersa", vcs: "git", trusted: true }];
  const read = { workspaces: { w1: { project_id: "p" } }, projects };
  const name = () => document.querySelector<HTMLElement>(".sessions-page-project");

  it("fades in and eases its width open from nothing once its workspace is read", () => {
    const { rerender } = render(page({ projects }));
    expect(name()).toBeNull();
    rerender(page(read));
    expect(name()?.textContent).toBe("ersa");
    expect(name()?.hasAttribute("data-arriving")).toBe(true);
    expect(runs.map((r) => [r.el, r.keyframes, r.options])).toEqual([[name(), [{ width: "0px" }, { width: "60px" }], { duration: 260, easing: "ease-out" }]]);
  });

  it("holds its gap in what it holds, so the box that eases can close to nothing", () => {
    // The eased box takes no padding: one would hold it open by its width, and the gap after it would come at once.
    const css = readFileSync(join(__dirname, "SessionsPage.css"), "utf8");
    const rule = (selector: string) => {
      const at = css.indexOf(`
${selector} {`);
      return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
    };
    expect(rule(".sessions-page-project")).not.toMatch(/padding/);
    expect(rule(".sessions-page-project")).toMatch(/margin-inline-start: calc\(-1 \* var\(--space-sm\)\)/);
    expect(rule(".sessions-page-project-name")).toMatch(/padding-inline-start: var\(--space-sm\)/);
    render(page(read));
    expect(name()?.querySelector(".sessions-page-project-name")?.textContent).toBe("ersa");
  });

  it("is simply there when read before the row is drawn", () => {
    render(page(read));
    expect(name()?.textContent).toBe("ersa");
    expect(name()?.hasAttribute("data-arriving")).toBe(false);
    expect(runs).toEqual([]);
  });

  it("comes at once with reduced motion on", () => {
    setting.turn(true);
    const { rerender } = render(page({ projects }));
    rerender(page(read));
    expect(name()?.textContent).toBe("ersa");
    expect(runs).toEqual([]);
  });
});
