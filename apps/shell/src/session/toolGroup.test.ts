// The transcript's rows and a tool group's summary (issue #978, Test seams): what a run holds, what ends one, and what
// its row says, as pure functions over transcript items.

import { describe, expect, it } from "vitest";
import type { Event } from "../protocol/agent-events.gen";
import { callShown, groupSummary, rowsOf, type Tool } from "./toolGroup";
import { EVENT_VERSION, type Item, apply, emptyTranscript } from "./transcript";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 30, 9, 0, seconds)).toISOString();

/** The items of a session whose events came at the given seconds, or one second apart. */
const itemsOf = (events: (Event | [number, Event])[]): Item[] =>
  events
    .map((step, seq) => {
      const [seconds, event] = Array.isArray(step) ? step : [seq, step];
      return { v: EVENT_VERSION, session_id: "s1", seq, ts: at(seconds), source: { backend: "claude-code", backend_version: "2.1.330", input: "live" as const }, event };
    })
    .reduce(apply, emptyTranscript).items;

type Requested = Extract<Event, { type: "tool.requested" }>;
const call = (id: string, more: Partial<Requested> = {}): Event => ({ type: "tool.requested", tool_use_id: id, name: "Tool", input: {}, ...more });
const on = (id: string, target_kind: NonNullable<Requested["target_kind"]>, target: string, more: Partial<Requested> = {}) => call(id, { target_kind, target, ...more });
const edits = (...paths: string[]) => ({ edits: paths.map((path) => ({ path, old_text: "a", new_text: "b" })) as unknown as Requested["edits"] });
const done = (id: string, is_error = false): Event => ({ type: "tool.result", tool_use_id: id, content: "", is_error });
const thought = (id: string): Event => ({ type: "assistant.thinking", block_id: id, final: true });
const text: Event = { type: "assistant.text", block_id: "words", text: "So far so good.", final: true };
const stop: Event = { type: "turn.completed", turn: 1, outcome: "success", duration_ms: 1, is_error: false };
const flags = { default_to_no: false, suppress_always_allow: false, requires_user_interaction: false, classifier_approvable: false };

/** Rows in short: a run as its members' keys, then what shows below it; a block as its kind. */
const shape = (items: readonly Item[], nested: string[] = []) =>
  rowsOf(items, new Set(nested.map((id) => `tool:${id}`))).map((row) =>
    row.kind === "block" ? row.item.kind : [row.run.members.map((m) => m.key.split(":")[1]).join(" "), ...row.run.tail.map((m) => `then ${m.key.split(":")[1]}`)].join(" "),
  );
const calls = (items: readonly Item[]) => items.filter((i): i is Tool => i.kind === "tool");
const summed = (events: (Event | [number, Event])[], workspace?: string) => groupSummary(calls(itemsOf(events)), workspace);

describe("a run of tool calls", () => {
  // verifies: FLOW-READ-TRANSCRIPT-R20
  it("holds the calls in a row and the thinking between them, in order", () => {
    expect(shape(itemsOf([call("a"), done("a"), thought("t"), call("b"), call("c")]))).toEqual(["a t b c"]);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R20
  it("leaves out the thinking before its first call and after its last, until the next call takes that in", () => {
    const events = [thought("before"), call("a"), call("b"), thought("after")];
    expect(shape(itemsOf(events))).toEqual(["thinking", "a b then after"]);
    expect(shape(itemsOf([...events, call("c")]))).toEqual(["thinking", "a b after c"]);
    expect(shape(itemsOf([...events, text, call("c")]))).toEqual(["thinking", "a b then after", "assistant", "c"]);
  });

  const ends: [string, Event, string][] = [
    ["the agent's words", text, "assistant"],
    ["a message from the person", { type: "user.message", origin: "human", text: "Wait" }, "user"],
    ["a message from another session", { type: "user.message", origin: "peer_session", text: "Done" }, "user"],
    ["a permission request", { type: "permission.requested", request_id: "p", tool_use_id: "a", tool_name: "Tool", input: {}, suggestions: [], flags }, "permission"],
    ["a question", { type: "question.asked", request_id: "q", questions: [] as never }, "question"],
    ["a problem", { type: "error", code: "backend_error", message: "Broken", recoverable: true }, "problem"],
    ["a notice", { type: "session.notice", message: "Compacted" } as Event, "notice"],
    ["the session's end", { type: "session.ended", reason: "user_stopped" }, "ended"],
  ];
  // verifies: FLOW-READ-TRANSCRIPT-R20
  it.each(ends)("ends at %s", (_, event, kind) => {
    expect(shape(itemsOf([call("a"), event, call("b")]))).toEqual(["a", kind, "b"]);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R20
  it("goes on past what shows nothing: usage, a turn's end, a message the backend wrote", () => {
    expect(shape(itemsOf([call("a"), { type: "usage.updated", turn_output_tokens: 5 }, stop, { type: "user.message", origin: "system", text: "<system-reminder>" }, call("b")]))).toEqual(["a b"]);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R20
  it("leaves out a subagent's own calls, which end no run, and holds the call that started it", () => {
    expect(shape(itemsOf([call("a"), call("agent"), call("n1", { parent_tool_use_id: "agent" }), call("b")]), ["n1"])).toEqual(["a agent b"]);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R20
  it("holds no call with a parent, so one whose parent isn't there stands alone", () => {
    expect(shape(itemsOf([call("a"), call("b"), call("n", { parent_tool_use_id: "gone" }), call("c"), call("d")]))).toEqual(["a b", "n", "c d"]);
  });

  it("is the same object while it holds the same items, so only a run that changed is drawn again", () => {
    const items = itemsOf([call("a"), done("a"), text, call("b"), thought("t")]);
    const first = rowsOf(items, new Set());
    const [ran] = itemsOf([call("a"), text, call("b"), done("b")]).slice(-1);
    const next = rowsOf([...items.slice(0, 2), ran!, items[3]!], new Set(), first);
    expect(next[0]).toBe(first[0]);
    expect(next[2]).not.toBe(first[2]);
    expect(rowsOf([...items, itemsOf([thought("u")])[0]!], new Set(), first)[2]).not.toBe(first[2]);
  });
});

describe("the call a group's row shows", () => {
  const items = calls(itemsOf([call("a"), call("b"), call("c"), done("c")]));

  // verifies: FLOW-READ-TRANSCRIPT-R22
  it("is the one requested last of those running or waiting, and none once every call has ended", () => {
    expect(callShown(items, new Set())?.key).toBe("tool:b");
    expect(callShown(items, new Set(["tool:a"]))?.key).toBe("tool:b");
    expect(callShown(calls(itemsOf([call("a"), call("b"), done("b")])), new Set(["tool:a"]))?.key).toBe("tool:a");
    expect(callShown(calls(itemsOf([call("a"), call("b"), done("b"), stop])), new Set(["tool:a"]))).toBeUndefined();
  });
});

describe("a group's summary", () => {
  // verifies: FLOW-READ-TRANSCRIPT-R21
  it("has a phrase for each kind of call, files edited first and the rest as each kind first appears", () => {
    const events = [
      on("1", "command", "ls"),
      on("2", "path", "a.ts"),
      on("3", "search", "x"),
      on("4", "address", "https://example.com"),
      on("5", "task", "Count files"),
      call("6"),
      on("7", "path", "a.ts", edits("a.ts")),
    ];
    expect(summed(events).did).toBe("Edited 1 file, ran 1 command, read 1 file, ran 1 search, fetched 1 page, ran 1 subagent, used 1 tool");
    // Each kind twice, asked for the other way around.
    const twice = [...events].reverse().flatMap((e) => {
      const { tool_use_id, target, ...rest } = e as Requested;
      const other = { ...rest, tool_use_id: `${tool_use_id}b`, ...(target !== undefined ? { target: `${target}2` } : {}), ...(rest.edits ? edits("b.ts") : {}) } as Event;
      return [e, other];
    });
    expect(summed(twice).did).toBe("Edited 2 files, used 2 tools, ran 2 subagents, fetched 2 pages, ran 2 searches, read 2 files, ran 2 commands");
  });

  // verifies: FLOW-READ-TRANSCRIPT-R21
  it("counts files by their paths, each once however a call names it, and every other call by itself", () => {
    const root = "D:\\Projects\\ersa";
    expect(summed([on("1", "path", `${root}\\src\\a.ts`), on("2", "path", "src/A.ts"), on("3", "path", "src/b.ts")], root).did).toBe("Read 2 files");
    expect(summed([on("1", "path", "/ersa/a.ts"), on("2", "path", "/ersa/A.ts")], "/ersa").did).toBe("Read 2 files");
    expect(summed([call("1", edits("a.ts", "b.ts", "a.ts")), call("2", edits("b.ts"))]).did).toBe("Edited 2 files");
    expect(summed([on("1", "command", "ls"), on("2", "command", "ls")]).did).toBe("Ran 2 commands");
  });

  // verifies: FLOW-READ-TRANSCRIPT-R21
  it("says how many failed and then how many stopped, only when any did, and marks itself by the worst", () => {
    expect(summed([call("a"), done("a"), call("b"), done("b")])).toMatchObject({ state: "done" });
    expect(summed([call("a"), done("a"), call("b"), done("b")]).outcomes).toBeUndefined();
    expect(summed([call("a"), done("a", true), call("b"), done("b", true)])).toMatchObject({ did: "Used 2 tools", outcomes: "2 failed", state: "failed" });
    expect(summed([call("a"), done("a"), call("b"), stop])).toMatchObject({ outcomes: "1 stopped", state: "stopped" });
    // A result that came after its turn's end: the call finished after all.
    expect(summed([call("a"), done("a"), call("b"), stop, done("b")]).outcomes).toBeUndefined();
    expect(summed([call("a"), call("b"), done("b", true), stop])).toMatchObject({ outcomes: "1 failed, 1 stopped", state: "failed" });
  });

  // verifies: FLOW-READ-TRANSCRIPT-R21
  it("lasts from its first call's request to the latest result, and says nothing when no call has one", () => {
    // The first call ends last, and each call's own measure is not what counts.
    const events: [number, Event][] = [[0, call("a")], [2, call("b")], [5, { ...done("b"), duration_ms: 90_000 } as Event], [42, done("a")]];
    expect(summed(events).duration).toBe("42s");
    expect(summed([[0, call("a")], [9, call("b")], [30, stop]]).duration).toBeUndefined();
  });
});
