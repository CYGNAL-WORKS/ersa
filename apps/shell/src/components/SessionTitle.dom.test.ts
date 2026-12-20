// @vitest-environment jsdom
// The session's title in the transcript header (LAY-SHELL, The transcript): a click opens the rename field in place,
// Enter saves and Escape restores, with no Save or Cancel beside it.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { SessionTitle } from "./SessionTitle";

afterEach(cleanup);

const draw = (renamed: string[]) =>
  createElement(SessionTitle, {
    title: "Fix the flaky reconnect test",
    onRename: async (title: string) => {
      renamed.push(title);
      return true;
    },
  });
const heading = () => screen.getByRole("heading", { name: "Fix the flaky reconnect test" });
const field = () => screen.getByRole("textbox") as HTMLInputElement;

describe("renaming from the header", () => {
  it("opens the field on a single click, with no buttons beside it", () => {
    render(draw([]));
    fireEvent.click(heading());
    expect(field().value).toBe("Fix the flaky reconnect test");
    expect(document.activeElement).toBe(field());
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("saves on Enter and shows the title again", async () => {
    const renamed: string[] = [];
    render(draw(renamed));
    fireEvent.click(heading());
    fireEvent.change(field(), { target: { value: "Reconnect test, fixed" } });
    await act(async () => {
      fireEvent.keyDown(field(), { key: "Enter" });
    });
    expect(renamed).toEqual(["Reconnect test, fixed"]);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("restores the title on Escape without renaming", () => {
    const renamed: string[] = [];
    render(draw(renamed));
    fireEvent.click(heading());
    fireEvent.change(field(), { target: { value: "Something else" } });
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(renamed).toEqual([]);
    expect(heading()).toBeTruthy();
  });

  it("restores the title on leaving the field without renaming", () => {
    const renamed: string[] = [];
    render(draw(renamed));
    fireEvent.click(heading());
    fireEvent.change(field(), { target: { value: "Something else" } });
    fireEvent.blur(field());
    expect(renamed).toEqual([]);
    expect(heading()).toBeTruthy();
  });

  it("keeps the field while a rename is on its way, even on leaving it", () => {
    render(createElement(SessionTitle, { title: "Fix the flaky reconnect test", onRename: async () => true, initialDraft: "Renamed", renaming: { state: "sending" } }));
    fireEvent.blur(field());
    expect(field().value).toBe("Renamed");
  });
});
