// @vitest-environment jsdom
// A name edited in place in the rail, a tile's title or a section's name (docs/design/RAIL.md, A tile and A group
// heading; FLOW-ORGANIZE-SESSIONS, steps 2 and 3): both fields take their rules from one place, so each is checked
// here on both. A design rule, so no requirement IDs.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project, Session } from "../protocol/core-api.gen";
import type { Sending } from "../session/follow";
import { RailTree } from "./RailTree";

const session: Session = {
  id: "s1",
  title: "Fix the build",
  workspace_id: "w",
  host_id: "local",
  backend: "claude-code",
  permission_mode: "default",
  state: "idle",
  created_at: "2026-11-01T09:00:00Z",
  archived: false,
  pinned: false,
  unseen: false,
  section_id: "sec",
  tile: { state: "idle", pending: [] },
};

const project: Project = { id: "p", host_id: "local", path: "D:/p", name: "p", vcs: "git", trusted: true };

/** The rail grouped by section, one section holding one session, with a rename of each on its way or refused as given. */
const rail = (renaming: { tile?: Sending; section?: Sending }, reset: { tile: () => void; section: () => void }) =>
  createElement(RailTree, {
    projects: { state: "ready", projects: [project] },
    workspaces: { w: { project_id: "p" } },
    sessions: { state: "ready", sessions: [session] },
    onSelect: () => {},
    groupBy: "section",
    sections: { state: "ready", sections: [{ id: "sec", name: "Builds", created_at: "2026-11-01T08:00:00Z" }] },
    onRename: async () => false,
    renaming: renaming.tile && { s1: renaming.tile },
    onRenameReset: reset.tile,
    sectionHandlers: { onRename: async () => false, renaming: renaming.section && { sec: renaming.section }, onRenameReset: reset.section },
  });

/** Opens the field from its owner's More menu and returns it. */
const owners = [
  { name: "a tile's title", more: "More for Fix the build", rename: /^Rename/, field: "Session title", text: "Fix the build", key: "tile" as const },
  { name: "a section's name", more: "More for Builds", rename: /^Rename/, field: "Section name", text: "Builds", key: "section" as const },
];

afterEach(cleanup);

describe.each(owners)("editing $name in place", (owner) => {
  const open = () => {
    fireEvent.click(screen.getByRole("button", { name: owner.more }));
    fireEvent.click(screen.getByRole("menuitem", { name: owner.rename }));
    return screen.getByRole("textbox", { name: owner.field }) as HTMLInputElement;
  };

  it("takes focus as it opens, its text selected to type over", () => {
    render(rail({}, { tile: () => {}, section: () => {} }));
    const field = open();
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, owner.text.length]);
  });

  it("names the refusal while it stands, leaves it behind as the user types again, and stays open on leaving it", () => {
    const reset = { tile: vi.fn(), section: vi.fn() };
    const { rerender } = render(rail({}, reset));
    const field = open();
    rerender(rail({ [owner.key]: { state: "failed", message: "That name is taken." } }, reset));
    const note = document.getElementById(field.getAttribute("aria-errormessage") ?? "");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(note?.textContent).toBe("That name is taken.");
    // Refused, leaving the field keeps it and the name typed.
    fireEvent.blur(field);
    expect(screen.getByRole("textbox", { name: owner.field })).toBe(field);
    reset[owner.key].mockClear();
    fireEvent.change(field, { target: { value: "Release" } });
    expect(reset[owner.key]).toHaveBeenCalledTimes(1);
  });

  it("takes no typing while the rename is on its way", () => {
    const { rerender } = render(rail({}, { tile: () => {}, section: () => {} }));
    const field = open();
    rerender(rail({ [owner.key]: { state: "sending" } }, { tile: () => {}, section: () => {} }));
    expect(field.readOnly).toBe(true);
  });
});
