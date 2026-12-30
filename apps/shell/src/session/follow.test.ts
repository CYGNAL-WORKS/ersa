import { describe, expect, it } from "vitest";
import type { BridgeError, CoreClient, Method, Params } from "../core/client";
import { type Kept, type SendOutcome, type SessionView, follow, keptAfter, waitingOf } from "./follow";
import { events } from "./replays";
import { EVENT_VERSION, apply, emptyTranscript } from "./transcript";
import { t } from "../catalog";

const settle = () => new Promise((r) => setTimeout(r, 0));

/** A client that records each call and answers from `answers`; unanswered calls never settle. */
function fakeClient(answers: Partial<Record<Method, (params: unknown) => Promise<unknown>>> = {}) {
  const calls: { method: Method; params: unknown }[] = [];
  const client: CoreClient = {
    attach: () => new Promise(() => {}),
    call: <M extends Method>(method: M, params?: Params<M>) => {
      calls.push({ method, params });
      return (answers[method]?.(params) ?? new Promise(() => {})) as never;
    },
  };
  return { client, calls };
}

/** What the replay server answers every request that would change its session. */
const replayRefusal = (method: string): BridgeError => ({
  kind: "rpc",
  error: {
    code: -32000,
    message: `${method}: the session is a replay of a recording and cannot change`,
    data: { kind: "invalid_state" },
  },
});

const replay = events("11-stream-permission-prompt-tool-stdio");

function following(answers: Parameters<typeof fakeClient>[0] = {}) {
  // Core's history holds the whole replay: subscribing never finds it shorter than what is shown.
  const lastSeq = replay.at(-1)?.seq;
  const { client, calls } = fakeClient({ "session.subscribe": () => Promise.resolve({ last_seq: lastSeq }), ...answers });
  const seen: SessionView[] = [];
  const follower = follow(client, "s-replay", (v) => seen.push(v));
  return { follower, calls, seen, last: () => seen.at(-1) as SessionView };
}

describe("follow", () => {
  it("subscribes from the start, then from after the last event on each new connection", async () => {
    const { follower, calls, last } = following();
    follower.attached();
    await settle();
    expect(last().stream).toEqual({ state: "live" });
    for (const event of replay.slice(0, 8)) follower.receive(event);
    follower.attached();
    expect(calls.filter((c) => c.method === "session.subscribe").map((c) => c.params)).toEqual([
      { id: "s-replay", from_seq: 0 },
      { id: "s-replay", from_seq: 8 },
    ]);
  });

  it("subscribes again from a gap on a live subscription, once per gap", async () => {
    const { follower, calls, last } = following();
    follower.attached();
    await settle();
    for (const event of replay.slice(0, 5)) follower.receive(event);
    // Event 5 was lost on the way; 6 arrives, and the follower subscribes again.
    follower.receive(replay[6] as (typeof replay)[number]);
    await settle();
    expect(last().stream).toEqual({ state: "live" });
    // Another event beyond the same gap, while live again: no second resubscribe; the stream says it failed.
    follower.receive(replay[7] as (typeof replay)[number]);
    await settle();
    expect(last().stream).toMatchObject({ state: "failed", gap: true });
    expect(calls.filter((c) => c.method === "session.subscribe").map((c) => c.params)).toEqual([
      { id: "s-replay", from_seq: 0 },
      { id: "s-replay", from_seq: 5 },
    ]);
  });

  it("says up to which event a subscribe brings what was missed, so what arrives up to it is not shown arriving live", async () => {
    let held = 7;
    const { follower, last } = following({ "session.subscribe": () => Promise.resolve({ last_seq: held }) });
    follower.attached();
    await settle();
    expect(last().liveFrom).toBe(7);
    for (const event of replay.slice(0, 8)) follower.receive(event);
    // The connection drops and comes back: Core held up to event 11 when it answered the new subscribe.
    follower.detached();
    held = 11;
    follower.attached();
    await settle();
    expect(last().stream).toEqual({ state: "live" });
    expect(last().liveFrom).toBe(11);
  });

  it("applies only this session's events", () => {
    const { follower, last } = following();
    const other = { ...(replay[5] as (typeof replay)[number]), session_id: "s-other" };
    follower.receive(other);
    expect(last().transcript.items).toEqual([]);
  });

  // verifies: FLOW-SEND-MESSAGE-R01
  it("shows nothing for a sent message until Core records it", async () => {
    const { follower, calls, last } = following({ "session.send": () => Promise.resolve({ turn: 1 }) });
    expect(await follower.send("hello")).toBe(true);
    expect(calls.at(-1)).toEqual({ method: "session.send", params: { id: "s-replay", text: "hello" } });
    expect(last().transcript.items).toEqual([]);
    expect(last().message).toBeUndefined();
  });

  // verifies: FLOW-SEND-MESSAGE-R05
  it("keeps a refused message's reason", async () => {
    const { follower, last } = following({ "session.send": () => Promise.reject(replayRefusal("session.send")) });
    expect(await follower.send("hello")).toBe(false);
    // The method name Core puts first means nothing to the user and is dropped.
    expect(last().message).toEqual({ state: "failed", message: "the session is a replay of a recording and cannot change" });
  });

  it("starts again from the beginning when Core's history is shorter than what is shown", async () => {
    // A replay restarted on the same endpoint: the second subscribe finds no events past 3.
    const answers = [{ last_seq: 21 }, { last_seq: 3 }, { last_seq: 3 }];
    const { follower, calls, last } = following({ "session.subscribe": () => Promise.resolve(answers.shift()) });
    follower.attached();
    await settle();
    for (const event of replay.slice(0, 10)) follower.receive(event);
    follower.attached();
    await settle();
    expect(calls.filter((c) => c.method === "session.subscribe").map((c) => c.params)).toEqual([
      { id: "s-replay", from_seq: 0 },
      { id: "s-replay", from_seq: 10 },
      { id: "s-replay", from_seq: 0 },
    ]);
    expect(last().transcript.lastSeq).toBe(-1);
    expect(last().stream).toEqual({ state: "live" });
  });

  // Two ways a client meets another view: Core restarted after turns were taken
  // in a terminal (its history is longer, but numbered afresh), or another
  // window opened the session afresh while this one was away. Either way the
  // numbers no longer line up with what is shown.
  for (const [why, answers] of [
    ["Core restarted with a longer history", [{ last_seq: 9, view: "v-1" }, { last_seq: 24, view: "v-2" }, { last_seq: 24, view: "v-2" }]],
    ["another window reopened the session", [{ last_seq: 9, view: "v-1" }, { last_seq: 21, view: "v-3" }, { last_seq: 21, view: "v-3" }]],
  ] as const) {
    it(`starts over when Core answers with another view: ${why}`, async () => {
      const queue: unknown[] = [...answers];
      const { follower, calls, last } = following({ "session.subscribe": () => Promise.resolve(queue.shift()) });
      follower.attached();
      await settle();
      for (const event of replay.slice(0, 10)) follower.receive(event);
      follower.attached();
      await settle();
      expect(calls.filter((c) => c.method === "session.subscribe").map((c) => c.params)).toEqual([
        { id: "s-replay", from_seq: 0 },
        { id: "s-replay", from_seq: 10 },
        { id: "s-replay", from_seq: 0 },
      ]);
      // What was shown stays until the new view's events are all in (FLOW-READ-TRANSCRIPT-R19), then they show from the start.
      expect(last().transcript.lastSeq).toBe(9);
      expect(last().catchingUp).toBe(true);
      expect(last().stream).toEqual({ state: "live" });
      const newLast = answers[1].last_seq;
      for (const event of replay.slice(0, newLast + 1)) follower.receive(event);
      expect(last().transcript).toEqual(replay.slice(0, newLast + 1).reduce(apply, emptyTranscript));
    });
  }

  it("keeps what it shows when Core answers with the same view", async () => {
    const queue: unknown[] = [{ last_seq: 9, view: "v-1" }, { last_seq: 21, view: "v-1" }];
    const { follower, calls, last } = following({ "session.subscribe": () => Promise.resolve(queue.shift()) });
    follower.attached();
    await settle();
    for (const event of replay.slice(0, 10)) follower.receive(event);
    follower.attached();
    await settle();
    expect(calls.filter((c) => c.method === "session.subscribe")).toHaveLength(2);
    expect(last().transcript.lastSeq).toBe(9);
  });

  it("starts where the view does when it no longer holds what came between", async () => {
    const queue: unknown[] = [{ last_seq: 9, view: "v-1" }, { last_seq: 21, view: "v-1", first_seq: 15 }];
    const { follower, calls, last } = following({ "session.subscribe": () => Promise.resolve(queue.shift()) });
    follower.attached();
    await settle();
    for (const event of replay.slice(0, 10)) follower.receive(event);
    follower.attached();
    await settle();
    expect(calls.filter((c) => c.method === "session.subscribe")).toHaveLength(2);
    // What was shown stays until the view's events are all in; its notice shows with them (FLOW-READ-TRANSCRIPT-R19).
    expect(last().transcript.lastSeq).toBe(9);
    expect(last().stream).toEqual({ state: "live" });
    for (const event of replay.slice(15, 22)) follower.receive(event);
    expect(last().transcript.lastSeq).toBe(21);
    expect(last().transcript.items[0]).toEqual({ kind: "notice", key: "earlier:15", message: t("transcript.earlierGoneNote") });
  });

  it("goes offline when the connection is lost, and live again once subscribed", async () => {
    const { follower, last } = following();
    follower.attached();
    await settle();
    follower.detached();
    expect(last().stream).toEqual({ state: "offline" });
    follower.attached();
    await settle();
    expect(last().stream).toEqual({ state: "live" });
  });

  it("survives an envelope without an event: a notice in its place, and the next event applies", async () => {
    const { follower, last } = following({ "session.subscribe": () => Promise.resolve({ last_seq: 1 }) });
    follower.attached();
    await settle();
    const broken = { v: EVENT_VERSION, session_id: "s-replay", seq: 0 } as unknown as (typeof replay)[number];
    follower.receive(broken);
    follower.receive(null as unknown as (typeof replay)[number]);
    follower.receive({ ...(replay[1] as (typeof replay)[number]) });
    expect(last().transcript.lastSeq).toBe(1);
    expect(last().transcript.items[0]).toMatchObject({ kind: "notice" });
  });

  it("stops subscribing once stopped, even when Core's history is shorter", async () => {
    const { follower, calls } = following({ "session.subscribe": () => Promise.resolve({ last_seq: 3 }), "session.unsubscribe": () => Promise.resolve({}) });
    for (const event of replay.slice(0, 10)) follower.receive(event);
    follower.attached();
    follower.stop();
    await settle();
    await settle();
    expect(calls.filter((c) => c.method === "session.subscribe")).toHaveLength(1);
  });

  it("starts again when Core lists no events for a session that shows some", async () => {
    const answers: unknown[] = [{ last_seq: 21 }, {}, {}];
    const { follower, calls, last } = following({ "session.subscribe": () => Promise.resolve(answers.shift()) });
    follower.attached();
    await settle();
    for (const event of replay.slice(0, 10)) follower.receive(event);
    follower.attached();
    await settle();
    expect(calls.filter((c) => c.method === "session.subscribe").map((c) => c.params)).toEqual([
      { id: "s-replay", from_seq: 0 },
      { id: "s-replay", from_seq: 10 },
      { id: "s-replay", from_seq: 0 },
    ]);
    expect(last().transcript.lastSeq).toBe(-1);
  });

  it("says the stream failed when subscribing again does not fill a gap", async () => {
    // Core held events up to 4 when it answered: the window has caught up once they are in.
    const { follower, calls, last } = following({ "session.subscribe": () => Promise.resolve({ last_seq: 4 }) });
    follower.attached();
    await settle();
    for (const event of replay.slice(0, 5)) follower.receive(event);
    follower.receive(replay[6] as (typeof replay)[number]);
    await settle();
    // The backlog came without event 5; a later event arrives beyond the same gap.
    follower.receive(replay[8] as (typeof replay)[number]);
    expect(last().stream).toEqual({ state: "failed", message: "event 5 never arrived", gap: true });
    expect(calls.filter((c) => c.method === "session.subscribe")).toHaveLength(2);
    // The backlog was late, not lost: the missing event arrives, and the stream is live again.
    follower.receive(replay[5] as (typeof replay)[number]);
    expect(last().stream).toEqual({ state: "live" });
    expect(last().transcript.lastSeq).toBe(5);
  });

  it("keeps what it shows when a subscribe answer cannot be read", async () => {
    const { follower, last } = following({ "session.subscribe": () => Promise.resolve(null) });
    for (const event of replay.slice(0, 10)) follower.receive(event);
    follower.attached();
    await settle();
    expect(last().transcript.lastSeq).toBe(9);
    expect(last().stream).toEqual({ state: "live" });
  });

  it("goes offline when Core is lost even after subscribing failed", async () => {
    const { follower, last } = following({ "session.subscribe": () => Promise.reject({ kind: "unavailable", message: "busy" }) });
    follower.attached();
    await settle();
    expect(last().stream.state).toBe("failed");
    follower.detached();
    expect(last().stream).toEqual({ state: "offline" });
  });

  it("goes live on a subscribe answer it cannot read, rather than waiting for ever", async () => {
    const { follower, last } = following({ "session.subscribe": () => Promise.resolve(null) });
    follower.attached();
    await settle();
    expect(last().stream).toEqual({ state: "live" });
  });

  it("unsubscribes when stopped, and reports nothing after", () => {
    const { follower, calls, seen } = following({ "session.unsubscribe": () => Promise.resolve({}) });
    const before = seen.length;
    follower.stop();
    follower.receive(replay[0] as (typeof replay)[number]);
    expect(calls.at(-1)).toEqual({ method: "session.unsubscribe", params: { id: "s-replay" } });
    expect(seen.length).toBe(before);
  });
});

describe("stop", () => {
  // verifies: FLOW-SEND-MESSAGE-R03
  it("cancels a message still on its way: the send answers false, with no refusal shown", async () => {
    let refuse: (error: BridgeError) => void = () => {};
    const { follower, calls, last } = following({
      "session.send": () => new Promise((_, reject) => (refuse = reject)),
      "session.interrupt": () => Promise.resolve({}),
    });
    const sent = follower.send("hello");
    await settle();
    expect(last().message).toEqual({ state: "sending" });
    await follower.interrupt();
    expect(calls.at(-1)).toEqual({ method: "session.interrupt", params: { id: "s-replay" } });
    // Core answers the canceled send with an error.
    refuse({
      kind: "rpc",
      error: { code: -32000, message: "the message was stopped before it was sent", data: { kind: "invalid_state", reason: "send_stopped" } },
    } as never);
    expect(await sent).toBe(false);
    expect(last().message).toBeUndefined();
  });

  // verifies: FLOW-SEND-MESSAGE-R03
  it("shows a refusal that isn't the cancel, even after a stop", async () => {
    let refuse: (error: BridgeError) => void = () => {};
    const { follower, last } = following({
      "session.send": () => new Promise((_, reject) => (refuse = reject)),
      "session.interrupt": () => Promise.resolve({}),
    });
    const sent = follower.send("hello");
    await settle();
    await follower.interrupt();
    refuse({
      kind: "rpc",
      error: { code: -32000, message: "session.send: the backend could not be started: Claude Code is not signed in", data: { kind: "invalid_state" } },
    } as never);
    expect(await sent).toBe(false);
    expect(last().message).toEqual({ state: "failed", message: "the backend could not be started: Claude Code is not signed in" });
  });

  // verifies: FLOW-SEND-MESSAGE-R03
  it("interrupts the turn when no message is on its way, and a later refusal still shows", async () => {
    const { follower, calls, last } = following({
      "session.interrupt": () => Promise.resolve({}),
      "session.send": () => Promise.reject(replayRefusal("session.send")),
    });
    await follower.interrupt();
    expect(calls.at(-1)).toEqual({ method: "session.interrupt", params: { id: "s-replay" } });
    expect(await follower.send("hello")).toBe(false);
    expect(last().message).toEqual({ state: "failed", message: "the session is a replay of a recording and cannot change" });
  });
});

describe("a stop that did not cancel the message", () => {
  // verifies: FLOW-SEND-MESSAGE-R05
  it("still shows the send's refusal when the interrupt never reached Core, or the send failed for another reason", async () => {
    for (const interrupt of [() => Promise.reject({ kind: "unavailable", message: "gone" }), () => Promise.resolve({})]) {
      let refuse: (error: BridgeError) => void = () => {};
      const { follower, last } = following({
        "session.send": () => new Promise((_, reject) => (refuse = reject)),
        "session.interrupt": interrupt,
      });
      const sent = follower.send("hello");
      await settle();
      await follower.interrupt();
      refuse({ kind: "rpc", error: { code: -32000, message: "the backend could not be reached", data: { kind: "internal" } } } as never);
      expect(await sent).toBe(false);
      expect(last().message).toEqual({ state: "failed", message: "the backend could not be reached" });
    }
  });
});

describe("a stop that never reached Core", () => {
  // verifies: FLOW-SEND-MESSAGE-R05
  it("leaves the send's refusal to show, even one Core gives as an invalid state", async () => {
    let refuse: (error: BridgeError) => void = () => {};
    const { follower, last } = following({
      "session.send": () => new Promise((_, reject) => (refuse = reject)),
      "session.interrupt": () => Promise.reject({ kind: "unavailable", message: "gone" }),
    });
    const sent = follower.send("hello");
    await settle();
    await follower.interrupt();
    refuse(replayRefusal("session.send"));
    expect(await sent).toBe(false);
    expect(last().message).toEqual({ state: "failed", message: "the session is a replay of a recording and cannot change" });
  });
});

describe("a turn Core has not shown yet", () => {
  const turnStarted = (seq: number) =>
    ({ v: EVENT_VERSION, session_id: "s-replay", seq, ts: "2026-01-01T00:00:00Z", source: { input: "backend" }, event: { type: "turn.started", turn: 1, trigger: "user" } }) as never;

  // verifies: FLOW-SEND-MESSAGE-R03
  it("keeps stop offered after Core accepts the message until the turn shows", async () => {
    const { follower, last } = following({ "session.subscribe": () => Promise.resolve({}), "session.send": () => Promise.resolve({ turn: 1 }) });
    follower.attached();
    await settle();
    expect(await follower.send("hello")).toBe(true);
    expect(last().turnPending).toBe(true);
    follower.receive(turnStarted(0));
    expect(last().turnPending).toBeUndefined();
    expect(last().transcript.working).toBeDefined();
  });

  // verifies: FLOW-SEND-MESSAGE-R03
  it("leaves nothing pending when the turn showed before Core answered", async () => {
    let accept: (answer: unknown) => void = () => {};
    const { follower, last } = following({ "session.send": () => new Promise((r) => (accept = r)) });
    const sent = follower.send("hello");
    await settle();
    follower.receive(turnStarted(0));
    accept({ turn: 1 });
    expect(await sent).toBe(true);
    expect(last().turnPending).toBeUndefined();
  });
});

describe("an interrupted turn read from the session's record", () => {
  // A send to a stopped session starts it, and Core gives the window its record afresh: a turn the person interrupted
  // earlier ends in it, with no number (PROTO-CLAUDE-CODE-STREAM-R105), while the send's own turn has yet to show.
  // verifies: FLOW-SEND-MESSAGE-R03
  // verifies: FLOW-SEND-MESSAGE-R21
  it("ends neither the turn a send has just started nor the stop chosen for it", async () => {
    const event = (seq: number, e: unknown, input = "record") =>
      ({ v: EVENT_VERSION, session_id: "s-replay", seq, ts: "2026-01-01T00:00:00Z", source: { input }, event: e }) as never;
    const { follower, last, calls } = following({ "session.subscribe": () => Promise.resolve({ last_seq: -1 }), "session.send": () => Promise.resolve({ turn: 1 }), "session.interrupt": () => Promise.resolve({}) });
    follower.attached();
    await settle();
    expect(await follower.send("go on")).toBe(true);
    await follower.interrupt();
    follower.receive(event(0, { type: "user.message", origin: "human", text: "Earlier" }));
    follower.receive(event(1, { type: "turn.completed", outcome: "interrupted", is_error: true }));
    expect(last().transcript.lastSeq).toBe(1);
    expect(last().turnPending).toBe(true);
    await follower.interrupt();
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(1);
    // The turn itself, once it shows and ends.
    follower.receive(event(2, { type: "turn.started", turn: 1, trigger: "user" }, "live"));
    follower.receive(event(3, { type: "turn.completed", turn: 1, outcome: "interrupted", duration_ms: 1, is_error: true }, "live"));
    expect([last().turnPending, last().stopChosen]).toEqual([undefined, undefined]);
  });

  // The record's end can come while the send is still on its way: it is not that send's turn showing.
  // verifies: FLOW-SEND-MESSAGE-R03
  it("doesn't count as the turn of a send Core has not answered yet", async () => {
    let accept: (answer: unknown) => void = () => {};
    const { follower, last } = following({ "session.send": () => new Promise((r) => (accept = r)) });
    const sent = follower.send("go on");
    await settle();
    follower.receive({ v: EVENT_VERSION, session_id: "s-replay", seq: 0, ts: "2026-01-01T00:00:00Z", source: { input: "record" }, event: { type: "turn.completed", outcome: "interrupted", is_error: true } } as never);
    accept({ turn: 1 });
    expect(await sent).toBe(true);
    expect(last().turnPending).toBe(true);
  });
});

describe("a second send after a turn has run", () => {
  const event = (seq: number, e: unknown) =>
    ({ v: EVENT_VERSION, session_id: "s-replay", seq, ts: "2026-01-01T00:00:00Z", source: { input: "backend" }, event: e }) as never;

  // verifies: FLOW-SEND-MESSAGE-R03
  it("marks its turn pending when Core answers before that turn shows, whatever the turn before did", async () => {
    const { follower, last } = following({ "session.send": () => Promise.resolve({ turn: 1 }) });
    // A first turn runs to completion.
    expect(await follower.send("first")).toBe(true);
    follower.receive(event(0, { type: "turn.started", turn: 1, trigger: "user" }));
    follower.receive(event(1, { type: "turn.completed", turn: 1, outcome: "success", duration_ms: 1, is_error: false }));
    expect(last().turnPending).toBeUndefined();
    // The second is answered before its turn shows.
    expect(await follower.send("second")).toBe(true);
    expect(last().turnPending).toBe(true);
  });
});

describe("a message with attachments", () => {
  // verifies: FLOW-SEND-MESSAGE-R13
  it("sends them with its words, and leaves them out when there are none", async () => {
    const { follower, calls } = following({ "session.send": () => Promise.resolve({}) });
    await follower.send("Look", [{ kind: "file", path: "D:\w\a.md" }]);
    await follower.send("Again", []);
    const sends = calls.filter((c) => c.method === "session.send").map((c) => c.params);
    expect(sends).toEqual([
      { id: "s-replay", text: "Look", attachments: [{ kind: "file", path: "D:\w\a.md" }] },
      { id: "s-replay", text: "Again" },
    ]);
  });

  // verifies: FLOW-SEND-MESSAGE-R10
  it("names the attachment Core refused by its place", async () => {
    const refusal: BridgeError = { kind: "rpc", error: { code: -32000, message: "session.send: refused", data: { kind: "attachment_refused", detail: "This image is too large.", index: 1 } } };
    const { follower, last } = following({ "session.send": () => Promise.reject(refusal) });
    expect(await follower.send("", [{ kind: "file", path: "a" }, { kind: "image", path: "b.png" }])).toBe(false);
    expect(last().message).toEqual({ state: "failed", message: "This image is too large.", index: 1 });
  });
});

describe("a message Ersa can't tell reached the agent", () => {
  // verifies: FLOW-SEND-MESSAGE-R15
  it("is neither sent nor failed when Core can't tell, the connection is lost, or no answer comes", async () => {
    const outcomes: BridgeError[] = [
      { kind: "rpc", error: { code: -32000, message: "session.send: handed over", data: { kind: "delivery_unknown" } } },
      { kind: "unavailable", message: "The connection closed.", sent: true },
      { kind: "unavailable", message: "Ersa got no answer in time.", sent: true },
    ];
    for (const outcome of outcomes) {
      const { follower, last } = following({ "session.send": () => Promise.reject(outcome) });
      expect(await follower.send("Fix it")).toBe(false);
      expect(last().message).toEqual({ state: "unknown" });
    }
  });

  // verifies: FLOW-SEND-MESSAGE-R15
  it("is not sent when the send never reached Core, as one too large to write", async () => {
    const unsent: BridgeError = { kind: "unavailable", message: "The request is too large to send." };
    const { follower, last } = following({ "session.send": () => Promise.reject(unsent) });
    expect(await follower.send("Fix it")).toBe(false);
    expect(last().message).toEqual({ state: "failed", message: "The request is too large to send." });
  });
});

describe("a message on its way", () => {
  // verifies: FLOW-SEND-MESSAGE-R29
  it("shows how far its attachments are copied, or that the backend is starting, and nothing once answered", async () => {
    let answer: () => void = () => {};
    const { follower, last } = following({ "session.send": () => new Promise<unknown>((r) => (answer = () => r({}))) });
    const sending = follower.send("Look", [{ kind: "folder", path: "D:\w\src" }]);
    follower.progress({ session_id: "s-replay", phase: "copying", copied_bytes: 250, total_bytes: 1000 });
    expect(last().message).toEqual({ state: "sending", progress: { phase: "copying", share: 0.25 } });
    // Another session's progress is not this one's.
    follower.progress({ session_id: "s-other", phase: "starting" });
    expect(last().message).toEqual({ state: "sending", progress: { phase: "copying", share: 0.25 } });
    follower.progress({ session_id: "s-replay", phase: "starting" });
    expect(last().message).toEqual({ state: "sending", progress: { phase: "starting" } });
    answer();
    await sending;
    follower.progress({ session_id: "s-replay", phase: "copying", copied_bytes: 1, total_bytes: 2 });
    expect(last().message).toBeUndefined();
  });
});

describe("a message sent while the agent works", () => {
  const ev = (seq: number, event: object) =>
    ({ v: EVENT_VERSION, session_id: "s1", seq, ts: "2026-11-14T09:00:00Z", source: { backend: "claude-code", backend_version: "2.1.302", input: "live" }, event }) as never;

  // verifies: FLOW-SEND-MESSAGE-R19
  it("waits here by name while Core's answer names no turn, until a user.message after it, and replays keep it", async () => {
    const { client } = fakeClient({ "session.subscribe": () => Promise.resolve({ last_seq: 0 }), "session.send": () => Promise.resolve({}) });
    const seen: SessionView[] = [];
    const first = follow(client, "s1", (v) => seen.push(v));
    first.receive(ev(0, { type: "turn.started", turn: 1, trigger: "user" }));
    expect(await first.send("Then update the changelog", undefined, "Then update the changelog")).toBe(true);
    const kept = seen.at(-1)?.waitingHere;
    expect(kept).toEqual([{ name: "Then update the changelog", after: 0 }]);
    // Followed afresh, as after showing another session: events replayed from before the send leave it waiting.
    const again: SessionView[] = [];
    const second = follow(client, "s1", (v) => again.push(v), { waitingHere: kept });
    second.receive(ev(0, { type: "user.message", origin: "human", text: "Fix the build" }));
    expect(again.at(-1)?.waitingHere).toEqual(kept);
    second.receive(ev(1, { type: "user.message", origin: "human", text: "Then update the changelog" }));
    expect(again.at(-1)?.waitingHere).toBeUndefined();
  });

  // verifies: FLOW-SEND-MESSAGE-R19
  it("does not wait when Core's answer names the turn it started", async () => {
    const { client } = fakeClient({ "session.subscribe": () => Promise.resolve({ last_seq: -1 }), "session.send": () => Promise.resolve({ turn: 1 }) });
    const seen: SessionView[] = [];
    const f = follow(client, "s1", (v) => seen.push(v));
    await f.send("Fix the build", undefined, "Fix the build");
    expect(seen.at(-1)?.waitingHere).toBeUndefined();
  });

  // verifies: FLOW-SEND-MESSAGE-R19
  it("is named only when one waits and it is the one sent here", () => {
    const here = [{ name: "Fix it", after: 3 }];
    expect(waitingOf(undefined, here)).toBeUndefined();
    expect(waitingOf(1, here)).toEqual({ count: 1, name: "Fix it" });
    expect(waitingOf(1, undefined)).toEqual({ count: 1 });
    expect(waitingOf(2, here)).toEqual({ count: 2 });
  });
});

describe("stop while a message waits", () => {
  // verifies: FLOW-SEND-MESSAGE-R21
  it("interrupts once until the turn ends, and again for the turn after it", async () => {
    const { follower, calls, last } = following({ "session.interrupt": () => Promise.resolve({}) });
    await follower.interrupt();
    await follower.interrupt();
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(1);
    expect(last().stopChosen).toBeDefined();
    const at = last().transcript.lastSeq + 1;
    follower.receive({ ...replay[0], seq: at, event: { type: "turn.completed", turn: 1, outcome: "interrupted", duration_ms: 1, is_error: true } } as never);
    expect(last().stopChosen).toBeUndefined();
    await follower.interrupt();
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(2);
  });

  const ev = (seq: number, event: object) =>
    ({ v: EVENT_VERSION, session_id: "s1", seq, ts: "2026-11-14T09:00:00Z", source: { backend: "claude-code", backend_version: "2.1.302", input: "live" }, event }) as never;

  // verifies: FLOW-SEND-MESSAGE-R21
  it("takes no second stop for a turn still winding down, after a message sent meanwhile", async () => {
    const { client, calls } = fakeClient({
      "session.subscribe": () => Promise.resolve({ last_seq: -1 }),
      "session.interrupt": () => Promise.resolve({}),
      "session.send": () => Promise.resolve({}),
    });
    const f = follow(client, "s1", () => {});
    const interrupts = () => calls.filter((c) => c.method === "session.interrupt").length;
    f.receive(ev(0, { type: "turn.started", turn: 1, trigger: "user" }));
    await f.interrupt();
    // A message sent while the stopped turn winds down waits; stop still holds.
    await f.send("Do this instead", undefined, "Do this instead");
    await f.interrupt();
    expect(interrupts()).toBe(1);
    // The stopped turn ends: the next turn, the waiting message's, can be stopped.
    f.receive(ev(1, { type: "turn.completed", turn: 1, outcome: "interrupted", duration_ms: 1, is_error: true }));
    await f.interrupt();
    expect(interrupts()).toBe(2);
  });

  // verifies: FLOW-SEND-MESSAGE-R21
  it("holds a stop chosen before its turn showed, through a message sent then and that turn's turn.started", async () => {
    const answers = [{ turn: 9 }, {}];
    const { follower, calls, last } = following({ "session.interrupt": () => Promise.resolve({}), "session.send": () => Promise.resolve(answers.shift()) });
    await follower.send("hello");
    expect(last().turnPending).toBe(true);
    await follower.interrupt();
    // Sent while the stopped turn has not shown yet: the stop still holds.
    await follower.send("Do this instead");
    expect(last().stopChosen).toBeDefined();
    await follower.interrupt();
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(1);
    const at = last().transcript.lastSeq + 1;
    follower.receive({ ...replay[0], seq: at, event: { type: "turn.started", turn: 9, trigger: "user" } } as never);
    expect(last().stopChosen).toBeDefined();
    await follower.interrupt();
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(1);
  });

  // verifies: FLOW-SEND-MESSAGE-R03
  // verifies: FLOW-SEND-MESSAGE-R21
  it("cancels a message on its way once, even with a stop chosen for a turn still winding down", async () => {
    let refuse: (error: BridgeError) => void = () => {};
    const { client, calls } = fakeClient({
      "session.subscribe": () => Promise.resolve({ last_seq: -1 }),
      "session.interrupt": () => Promise.resolve({}),
      "session.send": () => new Promise((_, reject) => (refuse = reject)),
    });
    const seen: SessionView[] = [];
    const f = follow(client, "s1", (v) => seen.push(v));
    f.receive(ev(0, { type: "turn.started", turn: 1, trigger: "user" }));
    await f.interrupt();
    const sent = f.send("With a large attachment");
    await settle();
    await f.interrupt();
    expect(seen.at(-1)?.canceling).toBeDefined();
    await f.interrupt();
    refuse({ kind: "rpc", error: { code: -32000, message: "stopped", data: { kind: "invalid_state", reason: "send_stopped" } } } as never);
    expect(await sent).toBe(false);
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(2);
    expect(seen.at(-1)?.message).toBeUndefined();
    expect(seen.at(-1)?.canceling).toBeUndefined();
    // The cancel leaves the stop held for turn 1, still winding down: a third stop sends nothing.
    expect(seen.at(-1)?.stopChosen).toBeDefined();
    expect(seen.at(-1)?.stopTaken).toBe(true);
    await f.interrupt();
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(2);
  });

  // verifies: FLOW-SEND-MESSAGE-R03
  it("offers stop again when a cancel came too late for the message and its call then fails", async () => {
    let accept: (answer: unknown) => void = () => {};
    let fail: (error: unknown) => void = () => {};
    const { client, calls } = fakeClient({
      "session.subscribe": () => Promise.resolve({ last_seq: -1 }),
      "session.interrupt": () => new Promise((_, reject) => (fail = reject)),
      "session.send": () => new Promise((resolve) => (accept = resolve)),
    });
    const seen: SessionView[] = [];
    const f = follow(client, "s1", (v) => seen.push(v));
    f.receive(ev(0, { type: "turn.started", turn: 1, trigger: "user" }));
    const sent = f.send("Do this instead");
    await settle();
    const stopping = f.interrupt();
    // Core takes the message first: the stop meets the running turn.
    accept({});
    await sent;
    expect(seen.at(-1)?.stopTaken).toBe(true);
    // Then the stop's call fails: nothing was stopped, and stop is offered again.
    fail({ kind: "unavailable", message: "gone" });
    await stopping;
    expect(seen.at(-1)?.stopTaken).toBeUndefined();
    void f.interrupt();
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(2);
  });

  // verifies: FLOW-SEND-MESSAGE-R03
  it("offers stop again when a too-late cancel became the next turn's stop and its call then fails", async () => {
    let accept: (answer: unknown) => void = () => {};
    let fail: (error: unknown) => void = () => {};
    const { client, calls } = fakeClient({
      "session.subscribe": () => Promise.resolve({ last_seq: -1 }),
      "session.interrupt": () => new Promise((_, reject) => (fail = reject)),
      "session.send": () => new Promise((resolve) => (accept = resolve)),
    });
    const seen: SessionView[] = [];
    const f = follow(client, "s1", (v) => seen.push(v));
    f.receive(ev(0, { type: "turn.started", turn: 1, trigger: "user" }));
    const sent = f.send("Do this instead");
    await settle();
    const stopping = f.interrupt();
    // Turn 1 ends while the message is on its way; Core then takes it, so the stop meets the turn it starts.
    f.receive(ev(1, { type: "turn.completed", turn: 1, outcome: "success", duration_ms: 1, is_error: false }));
    accept({ turn: 2 });
    await sent;
    fail({ kind: "unavailable", message: "gone" });
    await stopping;
    expect(seen.at(-1)?.stopTaken).toBeUndefined();
    void f.interrupt();
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(2);
  });

  // A stop undoes only what holds its own number: guards the follower's bookkeeping, no requirement of its own.
  it("keeps a later message's cancel when an earlier message's cancel fails late", async () => {
    const fails: ((error: unknown) => void)[] = [];
    const refusals: ((error: unknown) => void)[] = [];
    const { client, calls } = fakeClient({
      "session.subscribe": () => Promise.resolve({ last_seq: -1 }),
      "session.interrupt": () => new Promise((_, reject) => fails.push(reject)),
      "session.send": () => new Promise((_, reject) => refusals.push(reject)),
    });
    const seen: SessionView[] = [];
    const f = follow(client, "s1", (v) => seen.push(v));
    const first = f.send("First");
    await settle();
    const firstStop = f.interrupt();
    // Core refuses the first message for its own reason; the user sends another and stops it too.
    refusals[0]?.(replayRefusal("session.send"));
    await first;
    void f.send("Second");
    await settle();
    void f.interrupt();
    // The first stop's call fails only now: the second message's cancel holds.
    fails[0]?.({ kind: "unavailable", message: "gone" });
    await firstStop;
    expect(seen.at(-1)?.stopTaken).toBe(true);
    void f.interrupt();
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(2);
  });

  // verifies: FLOW-SEND-MESSAGE-R21
  it("keeps the next turn's stop when an earlier turn's stop fails late, after that turn ended", async () => {
    const fails: ((error: unknown) => void)[] = [];
    const { client, calls } = fakeClient({
      "session.subscribe": () => Promise.resolve({ last_seq: -1 }),
      "session.interrupt": () => new Promise((_, reject) => fails.push(reject)),
    });
    const seen: SessionView[] = [];
    const f = follow(client, "s1", (v) => seen.push(v));
    f.receive(ev(0, { type: "turn.started", turn: 1, trigger: "user" }));
    const first = f.interrupt();
    f.receive(ev(1, { type: "turn.completed", turn: 1, outcome: "interrupted", duration_ms: 1, is_error: true }));
    f.receive(ev(2, { type: "turn.started", turn: 2, trigger: "user" }));
    void f.interrupt();
    // Turn 1's stop call fails only now: turn 2's stop still holds.
    fails[0]?.({ kind: "unavailable", message: "gone" });
    await first;
    expect(seen.at(-1)?.stopTaken).toBe(true);
    void f.interrupt();
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(2);
  });

  // verifies: FLOW-SEND-MESSAGE-R21
  it("keeps the stop held for a turn when a too-late cancel of a message sent meanwhile then fails", async () => {
    let accept: (answer: unknown) => void = () => {};
    let fail: (error: unknown) => void = () => {};
    let first = true;
    const { client, calls } = fakeClient({
      "session.subscribe": () => Promise.resolve({ last_seq: -1 }),
      "session.interrupt": () => (first ? ((first = false), Promise.resolve({})) : new Promise((_, reject) => (fail = reject))),
      "session.send": () => new Promise((resolve) => (accept = resolve)),
    });
    const seen: SessionView[] = [];
    const f = follow(client, "s1", (v) => seen.push(v));
    f.receive(ev(0, { type: "turn.started", turn: 1, trigger: "user" }));
    await f.interrupt();
    const sent = f.send("Do this instead");
    await settle();
    const canceling = f.interrupt();
    accept({});
    await sent;
    fail({ kind: "unavailable", message: "gone" });
    await canceling;
    // The first stop reached Core and turn 1 still winds down: it holds.
    expect(seen.at(-1)?.stopTaken).toBe(true);
    await f.interrupt();
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(2);
  });

  // verifies: FLOW-SEND-MESSAGE-R21
  it("keeps the stop held for a turn when a cancel of a message sent meanwhile never reaches Core", async () => {
    let reach = true;
    const { client, calls } = fakeClient({
      "session.subscribe": () => Promise.resolve({ last_seq: -1 }),
      "session.interrupt": () => (reach ? Promise.resolve({}) : Promise.reject({ kind: "unavailable", message: "gone" })),
      "session.send": () => new Promise(() => {}),
    });
    const seen: SessionView[] = [];
    const f = follow(client, "s1", (v) => seen.push(v));
    f.receive(ev(0, { type: "turn.started", turn: 1, trigger: "user" }));
    await f.interrupt();
    void f.send("Do this instead");
    await settle();
    reach = false;
    await f.interrupt();
    // The cancel failed: stop is offered for the message again, and the turn's stop still holds.
    expect(seen.at(-1)?.canceling).toBeUndefined();
    expect(seen.at(-1)?.stopChosen).toBeDefined();
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(2);
  });

  // verifies: FLOW-SEND-MESSAGE-R21
  it("can stop again when the stop never reached Core, or only canceled a message on its way", async () => {
    let refuse: (error: BridgeError) => void = () => {};
    let reach = false;
    const { follower, calls, last } = following({
      "session.interrupt": () => (reach ? Promise.resolve({}) : Promise.reject({ kind: "unavailable", message: "gone" })),
      "session.send": () => new Promise((_, reject) => (refuse = reject)),
    });
    await follower.interrupt();
    expect(last().stopChosen).toBeUndefined();
    reach = true;
    const sent = follower.send("hello");
    await settle();
    await follower.interrupt();
    // This time the stop reaches Core and cancels the send: the turn still running can be stopped.
    refuse({ kind: "rpc", error: { code: -32000, message: "stopped", data: { kind: "invalid_state", reason: "send_stopped" } } } as never);
    await sent;
    expect(last().stopChosen).toBeUndefined();
    await follower.interrupt();
    expect(calls.filter((c) => c.method === "session.interrupt")).toHaveLength(3);
  });
});

// A send whose session is left before it settles (#796): its outcome reaches whatever shows the session next.
describe("a send that settles after its follower stopped", () => {
  const startFailed: BridgeError = { kind: "rpc", error: { code: -32000, message: "session.send: the backend could not be started: it exited", data: { kind: "invalid_state" } } };

  /** A follower whose send waits on the gate it returns, with what its `late` hook heard. */
  function gated() {
    let answer: (value: unknown) => void = () => {};
    let refuse: (error: BridgeError) => void = () => {};
    const { client } = fakeClient({
      "session.subscribe": () => Promise.resolve({ last_seq: -1 }),
      "session.send": () => new Promise((resolve, reject) => ((answer = resolve), (refuse = reject))),
      "session.interrupt": () => Promise.resolve({}),
    });
    const late: SendOutcome[] = [];
    const seen: SessionView[] = [];
    const follower = follow(client, "s1", (v) => seen.push(v), undefined, (o) => late.push(o));
    return { client, follower, late, seen, answer: (v: unknown) => answer(v), refuse: (e: BridgeError) => refuse(e) };
  }

  // verifies: FLOW-SEND-MESSAGE-R05
  it("hands a failure to its late hook, and updates nothing of its own", async () => {
    const { follower, late, seen, refuse } = gated();
    const sent = follower.send("Fix the build");
    await settle();
    follower.stop();
    const before = seen.length;
    refuse(startFailed);
    expect(await sent).toBe(false);
    expect(late).toEqual([{ error: startFailed }]);
    expect(seen.length).toBe(before);
  });

  // verifies: FLOW-SEND-MESSAGE-R05
  it("starts a new follower with the kept message, and a late failure settled there shows its reason", async () => {
    const { client, follower, late, refuse } = gated();
    const sent = follower.send("Fix the build");
    await settle();
    follower.stop();
    const seen: SessionView[] = [];
    const again = follow(client, "s1", (v) => seen.push(v), { message: { state: "sending" } });
    expect(seen.at(-1)?.message).toEqual({ state: "sending" });
    refuse(startFailed);
    await sent;
    for (const outcome of late) again.settle(outcome);
    expect(seen.at(-1)?.message).toEqual({ state: "failed", message: "the backend could not be started: it exited" });
  });

  // verifies: FLOW-SEND-MESSAGE-R03
  it("takes a late cancel as the new follower's stop, with no refusal shown", async () => {
    const { client, follower, late, refuse } = gated();
    const sent = follower.send("Fix the build");
    await settle();
    follower.stop();
    const seen: SessionView[] = [];
    const again = follow(client, "s1", (v) => seen.push(v), { message: { state: "sending" } });
    await again.interrupt();
    refuse({ kind: "rpc", error: { code: -32000, message: "stopped", data: { kind: "invalid_state", reason: "send_stopped" } } } as never);
    await sent;
    for (const outcome of late) again.settle(outcome);
    expect(seen.at(-1)?.message).toBeUndefined();
  });

  // verifies: FLOW-SEND-MESSAGE-R05
  it("keeps, with no follower, the failure, or nothing once Core accepted the message", () => {
    expect(keptAfter({}, { error: startFailed })).toEqual({ message: { state: "failed", message: "the backend could not be started: it exited" } });
    expect(keptAfter({ message: { state: "sending" } }, { answer: { turn: 2 }, after: 4 })).toEqual({});
  });

  // verifies: FLOW-SEND-MESSAGE-R19
  it("keeps, with no follower, an accepted message that waits in the backend by its name", () => {
    expect(keptAfter({ message: { state: "sending" } }, { answer: {}, name: "Fix the build", after: 4 })).toEqual({ waitingHere: [{ name: "Fix the build", after: 4 }] });
  });
});

// A session chosen again (#927): the follower starts from the transcript the window kept, and Core sends what came since.
describe("a session chosen again", () => {
  /** The transcript built from the replay's events up to `last`, as a follower that showed them kept it. */
  const builtTo = (last: number) => replay.slice(0, last + 1).reduce(apply, emptyTranscript);

  /** A follower started from what was kept, whose subscribes Core answers from `answers` in turn. */
  function chosenAgain(answers: unknown[]) {
    const { client, calls } = fakeClient({ "session.subscribe": () => Promise.resolve(answers.shift()) });
    const seen: SessionView[] = [];
    const follower = follow(client, "s-replay", (v) => seen.push(v), { transcript: builtTo(9), view: "v-1" });
    const subscribes = () => calls.filter((c) => c.method === "session.subscribe").map((c) => c.params);
    return { follower, seen, subscribes, last: () => seen.at(-1) as SessionView };
  }

  // verifies: FLOW-READ-TRANSCRIPT-R18
  it("shows the kept transcript before Core answers, subscribes from after its last event, and adds what came since", async () => {
    const kept = builtTo(9);
    expect(kept.items.length).toBeGreaterThan(0);
    const { follower, seen, subscribes, last } = chosenAgain([{ view: "v-1", last_seq: 11 }]);
    // At once, before any subscribe: what the window last showed.
    expect(seen[0]?.transcript).toEqual(kept);
    expect(seen[0]?.stream).toEqual({ state: "subscribing" });
    follower.attached();
    expect(last().transcript).toEqual(kept);
    expect(subscribes()).toEqual([{ id: "s-replay", from_seq: 10 }]);
    await settle();
    expect(last().stream).toEqual({ state: "live" });
    expect(last().viewId).toBe("v-1");
    for (const event of replay.slice(10, 12)) follower.receive(event);
    // The same as had every event come afresh.
    expect(last().transcript).toEqual(builtTo(11));
    expect(subscribes()).toHaveLength(1);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R18
  // verifies: FLOW-READ-TRANSCRIPT-R19
  it("takes the events afresh when Core answers with another view, showing the kept transcript until caught up", async () => {
    // The new view holds more events than are kept, so only its name says they are not the same events.
    const { follower, subscribes, last } = chosenAgain([{ view: "v-2", last_seq: 24 }, { view: "v-2", last_seq: 24 }]);
    follower.attached();
    await settle();
    await settle();
    expect(subscribes()).toEqual([
      { id: "s-replay", from_seq: 10 },
      { id: "s-replay", from_seq: 0 },
    ]);
    // What shows is still what the window kept, with the view it came from, until the new view's events are all in.
    expect(last().transcript).toEqual(builtTo(9));
    expect(last().viewId).toBe("v-1");
    expect(last().catchingUp).toBe(true);
    expect(last().stream).toEqual({ state: "live" });
    for (const event of replay.slice(0, 24)) follower.receive(event);
    expect(last().transcript).toEqual(builtTo(9));
    follower.receive(replay[24] as (typeof replay)[number]);
    expect(last().transcript).toEqual(builtTo(24));
    expect(last().viewId).toBe("v-2");
    expect(last().catchingUp).toBeUndefined();
  });

  // verifies: FLOW-READ-TRANSCRIPT-R18
  it("keeps the transcript when a send settles with no follower", () => {
    const kept = { transcript: builtTo(9), view: "v-1" };
    expect(keptAfter({ ...kept, message: { state: "sending" } }, { answer: { turn: 2 }, after: 9 })).toEqual(kept);
    expect(keptAfter(kept, { error: replayRefusal("session.send") })).toMatchObject(kept);
  });
});

// A session's events taken afresh (#928): applied out of sight, and shown in one change once the window holds every
// event up to the last_seq Core answered with.
describe("a session's events taken afresh", () => {
  /** A follower whose subscribes wait until the test answers or refuses them. */
  function gatedFollower(kept?: Kept) {
    const pending: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
    const { client, calls } = fakeClient({
      "session.subscribe": () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
      "session.interrupt": () => Promise.resolve({}),
    });
    const seen: SessionView[] = [];
    const follower = follow(client, "s-replay", (v) => seen.push(v), kept);
    // Answers every subscribe still waiting; the follower heeds only its latest.
    const answer = async (value: unknown) => {
      for (const p of pending.splice(0)) p.resolve(value);
      await settle();
    };
    const refuse = async (error: unknown) => {
      pending.shift()?.reject(error);
      await settle();
    };
    const subscribes = () => calls.filter((c) => c.method === "session.subscribe").map((c) => c.params);
    return { follower, seen, answer, refuse, subscribes, last: () => seen.at(-1) as SessionView };
  }
  const builtTo = (last: number) => replay.slice(0, last + 1).reduce(apply, emptyTranscript);
  const receive = (follower: { receive: (e: (typeof replay)[number]) => void }, from: number, to: number) => {
    for (const event of replay.slice(from, to + 1)) follower.receive(event);
  };

  // verifies: FLOW-READ-TRANSCRIPT-R19
  it("shows the transcript in one change at last_seq, with events arriving before and after Core's answer", async () => {
    const { follower, seen, answer, last } = gatedFollower();
    follower.attached();
    // Events can reach the window before the subscribe's answer.
    receive(follower, 0, 4);
    await answer({ view: "v-1", last_seq: 24 });
    // Events taken in out of sight give the window nothing to render.
    const answered = seen.length;
    receive(follower, 5, 23);
    expect(seen.length).toBe(answered);
    // Until then, nothing new shows: the window says the transcript is loading.
    expect(seen.every((v) => v.transcript === emptyTranscript)).toBe(true);
    expect(last().catchingUp).toBe(true);
    expect(last().stream).toEqual({ state: "live" });
    follower.receive(replay[24] as (typeof replay)[number]);
    expect(last().transcript).toEqual(builtTo(24));
    expect(last().catchingUp).toBeUndefined();
    // One change to the transcript shown, not one per event.
    expect(new Set(seen.map((v) => v.transcript)).size).toBe(2);
    // After catching up, each event is its own change again.
    const before = seen.length;
    follower.receive({ ...(replay[24] as (typeof replay)[number]), seq: 25 });
    expect(seen.length).toBe(before + 1);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R19
  it("is caught up on Core's answer when every event came before it, and at once when the session has none", async () => {
    const first = gatedFollower();
    first.follower.attached();
    receive(first.follower, 0, 24);
    expect(first.last().transcript).toBe(emptyTranscript);
    await first.answer({ view: "v-1", last_seq: 24 });
    expect(first.last().transcript).toEqual(builtTo(24));
    expect(first.last().catchingUp).toBeUndefined();

    // No last_seq: nothing to catch up.
    const none = gatedFollower();
    none.follower.attached();
    await none.answer({ view: "v-1" });
    expect(none.last().catchingUp).toBeUndefined();
    expect(none.last().stream).toEqual({ state: "live" });
  });

  // verifies: FLOW-READ-TRANSCRIPT-R19
  it("shows a failed subscribe and going offline mid catch-up, and goes on from where it got", async () => {
    const { follower, answer, refuse, subscribes, last } = gatedFollower();
    follower.attached();
    receive(follower, 0, 4);
    await refuse(replayRefusal("session.subscribe"));
    expect(last().stream).toMatchObject({ state: "failed" });
    expect(last().transcript).toBe(emptyTranscript);
    // Retry subscribes from after the last event taken in, though none shows yet.
    follower.attached();
    expect(subscribes().at(-1)).toEqual({ id: "s-replay", from_seq: 5 });
    follower.detached();
    expect(last().stream).toEqual({ state: "offline" });
    expect(last().transcript).toBe(emptyTranscript);
    follower.attached();
    await answer({ view: "v-1", last_seq: 24 });
    receive(follower, 5, 24);
    expect(last().transcript).toEqual(builtTo(24));
  });

  // verifies: FLOW-READ-TRANSCRIPT-R19
  it("shows a refused event's version at once, since the window takes no more events", async () => {
    const { follower, answer, last } = gatedFollower();
    follower.attached();
    await answer({ view: "v-1", last_seq: 24 });
    receive(follower, 0, 4);
    follower.receive({ ...(replay[5] as (typeof replay)[number]), v: EVENT_VERSION + 1 } as unknown as (typeof replay)[number]);
    expect(last().catchingUp).toBeUndefined();
    expect(last().transcript.refused).toContain("needs updating");
  });

  /** A follower that has caught up with events 0..9 of view v-1, and whose connection then comes back. */
  async function caughtUpTo9() {
    const following = gatedFollower();
    following.follower.attached();
    await following.answer({ view: "v-1", last_seq: 9 });
    receive(following.follower, 0, 9);
    expect(following.last().catchingUp).toBeUndefined();
    following.follower.attached();
    return following;
  }

  // verifies: FLOW-READ-TRANSCRIPT-R19
  it("keeps what showed, with its own view, when a caught-up session's Core answers with another view", async () => {
    const { follower, answer, last } = await caughtUpTo9();
    await answer({ view: "v-2", last_seq: 24 });
    // What shows is v-1's transcript, named as v-1's, so a window left meanwhile keeps the two together.
    expect(last().transcript).toEqual(builtTo(9));
    expect(last().viewId).toBe("v-1");
    expect(last().catchingUp).toBe(true);
    await answer({ view: "v-2", last_seq: 24 });
    receive(follower, 0, 24);
    expect(last().transcript).toEqual(builtTo(24));
    expect(last().viewId).toBe("v-2");
  });

  // verifies: FLOW-READ-TRANSCRIPT-R19
  it("keeps what showed when Core holds less than it, until the shorter history is all in", async () => {
    const { follower, answer, subscribes, last } = await caughtUpTo9();
    // A replay restarted on the same endpoint: Core now holds events up to 3.
    await answer({ view: "v-1", last_seq: 3 });
    expect(subscribes().at(-1)).toEqual({ id: "s-replay", from_seq: 0 });
    expect(last().transcript).toEqual(builtTo(9));
    expect(last().catchingUp).toBe(true);
    await answer({ view: "v-1", last_seq: 3 });
    receive(follower, 0, 3);
    expect(last().transcript).toEqual(builtTo(3));
    expect(last().catchingUp).toBeUndefined();
  });

  // verifies: FLOW-READ-TRANSCRIPT-R19
  it("shows a version refused before Core's answer once the answer comes", async () => {
    const { follower, answer, last } = gatedFollower();
    follower.attached();
    receive(follower, 0, 4);
    follower.receive({ ...(replay[5] as (typeof replay)[number]), v: EVENT_VERSION + 1 } as unknown as (typeof replay)[number]);
    expect(last().catchingUp).toBe(true);
    await answer({ view: "v-1", last_seq: 24 });
    expect(last().catchingUp).toBeUndefined();
    expect(last().transcript.refused).toContain("needs updating");
  });

  // verifies: FLOW-READ-TRANSCRIPT-R19
  it("keeps a kept transcript apart from events that arrive before Core says they are another view's", async () => {
    const { follower, answer, last } = gatedFollower({ transcript: builtTo(9), view: "v-1" });
    follower.attached();
    // A rebuilt view's events 10 and 11 reach the window before the answer that names it.
    receive(follower, 10, 11);
    expect(last().transcript).toEqual(builtTo(9));
    await answer({ view: "v-2", last_seq: 24 });
    expect(last().transcript).toEqual(builtTo(9));
    expect(last().viewId).toBe("v-1");
  });

  // verifies: FLOW-READ-TRANSCRIPT-R19
  it("ends with what waits and the stop held for a turn as it would have event by event", async () => {
    // A message this window sent waits behind the turn the replay's user.message (5) takes in.
    const { follower, answer, last } = gatedFollower({ waitingHere: [{ name: "Fix the build", after: 4 }] });
    follower.attached();
    receive(follower, 0, 4);
    await follower.interrupt();
    expect(last().stopChosen).toBe(1);
    await answer({ view: "v-1", last_seq: 24 });
    receive(follower, 5, 24);
    expect(last().transcript).toEqual(builtTo(24));
    // The user.message took in what waited, and turn.completed (21) ended the turn the stop was held for.
    expect(last().waitingHere).toBeUndefined();
    expect(last().stopChosen).toBeUndefined();
  });
});
