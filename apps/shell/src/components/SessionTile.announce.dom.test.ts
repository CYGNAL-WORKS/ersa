// @vitest-environment jsdom
// What a tile tells assistive technology beyond its colours and weights (issue #482): an unseen session, and a fork on
// its way (LAY-SHELL, Unseen; docs/design/RAIL.md, A tile). A layout brief, so no requirement IDs.

import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { Session } from "../protocol/core-api.gen";
import { SessionTile } from "./SessionTile";

const session = (unseen: boolean, archived = false): Session => ({
  id: "s1",
  workspace_id: "w",
  host_id: "local",
  backend: "claude-code",
  permission_mode: "default",
  title: "Fix the build",
  state: "idle",
  created_at: "2026-11-01T09:00:00Z",
  archived,
  pinned: false,
  unseen,
  tile: { state: "idle", pending: [] },
});

const element = (props: { unseen?: boolean; active?: boolean; forking?: boolean; archived?: boolean }) =>
  createElement(SessionTile, { session: session(props.unseen ?? false, props.archived), active: props.active ?? false, forking: props.forking, onSelect: () => {}, actions: {} });

afterEach(cleanup);

describe("an unseen tile", () => {
  it("says so in its name, not by its title's weight alone", () => {
    render(element({ unseen: true }));
    expect(screen.getByRole("button", { name: /Fix the build\s*Unread/ })).toBeTruthy();
  });

  it("says so on an archived tile too, whose title reads as an unseen one's", () => {
    render(element({ unseen: true, archived: true }));
    expect(screen.getByRole("button", { name: /Fix the build\s*Unread/ })).toBeTruthy();
  });

  it("says nothing of it when the session is seen, or is the active one", () => {
    const { rerender } = render(element({ unseen: false }));
    expect(screen.getByRole("button", { name: /Fix the build/ }).textContent).not.toContain("Unread");
    rerender(element({ unseen: true, active: true }));
    expect(screen.getByRole("button", { name: /Fix the build/ }).textContent).not.toContain("Unread");
  });
});

describe("a fork on its way", () => {
  it("is announced from a status region that is there before it, outside the tile's button", () => {
    const { container, rerender } = render(element({}));
    const status = container.querySelector<HTMLElement>('[role="status"]');
    expect(status).not.toBeNull();
    expect(status?.textContent).toBe("");
    // A control's children are not live regions, so the region sits beside the tile's button.
    expect(screen.getByRole("button", { name: /Fix the build/ }).contains(status)).toBe(false);
    rerender(element({ forking: true }));
    // The same element, so the change is announced rather than a new region appearing with its words.
    expect(container.querySelector('[role="status"]')).toBe(status);
    expect(status?.textContent).toBe("Forking…");
    rerender(element({ forking: false }));
    expect(status?.textContent).toBe("");
    // A session still starting says "Starting" on line two, which is no fork.
    rerender(createElement(SessionTile, { session: { ...session(false), state: "starting", tile: { state: "starting", pending: [] } }, active: false, forking: true, onSelect: () => {}, actions: {} }));
    expect(status?.textContent).toBe("");
  });
});
