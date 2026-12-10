// @vitest-environment jsdom
// The foot of the turn the agent works on (GLOSSARY, Working mark): the working mark, the time since the turn started, counting,
// and the turn's output tokens once any are known; gone once the turn completes, and never for a session from history.

import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Envelope, Event } from "../protocol/agent-events.gen";
import { EVENT_VERSION, type Transcript as Model, apply, emptyTranscript } from "../session/transcript";
import { dropAnimations, ended, fakeAnimations, motionSetting } from "../theme/motion/testing";
import { Transcript } from "./Transcript";

const start = Date.parse("2026-11-01T09:00:00Z");
const envelope = (seq: number, event: Event, input: "live" | "record" = "live"): Envelope => ({
  v: EVENT_VERSION,
  session_id: "s1",
  seq,
  ts: new Date(start).toISOString(),
  source: { backend: "claude-code", backend_version: "2.1.316", input },
  event,
});
const turnStarted = (input: "live" | "record" = "live") => envelope(0, { type: "turn.started", turn: 1, trigger: "user" }, input);
const tokens = (seq: number, n: number) => envelope(seq, { type: "usage.updated", turn_output_tokens: n });
const permission = (seq: number) =>
  envelope(seq, {
    type: "permission.requested",
    request_id: "r1",
    tool_use_id: "t1",
    tool_name: "Bash",
    input: { command: "pnpm test" },
    suggestions: [],
    flags: { default_to_no: false, suppress_always_allow: false, requires_user_interaction: false, classifier_approvable: false },
  });
const decided = (seq: number) => envelope(seq, { type: "permission.decided", request_id: "r1", behavior: "allow", decided_by: "user" });
const question = (seq: number) =>
  envelope(seq, { type: "question.asked", request_id: "q1", questions: [{ id: "a", text: "Which branch?", multi_select: false, takes_text: true }] });
const answered = (seq: number) => envelope(seq, { type: "question.answered", request_id: "q1", answers: [{ id: "a", value: "main", own_words: true }], declined: false, answered_by: "user" });
const completed = (seq: number) => envelope(seq, { type: "turn.completed", turn: 1, outcome: "success", duration_ms: 1, is_error: false });

const draw = (transcript: Model, now?: number) =>
  createElement(Transcript, { title: "Fix the reconnect", view: { id: "s1", transcript, stream: { state: "live" } }, onDecide: () => {}, onAnswer: () => {}, now });
const foot = () => document.querySelector(".transcript-foot");

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the running turn's foot", () => {
  it("shows the breathing accent mark and the time since the turn started, counting each second", () => {
    vi.useFakeTimers({ now: start + 12_000 });
    render(draw(apply(emptyTranscript, turnStarted())));
    const mark = screen.getByRole("img", { name: "Working" });
    expect(mark.classList.contains("glyph")).toBe(true);
    expect(mark.classList.contains("motion-breath")).toBe(true);
    expect(mark.getAttribute("data-tone")).toBe("accent");
    expect(foot()?.textContent).toBe("12s");
    // The clock is a timer, not a motion: it counts whatever reduced motion says.
    act(() => vi.advanceTimersByTime(1000));
    expect(foot()?.textContent).toBe("13s");
  });

  it("shows the mark alone in the turn's first second, then the time, a middle dot and the tokens once any are known", () => {
    const running = apply(emptyTranscript, turnStarted());
    const { rerender } = render(draw(running, start + 400));
    expect(screen.getByRole("img", { name: "Working" })).toBeTruthy();
    expect(foot()?.textContent).toBe("");
    rerender(draw(apply(running, tokens(1, 1234)), start + 185_000));
    expect(foot()?.textContent).toBe("3m 5s · 1.2k tokens");
    rerender(draw(apply(running, tokens(1, 348)), start + 400));
    expect(foot()?.textContent).toBe("348 tokens");
  });

  it("goes once the turn completes", () => {
    const running = apply(emptyTranscript, turnStarted());
    const { rerender } = render(draw(running, start + 12_000));
    expect(foot()).not.toBeNull();
    rerender(draw(apply(running, completed(1)), start + 13_000));
    expect(screen.queryByRole("img", { name: "Working" })).toBeNull();
    expect(foot()).toBeNull();
  });

  it("fades out where it sat once the turn completes, out of reach and unheard, then goes", async () => {
    document.documentElement.style.setProperty("--motion-quick", "140ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    motionSetting(false);
    const runs = fakeAnimations();
    try {
      const running = apply(emptyTranscript, turnStarted());
      const { rerender } = render(draw(running, start + 12_000));
      const leaving = foot();
      rerender(draw(apply(running, completed(1)), start + 13_000));
      // Still there while its fade plays back, as Presence keeps a leaving element (DESIGN.md, Motion: Exit).
      expect(foot()).toBe(leaving);
      expect([leaving?.hasAttribute("inert"), leaving?.getAttribute("aria-hidden")]).toEqual([true, "true"]);
      expect(runs.filter((r) => r.el === leaving).map((r) => r.options.direction)).toEqual(["reverse"]);
      for (const r of runs) r.animation.finish();
      await act(ended);
      expect(foot()).toBeNull();
    } finally {
      dropAnimations();
      vi.unstubAllGlobals();
      document.documentElement.removeAttribute("style");
    }
  });

  it("steps aside while the turn waits on the user's answer to a request or a question, and comes back counting from the turn's start", () => {
    const running = apply(emptyTranscript, turnStarted());
    const asking = apply(running, permission(1));
    const { rerender } = render(draw(asking, start + 40_000));
    expect(screen.queryByRole("img", { name: "Working" })).toBeNull();
    rerender(draw(apply(asking, decided(2)), start + 41_000));
    expect(foot()?.textContent).toBe("41s");
    const questioned = apply(apply(asking, decided(2)), question(3));
    rerender(draw(questioned, start + 50_000));
    expect(screen.queryByRole("img", { name: "Working" })).toBeNull();
    rerender(draw(apply(questioned, answered(4)), start + 52_000));
    expect(foot()?.textContent).toBe("52s");
  });

  it("is never shown for a session read from history", () => {
    // The record holds messages, not turns (PROTO-AGENT-EVENTS, Sequencing): what a session read from it shows.
    const history = [envelope(0, { type: "user.message", origin: "human", text: "Fix it." }, "record"), envelope(1, { type: "assistant.text", block_id: "m1/0", text: "Fixed.", final: true }, "record")];
    render(draw(history.reduce(apply, emptyTranscript), start + 12_000));
    expect(foot()).toBeNull();
  });
});
