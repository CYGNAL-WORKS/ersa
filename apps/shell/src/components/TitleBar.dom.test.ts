// @vitest-environment jsdom
// The title bar stands in for Windows' own (CMP-TITLE-BAR): its window buttons, and its empty part, which moves the
// window and maximizes or restores it on a double-click. What Windows then does with the window is the live check's
// (live/title-bar.live.ts).

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WindowControl } from "../core/window";
import { TitleBar } from "./TitleBar";

/** A window that answers whether it is maximized with `maximized`, and resizes when the test says. */
function fakeWindow() {
  const state = { maximized: false, resized: [] as (() => void)[] };
  const control = {
    minimize: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    startDragging: vi.fn(async () => {}),
    isMaximized: vi.fn(async () => state.maximized),
    onResized: vi.fn((handler: () => void) => {
      state.resized.push(handler);
      return () => state.resized.splice(state.resized.indexOf(handler), 1);
    }),
  } satisfies WindowControl;
  /** The window becomes maximized or not, and says it resized, as Windows does. */
  const resize = async (maximized: boolean) => {
    state.maximized = maximized;
    await act(async () => {
      for (const handler of state.resized) handler();
    });
  };
  return { control, resize, state };
}

const bar = () => document.querySelector<HTMLElement>(".title-bar")!;
const buttonNames = () => [...bar().querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));

async function shown(control: WindowControl) {
  render(createElement(TitleBar, { control }));
  // The first read of whether the window is maximized.
  await act(async () => {});
}

afterEach(() => cleanup());

describe("the title bar", () => {
  // verifies: CMP-TITLE-BAR-R01
  it("runs across the window's top with Minimize, Maximize and Close at its trailing edge, its leading edge empty", async () => {
    const { control } = fakeWindow();
    await shown(control);
    expect(buttonNames()).toEqual(["Minimize", "Maximize", "Close"]);
    // The buttons are the bar's last part: what comes before them is the bar's empty part, kept for the Menu button.
    const parts = [...bar().children];
    expect(parts.at(-1)?.querySelectorAll("button")).toHaveLength(3);
    expect(parts.slice(0, -1).every((part) => part.querySelector("button") === null)).toBe(true);
    // Not in the tab order, as Windows' own are not (CMP-TITLE-BAR, The window buttons); named, with Windows' tooltips.
    for (const button of bar().querySelectorAll("button")) expect(button.tabIndex).toBe(-1);
    expect(screen.getByRole("button", { name: "Minimize" }).title).toBe("Minimize");
    expect(screen.getByRole("button", { name: "Maximize" }).title).toBe("Maximize");
    expect(screen.getByRole("button", { name: "Close" }).title).toBe("Close");
  });

  // verifies: CMP-TITLE-BAR-R03
  it("minimizes, maximizes and then reads Restore, which restores", async () => {
    const { control, resize } = fakeWindow();
    await shown(control);
    fireEvent.click(screen.getByRole("button", { name: "Minimize" }));
    expect(control.minimize).toHaveBeenCalledTimes(1);
    expect(control.toggleMaximize).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Maximize" }));
    expect(control.toggleMaximize).toHaveBeenCalledTimes(1);
    await resize(true);
    expect(buttonNames()).toEqual(["Minimize", "Restore", "Close"]);
    // Windows' own Restore says "Restore down" under the pointer.
    expect(screen.getByRole("button", { name: "Restore" }).title).toBe("Restore down");

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(control.toggleMaximize).toHaveBeenCalledTimes(2);
    await resize(false);
    expect(buttonNames()).toEqual(["Minimize", "Maximize", "Close"]);
  });

  // verifies: CMP-TITLE-BAR-R03
  it("reads Restore from the start when the window opens maximized", async () => {
    const { control, resize } = fakeWindow();
    await resize(true);
    await shown(control);
    expect(buttonNames()).toEqual(["Minimize", "Restore", "Close"]);
  });

  // verifies: CMP-TITLE-BAR-R03
  // verifies: FLOW-CLOSE-AND-QUIT-R01
  it("closes the window as Windows' close button does, and does nothing else", async () => {
    const { control } = fakeWindow();
    await shown(control);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(control.close).toHaveBeenCalledTimes(1);
    expect(control.minimize).not.toHaveBeenCalled();
    expect(control.toggleMaximize).not.toHaveBeenCalled();
  });

  // verifies: CMP-TITLE-BAR-R02
  // verifies: CMP-TITLE-BAR-R09
  it("moves the window from a press on its empty part, and maximizes or restores it on a double-click", async () => {
    const { control } = fakeWindow();
    const field = document.body.appendChild(document.createElement("input"));
    field.focus();
    await shown(control);
    const empty = bar().firstElementChild as HTMLElement;
    // A press: the window moves with the pointer, and the press takes nothing else: its default, which would move
    // focus and start a text selection, is prevented, so focus stays where it was.
    const press = fireEvent.mouseDown(empty, { button: 0, detail: 1 });
    expect(press).toBe(false);
    expect(document.activeElement).toBe(field);
    expect(control.startDragging).toHaveBeenCalledTimes(1);
    expect(control.toggleMaximize).not.toHaveBeenCalled();
    // The second press of a double-click maximizes, or restores; it does not move the window.
    fireEvent.mouseDown(empty, { button: 0, detail: 2 });
    expect(control.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(control.startDragging).toHaveBeenCalledTimes(1);
    // The bar itself, between its parts, is empty too.
    fireEvent.mouseDown(bar(), { button: 0, detail: 1 });
    expect(control.startDragging).toHaveBeenCalledTimes(2);
    // Another button of the mouse does neither.
    fireEvent.mouseDown(empty, { button: 2, detail: 1 });
    expect(control.startDragging).toHaveBeenCalledTimes(2);
    expect(control.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(field);
    field.remove();
  });

  // verifies: CMP-TITLE-BAR-R02
  // verifies: CMP-TITLE-BAR-R09
  it("leaves a press on a window button to the button: it neither moves the window nor takes keyboard focus", async () => {
    const { control } = fakeWindow();
    const field = document.body.appendChild(document.createElement("input"));
    field.focus();
    await shown(control);
    for (const name of ["Minimize", "Maximize", "Close"]) {
      const button = screen.getByRole("button", { name });
      expect(fireEvent.mouseDown(button, { button: 0, detail: 1 }), name).toBe(false);
      fireEvent.mouseDown(button, { button: 0, detail: 2 });
    }
    expect(control.startDragging).not.toHaveBeenCalled();
    expect(control.toggleMaximize).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field);
    field.remove();
  });

  // verifies: CMP-TITLE-BAR-R02
  it("leaves a press in the Menu button's menu, which it draws, to the menu: it doesn't move the window", async () => {
    const { control } = fakeWindow();
    const menu = createElement("ul", { role: "menu" }, createElement("li", { role: "separator", className: "menu-rule" }));
    render(createElement(TitleBar, { control, menu }));
    await act(async () => {});
    const rule = bar().querySelector(".menu-rule")!;
    fireEvent.mouseDown(rule, { button: 0, detail: 1 });
    fireEvent.mouseDown(rule, { button: 0, detail: 2 });
    expect(control.startDragging).not.toHaveBeenCalled();
    expect(control.toggleMaximize).not.toHaveBeenCalled();
  });

  it("stops hearing the window's size once it goes", async () => {
    const { control, state } = fakeWindow();
    const { unmount } = render(createElement(TitleBar, { control }));
    await act(async () => {});
    expect(state.resized).toHaveLength(1);
    unmount();
    expect(state.resized).toHaveLength(0);
  });
});
