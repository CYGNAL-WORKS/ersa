// @vitest-environment jsdom
// Detach to top level and a starting session's line moved to a section, in the window against a fake Core
// (FLOW-ORGANIZE-SESSIONS, step 11; Detaching a session that started others; Moving a starting session to a section).

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./App";
import type { Attachment, CoreClient, Method } from "./core/client";
import type { CoreHelloResult, Section, Session, Workspace } from "./protocol/core-api.gen";

afterEach(cleanup);

const hello: CoreHelloResult = {
  core_version: "0.1.0",
  api_version: 1,
  event_projection_version: 1,
  host: { id: "local", name: "devbox", platform: "windows" },
  capabilities: [],
};

const workspaces: Workspace[] = [{ id: "w1", project_id: "alpha", kind: "isolated", path: "D:/ws/alpha-1", vcs_ref: "ersa/fix", state: "ready" }];

const session = (id: string, title: string, created_at: string, more: Partial<Session> = {}): Session => ({
  id,
  title,
  workspace_id: "w1",
  host_id: "local",
  backend: "claude-code",
  permission_mode: "default",
  state: "idle",
  created_at,
  archived: false,
  pinned: false,
  unseen: false,
  tile: { state: "idle", pending: [] },
  ...more,
});

const madeSections: Section[] = [{ id: "work", name: "Work", created_at: "2026-11-01T09:00:00Z" }];

// "Plan the release" started "Write the changelog", which started "Check the installer": one level, so both sit
// beneath the first. "Tidy the docs" started none.
const line = [
  session("lead", "Plan the release", "2026-11-01T09:00:00Z"),
  session("middle", "Write the changelog", "2026-11-01T09:10:00Z", { started_by: "lead", backend_session_id: "b-middle" }),
  session("last", "Check the installer", "2026-11-01T09:20:00Z", { started_by: "middle" }),
  session("own", "Tidy the docs", "2026-11-01T08:00:00Z", { backend_session_id: "b-own" }),
];

type Answers = Partial<Record<Method, (params: never) => unknown>>;
type ArrangeParams = { id: string; pinned?: boolean; section_id?: string | null; started_by?: null };

// Core keeps each session's pin, section and starting session, and answers with the session as session.list lists it.
// `hold`, given, answers an arrange only once the promise it returns for those params settles.
function fakeCore(more: Answers = {}, start: { sessions?: Session[]; groupBy?: string; hold?: (params: ArrangeParams) => Promise<void> | undefined } = {}) {
  let sessions = start.sessions ?? line;
  const calls: { method: Method; params: unknown }[] = [];
  const answers: Answers = {
    "core.status": () => ({ sessions_running: 0, sessions_waiting: 0, uptime_s: 1, db_path: "x" }),
    "project.list": () => [{ id: "alpha", host_id: "local", path: "D:/code/alpha", name: "alpha", vcs: "git", trusted: true }],
    "session.list": () => sessions,
    "section.list": () => madeSections,
    "workspace.list": () => workspaces,
    "backend.list": () => [],
    "settings.get": () => ({ rail: { group_by: start.groupBy ?? "project" } }),
    "settings.set": () => ({}),
    "session.subscribe": () => ({ view: "v1", last_seq: 0 }),
    "session.unsubscribe": () => ({}),
    "session.arrange": (params: ArrangeParams) => {
      const held = start.hold?.(params);
      return held ? held.then(() => arrange(params)) : arrange(params);
    },
    ...more,
  };
  const arrange = (params: ArrangeParams) => {
    sessions = sessions.map((s) => {
      if (s.id !== params.id) return s;
      const { section_id, started_by, ...rest } = s;
      const section = params.section_id === undefined ? section_id : (params.section_id ?? undefined);
      const starter = params.started_by === null ? undefined : started_by;
      return { ...rest, pinned: params.pinned ?? s.pinned, ...(section ? { section_id: section } : {}), ...(starter ? { started_by: starter } : {}) };
    });
    return sessions.find((s) => s.id === params.id);
  };
  const client: CoreClient = {
    attach: () => Promise.resolve<Attachment>({ how: "attached", hello }),
    call: (method, params) => {
      calls.push({ method, params });
      const answer = answers[method];
      if (!answer) return Promise.reject({ kind: "unavailable", message: `no answer for ${method}` }) as never;
      return new Promise((resolve, reject) => {
        try {
          resolve(answer(params as never));
        } catch (error) {
          reject(error);
        }
      }) as never;
    },
  };
  return { client, calls };
}

const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));
const rail = () => screen.getByRole("navigation", { name: "Rail" });
const tileOf = (title: string) => [...rail().querySelectorAll<HTMLElement>(".session")].find((el) => el.querySelector(".session-title")?.textContent === title)!;
const arranges = (core: ReturnType<typeof fakeCore>) => core.calls.filter((c) => c.method === "session.arrange").map((c) => c.params);
// The tile a session's tile sits beneath, by title, or undefined when it sits in its own place.
const beneath = (title: string) => {
  const frame = tileOf(title).closest(".rail-started");
  return frame?.previousElementSibling?.querySelector(".session-title")?.textContent ?? undefined;
};
// Each heading after the Pinned group, with its top tiles' titles.
const groups = () =>
  [...rail().querySelectorAll<HTMLElement>(".rail-projects > .rail-project")].map((group) => [
    group.querySelector(".rail-heading-name")?.textContent,
    [...group.querySelectorAll(".rail-tiles:not(.rail-started-tiles) > li:not(.rail-started) .session-title")].map((el) => el.textContent),
  ]);

async function start(more: Answers = {}, lists: Parameters<typeof fakeCore>[1] = {}) {
  const core = fakeCore(more, lists);
  render(createElement(App, { client: core.client }));
  await settle();
  await settle();
  return core;
}

function openMenu(title: string, scope: HTMLElement = tileOf(title).closest("li")!) {
  const more = within(scope).getByRole("button", { name: `More for ${title}` });
  more.focus();
  // A click the keyboard made, as Enter on the focused button gives.
  fireEvent.click(more, { detail: 0 });
  return screen.getByRole("menu", { name: `More for ${title}` });
}
const itemsOf = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLElement>(":scope > [role^=menuitem], [role=menuitem], [role=menuitemradio]")].filter((el) => el.closest("[role=menu]") === menu).map((el) => el.textContent);

async function detach(title: string) {
  fireEvent.click(within(openMenu(title)).getByRole("menuitem", { name: "Detach to top level" }));
  await settle();
  await settle();
}

describe("Detach to top level", () => {
  // verifies: FLOW-ORGANIZE-SESSIONS-R46
  it("is offered after Move to section on a started session only", async () => {
    await start();
    const items = itemsOf(openMenu("Write the changelog"));
    expect(items.slice(items.indexOf("Move to section"), items.indexOf("Move to section") + 3)).toEqual(["Move to section", "Detach to top level", "Copy session ID"]);
    fireEvent.keyDown(screen.getByRole("menu", { name: "More for Write the changelog" }), { key: "Escape" });
    await settle();
    // A started session sitting beneath another started session's line offers it too.
    expect(itemsOf(openMenu("Check the installer"))).toContain("Detach to top level");
    fireEvent.keyDown(screen.getByRole("menu", { name: "More for Check the installer" }), { key: "Escape" });
    await settle();
    // Not on a session that started others, nor on one with no starting session.
    expect(itemsOf(openMenu("Plan the release"))).not.toContain("Detach to top level");
    fireEvent.keyDown(screen.getByRole("menu", { name: "More for Plan the release" }), { key: "Escape" });
    await settle();
    expect(itemsOf(openMenu("Tidy the docs"))).not.toContain("Detach to top level");
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R46
  it("is not offered on a session Core lists as started by itself", async () => {
    await start({}, { sessions: [session("self", "Loop on itself", "2026-11-01T09:00:00Z", { started_by: "self" })] });
    expect(itemsOf(openMenu("Loop on itself"))).not.toContain("Detach to top level");
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R46
  // verifies: FLOW-ORGANIZE-SESSIONS-R47
  it("stores it in Core, and the tile takes its own place with focus, its own started session beneath it", async () => {
    const core = await start();
    expect(beneath("Write the changelog")).toBe("Plan the release");
    expect(beneath("Check the installer")).toBe("Plan the release");
    await detach("Write the changelog");
    expect(arranges(core)).toEqual([{ id: "middle", started_by: null }]);
    // Its own place in its group, as a session the user started, and focus follows it there (RAIL.md, Menus).
    expect(beneath("Write the changelog")).toBeUndefined();
    // Newest first, by date created.
    expect(groups()).toEqual([["alpha", ["Write the changelog", "Plan the release", "Tidy the docs"]]]);
    expect(document.activeElement).toBe(tileOf("Write the changelog"));
    // The session it started keeps it as its starting session, so its tile is beneath it now (R47).
    expect(beneath("Check the installer")).toBe("Write the changelog");
    expect(within(tileOf("Write the changelog").closest("li")!).getByRole("button", { name: "1 started session" })).toBeTruthy();
    expect(within(tileOf("Plan the release").closest("li")!).queryByRole("button", { name: /started session/ })).toBeNull();
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R46
  it("follows the tile to its group's heading when that group is collapsed", async () => {
    // Grouped by date, a started session sits in its starting session's group; detached, it goes to its own.
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const sessions = [
      session("lead", "Plan the release", yesterday.toISOString()),
      session("middle", "Write the changelog", now.toISOString(), { started_by: "lead" }),
    ];
    await start({ "settings.get": () => ({ rail: { group_by: "date", collapsed: { date: ["today"] } } }) }, { sessions });
    expect(beneath("Write the changelog")).toBe("Plan the release");
    await detach("Write the changelog");
    const heading = [...rail().querySelectorAll<HTMLElement>(".rail-heading-toggle")].find((el) => el.textContent?.includes("Today"));
    expect(document.activeElement).toBe(heading);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R15
  // verifies: FLOW-ORGANIZE-SESSIONS-R46
  it("leaves the tile beneath and says why when Core refuses", async () => {
    await start({
      "session.arrange": () => {
        throw { kind: "unavailable", message: "the database is locked" };
      },
    });
    await detach("Write the changelog");
    expect(beneath("Write the changelog")).toBe("Plan the release");
    expect(rail().textContent).toContain("Ersa can't detach this session.");
    expect(rail().textContent).toContain("the database is locked");
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R46
  it("is in a row's menu on the sessions page, and the row stays", async () => {
    const core = await start();
    fireEvent.click(within(rail()).getByRole("button", { name: "Arrange sessions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "View all" }));
    await settle();
    const page = document.querySelector<HTMLElement>(".sessions-page")!;
    const row = [...page.querySelectorAll<HTMLElement>(".sessions-page-row")].find((el) => el.textContent?.includes("Write the changelog"))!;
    const menu = openMenu("Write the changelog", row);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Detach to top level" }));
    await settle();
    await settle();
    expect(arranges(core)).toEqual([{ id: "middle", started_by: null }]);
    expect(page.textContent).toContain("Write the changelog");
    expect(beneath("Write the changelog")).toBeUndefined();
  });
});

describe("Move to section on a starting session", () => {
  async function moveTo(title: string, item: string) {
    fireEvent.click(within(openMenu(title)).getByRole("menuitem", { name: "Move to section" }));
    fireEvent.click(within(screen.getByRole("menu", { name: "Move to section" })).getByRole("menuitemradio", { name: item }));
    await settle();
    await settle();
  }

  // verifies: FLOW-ORGANIZE-SESSIONS-R50
  it("moves the sessions whose tiles are beneath it to that section, so the line is not split", async () => {
    const core = await start({}, { groupBy: "section" });
    expect(groups()).toEqual([
      ["Work", []],
      ["No section", ["Plan the release", "Tidy the docs"]],
    ]);
    await moveTo("Plan the release", "Work");
    // Its own move first, then each beneath it.
    expect(arranges(core)).toEqual([
      { id: "lead", section_id: "work" },
      { id: "middle", section_id: "work" },
      { id: "last", section_id: "work" },
    ]);
    expect(groups()).toEqual([
      ["Work", ["Plan the release"]],
      ["No section", ["Tidy the docs"]],
    ]);
    expect(beneath("Write the changelog")).toBe("Plan the release");
    expect(beneath("Check the installer")).toBe("Plan the release");
    expect(document.activeElement).toBe(tileOf("Plan the release"));

    // Back to No section, which counts as one: the line goes too.
    await moveTo("Plan the release", "No section");
    expect(arranges(core).slice(3)).toEqual([
      { id: "lead", section_id: null },
      { id: "middle", section_id: null },
      { id: "last", section_id: null },
    ]);
    expect(beneath("Check the installer")).toBe("Plan the release");
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R22
  // verifies: FLOW-ORGANIZE-SESSIONS-R50
  it("unpins each session it moves into a section, the line following a pinned starting session", async () => {
    const pinned = line.map((s) => (s.id === "lead" || s.id === "middle" ? { ...s, pinned: true } : s));
    const core = await start({}, { sessions: pinned, groupBy: "section" });
    await moveTo("Plan the release", "Work");
    expect(arranges(core)).toEqual([
      { id: "lead", section_id: "work", pinned: false },
      { id: "middle", section_id: "work", pinned: false },
      { id: "last", section_id: "work" },
    ]);
    expect(beneath("Check the installer")).toBe("Plan the release");
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R50
  it("asks for theirs only once Core has its move, and shows none of the moves until Core has answered them all", async () => {
    // Core holds its answer for the starting session's move, then for the last of the line's.
    const gates = new Map<string, () => void>();
    const hold = (params: ArrangeParams) => (params.id === "lead" || params.id === "last" ? new Promise<void>((go) => gates.set(params.id, go)) : undefined);
    const core = await start({}, { groupBy: "section", hold });
    await moveTo("Plan the release", "Work");
    // Only its own move is asked for while Core holds it, and nothing has moved.
    expect(arranges(core)).toEqual([{ id: "lead", section_id: "work" }]);
    expect(groups()[1]).toEqual(["No section", ["Plan the release", "Tidy the docs"]]);
    await act(async () => gates.get("lead")!());
    await settle();
    // Core has it: theirs are asked for, and while one answer is held back still nothing in the line has moved.
    expect(arranges(core)).toEqual([
      { id: "lead", section_id: "work" },
      { id: "middle", section_id: "work" },
      { id: "last", section_id: "work" },
    ]);
    expect(groups()).toEqual([
      ["Work", []],
      ["No section", ["Plan the release", "Tidy the docs"]],
    ]);
    expect(beneath("Write the changelog")).toBe("Plan the release");
    await act(async () => gates.get("last")!());
    await settle();
    await settle();
    expect(groups()).toEqual([
      ["Work", ["Plan the release"]],
      ["No section", ["Tidy the docs"]],
    ]);
    expect(beneath("Write the changelog")).toBe("Plan the release");
    expect(beneath("Check the installer")).toBe("Plan the release");
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R50
  it("leaves out a session beneath it that the move would not change", async () => {
    // Grouped by project, a session the user put in Work still sits beneath its starting session's tile.
    const placed = line.map((s) => (s.id === "last" ? { ...s, section_id: "work" } : s));
    const core = await start({}, { sessions: placed });
    expect(beneath("Check the installer")).toBe("Plan the release");
    await moveTo("Plan the release", "Work");
    expect(arranges(core)).toEqual([
      { id: "lead", section_id: "work" },
      { id: "middle", section_id: "work" },
    ]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R15
  // verifies: FLOW-ORGANIZE-SESSIONS-R51
  it("asks for none of theirs when Core refuses the starting session's move", async () => {
    const core = await start(
      {
        "session.arrange": () => {
          throw { kind: "unavailable", message: "the database is locked" };
        },
      },
      { groupBy: "section" },
    );
    await moveTo("Plan the release", "Work");
    expect(arranges(core)).toEqual([{ id: "lead", section_id: "work" }]);
    expect(groups()[1]).toEqual(["No section", ["Plan the release", "Tidy the docs"]]);
    expect(beneath("Write the changelog")).toBe("Plan the release");
    expect(rail().textContent).toContain("Ersa can't move this session.");
  });
});
