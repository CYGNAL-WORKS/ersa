// @vitest-environment jsdom
// The screen's one focal glow in the transcript (DESIGN.md, Elevation & Depth): of the permission requests open at
// once, the oldest holds it, the one to answer first; once it is answered, the next takes it.

import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { Envelope, Event } from "../protocol/agent-events.gen";
import { EVENT_VERSION, type Transcript as Model, apply, emptyTranscript } from "../session/transcript";
import { Transcript } from "./Transcript";

const envelope = (seq: number, event: Event): Envelope => ({
  v: EVENT_VERSION,
  session_id: "s1",
  seq,
  ts: "2026-12-10T09:00:00.000Z",
  source: { backend: "claude-code", backend_version: "2.1.316", input: "live" },
  event,
});
const asks = (seq: number, id: string, tool: string) =>
  envelope(seq, {
    type: "permission.requested",
    request_id: id,
    tool_use_id: `t-${id}`,
    tool_name: tool,
    input: { file_path: `${id}.txt` },
    suggestions: [],
    flags: { default_to_no: false, suppress_always_allow: false, requires_user_interaction: false, classifier_approvable: false },
  });
const decided = (seq: number, id: string) => envelope(seq, { type: "permission.decided", request_id: id, behavior: "allow", decided_by: "user" });

const draw = (transcript: Model) =>
  createElement(Transcript, { title: "Two writes", view: { id: "s1", transcript, stream: { state: "live" } }, onDecide: () => {}, onAnswer: () => {} });
const glowing = () => [...document.querySelectorAll(".transcript-permission[data-glow]")].map((el) => el.getAttribute("aria-label"));

afterEach(cleanup);

describe("the focal glow in the transcript", () => {
  it("is held by the oldest of the open permission requests alone, then passes to the next once it is answered", () => {
    const both = [asks(0, "r1", "Write"), asks(1, "r2", "Edit")].reduce(apply, emptyTranscript);
    const { rerender } = render(draw(both));
    expect(document.querySelectorAll(".transcript-permission[data-open]")).toHaveLength(2);
    expect(glowing()).toEqual(["Permission: Write"]);
    rerender(draw(apply(both, decided(2, "r1"))));
    expect(glowing()).toEqual(["Permission: Edit"]);
    rerender(draw(apply(apply(both, decided(2, "r1")), decided(3, "r2"))));
    expect(glowing()).toEqual([]);
  });
});
