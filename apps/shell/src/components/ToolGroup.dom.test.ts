// @vitest-environment jsdom
// Tool groups in the transcript (issue #978, Test seams): a closed group sums its calls up, a running call's row takes
// the summary's place, a waiting call opens it and holds it open, its row opens and closes it, and what the person had
// focus on or had opened survives a call joining.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Event } from "../protocol/agent-events.gen";
import { EVENT_VERSION, apply, emptyTranscript } from "../session/transcript";
import { dropAnimations, ended, fakeAnimations, motionSetting } from "../theme/motion/testing";
import { Transcript } from "./Transcript";

afterEach(cleanup);
afterEach(dropAnimations);
afterEach(() => vi.unstubAllGlobals());

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 30, 9, 0, seconds)).toISOString();

const page = (steps: Event[]) =>
  createElement(Transcript, {
    title: "Groups",
    view: {
      id: "s1",
      transcript: steps
        .map((event, seq) => ({ v: EVENT_VERSION, session_id: "s1", seq, ts: at(seq), source: { backend: "claude-code", backend_version: "2.1.330", input: "live" as const }, event }))
        .reduce(apply, emptyTranscript),
      stream: { state: "live" as const },
    },
    workspace: "D:\\Projects\\ersa",
    onDecide: () => {},
    onAnswer: () => {},
  });

const plainBox = HTMLElement.prototype.getBoundingClientRect;
afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = plainBox;
  document.documentElement.removeAttribute("style");
});

/** Motion as the window has it, each element as tall as `height` says: the runs it starts. */
function moving(height: (el: HTMLElement) => number) {
  motionSetting(false);
  document.documentElement.style.setProperty("--motion-quick", "120ms");
  document.documentElement.style.setProperty("--motion-settle", "260ms");
  document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return { height: height(this), width: 0 } as DOMRect;
  };
  return fakeAnimations();
}

/** The transcript after `steps`, and `then` to show it after more. */
function show(steps: Event[]) {
  const drawn = render(page(steps));
  return { container: drawn.container, then: (...more: Event[]) => drawn.rerender(page((steps = [...steps, ...more]))) };
}

const run = (id: string, command: string): Event => ({ type: "tool.requested", tool_use_id: id, name: "Bash", input: { command }, target_kind: "command", target: command });
const read = (id: string, path: string): Event => ({ type: "tool.requested", tool_use_id: id, name: "Read", input: { file_path: path }, target_kind: "path", target: path });
const edit = (id: string, path: string): Event =>
  ({ type: "tool.requested", tool_use_id: id, name: "Edit", input: {}, target_kind: "path", target: path, edits: [{ path, old_text: "a", new_text: "b" }] }) as Event;
const done = (id: string, is_error = false): Event => ({ type: "tool.result", tool_use_id: id, content: "ok", is_error });
const thought = (id: string, summary?: string): Event => ({ type: "assistant.thinking", block_id: id, final: true, ...(summary ? { summary } : {}) });
const flags = { default_to_no: false, suppress_always_allow: false, requires_user_interaction: false, classifier_approvable: false };
const ask = (id: string): Event => ({ type: "permission.requested", request_id: `p${id}`, tool_use_id: id, tool_name: "Bash", input: {}, suggestions: [], flags });
const allow = (id: string): Event => ({ type: "permission.decided", request_id: `p${id}`, behavior: "allow", decided_by: "user" });

const cards = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>(".transcript-page > .tool-card")];
const rowOf = (card: HTMLElement) => card.querySelector<HTMLButtonElement>(":scope > .tool-row")!;
const partOf = (card: HTMLElement) => card.querySelector<HTMLElement>(":scope > .tool-open")!;
const isOpen = (card: HTMLElement) => rowOf(card).getAttribute("aria-expanded") === "true" && !partOf(card).hasAttribute("inert");
const inner = (card: HTMLElement) => [...card.querySelectorAll<HTMLElement>(".tool-group-body > *")];

describe("a tool group", () => {
  // verifies: FLOW-READ-TRANSCRIPT-R20
  // verifies: FLOW-READ-TRANSCRIPT-R21
  // verifies: FLOW-READ-TRANSCRIPT-R23
  // verifies: FLOW-READ-TRANSCRIPT-R24
  it("is one closed row that sums its calls up, and opens to their cards and the thinking between them", () => {
    const { container } = show([read("a", "D:\\Projects\\ersa\\a.ts"), done("a"), thought("t"), run("b", "pnpm test"), done("b", true)]);
    const [group, ...rest] = cards(container);
    expect(rest).toEqual([]);
    const row = screen.getByRole("button", { name: "Read 1 file, ran 1 command, 1 failed, 4s" });
    expect(row).toBe(rowOf(group!));
    expect(row.querySelector(".tool-summary")?.textContent).toBe("Read 1 file, ran 1 command, 1 failed");
    expect(row.querySelector(".tool-outcomes")?.textContent).toBe(", 1 failed");
    expect(row.querySelector(".tool-detail")?.textContent).toBe("4s");
    expect(row.querySelector(".tool-mark")?.getAttribute("data-state")).toBe("failed");
    expect(isOpen(group!)).toBe(false);
    // A native button in the tab order, which the browser presses for Enter and Space.
    expect([row.tagName, row.tabIndex]).toEqual(["BUTTON", 0]);

    fireEvent.click(row);
    expect(isOpen(group!)).toBe(true);
    expect(inner(group!).map((el) => el.querySelector("button")?.getAttribute("aria-label") ?? el.textContent)).toEqual(["Read a.ts, Done", "Thought", "Bash pnpm test, Failed"]);

    fireEvent.click(row);
    expect(isOpen(group!)).toBe(false);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R20
  it("is not made of a lone call, which stays its own card", () => {
    const { container } = show([run("a", "ls"), done("a"), { type: "assistant.text", block_id: "m", text: "One file.", final: true }, run("b", "pwd")]);
    expect(cards(container).map((card) => rowOf(card).getAttribute("aria-label"))).toEqual(["Bash ls, Done", "Bash pwd, Running"]);
    expect(container.querySelector(".tool-group-body")).toBeNull();
  });

  // verifies: FLOW-READ-TRANSCRIPT-R22
  // verifies: FLOW-READ-TRANSCRIPT-R23
  // verifies: FLOW-READ-TRANSCRIPT-R24
  it("shows the running call as its own card would, and stays closed", () => {
    const { container, then } = show([run("a", "ls"), done("a"), edit("b", "D:\\Projects\\ersa\\b.ts")]);
    const group = cards(container)[0]!;
    const row = rowOf(group);
    expect(row.getAttribute("aria-label")).toBe("Edit b.ts, Running, 1 line added, 1 line removed");
    expect(row.querySelector(".tool-mark")?.getAttribute("data-state")).toBe("running");
    expect(row.querySelector(".tool-target")?.textContent).toBe("b.ts");
    expect(row.querySelector(".tool-detail")?.textContent).toBe("+1−1");
    expect(row.querySelector(".tool-summary")).toBeNull();
    expect(isOpen(group)).toBe(false);
    then(done("b"));
    expect(row.getAttribute("aria-label")).toBe("Edited 1 file, ran 1 command, 3s");
    expect(isOpen(group)).toBe(false);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R22
  // verifies: FLOW-READ-TRANSCRIPT-R23
  it("opens while a call in it waits for the person, whatever they press, and then is as they left it", () => {
    const { container, then } = show([run("a", "ls"), done("a"), run("b", "rm -rf build")]);
    const group = cards(container)[0]!;
    const row = rowOf(group);
    then(ask("b"));
    expect(row.getAttribute("aria-label")).toBe("Bash rm -rf build, Waiting for you");
    expect(isOpen(group)).toBe(true);
    expect(row.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(row);
    expect(isOpen(group)).toBe(true);
    // Allowed, it runs on: closed again, as it was, and the press while it waited counts for nothing.
    then(allow("b"));
    expect(isOpen(group)).toBe(false);
    expect(row.hasAttribute("aria-disabled")).toBe(false);
    // Opened by the person, it stays open through the next wait and after.
    fireEvent.click(row);
    then(done("b"));
    expect(isOpen(group)).toBe(true);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R23
  it("is not held open by a call whose turn ended while it waited", () => {
    const { container } = show([run("a", "ls"), done("a"), run("b", "rm"), ask("b"), { type: "turn.completed", turn: 1, outcome: "success", duration_ms: 1, is_error: false }]);
    expect(isOpen(cards(container)[0]!)).toBe(false);
    expect(rowOf(cards(container)[0]!).getAttribute("aria-label")).toBe("Ran 2 commands, 1 stopped, 1s");
  });
});

describe("a call joining a card that stood alone", () => {
  // verifies: FLOW-READ-TRANSCRIPT-R23
  it("folds it into a closed group whose row is the same button, focus kept, and the card inside as it was", () => {
    const { container, then } = show([run("a", "ls"), done("a")]);
    const row = rowOf(cards(container)[0]!);
    row.focus();
    fireEvent.click(row);
    expect(isOpen(cards(container)[0]!)).toBe(true);
    then(run("b", "pwd"), done("b"));
    const group = cards(container)[0]!;
    expect(rowOf(group)).toBe(row);
    expect(document.activeElement).toBe(row);
    expect(isOpen(group)).toBe(false);
    fireEvent.click(row);
    expect(inner(group).map(isOpen)).toEqual([true, false]);
  });
});

describe("thinking after a run's last call", () => {
  // verifies: FLOW-READ-TRANSCRIPT-R20
  it("shows below the run until the next call takes it in, and gives its focus to the group's row", () => {
    const { container, then } = show([run("a", "ls"), done("a"), run("b", "pwd"), done("b"), thought("t", "What next?")]);
    const group = cards(container)[0]!;
    expect(inner(group)).toHaveLength(2);
    const below = container.querySelector<HTMLElement>(".transcript-page > .tool-below")!;
    within(below).getByRole("button", { name: "Thought" }).focus();
    then(run("c", "cat a.txt"));
    expect(container.querySelector(".tool-below")).toBeNull();
    expect(inner(group)).toHaveLength(4);
    expect(document.activeElement).toBe(rowOf(group));
  });

  it("opens its room as it comes and closes it as it goes, out of reach meanwhile, handing its focus on", async () => {
    // The room is as tall as its thought while that stays, and closed by its stylesheet as it leaves.
    const runs = moving((el) => (el.matches(".tool-below:not([data-leaving])") ? 34 : 0));
    const { container, then } = show([run("a", "ls"), done("a")]);
    const eases = () => runs.filter((r) => r.el.matches(".tool-below")).map((r) => r.keyframes.map((k) => k.height));
    then(thought("t", "What next?"));
    const below = container.querySelector<HTMLElement>(".tool-below")!;
    const rows = below.querySelector<HTMLElement>(".tool-below-rows")!;
    expect(rows.hasAttribute("data-arriving")).toBe(true);
    expect(eases()).toEqual([["0px", "34px"]]);
    runs[0]!.animation.finish();
    await act(ended);
    within(below).getByRole("button", { name: "Thought" }).focus();

    then(run("b", "pwd"));
    expect([below.hasAttribute("data-leaving"), rows.hasAttribute("inert")]).toEqual([true, true]);
    expect(eases()).toEqual([["0px", "34px"], ["34px", "0px"]]);
    expect(document.activeElement).toBe(rowOf(cards(container)[0]!));
    for (const r of runs) r.animation.finish();
    await act(ended);
    expect(container.querySelector(".tool-below")).toBeNull();
  });

  it("doesn't fade in when it was there as the run was first drawn", () => {
    const { container } = show([run("a", "ls"), done("a"), thought("t")]);
    expect(container.querySelector(".tool-below-rows")?.hasAttribute("data-arriving")).toBe(false);
  });
});

describe("a group as it changes", () => {
  it("crossfades what its row shows, the old out of reach while it fades", async () => {
    const runs = moving(() => 0);
    const { container, then } = show([run("a", "ls"), done("a"), run("b", "pwd")]);
    const faces = () => [...rowOf(cards(container)[0]!).querySelectorAll<HTMLElement>(".tool-face")];
    expect(faces().map((f) => f.hasAttribute("data-arriving"))).toEqual([false]);
    then(done("b"));
    expect(faces().map((f) => [f.textContent?.includes("Ran 2 commands"), f.hasAttribute("inert"), f.hasAttribute("data-arriving")]).sort()).toEqual([
      [false, true, false],
      [true, false, true],
    ]);
    for (const r of runs) r.animation.finish();
    await act(ended);
    expect(faces()).toHaveLength(1);
  });

  it("eases an open group's height as a call joins it", async () => {
    let tall = 80;
    const runs = moving((el) => (el.matches(".transcript-page > .tool-card > .tool-open[data-open]") ? tall : 0));
    const { container, then } = show([run("a", "ls"), done("a"), run("b", "pwd"), done("b")]);
    const group = cards(container)[0]!;
    fireEvent.click(rowOf(group));
    for (const r of runs) r.animation.finish();
    await act(ended);
    tall = 120;
    then(run("c", "cat a.txt"));
    expect(runs.filter((r) => r.el === partOf(group)).at(-1)?.keyframes.at(-1)).toEqual({ height: "120px" });
  });

  // verifies: FLOW-READ-TRANSCRIPT-R23
  it("gives focus inside it to its row when a wait's end closes it", () => {
    const { container, then } = show([run("a", "ls"), done("a"), run("b", "rm"), ask("b")]);
    const group = cards(container)[0]!;
    rowOf(inner(group)[0]!).focus();
    then(allow("b"));
    expect(isOpen(group)).toBe(false);
    expect(document.activeElement).toBe(rowOf(group));
  });
});
