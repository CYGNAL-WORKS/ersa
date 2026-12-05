// @vitest-environment jsdom
// A message from another session in the transcript (FLOW-CO-WORK-R02), rendered from the replay of a recorded
// session (2.1.330/06-pair-messaging-b): session A messages B, which is idle and starts a turn on it.

import { act, cleanup, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { Envelope } from "../protocol/agent-events.gen";
import { events } from "../session/replays";
import { EVENT_VERSION, type Transcript as Shown, apply, emptyTranscript } from "../session/transcript";
import { Transcript } from "./Transcript";

afterEach(cleanup);

const draw = (transcript: Shown) =>
  render(createElement(Transcript, { title: "Peer", view: { id: "s1", transcript, stream: { state: "live" } }, onDecide: () => {}, onAnswer: () => {} }));

const replayed = () => events("2.1.330-06-pair-messaging-b").reduce(apply, emptyTranscript);

describe("a message from another session in the transcript", () => {
  // verifies: FLOW-CO-WORK-R02
  it("shows it as from the session that sent it, naming it, and never as the person's own", async () => {
    draw(replayed());
    await act(async () => {});
    const message = screen.getByRole("group", { name: "Message from scratch-a-542672" });
    expect(within(message).getByText("From scratch-a-542672")).toBeTruthy();
    expect(within(message).getByText("Hello from A")).toBeTruthy();
    expect(message.classList.contains("transcript-peer")).toBe(true);
    // Not the person's bubble: no bubble heard as "You" holds it, and the CLI's wrapper never shows.
    const own = screen.queryAllByRole("group", { name: "You" });
    expect(own.some((bubble) => bubble.textContent?.includes("Hello from A"))).toBe(false);
    expect(screen.queryByText(/cross-session-message/)).toBeNull();
  });

  // verifies: FLOW-CO-WORK-R02
  it("says another session sent it when the backend doesn't name the session", async () => {
    const envelope: Envelope = {
      v: EVENT_VERSION,
      session_id: "s1",
      seq: 0,
      ts: "2026-12-05T09:00:00Z",
      source: { backend: "claude-code", backend_version: "2.1.330", input: "live" },
      event: { type: "user.message", text: "Done.", origin: "peer_session" },
    };
    draw(apply(emptyTranscript, envelope));
    await act(async () => {});
    const message = screen.getByRole("group", { name: "Message from another session" });
    expect(within(message).getByText("From another session")).toBeTruthy();
    expect(within(message).getByText("Done.")).toBeTruthy();
  });
});
