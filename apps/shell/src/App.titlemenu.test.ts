// @vitest-environment jsdom
// The title bar's Menu button and Ersa's menu (CMP-TITLE-BAR, The menu, Keys and Focus; LAY-SHELL, The title bar),
// against a fake Core, a fake Shell and a fake window: File and View with their items in order and in their groups,
// each item running its command as it runs from its other place, the items that need the sessions unavailable while
// Ersa can't reach them, the keys, and where focus goes when the menu closes.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { Attachment, CoreClient, Method } from "./core/client";
import type { ShellControl } from "./core/shell";
import type { WindowControl } from "./core/window";
import type { CoreHelloResult, Session } from "./protocol/core-api.gen";
import { t } from "./catalog";

afterEach(cleanup);

const hello: CoreHelloResult = {
  core_version: "0.1.0",
  api_version: 1,
  event_projection_version: 1,
  host: { id: "local", name: "devbox", platform: "windows" },
  capabilities: [],
};

const session = (id: string, title: string, state: Session["tile"]["state"]): Session => ({
  id,
  title,
  workspace_id: "w-root",
  host_id: "local",
  backend: "claude-code",
  permission_mode: "default",
  state,
  created_at: "2026-11-01T09:00:00Z",
  archived: false,
  pinned: false,
  unseen: false,
  tile: { state, pending: [] },
});

/** A Core with one project and the sessions given; `reached` false, Ersa can't reach it at all. */
function fakeCore(sessions: Session[] = [session("s1", "Fix the build", "idle")], reached = true, label?: string) {
  const answers: Partial<Record<Method, () => unknown>> = {
    "core.status": () => ({ sessions_running: 0, sessions_waiting: 0, uptime_s: 1, db_path: "x" }),
    "project.list": () => [{ id: "alpha", host_id: "local", path: "D:/code/alpha", name: "alpha", vcs: "git", trusted: true }],
    "session.list": () => sessions,
    "workspace.list": () => [{ id: "w-root", project_id: "alpha", kind: "root", path: "D:/code/alpha", vcs_ref: "main", state: "ready" }],
    "section.list": () => [],
    "cleanup.list": () => ({ items: [], unread: [] }),
    "backend.list": () => [],
    "settings.get": () => ({}),
    "workspace.changes": () => ({ uncommitted: 0, ignored: 0, unshared: 0, stranded: 0, sessions: 1, unrecorded: false, token: "t1" }),
  };
  const client: CoreClient = {
    attach: () =>
      reached ? Promise.resolve<Attachment>({ how: "attached", hello, ...(label === undefined ? {} : { label }) }) : Promise.reject({ kind: "unavailable", message: "Core did not start." }),
    call: (method) => {
      const answer = answers[method];
      return answer ? Promise.resolve(answer() as never) : (Promise.reject({ kind: "unavailable", message: `no answer for ${method}` }) as never);
    },
  };
  return client;
}

const fakeShell = () =>
  ({
    onWindowBack: () => () => {},
    onQuitRequested: () => () => {},
    quitHeard: vi.fn(async () => {}),
    show: vi.fn(async () => false),
    hide: vi.fn(async () => {}),
    quit: vi.fn(async () => {}),
    pickFolder: async () => null,
    pickFiles: async () => [],
    onDragDrop: () => () => {},
    openLink: () => {},
    openDiagnosticLog: async () => {},
  }) satisfies ShellControl;

const fakeWindow = () =>
  ({
    minimize: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    startDragging: vi.fn(async () => {}),
    isMaximized: vi.fn(async () => false),
    onResized: vi.fn(() => () => {}),
  }) satisfies WindowControl;

const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));

async function open(client = fakeCore()) {
  const shell = fakeShell();
  const window = fakeWindow();
  render(createElement(App, { client, shell, windowControl: window }));
  await settle();
  await settle();
  return { shell, window };
}

const menuButton = () => within(document.querySelector<HTMLElement>(".title-bar")!).getByRole("button", { name: "Menu" });
const menu = (name: string) => screen.queryByRole("menu", { name });
/** A menu's rows as names, with a rule as "—". */
const rows = (el: HTMLElement) =>
  [...el.querySelectorAll(":scope > li")].map((li) =>
    li.getAttribute("role") === "separator" ? "—" : (li.querySelector(".menu-label")?.textContent ?? ""),
  );
/** A menu's own item by its label, whatever kind of menu item it is. */
const item = (inMenu: string, name: string) => {
  const found = [...menu(inMenu)!.querySelectorAll<HTMLElement>(":scope > li > [role^=menuitem]")].find(
    (el) => el.querySelector(".menu-label")?.textContent === name,
  );
  if (!found) throw new Error(`no item ${name} in ${inMenu}`);
  return found;
};
/** Opens the menu with the Menu button, then File or View. */
const openSubmenu = (name: "File" | "View") => {
  fireEvent.click(menuButton(), { detail: 1 });
  fireEvent.click(item("Menu", name));
};
const choose = (submenu: "File" | "View", name: string) => {
  openSubmenu(submenu);
  fireEvent.click(item(submenu, name));
};
const keyDown = (key: string, more: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement ?? window, { key, ...more });
const keyUp = (key: string, more: KeyboardEventInit = {}) => fireEvent.keyUp(document.activeElement ?? window, { key, ...more });
const settingsPage = () => screen.queryByRole("heading", { level: 1, name: "Settings" });
const newSessionScreen = () => screen.queryByRole("region", { name: "New session" });

describe("the Menu button", () => {
  // verifies: CMP-TITLE-BAR-R04
  it("opens the menu beneath it holding File and View, each a submenu of its items in order and in their groups", async () => {
    await open();
    const button = menuButton();
    // The first stop of the window's tab order, a button saying it opens a menu and whether it is open.
    expect(document.querySelector(".app")!.querySelector("button:not([tabindex='-1'])")).toBe(button);
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button, { detail: 1 });
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(rows(menu("Menu")!)).toEqual(["File", "View"]);
    expect(menu("Menu")!.getAttribute("data-place")).toBe("below-start");

    fireEvent.click(item("Menu", "File"));
    expect(rows(menu("File")!)).toEqual(["New session", "Resume a session", "—", "Settings", "—", "Close window", "Quit"]);
    expect(item("File", "New session").querySelector(".menu-key")?.textContent).toBe("Ctrl+N");
    expect(item("File", "Settings").querySelector(".menu-key")?.textContent).toBe("Ctrl+,");
    // A list of commands: no column for a check before the labels.
    expect(menu("File")!.querySelector(".menu-check")).toBeNull();

    fireEvent.click(item("Menu", "View"));
    expect(rows(menu("View")!)).toEqual(["Developer pane"]);
    const pane = within(menu("View")!).getByRole("menuitemcheckbox", { name: "Developer pane" });
    expect(pane.getAttribute("aria-checked")).toBe("false");
  });

  // verifies: CMP-TITLE-BAR-R04
  // verifies: CMP-TITLE-BAR-R05
  it("marks Developer pane while the workbench is open, and opens and closes the workbench as FLOW-READ-RAW-LOG says", async () => {
    await open();
    const workbench = () => screen.queryByRole("complementary", { name: "Developer" });
    expect(workbench()).toBeNull();
    choose("View", "Developer pane");
    expect(workbench()).not.toBeNull();
    openSubmenu("View");
    expect(within(menu("View")!).getByRole("menuitemcheckbox", { name: "Developer pane" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(item("View", "Developer pane"));
    expect(workbench()).toBeNull();
  });
});

describe("choosing an item", () => {
  // verifies: CMP-TITLE-BAR-R05
  it("runs New session, Resume a session and Settings as they run from their other places", async () => {
    await open();
    choose("File", "Settings");
    expect(settingsPage()).not.toBeNull();
    choose("File", "New session");
    expect(settingsPage()).toBeNull();
    expect(newSessionScreen()).not.toBeNull();
    choose("File", "Resume a session");
    await settle();
    expect(screen.getByRole("heading", { level: 1, name: "Resume a session" })).toBeTruthy();
  });

  // verifies: CMP-TITLE-BAR-R05
  // verifies: FLOW-CLOSE-AND-QUIT-R01
  it("closes the window as closing it does, and never quits", async () => {
    const { shell, window } = await open();
    choose("File", "Close window");
    await settle();
    expect(window.close).toHaveBeenCalledTimes(1);
    expect(shell.quit).not.toHaveBeenCalled();
  });

  // verifies: CMP-TITLE-BAR-R05
  // verifies: FLOW-CLOSE-AND-QUIT-R03
  it("quits as the tray icon's Quit does, at once when no session is working", async () => {
    const { shell } = await open();
    choose("File", "Quit");
    await settle();
    expect(shell.quitHeard).toHaveBeenCalledTimes(1);
    expect(shell.quit).toHaveBeenCalledTimes(1);
  });

  // verifies: CMP-TITLE-BAR-R05
  it("quits at once, asking nothing, in a window attached to a labelled Core, as the tray icon's Quit does there", async () => {
    const { shell } = await open(fakeCore([session("s1", "Fix the build", "running")], true, "replay"));
    choose("File", "Quit");
    await settle();
    expect(shell.quit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("region", { name: "Quit Ersa?" })).toBeNull();
  });

  // verifies: CMP-TITLE-BAR-R05
  // verifies: FLOW-CLOSE-AND-QUIT-R04
  it("asks first when Quit would stop a working session, as the tray icon's Quit does", async () => {
    const { shell } = await open(fakeCore([session("s1", "Fix the build", "running")]));
    choose("File", "Quit");
    await settle();
    expect(shell.quit).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Quit Ersa?" }).textContent).toContain(t("quit.busyDetail", { count: 1, number: "1" }));
  });
});

describe("while Ersa can't reach the sessions", () => {
  // verifies: CMP-TITLE-BAR-R06
  it("shows New session, Resume a session and Settings unavailable with the reason, and the rest available", async () => {
    const { window } = await open(fakeCore([], false));
    const button = menuButton();
    expect(button.getAttribute("aria-disabled")).toBeNull();
    openSubmenu("File");
    for (const name of ["New session", "Resume a session", "Settings"]) {
      const it = item("File", name);
      expect(it.getAttribute("aria-disabled")).toBe("true");
      expect(it.querySelector(".menu-reason")?.textContent).toBe("Available once Ersa reaches your sessions");
    }
    for (const name of ["Close window", "Quit"]) expect(item("File", name).getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(item("File", "Settings"));
    expect(settingsPage()).toBeNull();
    fireEvent.click(item("File", "Close window"));
    expect(window.close).toHaveBeenCalledTimes(1);
    openSubmenu("View");
    expect(item("View", "Developer pane").getAttribute("aria-disabled")).toBeNull();
    // The window buttons stay available too.
    expect(screen.getByRole("button", { name: "Minimize" }).getAttribute("aria-disabled")).toBeNull();
  });
});

describe("the keys", () => {
  // verifies: CMP-TITLE-BAR-R07
  it("opens the menu with focus on File when Alt is pressed and released alone", async () => {
    await open();
    keyDown("Alt", { altKey: true });
    keyUp("Alt");
    expect(menu("Menu")).not.toBeNull();
    expect(document.activeElement).toBe(item("Menu", "File"));
  });

  // verifies: CMP-TITLE-BAR-R07
  // verifies: CMP-TITLE-BAR-R10
  it("closes the menu with a lone Alt while it is open, as Escape does", async () => {
    await open();
    const composer = screen.getByRole("textbox", { name: /message/i });
    composer.focus();
    keyDown("Alt", { altKey: true });
    keyUp("Alt");
    expect(menu("Menu")).not.toBeNull();
    keyDown("Alt", { altKey: true });
    keyUp("Alt");
    expect(menu("Menu")).toBeNull();
    expect(document.activeElement).toBe(composer);
  });

  // verifies: CMP-TITLE-BAR-R07
  // verifies: CMP-TITLE-BAR-R10
  it("does nothing while the quit question is open", async () => {
    await open(fakeCore([session("s1", "Fix the build", "running")]));
    choose("File", "Quit");
    await settle();
    expect(screen.getByRole("region", { name: "Quit Ersa?" })).toBeTruthy();
    keyDown("Alt", { altKey: true });
    keyUp("Alt");
    keyDown("f", { altKey: true });
    keyDown(",", { ctrlKey: true });
    expect(screen.queryByRole("menu", { name: /^(Menu|File|View)$/ })).toBeNull();
    expect(settingsPage()).toBeNull();
  });

  // verifies: CMP-TITLE-BAR-R07
  // verifies: CMP-TITLE-BAR-R10
  it("doesn't open the menu when another key or the pointer comes between Alt's press and release", async () => {
    await open();
    keyDown("Alt", { altKey: true });
    keyDown("Tab", { altKey: true });
    keyUp("Alt");
    expect(menu("Menu")).toBeNull();
    keyDown("Alt", { altKey: true });
    fireEvent.pointerDown(document.body);
    keyUp("Alt");
    expect(menu("Menu")).toBeNull();
  });

  // verifies: CMP-TITLE-BAR-R07
  it("opens File or View alone with Alt+F and Alt+V, with focus on its first item it can take", async () => {
    await open();
    keyDown("f", { altKey: true });
    expect(menu("Menu")).toBeNull();
    expect(rows(menu("File")!)).toEqual(["New session", "Resume a session", "—", "Settings", "—", "Close window", "Quit"]);
    expect(document.activeElement).toBe(item("File", "New session"));
    keyDown("Escape");
    keyDown("v", { altKey: true });
    expect(rows(menu("View")!)).toEqual(["Developer pane"]);
    expect(document.activeElement).toBe(item("View", "Developer pane"));
  });

  // verifies: CMP-TITLE-BAR-R07
  // verifies: CMP-TITLE-BAR-R08
  it("moves focus to the first item of File or View when Alt+F or Alt+V opens it while a menu is open", async () => {
    await open();
    const composer = screen.getByRole("textbox", { name: /message/i });
    composer.focus();
    keyDown("f", { altKey: true });
    keyDown("ArrowDown");
    keyDown("ArrowDown");
    expect(document.activeElement).toBe(item("File", "Settings"));
    keyDown("v", { altKey: true });
    expect(menu("File")).toBeNull();
    expect(document.activeElement).toBe(item("View", "Developer pane"));
    keyDown("f", { altKey: true });
    expect(document.activeElement).toBe(item("File", "New session"));
    // Escape still reaches it, and focus goes back to where it was before the first.
    keyDown("Escape");
    expect(menu("File")).toBeNull();
    expect(document.activeElement).toBe(composer);
  });

  // verifies: CMP-TITLE-BAR-R07
  it("opens File on its first available item while the sessions can't be reached", async () => {
    await open(fakeCore([], false));
    keyDown("f", { altKey: true });
    expect(document.activeElement).toBe(item("File", "Close window"));
  });

  // verifies: CMP-TITLE-BAR-R07
  it("runs Settings with Ctrl+, and New session with Ctrl+N, without opening the menu", async () => {
    await open();
    keyDown(",", { ctrlKey: true });
    expect(settingsPage()).not.toBeNull();
    expect(screen.queryAllByRole("menu")).toEqual([]);
    keyDown("n", { ctrlKey: true });
    expect(settingsPage()).toBeNull();
    expect(newSessionScreen()).not.toBeNull();
    expect(screen.queryAllByRole("menu")).toEqual([]);
  });

  // verifies: CMP-TITLE-BAR-R07
  it("doesn't run Ctrl+N or Ctrl+, while their items are unavailable", async () => {
    await open(fakeCore([], false));
    keyDown(",", { ctrlKey: true });
    expect(settingsPage()).toBeNull();
    keyDown("n", { ctrlKey: true });
    expect(newSessionScreen()).toBeNull();
  });

  // verifies: CMP-TITLE-BAR-R07
  it("does nothing while a dialog is open", async () => {
    await open();
    const rail = screen.getByRole("navigation", { name: "Rail" });
    fireEvent.click(within(rail).getByRole("button", { name: "More for Fix the build" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Delete…/ }));
    await settle();
    expect(screen.getByRole("dialog")).toBeTruthy();
    keyDown("Alt", { altKey: true });
    keyUp("Alt");
    keyDown("f", { altKey: true });
    keyDown("v", { altKey: true });
    keyDown(",", { ctrlKey: true });
    keyDown("n", { ctrlKey: true });
    expect(screen.queryByRole("menu", { name: /^(Menu|File|View)$/ })).toBeNull();
    expect(settingsPage()).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("focus as the menu closes", () => {
  // verifies: CMP-TITLE-BAR-R08
  it("returns to the Menu button when the menu opened from it closes with no item chosen", async () => {
    await open();
    // From the pointer, focus goes to the menu; from the keyboard, to File.
    fireEvent.click(menuButton(), { detail: 1 });
    expect(document.activeElement).toBe(menu("Menu"));
    keyDown("Escape");
    expect(menu("Menu")).toBeNull();
    expect(document.activeElement).toBe(menuButton());
    fireEvent.click(menuButton());
    expect(document.activeElement).toBe(item("Menu", "File"));
    keyDown("Escape");
    expect(menu("Menu")).toBeNull();
    expect(document.activeElement).toBe(menuButton());
  });

  // verifies: CMP-TITLE-BAR-R08
  it("returns to what held focus when a key opened the menu", async () => {
    await open();
    const composer = screen.getByRole("textbox", { name: /message/i });
    composer.focus();
    keyDown("Alt", { altKey: true });
    keyUp("Alt");
    expect(document.activeElement).toBe(item("Menu", "File"));
    keyDown("Escape");
    expect(menu("Menu")).toBeNull();
    expect(document.activeElement).toBe(composer);

    keyDown("v", { altKey: true });
    expect(document.activeElement).toBe(item("View", "Developer pane"));
    keyDown("Escape");
    expect(document.activeElement).toBe(composer);
  });
});
