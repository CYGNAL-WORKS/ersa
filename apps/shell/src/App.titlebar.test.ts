// @vitest-environment jsdom
// The window's title bar in place of Windows' own (CMP-TITLE-BAR; LAY-SHELL, The title bar), against a fake Core, a
// fake Shell and a fake window: the bar runs across the top of the window, ahead of the rail, and its buttons reach
// the window the app is given; Close hides the window as closing it does, and never quits.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { Attachment, CoreClient, Method } from "./core/client";
import type { ShellControl } from "./core/shell";
import type { WindowControl } from "./core/window";
import type { CoreHelloResult } from "./protocol/core-api.gen";

afterEach(cleanup);

const hello: CoreHelloResult = {
  core_version: "0.1.0",
  api_version: 1,
  event_projection_version: 1,
  host: { id: "local", name: "devbox", platform: "windows" },
  capabilities: [],
};

/** A Core with nothing in it. */
const answers: Partial<Record<Method, () => unknown>> = {
  "core.status": () => ({ sessions_running: 0, sessions_waiting: 0, uptime_s: 1, db_path: "x" }),
  "project.list": () => [],
  "session.list": () => [],
  "workspace.list": () => [],
  "section.list": () => [],
  "cleanup.list": () => ({ items: [], unread: [] }),
  "backend.list": () => [],
  "settings.get": () => ({}),
};
const client: CoreClient = {
  attach: () => Promise.resolve<Attachment>({ how: "attached", hello }),
  call: (method) => {
    const answer = answers[method];
    return answer ? Promise.resolve(answer() as never) : Promise.reject(new Error(`no answer for ${method}`));
  },
};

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

describe("the window's title bar", () => {
  // verifies: CMP-TITLE-BAR-R01
  it("runs across the window's top, ahead of the rail, with the window buttons", async () => {
    const window = fakeWindow();
    render(createElement(App, { client, shell: fakeShell(), windowControl: window }));
    await act(async () => {});
    const app = document.querySelector(".app")!;
    expect(app.firstElementChild?.classList.contains("title-bar")).toBe(true);
    const names = [...app.firstElementChild!.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
    // The Menu button at its leading edge, the window buttons at its trailing edge.
    expect(names).toEqual(["Menu", "Minimize", "Maximize", "Close"]);
    expect(screen.getByRole("navigation", { name: "Rail" })).toBeTruthy();
  });

  // verifies: CMP-TITLE-BAR-R03
  // verifies: FLOW-CLOSE-AND-QUIT-R01
  it("closes the window it is given, as the window's close button does, and never quits", async () => {
    const window = fakeWindow();
    const shell = fakeShell();
    render(createElement(App, { client, shell, windowControl: window }));
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await act(async () => {});
    expect(window.close).toHaveBeenCalledTimes(1);
    expect(shell.quit).not.toHaveBeenCalled();
    expect(shell.hide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Minimize" }));
    expect(window.minimize).toHaveBeenCalledTimes(1);
  });
});
