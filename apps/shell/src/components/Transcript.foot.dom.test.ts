// @vitest-environment jsdom
// The foot of the turn the agent works on (GLOSSARY, Working mark): the working mark, the time since the turn started, counting,
// and the turn's output tokens once any are known; gone once the turn completes, and never for a session from history.

import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Envelope, Event } from "../protocol/agent-events.gen";
import { EVENT_VERSION, type Transcript as Model, apply, emptyTranscript } from "../session/transcript";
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

  it("is never shown for a session read from history", () => {
    // The record holds messages, not turns (PROTO-AGENT-EVENTS, Sequencing): what a session read from it shows.
    const history = [envelope(0, { type: "user.message", origin: "human", text: "Fix it." }, "record"), envelope(1, { type: "assistant.text", block_id: "m1/0", text: "Fixed.", final: true }, "record")];
    render(draw(history.reduce(apply, emptyTranscript), start + 12_000));
    expect(foot()).toBeNull();
  });
});
