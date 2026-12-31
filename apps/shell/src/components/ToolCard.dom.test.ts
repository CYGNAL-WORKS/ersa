// @vitest-environment jsdom
// Tool cards and the thinking row in the transcript (issue #327, Test seams): a card opens and closes from its row by
// pointer or keyboard, says its tool, target, state and whether it is open, nests a subagent's calls inside the call
// that started them, and the thinking row opens to its summary.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Envelope, Event } from "../protocol/agent-events.gen";
import { EVENT_VERSION, apply, emptyTranscript } from "../session/transcript";
import { dropAnimations, ended, fakeAnimations, motionSetting } from "../theme/motion/testing";
import { Transcript } from "./Transcript";

afterEach(cleanup);

const at = (seconds: number) => new Date(Date.UTC(2026, 10, 16, 9, 0, seconds)).toISOString();

function transcriptOf(steps: Event[]) {
  return steps
    .map(
      (event, seq): Envelope => ({
        v: EVENT_VERSION,
        session_id: "s1",
        seq,
        ts: at(seq),
        source: { backend: "claude-code", backend_version: "2.1.316", input: "live" },
        event,
      }),
    )
    .reduce(apply, emptyTranscript);
}

const show = (steps: Event[], workspace?: string) =>
  render(
    createElement(Transcript, {
      title: "Tools",
      view: { id: "s1", transcript: transcriptOf(steps), stream: { state: "live" as const } },
      workspace,
      onDecide: () => {},
      onAnswer: () => {},
    }),
  ).container;

const read: Event = {
  type: "tool.requested",
  tool_use_id: "r1",
  name: "Read",
  input: { file_path: "D:\\Projects\\ersa\\docs\\GLOSSARY.md", limit: 40 },
  target_kind: "path", target: "D:\\Projects\\ersa\\docs\\GLOSSARY.md",
};
const readDone: Event = { type: "tool.result", tool_use_id: "r1", content: "# Glossary", is_error: false, duration_ms: 2400 };

/** The open part of the card whose row is `row`. */
const openPart = (row: HTMLElement) => {
  const card = row.closest(".tool-card");
  const part = card?.querySelector<HTMLElement>(":scope > .tool-open");
  if (!part) throw new Error("no open part");
  return part;
};

describe("a tool card", () => {
  // verifies: FLOW-READ-TRANSCRIPT-R06
  // verifies: FLOW-READ-TRANSCRIPT-R08
  it("is one row with its state, the tool, its target relative to the workspace, and its duration", () => {
    const page = show([read, readDone], "D:/Projects/ersa");
    const row = screen.getByRole("button", { name: "Read docs\\GLOSSARY.md, Done" });
    expect(row.querySelector(".tool-name")?.textContent).toBe("Read");
    expect(row.querySelector(".tool-target")?.textContent).toBe("docs\\GLOSSARY.md");
    expect(row.querySelector(".tool-target")?.hasAttribute("data-path")).toBe(true);
    expect(row.querySelector(".tool-detail")?.textContent).toBe("2s");
    expect(row.querySelector(".tool-mark")?.getAttribute("data-state")).toBe("done");
    expect(page.querySelectorAll(".tool-card")).toHaveLength(1);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R08
  it("shows a command that begins with a path in the workspace whole, cut at its end", () => {
    const command = "D:\\Projects\\ersa\\scripts\\build.cmd --release";
    show([{ type: "tool.requested", tool_use_id: "b1", name: "Bash", input: { command }, target_kind: "command", target: command }], "D:/Projects/ersa");
    const row = screen.getByRole("button", { name: `Bash ${command}, Running` });
    expect(row.querySelector(".tool-target")?.textContent).toBe(command);
    expect(row.querySelector(".tool-target")?.hasAttribute("data-path")).toBe(false);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R06
  it("says a failed call failed in its detail", () => {
    show([read, { type: "tool.result", tool_use_id: "r1", content: "No such file", is_error: true }]);
    const row = screen.getByRole("button", { name: /^Read .*, Failed$/ });
    expect(row.querySelector(".tool-detail")?.textContent).toBe("Failed");
    expect(row.querySelector(".tool-detail")?.hasAttribute("data-failed")).toBe(true);
    expect(row.querySelector(".tool-mark")?.getAttribute("data-state")).toBe("failed");
  });

  // verifies: FLOW-READ-TRANSCRIPT-R06
  it("says a call waits for the user while its permission request is open", () => {
    show([
      { type: "tool.requested", tool_use_id: "b1", name: "Bash", input: { command: "rm -rf build" }, target_kind: "command", target: "rm -rf build" },
      {
        type: "permission.requested",
        request_id: "p1",
        tool_use_id: "b1",
        tool_name: "Bash",
        input: { command: "rm -rf build" },
        suggestions: [],
        flags: { default_to_no: false, suppress_always_allow: false, requires_user_interaction: false, classifier_approvable: false },
      },
    ]);
    const row = screen.getByRole("button", { name: "Bash rm -rf build, Waiting for you" });
    expect(row.querySelector(".tool-mark")?.getAttribute("data-state")).toBe("waiting");
    expect(row.querySelector(".tool-target")?.hasAttribute("data-path")).toBe(false);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R06
  it("shows a running call's latest progress", () => {
    show([read, { type: "tool.progress", tool_use_id: "r1", detail: "Reading GLOSSARY.md" }]);
    const row = screen.getByRole("button", { name: /^Read .*, Running$/ });
    expect(row.querySelector(".tool-detail")?.textContent).toBe("Reading GLOSSARY.md");
    expect(row.querySelector(".tool-mark")?.getAttribute("data-state")).toBe("running");
  });

  // verifies: FLOW-READ-TRANSCRIPT-R07
  // verifies: FLOW-READ-TRANSCRIPT-R12
  it("is closed at first, and its row opens and closes it to show the input and output", () => {
    show([read, readDone], "D:\\Projects\\ersa");
    const row = screen.getByRole("button", { name: /^Read docs/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(openPart(row).hasAttribute("inert")).toBe(true);

    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    const part = openPart(row);
    expect(part.hasAttribute("inert")).toBe(false);
    const labels = [...part.querySelectorAll(".tool-label")].map((l) => l.textContent);
    expect(labels).toEqual(["Input", "Output"]);
    const fields = [...part.querySelectorAll(".tool-field")].map((f) => [f.querySelector("dt")?.textContent, f.querySelector("dd")?.textContent]);
    expect(fields).toEqual([
      ["file_path", "D:\\Projects\\ersa\\docs\\GLOSSARY.md"],
      ["limit", "40"],
    ]);
    expect(part.querySelector(".tool-output")?.textContent).toBe("# Glossary");

    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(openPart(row).hasAttribute("inert")).toBe(true);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R07
  it("shows a failed call's error under Error", () => {
    show([read, { type: "tool.result", tool_use_id: "r1", content: "No such file", is_error: true }]);
    const row = screen.getByRole("button", { name: /^Read / });
    fireEvent.click(row);
    const labels = [...openPart(row).querySelectorAll(".tool-label")].map((l) => l.textContent);
    expect(labels).toEqual(["Input", "Error"]);
    expect(openPart(row).querySelector(".tool-output")?.textContent).toBe("No such file");
  });

  // verifies: FLOW-READ-TRANSCRIPT-R12
  it("is reached by keyboard as a button, and opens with Enter or Space as a button does", () => {
    show([read, readDone]);
    const row = screen.getByRole("button", { name: /^Read / });
    // A native button: in the tab order, and the browser turns Enter and Space into a click.
    expect(row.tagName).toBe("BUTTON");
    expect(row.getAttribute("type")).toBe("button");
    expect(row.tabIndex).toBe(0);
    row.focus();
    expect(document.activeElement).toBe(row);
  });

  it("names a call with no target by its tool and state", () => {
    show([{ type: "tool.requested", tool_use_id: "m1", name: "mcp__docs__guide", input: {} }]);
    expect(screen.getByRole("button", { name: "mcp__docs__guide, Running" })).toBeTruthy();
  });
});

describe("a subagent's calls", () => {
  const agent: Event = { type: "tool.requested", tool_use_id: "a1", name: "Agent", input: { description: "Count files", prompt: "Count them." }, target_kind: "task", target: "Count files" };
  const glob: Event = { type: "tool.requested", tool_use_id: "g1", name: "Glob", input: { pattern: "*" }, parent_tool_use_id: "a1", target_kind: "search", target: "*" };
  const globDone: Event = { type: "tool.result", tool_use_id: "g1", content: "a.txt", is_error: false };
  const agentDone: Event = { type: "tool.result", tool_use_id: "a1", content: "One file.", is_error: false };

  // verifies: FLOW-READ-TRANSCRIPT-R10
  it("sit inside the card of the call that started the subagent, above its output, not as blocks of the turn", () => {
    const page = show([agent, glob, globDone, agentDone]);
    const page_ = page.querySelector(".transcript-page");
    // One block of the turn: the Agent card. The Glob card is inside it.
    expect([...(page_?.children ?? [])].filter((c) => c.classList.contains("tool-card"))).toHaveLength(1);
    const parent = screen.getByRole("button", { name: "Agent Count files, Done" });
    const part = openPart(parent);
    const child = within(part).getByRole("button", { name: "Glob *, Done", hidden: true });
    expect(child.closest(".tool-calls")).toBeTruthy();
    // Above the output.
    const order = [...part.querySelectorAll(":scope > .tool-open-inner > .tool-open-body > :is(.tool-calls, .tool-output)")].map((e) => e.className.split(" ")[0]);
    expect(order).toEqual(["tool-calls", "tool-output"]);
  });

  it("show as blocks of the turn when the call that started them isn't in the transcript", () => {
    const page = show([glob]);
    expect(page.querySelectorAll(".transcript-page > .tool-card")).toHaveLength(1);
  });

  it("show as blocks of the turn when their parents loop, rather than being lost", () => {
    const page = show([
      { type: "tool.requested", tool_use_id: "x", name: "Glob", input: {}, parent_tool_use_id: "y" },
      { type: "tool.requested", tool_use_id: "y", name: "Grep", input: {}, parent_tool_use_id: "x" },
      { type: "tool.requested", tool_use_id: "z", name: "Read", input: {}, parent_tool_use_id: "z" },
    ]);
    expect(page.querySelectorAll(".transcript-page > .tool-card")).toHaveLength(3);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R07
  it("says Input and Error for a failed call with no input fields and no output", () => {
    show([{ type: "tool.requested", tool_use_id: "e", name: "Ping", input: {} }, { type: "tool.result", tool_use_id: "e", content: "", is_error: true }]);
    const row = screen.getByRole("button", { name: "Ping, Failed" });
    expect([...openPart(row).querySelectorAll(".tool-label")].map((l) => l.textContent)).toEqual(["Input", "Error"]);
    // Each says it is empty rather than showing an empty box.
    expect([...openPart(row).querySelectorAll(".tool-empty")].map((l) => l.textContent)).toEqual(["No input", "No output"]);
    expect(openPart(row).querySelector(".tool-output")).toBeNull();
  });
});

describe("the thinking row", () => {
  // verifies: FLOW-READ-TRANSCRIPT-R11
  it("says the agent is thinking, then that it thought", () => {
    const thinking = show([{ type: "assistant.thinking", block_id: "m/0", final: false }]);
    expect(thinking.querySelector(".thinking-row")?.textContent).toBe("Thinking…");
    expect(thinking.querySelector(".thinking-row .tool-mark")?.getAttribute("data-state")).toBe("running");
    cleanup();
    const thought = show([{ type: "assistant.thinking", block_id: "m/0", final: true }]);
    expect(thought.querySelector(".thinking-row")?.textContent).toBe("Thought");
    // No summary, nothing to open.
    expect(thought.querySelector(".thinking-row button")).toBeNull();
  });

  // verifies: FLOW-READ-TRANSCRIPT-R11
  // verifies: FLOW-READ-TRANSCRIPT-R12
  it("opens to its summary when the event carries one", () => {
    show([{ type: "assistant.thinking", block_id: "m/0", final: true, summary: "Checked the glossary first." }]);
    const row = screen.getByRole("button", { name: "Thought" });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    const part = row.closest(".thinking-row")?.querySelector<HTMLElement>(".tool-open");
    expect(part?.hasAttribute("inert")).toBe(true);
    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(part?.hasAttribute("inert")).toBe(false);
    expect(part?.textContent).toBe("Checked the glossary first.");
  });

  // verifies: FLOW-READ-TRANSCRIPT-R11
  it("shows thinking blocks that follow one another as one row", () => {
    // Claude Code sends the model's withheld thinking, then a second block carrying its summary.
    const first: Event = { type: "assistant.thinking", block_id: "m/0", final: true };
    const second: Event = { type: "assistant.thinking", block_id: "m/1", final: false };
    const thinking = show([first, second]);
    expect(thinking.querySelectorAll(".thinking-row")).toHaveLength(1);
    expect(thinking.querySelector(".thinking-row")?.textContent).toBe("Thinking…");
    cleanup();

    const summary = "Checked the glossary first.";
    // The record carries the same blocks again: they stay one row.
    const thought = show([first, second, { ...second, final: true, summary }, first, { ...second, final: true, summary }]);
    expect(thought.querySelectorAll(".thinking-row")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Thought" }));
    expect(thought.querySelector(".thinking-summary")?.textContent).toBe(summary);
    cleanup();

    // Thinking after something else is a row of its own.
    const apart = show([first, { type: "assistant.text", block_id: "m/1", text: "Hi.", final: true }, { ...first, block_id: "m/2" }]);
    expect(apart.querySelectorAll(".thinking-row")).toHaveLength(2);
  });
});

// Diff cards and the stopped state (issue #333, Test seams).
const ws = "D:\\Projects\\ersa";
const editCall: Event = {
  type: "tool.requested",
  tool_use_id: "e1",
  name: "Edit",
  input: { file_path: "D:\\Projects\\ersa\\src\\app.ts", old_string: "let a = 1;", new_string: "let a = 2;\nlet b = 3;" },
  target_kind: "path", target: "D:\\Projects\\ersa\\src\\app.ts",
  edits: [{ path: "D:\\Projects\\ersa\\src\\app.ts", old_text: "keep\nlet a = 1;", new_text: "keep\nlet a = 2;\nlet b = 3;" }],
};
const editPermission: Event = {
  type: "permission.requested",
  request_id: "p1",
  tool_use_id: "e1",
  tool_name: "Edit",
  input: {},
  suggestions: [],
  flags: { default_to_no: false, suppress_always_allow: false, requires_user_interaction: false, classifier_approvable: false },
};

/** The lines of the diff under `row`, as "+text", "−text" or " text". */
const diffLines = (row: HTMLElement) =>
  [...openPart(row).querySelectorAll(".diff-line")].map((l) => `${l.querySelector(".diff-sign")?.textContent}${l.querySelector(".diff-text")?.textContent}`);

describe("a diff card", () => {
  // verifies: FLOW-READ-TRANSCRIPT-R09
  it("is open at first on its change, with the lines added and removed on its row", () => {
    show([editCall, { type: "tool.result", tool_use_id: "e1", content: "Updated.", is_error: false }], ws);
    const row = screen.getByRole("button", { name: "Edit src\\app.ts, Done, 2 lines added, 1 line removed" });
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(openPart(row).hasAttribute("data-open")).toBe(true);
    expect(diffLines(row)).toEqual([" keep", "\u2212let a = 1;", "+let a = 2;", "+let b = 3;"]);
    const marks = [...openPart(row).querySelectorAll(".diff-line")].map((l) => l.getAttribute("data-sign"));
    expect(marks).toEqual(["kept", "removed", "added", "added"]);
    expect(row.querySelector(".diff-added")?.textContent).toBe("+2");
    expect(row.querySelector(".diff-removed")?.textContent).toBe("\u22121");
    // Not the call's input fields: the change is what it asks.
    expect(openPart(row).querySelector(".tool-fields")).toBeNull();
    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("false");
  });

  // verifies: FLOW-READ-TRANSCRIPT-R09
  it("shows a file written whole as all added lines", () => {
    show(
      [{ type: "tool.requested", tool_use_id: "w1", name: "Write", input: {}, target_kind: "path", target: "D:\\Projects\\ersa\\new.md", edits: [{ path: "D:\\Projects\\ersa\\new.md", new_text: "# New\n\nText\n" }] }],
      ws,
    );
    const row = screen.getByRole("button", { name: /^Write new\.md, Running, 3 lines added, 0 lines removed$/ });
    expect(diffLines(row)).toEqual(["+# New", "+", "+Text"]);
  });

  // Issue #483: two stretches of one file are two hunks, divided, never run together.
  it("divides the hunks of one file, each holding its own lines", () => {
    const path = "D:\\Projects\\ersa\\src\\app.ts";
    show(
      [
        {
          type: "tool.requested",
          tool_use_id: "m1",
          name: "MultiEdit",
          input: {},
          target_kind: "path",
          target: path,
          edits: [
            { path, old_text: "let a = 1;", new_text: "let a = 2;" },
            { path, old_text: "let z = 1;", new_text: "let z = 2;" },
          ],
        },
      ],
      ws,
    );
    const row = screen.getByRole("button", { name: /^MultiEdit src\\app\.ts/ });
    const hunks = [...openPart(row).querySelectorAll(".diff-file .diff-hunk")];
    expect(hunks.map((h) => [...h.querySelectorAll(".diff-text")].map((t) => t.textContent))).toEqual([
      ["let a = 1;", "let a = 2;"],
      ["let z = 1;", "let z = 2;"],
    ]);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R09
  it("says it waits for the user and still shows the change and its counts while its permission request is open", () => {
    show([editCall, editPermission], ws);
    const row = screen.getByRole("button", { name: "Edit src\\app.ts, Waiting for you, 2 lines added, 1 line removed" });
    expect(row.querySelector('.tool-mark[data-state="waiting"] .glyph[data-tone="caution"]')).not.toBeNull();
    expect(row.querySelector(".tool-detail")?.textContent).toBe("+2\u22121");
    expect(diffLines(row)).toHaveLength(4);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R09
  it("keeps the change it proposed when it fails, with Failed as its detail and its error beneath", () => {
    show([editCall, { type: "tool.result", tool_use_id: "e1", content: "String not found in file.", is_error: true }], ws);
    const row = screen.getByRole("button", { name: /^Edit src\\app\.ts, Failed/ });
    expect(row.querySelector(".tool-detail")?.textContent).toBe("Failed");
    expect(diffLines(row)).toEqual([" keep", "\u2212let a = 1;", "+let a = 2;", "+let b = 3;"]);
    expect(within(openPart(row)).getByText("Error")).toBeTruthy();
    expect(within(openPart(row)).getByText("String not found in file.")).toBeTruthy();
  });

  // verifies: FLOW-READ-TRANSCRIPT-R09
  it("names its first file and how many more, and heads each file's diff with its path", () => {
    show(
      [
        {
          type: "tool.requested",
          tool_use_id: "m1",
          name: "Apply",
          input: {},
          edits: [
            { path: "D:\\Projects\\ersa\\a.ts", old_text: "a", new_text: "b" },
            { path: "D:\\Projects\\ersa\\b.ts", new_text: "c" },
            { path: "D:\\Projects\\ersa\\c.ts", new_text: "d" },
          ],
        },
      ],
      ws,
    );
    const row = screen.getByRole("button", { name: /^Apply a\.ts and 2 more, Running/ });
    expect([...openPart(row).querySelectorAll(".diff-path")].map((p) => p.textContent)).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R13
  it("says above its lines that a change is made everywhere its text occurs, and only then", () => {
    const everywhere: Event = { ...editCall, tool_use_id: "e2", edits: [{ path: "D:\\Projects\\ersa\\src\\app.ts", old_text: "foo", new_text: "bar", every_occurrence: true }] } as Event;
    // Words between them, so each is a card of its own rather than the two a tool group.
    show([editCall, { type: "assistant.text", block_id: "m", text: "And everywhere.", final: true }, everywhere], ws);
    const [once, every] = screen.getAllByRole("button", { name: /^Edit src/ });
    if (!once || !every) throw new Error("two cards expected");
    expect(openPart(once).querySelector(".diff-note")).toBeNull();
    const note = openPart(every).querySelector(".diff-change > .diff-note");
    expect(note?.textContent).toBe("Replaces every occurrence");
    // Above the first line of the change.
    expect(note?.nextElementSibling?.querySelector(".diff-line")).not.toBeNull();
  });
});

describe("a call that never finished", () => {
  const turnEnd: Event = { type: "turn.completed", turn: 1, outcome: "interrupted", duration_ms: 4000, is_error: false };

  // verifies: FLOW-READ-TRANSCRIPT-R16
  it("shows as stopped when its turn ends without its result, with no ring and no clock", () => {
    show([read, turnEnd], ws);
    const row = screen.getByRole("button", { name: "Read docs\\GLOSSARY.md, Stopped" });
    expect(row.querySelector(".tool-mark")?.getAttribute("data-state")).toBe("stopped");
    expect(row.querySelector(".tool-mark .icon")).toBeNull();
    expect(row.querySelector(".tool-mark .glyph")).not.toBeNull();
    expect(row.querySelector(".tool-detail")?.textContent).toBe("Stopped");
  });

  // verifies: FLOW-READ-TRANSCRIPT-R16
  it("shows as stopped when its session ends, a diff card keeping its change", () => {
    show([read, editCall, { type: "session.ended", reason: "backend_exited" }], ws);
    const tool = screen.getByRole("button", { name: "Read docs\\GLOSSARY.md, Stopped" });
    expect(tool.querySelector(".tool-mark .icon")).toBeNull();
    const diff = screen.getByRole("button", { name: "Edit src\\app.ts, Stopped, 2 lines added, 1 line removed" });
    expect(diff.querySelector(".tool-mark .icon")).toBeNull();
    expect(diff.querySelector(".tool-detail")?.textContent).toBe("Stopped");
    expect(diffLines(diff)).toHaveLength(4);
  });
});

describe("a tool card's open part as it opens and closes", () => {
  const plain = HTMLElement.prototype.getBoundingClientRect;
  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = plain;
    document.documentElement.removeAttribute("style");
    dropAnimations();
    vi.unstubAllGlobals();
  });

  it("eases its height through size ease over motion-settle with motion-ease-out, letting go once each ease ends", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    document.documentElement.style.setProperty("--motion-settle", "260ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    // Open, the part is as tall as what it holds; closed, its stylesheet gives it no height.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return { height: this.matches(".tool-open[data-open]") ? 80 : 0, width: 0 } as DOMRect;
    };
    show([read, readDone]);
    const row = screen.getByRole("button", { name: /^Read / });
    const part = openPart(row);
    fireEvent.click(row);
    expect(runs.map((r) => [r.el, r.keyframes, r.options])).toEqual([[part, [{ height: "0px" }, { height: "80px" }], { duration: 260, easing: "ease-out" }]]);
    runs[0]!.animation.finish();
    await ended();
    fireEvent.click(row);
    expect(runs[1]!.keyframes).toEqual([{ height: "80px" }, { height: "0px" }]);
    runs[1]!.animation.finish();
    await ended();
    // Nothing of either ease is left on it: closed, the stylesheet holds it at nothing.
    expect([part.getAttribute("style"), part.dataset.easing]).toEqual([null, undefined]);
  });
});

describe("a tool card whose result carries images", () => {
  // A PNG header stating 640 by 480, so the image's place is set from it before it draws.
  const header = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 2, 128, 0, 0, 1, 224, 8, 6, 0, 0, 0];
  const png = btoa(String.fromCharCode(...header));
  const picture: Event = {
    type: "tool.result",
    tool_use_id: "r1",
    content: "",
    is_error: false,
    images: [
      { media_type: "image/png", data: png },
      { media_type: "image/jpeg", data: "/9j/4AAQ" },
    ],
  };

  // verifies: FLOW-CO-WORK-R03
  it("shows each image under Output as a message's attached image, in its order, and never says No output", () => {
    show([read, picture]);
    const row = screen.getByRole("button", { name: /^Read / });
    fireEvent.click(row);
    const part = openPart(row);
    const images = within(part).getAllByRole("img", { name: "Image from Read" }) as HTMLImageElement[];
    expect(images.map((i) => i.getAttribute("src"))).toEqual([`data:image/png;base64,${png}`, "data:image/jpeg;base64,/9j/4AAQ"]);
    // Each in the place a message's image takes, sized from its header with its proportions kept.
    const place = images[0]!.closest(".tool-images > li > .attachment-image") as HTMLElement;
    expect(place.hasAttribute("data-sized")).toBe(true);
    expect(place.style.getPropertyValue("--image-width")).toBe("640px");
    expect(place.style.getPropertyValue("--image-ratio")).toBe("640 / 480");
    expect(within(part).getByText("Output")).toBeTruthy();
    expect(within(part).queryByText("No output")).toBeNull();
    expect(part.querySelector(".tool-output")).toBeNull();
  });

  // verifies: FLOW-CO-WORK-R03
  it("shows the images above the result's text, and a failed result's under Error", () => {
    show([read, { ...picture, content: "Saved a copy", is_error: true } as Event]);
    const row = screen.getByRole("button", { name: /^Read / });
    fireEvent.click(row);
    const body = openPart(row).querySelector(".tool-open-body") as HTMLElement;
    const order = [...body.querySelectorAll(":scope > :is(.tool-label, .tool-images, .tool-output)")].map((e) => e.textContent === "" ? e.className : (e.textContent ?? ""));
    expect(order.slice(-3)).toEqual(["Error", "tool-images", "Saved a copy"]);
  });

  // verifies: FLOW-CO-WORK-R03
  it("draws an image at most size-attachment-image either way, keeping its proportions", () => {
    const css = readFileSync(join(import.meta.dirname, "AttachedImage.css"), "utf8");
    const rule = (selector: string) => {
      const from = css.slice(css.indexOf(`${selector} {`));
      return from.slice(0, from.indexOf("}"));
    };
    expect(rule(".attachment-image")).toMatch(/max-width: var\(--size-attachment-image\);[\s\S]*max-height: var\(--size-attachment-image\);/);
    expect(rule(".attachment-image[data-sized]")).toMatch(/aspect-ratio: var\(--image-ratio\);/);
    expect(rule(".attachment-image[data-sized]")).toMatch(/width: min\(var\(--image-width\), var\(--size-attachment-image\), calc\(var\(--size-attachment-image\) \* var\(--image-aspect\)\)\);/);
    expect(rule(".attachment-image[data-sized] img")).toMatch(/object-fit: contain;/);
  });

  it("eases the open card's height when its result arrives while it is open", async () => {
    const plain = HTMLElement.prototype.getBoundingClientRect;
    try {
      motionSetting(false);
      const runs = fakeAnimations();
      document.documentElement.style.setProperty("--motion-settle", "260ms");
      document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
      let tall = 40;
      HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
        return { height: this.matches(".tool-open[data-open]") ? tall : 0, width: 0 } as DOMRect;
      };
      const view = (steps: Event[]) =>
        createElement(Transcript, { title: "Tools", view: { id: "s1", transcript: transcriptOf(steps), stream: { state: "live" as const } }, onDecide: () => {}, onAnswer: () => {} });
      const { rerender } = render(view([read]));
      const row = screen.getByRole("button", { name: /^Read / });
      fireEvent.click(row);
      runs[0]!.animation.finish();
      await ended();
      tall = 280;
      rerender(view([read, picture]));
      expect(runs.at(-1)?.keyframes).toEqual([{ height: "40px" }, { height: "280px" }]);
      runs.at(-1)!.animation.finish();
      await ended();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = plain;
      document.documentElement.removeAttribute("style");
      dropAnimations();
    }
  });
});
