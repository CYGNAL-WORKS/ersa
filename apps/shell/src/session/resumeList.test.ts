import { describe, expect, it } from "vitest";
import { describeError } from "../core/client";
import { bringInOutcome, rowKey } from "./resumeList";

const refused = (data: object, message = "session.bring_in: refused") => ({ kind: "rpc", error: { code: -32000, message, data } });

// What `session.bring_in`'s answers mean on the Resume list (FLOW-RESUME-SESSION-R35; PROTO-CORE-API-R171).
describe("a bring-in's answer", () => {
  // verifies: FLOW-RESUME-SESSION-R35
  it("opens the session Core already holds when it names it", () => {
    expect(bringInOutcome(refused({ kind: "invalid_state", detail: "s42" }, "session.bring_in: session s42 already has that record"), describeError)).toEqual({ ok: true, id: "s42" });
  });

  // verifies: FLOW-RESUME-SESSION-R35
  it("says every other refusal in the person's terms, never naming a workspace by id", () => {
    expect(bringInOutcome(refused({ kind: "invalid_state", detail: "busy" }, "session.bring_in: workspace w1 is busy"), describeError)).toEqual({
      ok: false,
      message: "Its folder is busy. Try again once the work there is done.",
    });
    expect(bringInOutcome(refused({ kind: "invalid_state" }, "session.bring_in: workspace w1 is not ready"), describeError)).toEqual({
      ok: false,
      message: "Its folder isn't ready. Try again in a moment.",
    });
    // Its folder still being listed for the list's own reading answers the same.
    expect(bringInOutcome(refused({ kind: "permission" }, "session.bring_in: the folder of workspace w1 could not be listed"), describeError)).toEqual({
      ok: false,
      message: "Ersa couldn't read its folder in time. Try again in a moment.",
    });
    expect(bringInOutcome(refused({ kind: "not_found" }, "session.bring_in: no record b1 of backend claude-code in the folder of workspace w1"), describeError)).toEqual({
      ok: false,
      message: "It's no longer in its project.",
    });
    // Any other is said as any refusal is.
    expect(bringInOutcome(refused({ kind: "backend_missing" }, "session.bring_in: no adapter for backend copilot"), describeError)).toEqual({ ok: false, message: "no adapter for backend copilot" });
    expect(bringInOutcome({ kind: "unavailable", message: "Ersa can't reach Core." }, describeError)).toEqual({ ok: false, message: "Ersa can't reach Core." });
  });
});

describe("a row's key", () => {
  it("names the record by its backend and the backend's id", () => {
    expect(rowKey({ backend: "claude-code", backend_session_id: "b1" })).not.toBe(rowKey({ backend: "copilot", backend_session_id: "b1" }));
    expect(rowKey({ backend: "claude-code", backend_session_id: "b1" })).toBe(rowKey({ backend: "claude-code", backend_session_id: "b1" }));
  });
});
