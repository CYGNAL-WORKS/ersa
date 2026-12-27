// @vitest-environment jsdom
// The Resume list in the window (FLOW-RESUME-SESSION, steps 5 and 6; R34, R35, R46) against a fake Core: Resume a
// session in the title bar's File menu, what the list shows and says, and choosing a row, which brings the session in with
// `session.bring_in` and opens it. Every session here is made up.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./App";
import { titleMenuButton, titleMenuItem } from "./components/TitleMenu.testing";
import type { Attachment, CoreClient, CoreEvent, Method } from "./core/client";
import { mergePatch } from "./session/settings";
import type { BackendInfo, CoreHelloResult, OutsideSession, Session, SessionListOutsideResult, Workspace } from "./protocol/core-api.gen";

afterEach(cleanup);

const hello: CoreHelloResult = {
  core_version: "0.1.0",
  api_version: 1,
  event_projection_version: 1,
  host: { id: "local", name: "devbox", platform: "windows" },
  capabilities: [],
};

const workspaces: Workspace[] = [
  { id: "w-root", project_id: "alpha", kind: "root", path: "D:/code/alpha", vcs_ref: "main", state: "ready" },
  { id: "w-iso", project_id: "alpha", kind: "isolated", path: "D:/ws/alpha-1", vcs_ref: "ersa/faster-parser", state: "ready" },
];

const claudeCode: BackendInfo = {
  name: "claude-code",
  label: "Claude Code",
  status: "available",
  tested: { min: "2.1.0", max: "2.1.400" },
  models: [{ id: "default", label: "Default (recommended)", default: true, efforts: [] }],
  efforts: [],
  permission_modes: [{ id: "default", label: "Ask before edits", default: true }],
};

const session = (id: string, title: string, created_at: string, more: Partial<Session> = {}): Session => ({
  id,
  title,
  workspace_id: "w-root",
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

const outside = (id: string, title: string | undefined, created_at: string, last_activity_at?: string, workspace_id = "w-root"): OutsideSession => ({
  backend: "claude-code",
  backend_session_id: id,
  workspace_id,
  host_id: "local",
  ...(title === undefined ? {} : { title }),
  created_at,
  ...(last_activity_at === undefined ? {} : { last_activity_at }),
});

// b2 is the newest by last activity; b3 has none, so its creation counts, and it is older than b1's activity.
const rows = [
  outside("b1", "Sketch the release notes", "2026-10-01T09:00:00Z", "2026-10-20T09:00:00Z"),
  outside("b2", "Try a faster parser", "2026-10-02T09:00:00Z", "2026-10-25T09:00:00Z", "w-iso"),
  outside("b3", undefined, "2026-10-10T09:00:00Z"),
];

type Held<T> = { open: (answer: T) => void; fail: (error: unknown) => void };

/**
 * A Core with two sessions of Ersa's own and the given sessions to resume. `outside` answers each
 * `session.list_outside`; `bringIn` answers `session.bring_in`, or, when `hold` is set, waits until the test answers
 * through `held`. A session brought in joins `session.list`.
 */
function fakeCore({
  outsideAnswer = () => ({ sessions: rows }),
  bringIn,
  hold,
  kept = {},
}: {
  outsideAnswer?: () => SessionListOutsideResult | Promise<SessionListOutsideResult>;
  bringIn?: (params: { backend: string; backend_session_id: string; workspace_id: string }) => Session;
  hold?: boolean;
  kept?: unknown;
} = {}) {
  let settings = kept;
  const listed = [session("s1", "Fix the build", "2026-11-01T09:00:00Z"), session("s2", "Tidy the docs", "2026-11-03T09:00:00Z")];
  const calls: { method: Method; params: unknown }[] = [];
  const held: Held<Session>[] = [];
  let onEvent: (event: CoreEvent) => void = () => {};
  let attaches = 0;
  const broughtIn = (params: { backend: string; backend_session_id: string; workspace_id: string }) => {
    const made = bringIn ? bringIn(params) : session("s9", "Try a faster parser", "2026-10-02T09:00:00Z", { workspace_id: params.workspace_id });
    if (!listed.some((s) => s.id === made.id)) listed.push(made);
    return made;
  };
  const answers: Partial<Record<Method, (params: never) => unknown>> = {
    "core.status": () => ({ sessions_running: 0, sessions_waiting: 0, uptime_s: 1, db_path: "x" }),
    "project.list": () => [{ id: "alpha", host_id: "local", path: "D:/code/alpha", name: "alpha", vcs: "git", trusted: true }],
    "session.list": () => [...listed],
    "workspace.list": () => workspaces,
    "section.list": () => [],
    "backend.list": () => [claudeCode],
    "settings.get": () => settings,
    "settings.set": (params: { patch: unknown }) => {
      settings = mergePatch(settings, params.patch);
      return {};
    },
    "session.list_outside": () => outsideAnswer(),
    "session.bring_in": (params: { backend: string; backend_session_id: string; workspace_id: string }) => {
      if (!hold) return broughtIn(params);
      return new Promise((resolve, reject) => {
        held.push({ open: () => resolve(broughtIn(params)), fail: reject });
      });
    },
    "session.subscribe": () => ({ view: "v1", last_seq: 0 }),
    "session.unsubscribe": () => ({}),
  };
  const client: CoreClient = {
    attach: (listener) => {
      onEvent = listener;
      attaches++;
      return Promise.resolve<Attachment>({ how: "attached", hello });
    },
    call: (method, params) => {
      calls.push({ method, params });
      const answer = answers[method];
      if (!answer) return Promise.reject({ kind: "unavailable", message: `no answer for ${method}` }) as never;
      return new Promise((resolve) => resolve(answer(params as never))) as never;
    },
  };
  const count = (method: Method) => calls.filter((c) => c.method === method).length;
  return {
    client,
    calls,
    count,
    held,
    attaches: () => attaches,
    drop: () => act(() => onEvent({ kind: "lost", reason: "gone" })),
    emit: (event: CoreEvent) => act(() => onEvent(event)),
  };
}

const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));
const rail = () => screen.getByRole("navigation", { name: "Rail" });
const arrangeButton = () => within(rail()).getByRole("button", { name: "Arrange sessions" });
const list = () => document.querySelector<HTMLElement>(".resume-list");
const field = () => within(list()!).getByRole<HTMLInputElement>("searchbox", { name: "Search sessions to resume" });
const cancel = () => within(list()!).getByRole("button", { name: "Cancel" });
const rowButtons = () => [...list()!.querySelectorAll<HTMLButtonElement>(".resume-list-choice")];
const row = (title: string) => rowButtons().find((b) => b.textContent?.includes(title))!;
const refusedNote = (method: string) => ({ kind: "rpc", error: { code: -32000, message: `${method}: refused`, data: { kind: "permission" } } });

async function start(core: ReturnType<typeof fakeCore>) {
  render(createElement(App, { client: core.client }));
  await settle();
  await settle();
}

function arrangeItems() {
  fireEvent.click(arrangeButton());
  return [...screen.getAllByRole("menu")[0]!.querySelectorAll("li")];
}

/** View all from the arrange menu; Resume a session or Settings from the title bar's File menu. */
async function choose(item: string) {
  if (item === "View all") {
    arrangeItems();
    fireEvent.click(screen.getByRole("menuitem", { name: item }));
  } else fireEvent.click(titleMenuItem("File", item));
  await settle();
}

const openResume = () => choose("Resume a session");

describe("Resume a session in the title bar's File menu", () => {
  // verifies: FLOW-RESUME-SESSION-R46
  it("is the File menu's, and not the arrange menu's, which ends with View all", async () => {
    await start(fakeCore());
    const items = arrangeItems();
    expect(items.at(-1)?.textContent).toBe("View all");
    expect(items.map((i) => i.textContent)).not.toContain("Resume a session");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(titleMenuItem("File", "Resume a session")).toBeTruthy();
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("shows the Resume list over the session, which stays active, hidden and out of reach, with focus in the search field", async () => {
    const core = fakeCore();
    await start(core);
    expect(screen.getByRole("textbox", { name: /message/i })).toBeTruthy();
    await openResume();
    expect(within(list()!).getByRole("heading", { level: 1, name: "Resume a session" })).toBeTruthy();
    expect(document.activeElement).toBe(field());
    expect(core.count("session.list_outside")).toBe(1);
    // The composer, the session controls and the header are hidden and out of reach; the tile stays highlighted.
    expect(screen.queryByRole("textbox", { name: /message/i })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Tidy the docs" })).toBeNull();
    expect(document.querySelector("main:not([hidden]) .session-controls")).toBeNull();
    expect(document.querySelector("main[hidden]")?.hasAttribute("inert")).toBe(true);
    expect(rail().querySelector('.session[aria-current="true"]')?.textContent).toContain("Tidy the docs");
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("takes the place of the sessions page or the settings page", async () => {
    await start(fakeCore());
    await choose("View all");
    expect(document.querySelector(".sessions-page")).not.toBeNull();
    await openResume();
    expect(document.querySelector(".sessions-page")).toBeNull();
    expect(list()).not.toBeNull();
    await choose("Settings");
    expect(list()).toBeNull();
    await openResume();
    expect(document.querySelector(".settings-page")).toBeNull();
    expect(list()).not.toBeNull();
    // Behind it is the session, never the page it replaced.
    fireEvent.click(cancel());
    await settle();
    expect(document.querySelector(".settings-page")).toBeNull();
    expect(screen.getByRole("heading", { name: "Tidy the docs" })).toBeTruthy();
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("reads the list again when chosen while it shows, keeping the search text, with focus in the field", async () => {
    const core = fakeCore();
    await start(core);
    await openResume();
    fireEvent.change(field(), { target: { value: "notes" } });
    titleMenuButton().focus();
    const before = core.count("session.list_outside");
    await openResume();
    expect(core.count("session.list_outside")).toBe(before + 1);
    expect(field().value).toBe("notes");
    expect(document.activeElement).toBe(field());
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("shows what stands behind it on Cancel or on Escape with the field empty, giving focus back to the Menu button", async () => {
    await start(fakeCore());
    await openResume();
    fireEvent.click(cancel());
    await settle();
    expect(list()).toBeNull();
    expect(screen.getByRole("heading", { name: "Tidy the docs" })).toBeTruthy();
    expect(document.activeElement).toBe(titleMenuButton());

    // Behind it the new-session screen, as it was left.
    fireEvent.click(within(rail()).getAllByRole("button", { name: "New session" })[0]!);
    await settle();
    await openResume();
    fireEvent.keyDown(field(), { key: "Escape" });
    await settle();
    expect(list()).toBeNull();
    expect(document.querySelector("main:not([hidden]) .new-session")).not.toBeNull();
    expect(document.activeElement).toBe(titleMenuButton());
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("clears the search text on Escape while the field holds any, and stays", async () => {
    await start(fakeCore());
    await openResume();
    fireEvent.change(field(), { target: { value: "parser" } });
    expect(rowButtons()).toHaveLength(1);
    fireEvent.keyDown(field(), { key: "Escape" });
    await settle();
    expect(list()).not.toBeNull();
    expect(field().value).toBe("");
    expect(rowButtons()).toHaveLength(3);
    // Pressed on a row as well: anywhere in the list.
    fireEvent.change(field(), { target: { value: "parser" } });
    fireEvent.keyDown(rowButtons()[0]!, { key: "Escape" });
    await settle();
    expect(field().value).toBe("");
    expect(list()).not.toBeNull();
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("is left for a tile, New session, View all or Settings", async () => {
    await start(fakeCore());
    await openResume();
    fireEvent.click(within(rail()).getByText("Fix the build"));
    await settle();
    expect(list()).toBeNull();
    expect(screen.getByRole("heading", { name: "Fix the build" })).toBeTruthy();
    await openResume();
    fireEvent.click(within(rail()).getAllByRole("button", { name: "New session" })[0]!);
    await settle();
    expect(list()).toBeNull();
    await openResume();
    await choose("View all");
    expect(list()).toBeNull();
    expect(document.querySelector(".sessions-page")).not.toBeNull();
    await openResume();
    await choose("Settings");
    expect(list()).toBeNull();
    expect(document.querySelector(".settings-page")).not.toBeNull();
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("stays as sessions join the rail, the session list is read again and Ersa connects again", async () => {
    const core = fakeCore();
    await start(core);
    await openResume();
    const lists = core.count("session.list");
    // A tile for a session the window doesn't know makes it read the session list again.
    await core.emit({ kind: "notification", method: "session.tile", params: { session_id: "s-new", tile: { state: "idle", pending: [] }, created_at: "2026-11-04T09:00:00Z" } } as CoreEvent);
    await settle();
    await waitFor(() => expect(core.count("session.list")).toBeGreaterThan(lists));
    expect(list()).not.toBeNull();
    await core.drop();
    await waitFor(() => expect(core.attaches()).toBe(2), { timeout: 5_000 });
    await settle();
    await settle();
    expect(list()).not.toBeNull();
  });
});

describe("the Resume list", () => {
  // verifies: FLOW-RESUME-SESSION-R34
  it("lists the sessions to resume newest first by last activity, else creation, each with its icon, title, project, branch and time", async () => {
    await start(fakeCore());
    await openResume();
    const [first, second, third] = rowButtons();
    expect(rowButtons()).toHaveLength(3);
    // b2 last active on 25 October, b1 on 20 October, and b3, with no activity, made on 10 October.
    expect(first!.querySelector(".resume-list-title")?.textContent).toBe("Try a faster parser");
    expect(second!.querySelector(".resume-list-title")?.textContent).toBe("Sketch the release notes");
    // A session with no title reads as untitled.
    expect(third!.querySelector(".resume-list-title")?.textContent).toBe("Untitled session");
    // Its parts in order: the backend's icon, named; the title; the project; the branch of its isolated workspace; the time.
    const parts = [...first!.children].map((c) => c.className);
    expect(parts).toEqual(["resume-list-backend", "resume-list-title", "resume-list-facts"]);
    expect(first!.querySelector(".resume-list-backend")?.getAttribute("aria-label")).toBe("Claude Code");
    const facts = [...first!.querySelectorAll(".resume-list-facts > span:not(.resume-list-ring)")].map((f) => f.textContent);
    expect(facts).toEqual(["alpha", "ersa/faster-parser", "Oct 25, 2026"]);
    // A session in the project's own folder names no branch.
    expect([...second!.querySelectorAll(".resume-list-facts > span:not(.resume-list-ring)")].map((f) => f.textContent)).toEqual(["alpha", "Oct 20, 2026"]);
    expect([...third!.querySelectorAll(".resume-list-facts > span:not(.resume-list-ring)")].map((f) => f.textContent)).toEqual(["alpha", "Oct 10, 2026"]);
  });

  // verifies: FLOW-RESUME-SESSION-R34
  it("names a session's host when it is not local", async () => {
    await start(fakeCore({ outsideAnswer: () => ({ sessions: [{ ...rows[0]!, host_id: "devbox" }] }) }));
    await openResume();
    expect([...rowButtons()[0]!.querySelectorAll(".resume-list-facts > span:not(.resume-list-ring)")].map((f) => f.textContent)).toEqual(["alpha", "devbox", "Oct 20, 2026"]);
  });

  // verifies: FLOW-RESUME-SESSION-R34
  it("searches by title, ignoring case, and says when none matches", async () => {
    await start(fakeCore());
    await openResume();
    fireEvent.change(field(), { target: { value: "FASTER" } });
    expect(rowButtons().map((b) => b.querySelector(".resume-list-title")?.textContent)).toEqual(["Try a faster parser"]);
    fireEvent.change(field(), { target: { value: "untitled" } });
    expect(rowButtons()).toHaveLength(1);
    fireEvent.change(field(), { target: { value: "nothing like it" } });
    expect(rowButtons()).toHaveLength(0);
    expect(within(list()!).getByRole("status").textContent).toBe("No sessions match your search.");
  });

  // verifies: FLOW-RESUME-SESSION-R34
  it("says so while the sessions are being read, and says why when they can't be", async () => {
    let fail: (error: unknown) => void = () => {};
    await start(fakeCore({ outsideAnswer: () => new Promise<SessionListOutsideResult>((_, reject) => (fail = reject)) }));
    await openResume();
    expect(within(list()!).getByRole("status").textContent).toBe("Finding sessions to resume…");
    await act(async () => fail({ kind: "rpc", error: { code: -32603, message: "session.list_outside: the database is locked" } }));
    await settle();
    const problem = within(list()!).getByRole("alert");
    expect(problem.textContent).toContain("Ersa can't find sessions to resume.");
    expect(problem.textContent).toContain("the database is locked");
  });

  // verifies: FLOW-RESUME-SESSION-R34
  it("says that some sessions may be missing for an incomplete answer, keeping the rows usable", async () => {
    const core = fakeCore({ outsideAnswer: () => ({ sessions: rows.slice(0, 1), incomplete: true }) });
    await start(core);
    await openResume();
    expect(within(list()!).getByRole("status").textContent).toBe("Some sessions may be missing, because Ersa couldn't read every folder.");
    expect(rowButtons()).toHaveLength(1);
    fireEvent.click(rowButtons()[0]!);
    await settle();
    expect(core.count("session.bring_in")).toBe(1);
  });

  // verifies: FLOW-RESUME-SESSION-R34
  it("says there is nothing to resume only for an empty answer that is whole", async () => {
    let answer: SessionListOutsideResult = { sessions: [], incomplete: true };
    await start(fakeCore({ outsideAnswer: () => answer }));
    await openResume();
    const notes = () => [...list()!.querySelectorAll('[role="status"]')].map((n) => n.textContent);
    expect(notes()).toEqual(["Some sessions may be missing, because Ersa couldn't read every folder."]);
    answer = { sessions: [] };
    await openResume();
    expect(notes()).toEqual(["No sessions to resume. Sessions you run in a backend's own app in one of your projects show here."]);
  });
});

describe("choosing a row of the Resume list", () => {
  // verifies: FLOW-RESUME-SESSION-R35
  it("brings the session in and shows its transcript in place of the list, sending no session.resume", async () => {
    const core = fakeCore();
    await start(core);
    await openResume();
    fireEvent.click(row("Try a faster parser"));
    await settle();
    await settle();
    expect(core.calls.filter((c) => c.method === "session.bring_in").map((c) => c.params)).toEqual([
      { backend: "claude-code", backend_session_id: "b2", workspace_id: "w-iso" },
    ]);
    expect(list()).toBeNull();
    expect(screen.getByRole("heading", { name: "Try a faster parser" })).toBeTruthy();
    expect(rail().querySelector('.session[aria-current="true"]')?.textContent).toContain("Try a faster parser");
    expect(core.count("session.resume")).toBe(0);
    // Focus goes where a session chosen on the sessions page takes it: its composer.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: /message/i })));
  });

  // verifies: FLOW-RESUME-SESSION-R35
  it("takes no other choice, nor Escape, Cancel or Resume a session, until Core answers", async () => {
    const core = fakeCore({ hold: true });
    await start(core);
    await openResume();
    const chosen = row("Try a faster parser");
    chosen.focus();
    fireEvent.click(chosen);
    await settle();
    expect(rowButtons().every((b) => b.getAttribute("aria-disabled") === "true")).toBe(true);
    expect(cancel().getAttribute("aria-disabled")).toBe("true");
    expect(chosen.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(chosen);
    fireEvent.click(row("Sketch the release notes"));
    fireEvent.click(cancel());
    fireEvent.keyDown(chosen, { key: "Escape" });
    const reads = core.count("session.list_outside");
    await openResume();
    await settle();
    expect(core.count("session.bring_in")).toBe(1);
    expect(core.count("session.list_outside")).toBe(reads);
    expect(list()).not.toBeNull();
    await act(async () => core.held[0]!.open(undefined as never));
    await settle();
    await settle();
    expect(list()).toBeNull();
    expect(core.count("session.resume")).toBe(0);
  });

  // verifies: FLOW-RESUME-SESSION-R35
  it("switches a rail that shows archived sessions only to active ones", async () => {
    const core = fakeCore({ kept: { rail: { show: "archived" } } });
    await start(core);
    await openResume();
    fireEvent.click(row("Try a faster parser"));
    await settle();
    await settle();
    const patches = core.calls.filter((c) => c.method === "settings.set").map((c) => (c.params as { patch: unknown }).patch);
    expect(patches).toContainEqual({ rail: { show: "active" } });
  });

  // verifies: FLOW-RESUME-SESSION-R35
  it("opens the session Ersa already holds when Core answers that it has one for the record", async () => {
    const core = fakeCore({
      bringIn: () => {
        throw { kind: "rpc", error: { code: -32000, message: "session.bring_in: session s1 already has that record", data: { kind: "invalid_state", detail: "s1" } } };
      },
    });
    await start(core);
    await openResume();
    fireEvent.click(row("Sketch the release notes"));
    await settle();
    await settle();
    expect(list()).toBeNull();
    expect(screen.getByRole("heading", { name: "Fix the build" })).toBeTruthy();
    expect(rail().querySelector('.session[aria-current="true"]')?.textContent).toContain("Fix the build");
    expect(core.count("session.resume")).toBe(0);
  });

  // verifies: FLOW-RESUME-SESSION-R35
  it("changes nothing in view when the session arrives after the user left the list, and it joins the rail", async () => {
    const core = fakeCore({ hold: true, kept: { rail: { show: "archived" } } });
    await start(core);
    await openResume();
    fireEvent.click(row("Try a faster parser"));
    await settle();
    // Left by choosing New session while Core works.
    fireEvent.click(within(rail()).getAllByRole("button", { name: "New session" })[0]!);
    await settle();
    expect(list()).toBeNull();
    const lists = core.count("session.list");
    await act(async () => core.held[0]!.open(undefined as never));
    await settle();
    await settle();
    expect(document.querySelector("main:not([hidden]) .new-session")).not.toBeNull();
    expect(screen.queryByRole("heading", { name: "Try a faster parser" })).toBeNull();
    expect(core.count("session.list")).toBeGreaterThan(lists);
    // The rail's filter is what shows, so it stays too.
    const patches = core.calls.filter((c) => c.method === "settings.set").map((c) => (c.params as { patch: unknown }).patch);
    expect(patches).not.toContainEqual({ rail: { show: "active" } });
  });

  // verifies: FLOW-RESUME-SESSION-R35
  it("says why on the list when Core refuses, and the list stays with focus on the row", async () => {
    const core = fakeCore({
      bringIn: () => {
        throw refusedNote("session.bring_in");
      },
    });
    await start(core);
    await openResume();
    const chosen = row("Try a faster parser");
    chosen.focus();
    fireEvent.click(chosen);
    await settle();
    await settle();
    expect(list()).not.toBeNull();
    const problem = within(list()!).getByRole("alert");
    expect(problem.textContent).toContain("Ersa can't resume this session.");
    expect(problem.textContent).toContain("Ersa couldn't read its folder in time. Try again in a moment.");
    // Beneath the chosen row.
    expect(chosen.parentElement?.contains(problem)).toBe(true);
    expect(document.activeElement).toBe(chosen);
    expect(rowButtons().some((b) => b.getAttribute("aria-disabled") === "true")).toBe(false);
    // Shown again, the note goes.
    await openResume();
    expect(within(list()!).queryByRole("alert")).toBeNull();
  });
});
