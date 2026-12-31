// @vitest-environment jsdom
// What arrives in the transcript while the person watches fades in (DESIGN.md, Motion: a sent message, streaming
// prose): a message's bubble, and each piece of the agent's text as it arrives. What was there when the transcript was
// drawn, what a catch-up brings in one change, and what arrives while the stream is not live, appear at once.

import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dropAnimations, fakeAnimations, motionSetting } from "../theme/motion/testing";
import type { StartRow } from "../session/start";
import type { Envelope, Event } from "../protocol/agent-events.gen";
import type { SessionView } from "../session/follow";
import { EVENT_VERSION, type Transcript as Model, apply, emptyTranscript } from "../session/transcript";
import { Transcript } from "./Transcript";

const envelope = (seq: number, event: Event, input: "live" | "record" = "live"): Envelope => ({
  v: EVENT_VERSION,
  session_id: "s1",
  seq,
  ts: "2026-12-10T09:00:00.000Z",
  source: { backend: "claude-code", backend_version: "2.1.316", input },
  event,
});
const said = (seq: number, text: string, input: "live" | "record" = "live") => envelope(seq, { type: "user.message", origin: "human", text }, input);
const wrote = (seq: number, block: string, text: string, final = false, input: "live" | "record" = "live") =>
  envelope(seq, { type: "assistant.text", block_id: block, text, final }, input);
const peer = (seq: number, text: string) => envelope(seq, { type: "user.message", origin: "peer_session", peer: { address: "uds:p1", name: "Docs" }, text });

const history = [said(0, "Fix the reconnect.", "record"), wrote(1, "m1/0", "Fixed it.", true, "record")].reduce(apply, emptyTranscript);
const more = (transcript: Model, ...envelopes: Envelope[]) => envelopes.reduce(apply, transcript);

const live = { state: "live" } as const;
const draw = (transcript: Model, stream: SessionView["stream"] = live, view: Partial<SessionView> = {}) =>
  createElement(Transcript, {
    title: "Fix the reconnect",
    view: { id: "s1", transcript, stream, ...view },
    onDecide: () => {},
    onAnswer: () => {},
  });

const arrived = () => [...document.querySelectorAll("[data-arrived]")].map((el) => el.textContent);
const pieces = () => [...document.querySelectorAll(".agent-text-arrived")].map((el) => el.textContent);
const bubbles = () => [...document.querySelectorAll(".transcript-user")];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("arrivals in the transcript", () => {
  it("shows a session's history at once when it is drawn, with nothing fading", () => {
    const { rerender } = render(draw(history));
    expect(bubbles()).toHaveLength(1);
    expect(arrived()).toEqual([]);
    expect(pieces()).toEqual([]);
    // Drawn again with nothing new, it stays still.
    rerender(draw(history));
    expect(arrived()).toEqual([]);
    expect(pieces()).toEqual([]);
  });

  it("shows what a catch-up brings in one change at once, and fades only what arrives after", () => {
    // A session chosen again: what the window kept, while it catches up, then what came since in one change.
    const { rerender } = render(draw(history, { state: "subscribing" }, { catchingUp: true }));
    const since = more(history, said(2, "And the retry?"), wrote(3, "m2/0", "Retry too."));
    // Core held up to event 3 when it answered.
    rerender(draw(since, { state: "subscribing" }, { catchingUp: true, liveFrom: 3 }));
    rerender(draw(since, live, { liveFrom: 3 }));
    expect(arrived()).toEqual([]);
    expect(pieces()).toEqual([]);
    // Then, watching, a new message arrives and fades: the first event after what was missed.
    rerender(draw(more(since, said(4, "Thanks.")), live, { liveFrom: 3 }));
    expect(arrived()).toEqual(["Thanks."]);
  });

  it("fades a sent message's bubble as it arrives, and keeps the bubbles before it still", () => {
    const { rerender } = render(draw(history));
    rerender(draw(more(history, said(2, "And the retry?"))));
    expect(arrived()).toEqual(["And the retry?"]);
    expect(bubbles()[0]?.hasAttribute("data-arrived")).toBe(false);
  });

  it("fades a message from another session as the person's own", () => {
    const { rerender } = render(draw(history));
    rerender(draw(more(history, peer(2, "Docs are done."))));
    expect(document.querySelector(".transcript-peer")?.hasAttribute("data-arrived")).toBe(true);
  });

  it("fades in the notes that arrive: a background task's end, a turn's, and the session's", () => {
    const { rerender } = render(draw(history));
    const task: Event = { type: "task.ended", status: "completed" };
    const shown = more(history, envelope(2, task));
    rerender(draw(shown));
    expect(arrived()).toEqual(["A background task completed."]);
    rerender(draw(more(shown, envelope(3, { type: "turn.completed", turn: 1, outcome: "interrupted", duration_ms: 5, is_error: true }), envelope(4, { type: "session.ended", reason: "user_stopped" }))));
    expect(arrived()).toHaveLength(3);
    // Chosen again, the session shows them at once.
    cleanup();
    render(draw(shown));
    expect(arrived()).toEqual([]);
  });

  it("fades the agent's text piece by piece as it grows, from transparent, each piece once", () => {
    const { rerender } = render(draw(history));
    let shown = more(history, wrote(2, "m2/0", "Retry"));
    rerender(draw(shown));
    expect(pieces()).toEqual(["Retry"]);
    shown = more(shown, wrote(3, "m2/0", "Retry is fixed"));
    rerender(draw(shown));
    expect(pieces()).toEqual(["Retry", " is fixed"]);
    // A change that leaves the text as it was adds no piece.
    rerender(draw(more(shown, wrote(4, "m2/0", "Retry is fixed", true))));
    expect(pieces()).toEqual(["Retry", " is fixed"]);
    // The words read whole.
    expect(document.querySelectorAll(".agent-text")[1]?.textContent).toBe("Retry is fixed");
  });

  it("fades only what a block from history gains while the person watches", () => {
    // A reply still streaming when the session was chosen again: what it had shows at once, the rest fades.
    const streaming = more(history, wrote(2, "m2/0", "Half of"));
    const { rerender } = render(draw(streaming));
    rerender(draw(more(streaming, wrote(3, "m2/0", "Half of it, then the rest"))));
    expect(pieces()).toEqual([" it, then the rest"]);
  });

  it("shows words that arrived live at once when the session is chosen again, and fades only what they gain after", () => {
    const { rerender, unmount } = render(draw(history));
    const shown = more(history, wrote(2, "m2/0", "Retry"), wrote(3, "m2/0", "Retry is fixed"));
    rerender(draw(more(history, wrote(2, "m2/0", "Retry"))));
    rerender(draw(shown));
    expect(pieces()).toEqual(["Retry", " is fixed"]);
    // Another session chosen, then this one again: the transcript is drawn afresh from what the window kept.
    unmount();
    const again = render(draw(shown));
    expect(pieces()).toEqual([]);
    again.unmount();
    // Drawn afresh once more, its words come from what was kept when last drawn; what they gain then fades alone.
    const third = render(draw(shown));
    third.rerender(draw(more(shown, wrote(4, "m2/0", "Retry is fixed, and tested"))));
    expect(pieces()).toEqual([", and tested"]);
  });

  it("fades several blocks that arrive in one change together, each as one piece", () => {
    const { rerender } = render(draw(history));
    rerender(draw(more(history, wrote(2, "m2/0", "One"), wrote(3, "m2/0", "One, two"), wrote(4, "m2/1", "Three"))));
    expect(pieces()).toEqual(["One, two", "Three"]);
  });

  it("shows what a subscribe again brings of what was missed at once, and fades what arrives after it", () => {
    const { rerender } = render(draw(history, live, { liveFrom: 1 }));
    // The connection drops; subscribing again, Core answers that it holds up to event 3, then sends events 2 and 3,
    // one change each, while the stream is live.
    rerender(draw(history, { state: "offline" }, { liveFrom: 1 }));
    rerender(draw(history, { state: "subscribing" }, { liveFrom: 1 }));
    rerender(draw(history, live, { liveFrom: 3 }));
    const missed = more(history, said(2, "And the retry?"));
    rerender(draw(missed, live, { liveFrom: 3 }));
    rerender(draw(more(missed, wrote(3, "m2/0", "Retry too.")), live, { liveFrom: 3 }));
    expect(arrived()).toEqual([]);
    expect(pieces()).toEqual([]);
    rerender(draw(more(missed, wrote(3, "m2/0", "Retry too."), wrote(4, "m2/0", "Retry too. Done.")), live, { liveFrom: 3 }));
    expect(pieces()).toEqual([" Done."]);
  });

  it("shows what arrives while the stream is offline or subscribing at once", () => {
    const { rerender } = render(draw(history));
    rerender(draw(more(history, said(2, "And the retry?")), { state: "subscribing" }));
    expect(arrived()).toEqual([]);
  });

  it("fades streamed words inside formatting, a list and a code block, and never puts a piece between a list's items", () => {
    const { rerender } = render(draw(history));
    const first = "Steps:\n\n- **one**\n- two";
    const shown = more(history, wrote(2, "m2/0", first));
    rerender(draw(shown));
    rerender(draw(more(shown, wrote(3, "m2/0", `${first}\n\n\`\`\`sh\npnpm test\n\`\`\``))));
    // Every piece sits inside a block, never directly in a list.
    for (const piece of document.querySelectorAll(".agent-text-arrived")) expect(piece.parentElement?.tagName).not.toBe("UL");
    expect(pieces().join("")).toContain("one");
    expect(document.querySelector(".code-block-code .agent-text-arrived")?.textContent).toBe("pnpm test");
  });

  // Last in this file: once the theme gives motion-stream, it is kept for the module's life.
  const fadesFrom = () =>
    [...document.querySelectorAll(".agent-text-arrived")].map((el) => [el.textContent, (el as HTMLElement).style.animationDelay || "0ms"]);

  it("goes on with a piece's fade from where it was when its Markdown changes shape part-way, and keeps a kept span's timing", () => {
    document.documentElement.style.setProperty("--motion-stream", "1000ms");
    let now = 5_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { rerender } = render(draw(history));
    let shown = more(history, wrote(2, "m2/0", "Try **again"));
    rerender(draw(shown));
    expect(fadesFrom()).toEqual([["Try **again", "0ms"]]);
    // 300 ms on, the emphasis closes: the piece's words are drawn afresh, in bold, 300 ms into their fade.
    now += 300;
    shown = more(shown, wrote(3, "m2/0", "Try **again** now"));
    rerender(draw(shown));
    expect(fadesFrom()).toEqual([
      ["Try ", "0ms"],
      ["again", "-300ms"],
      [" now", "0ms"],
    ]);
    // A span kept as the words grow keeps the timing it was drawn with.
    now += 200;
    rerender(draw(more(shown, wrote(4, "m2/0", "Try **again** now, then"))));
    expect(fadesFrom()).toEqual([
      ["Try ", "0ms"],
      ["again", "-300ms"],
      [" now", "0ms"],
      [", then", "0ms"],
    ]);
  });

  it("stops fading a piece once motion-stream has passed, keeping its span, so it shows at once when its Markdown changes shape", () => {
    let now = 5_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { rerender } = render(draw(history));
    let shown = more(history, wrote(2, "m2/0", "Try **again"));
    rerender(draw(shown));
    expect(pieces()).toEqual(["Try **again"]);
    // A second later the first piece has faded; only the new words fade, though the emphasis's marks went from the
    // words before them.
    now += 1_000;
    shown = more(shown, wrote(3, "m2/0", "Try **again** now"));
    rerender(draw(shown));
    expect(pieces()).toEqual([" now"]);
    // The first piece's words, drawn afresh in bold as the emphasis closed, stay still, in their span.
    expect(document.querySelector("strong")?.textContent).toBe("again");
    expect(document.querySelector("strong [data-piece]")?.classList.contains("agent-text-arrived")).toBe(false);
  });

  it("fades exactly the words a closing link adds after a pause, though its address, streamed in pieces, is no longer drawn", () => {
    let now = 5_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { rerender } = render(draw(history));
    let shown = more(history, wrote(2, "m2/0", "See [docs](https://exa"));
    rerender(draw(shown));
    now += 300;
    shown = more(shown, wrote(3, "m2/0", "See [docs](https://example.com/very/long"));
    rerender(draw(shown));
    now += 1_700;
    shown = more(shown, wrote(4, "m2/0", "See [docs](https://example.com/very/long) then run it"));
    rerender(draw(shown));
    expect(pieces()).toEqual([" then run it"]);
    now += 100;
    rerender(draw(more(shown, wrote(5, "m2/0", "See [docs](https://example.com/very/long) then run it, ok"))));
    expect(pieces()).toEqual([" then run it", ", ok"]);
  });

  // A link whose address repeats its label or the words before it: only what each change wrote fades.
  it.each([
    ["See [docs](https://example.com/do", "See [docs](https://example.com/docs)", []],
    ["See [READ", "See [README.md](README.md) next", ["ME.md", " next"]],
    ["Read the", "Read the [guide](https://example.com/guide)", ["guide"]],
    ["Visit https://exa", "Visit https://example.com now", ["mple.com", " now"]],
    // A code block's language is never drawn, so its letters are never taken for its code's.
    ["```python\n", "```python\nprint(1)", ["print(1)"]],
  ])("fades only what a change wrote after %j: %j", (first, then, fades) => {
    let now = 5_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { rerender } = render(draw(history));
    const shown = more(history, wrote(2, "m2/0", first));
    rerender(draw(shown));
    now += 2_000;
    rerender(draw(more(shown, wrote(3, "m2/0", then))));
    expect(pieces()).toEqual(fades);
  });

  it("fades the full stop after a link whose address held one", () => {
    let now = 5_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { rerender } = render(draw(history));
    const shown = more(history, wrote(2, "m2/0", "See [docs](https://example.com/a"));
    rerender(draw(shown));
    now += 2_000;
    rerender(draw(more(shown, wrote(3, "m2/0", "See [docs](https://example.com/a). Then run it"))));
    expect(pieces()).toEqual([". Then run it"]);
  });

  it("fades again none of the words already shown when a list turns loose, and fades its new item", () => {
    let now = 5_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { rerender } = render(draw(history));
    let shown = more(history, wrote(2, "m2/0", "- alpha"));
    rerender(draw(shown));
    now += 100;
    shown = more(shown, wrote(3, "m2/0", "- alpha\n- beta"));
    rerender(draw(shown));
    // 200 ms on, the list turns loose: the items shown keep their fades where they were, and only the new one starts.
    now += 200;
    rerender(draw(more(shown, wrote(4, "m2/0", "- alpha\n- beta\n\n- gamma"))));
    expect(fadesFrom()).toEqual([
      ["alpha", "-300ms"],
      ["beta", "-200ms"],
      ["gamma", "0ms"],
    ]);
  });

  it("keeps the words of a paragraph that becomes a table where their fade was, adding no piece", () => {
    let now = 5_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { rerender } = render(draw(history));
    const shown = more(history, wrote(2, "m2/0", "| Name | Size |\n| --"));
    rerender(draw(shown));
    now += 300;
    rerender(draw(more(shown, wrote(3, "m2/0", "| Name | Size |\n| --- | --- |\n"))));
    expect(document.querySelector("table")).not.toBeNull();
    expect(fadesFrom()).toEqual([
      ["Name", "-300ms"],
      ["Size", "-300ms"],
    ]);
  });

  it("fades again none of the words already shown when a change holds a whole emphasis", () => {
    let now = 5_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { rerender } = render(draw(history));
    let shown = more(history, wrote(2, "m2/0", "Try it"));
    rerender(draw(shown));
    now += 1_000;
    shown = more(shown, wrote(3, "m2/0", "Try it now **twice** ok"));
    rerender(draw(shown));
    expect(pieces()).toEqual([" now ", "twice", " ok"]);
  });
});

describe("a session this window has just started from the new-session screen (COMPOSER.md, The first send)", () => {
  const sent = { message: { text: "Fix the reconnect.", attachments: [] }, row: { step: "session" } as StartRow };
  // The window gives the first message as sent only while the transcript has nothing to show (App).
  const drawFresh = (transcript: Model, stream: SessionView["stream"] = live, view: Partial<SessionView> = {}, first?: typeof sent) =>
    createElement(Transcript, {
      title: "Fix the reconnect",
      view: { id: "s1", transcript, stream, ...view },
      onDecide: () => {},
      onAnswer: () => {},
      fresh: true,
      first,
    });
  const firstTurn = [said(0, "Fix the reconnect."), wrote(1, "m1/0", "Looking at it.")].reduce(apply, emptyTranscript);
  const startRow = () => document.querySelector(".transcript-start-row");

  // verifies: FLOW-NEW-SESSION-R59
  it("fades in its header and, of what its first catch-up brings, the agent's words: the first message stood there already", () => {
    // Its first showing in this window is a catch-up, as any session's is: the first message as sent stands meanwhile.
    const { rerender } = render(drawFresh(emptyTranscript, { state: "subscribing" }, { catchingUp: true }, sent));
    expect(document.querySelector(".transcript")?.hasAttribute("data-fresh")).toBe(true);
    expect(document.querySelector(".transcript-note")).toBeNull();
    expect(bubbles().map((b) => b.textContent)).toEqual(["Fix the reconnect."]);
    // Drawn where it stood: it does not fade in again.
    expect(arrived()).toEqual([]);
    // The window stops giving the first message as sent once the transcript shows something.
    rerender(drawFresh(firstTurn, live, { liveFrom: 1 }));
    expect(bubbles().map((b) => b.textContent)).toEqual(["Fix the reconnect."]);
    expect(arrived()).toEqual([]);
    expect(pieces()).toEqual(["Looking at it."]);
    // And it goes on fading what streams after, as a piece of its own (here, with no stylesheet, none stops fading).
    rerender(drawFresh(more(firstTurn, wrote(2, "m1/0", "Looking at it. Found it.")), live, { liveFrom: 1 }));
    expect(pieces()).toEqual(["Looking at it.", " Found it."]);
  });

  it("lets a note ahead of the first message fade in, and the first message still take its place as it stands", () => {
    const { rerender } = render(drawFresh(emptyTranscript, { state: "subscribing" }, { catchingUp: true }, sent));
    const notice = envelope(0, { type: "session.notice", level: "info", code: "backend_version_untested", message: "Reading the project." });
    rerender(drawFresh(more(emptyTranscript, notice, said(1, "Fix the reconnect.")), live, { liveFrom: 1 }));
    expect(arrived()).toEqual(["Reading the project."]);
  });

  // verifies: FLOW-NEW-SESSION-R58
  // verifies: FLOW-NEW-SESSION-R59
  it("holds the first message with its start row while nothing shows, however the stream stands, and lets the row fade out once it does", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    document.documentElement.style.setProperty("--motion-settle", "240ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    try {
      const { rerender } = render(drawFresh(emptyTranscript, { state: "subscribing" }, {}, sent));
      expect(startRow()?.textContent).toBe("Starting session…");
      // Live with nothing yet, offline, or failed: still the first message and its row, not "Nothing yet".
      for (const stream of [live, { state: "offline" } as const, { state: "failed", message: "gone" } as const]) {
        rerender(drawFresh(emptyTranscript, stream, {}, sent));
        expect(bubbles().map((b) => b.textContent)).toEqual(["Fix the reconnect."]);
        expect(startRow()?.textContent).toBe("Starting session…");
      }
      expect(document.body.textContent).not.toContain("Nothing yet");
      rerender(drawFresh(firstTurn, live, { liveFrom: 1 }));
      // Beneath the transcript's own first message, fading out over motion-settle, out of reach, taking no room.
      const room = document.querySelector(".transcript-start-room");
      expect(room?.previousElementSibling?.textContent).toBe("Fix the reconnect.");
      expect(room?.hasAttribute("data-leaving")).toBe(true);
      expect(room?.hasAttribute("inert")).toBe(true);
      const fade = runs.find((r) => r.el === room);
      expect(fade?.options).toMatchObject({ duration: 240, easing: "ease-out", direction: "reverse" });
      await act(async () => fade?.animation.finish());
      expect(document.querySelector(".transcript-start-room")).toBeNull();
    } finally {
      dropAnimations();
      document.documentElement.removeAttribute("style");
    }
  });

  it("shows at once what a later subscribe brings, as after a reconnect", () => {
    const { rerender } = render(drawFresh(firstTurn, live, { liveFrom: 1 }));
    rerender(drawFresh(firstTurn, { state: "offline" }, { liveFrom: 1 }));
    rerender(drawFresh(firstTurn, { state: "subscribing" }, { liveFrom: 1 }));
    rerender(drawFresh(more(firstTurn, said(2, "And the retry?")), live, { liveFrom: 2 }));
    expect(arrived()).toEqual(["Fix the reconnect."]);
  });

  it("is the only kind that does: a session drawn without it shows its first catch-up at once, with no header fade", () => {
    const { rerender } = render(draw(emptyTranscript, { state: "subscribing" }, { catchingUp: true }));
    expect(document.querySelector(".transcript")?.hasAttribute("data-fresh")).toBe(false);
    rerender(draw(firstTurn, live, { liveFrom: 1 }));
    expect(arrived()).toEqual([]);
    expect(pieces()).toEqual([]);
  });
});
