import { describe, expect, it } from "vitest";
import type { CoreClient, Method, Params } from "../core/client";
import type { Envelope, Event } from "../protocol/agent-events.gen";
import type { Session } from "../protocol/core-api.gen";
import type { SessionView } from "./follow";
import { follow } from "./follow";
import { type ShelfShown, type ShelfShows, shelfAfter, shelfFollowing, shelfOf, shelfTone, shownAfter, shownRequest } from "./shelf";
import { sharedSubscriptions } from "./subscriptions";
import { EVENT_VERSION, apply, emptyTranscript } from "./transcript";
import { t } from "../catalog";

const flags = { default_to_no: false, suppress_always_allow: false, requires_user_interaction: false, classifier_approvable: false };
const permission = (request_id: string, more: Partial<Extract<Event, { type: "permission.requested" }>> = {}): Event => ({
  type: "permission.requested",
  request_id,
  tool_use_id: `t-${request_id}`,
  tool_name: "Bash",
  input: { command: `echo ${request_id}` },
  suggestions: [],
  flags,
  ...more,
});
const question = (request_id: string): Event => ({
  type: "question.asked",
  request_id,
  questions: [{ id: "q1", text: "Which branch?", multi_select: false, takes_text: false }],
});

const envelope = (event: Event, seq: number, session_id = "s1"): Envelope => ({
  v: EVENT_VERSION,
  session_id,
  seq,
  ts: "2026-11-06T09:00:00Z",
  source: { backend: "claude-code", backend_version: "2.1.302", input: "live" },
  event,
});

const viewOf = (events: Event[], more: Partial<SessionView> = {}): SessionView => ({
  id: "s1",
  transcript: events.map((e, seq) => envelope(e, seq)).reduce(apply, emptyTranscript),
  stream: { state: "live" },
  ...more,
});

type Kind = Session["tile"]["pending"][number]["kind"];
const pending = (...ids: [Kind, string][]) => ids.map(([kind, request_id]) => ({ kind, request_id }));

const session = (id: string, waiting: [Kind, string][] = []): Session => ({
  id,
  workspace_id: "w",
  host_id: "local",
  backend: "claude-code",
  model: "opus",
  effort: "medium",
  permission_mode: "default",
  state: "waiting_user",
  created_at: "2026-11-06T09:00:00Z",
  archived: false,
  pinned: false,
  unseen: false,
  tile: { state: "waiting_user", pending: pending(...waiting) },
});

describe("which shelf is open", () => {
  const two = [session("a", [["permission", "r1"]]), session("b", [["permission", "r2"]]), session("active", [["permission", "r3"]])];

  // That the active session stays as it was is checked in the running window (live/shelf.live.ts).
  // verifies: FLOW-APPROVE-PERMISSION-R01
  it("opens the chosen tile's shelf", () => {
    expect(shelfAfter(undefined, { type: "chevron", id: "a", activeId: "active" })).toBe("a");
  });

  // verifies: FLOW-APPROVE-PERMISSION-R06
  it("closes the shelf it names, and leaves another that opened meanwhile", () => {
    expect(shelfAfter("a", { type: "close", id: "a" })).toBeUndefined();
    expect(shelfAfter("b", { type: "close", id: "a" })).toBe("b");
    expect(shelfAfter(undefined, { type: "close", id: "a" })).toBeUndefined();
  });

  // verifies: FLOW-APPROVE-PERMISSION-R02
  it("never opens a shelf when a request arrives", () => {
    const arrived = [session("a", [["permission", "r1"], ["question", "r9"]]), session("b", [["permission", "r2"]])];
    expect(shelfAfter(undefined, { type: "sessions", sessions: arrived, activeId: "active" })).toBeUndefined();
    // One already open stays the one open.
    expect(shelfAfter("a", { type: "sessions", sessions: arrived, activeId: "active" })).toBe("a");
  });

  // verifies: FLOW-APPROVE-PERMISSION-R03
  it("closes the open shelf when another tile's is opened, so at most one is open", () => {
    const open = shelfAfter(undefined, { type: "chevron", id: "a", activeId: "active" });
    expect(shelfAfter(open, { type: "chevron", id: "b", activeId: "active" })).toBe("b");
  });

  // verifies: FLOW-APPROVE-PERMISSION-R26
  it("opens no shelf from the active session's chevron, and closes a shelf whose session is made active", () => {
    expect(shelfAfter(undefined, { type: "chevron", id: "active", activeId: "active" })).toBeUndefined();
    expect(shelfAfter("a", { type: "chevron", id: "active", activeId: "active" })).toBe("a");
    expect(shelfAfter("a", { type: "sessions", sessions: two, activeId: "a" })).toBeUndefined();
  });

  it("closes when its session has nothing left to ask, or is gone", () => {
    expect(shelfAfter("a", { type: "sessions", sessions: [session("a")], activeId: "active" })).toBeUndefined();
    expect(shelfAfter("a", { type: "sessions", sessions: [], activeId: "active" })).toBeUndefined();
  });

  it("closes when its chevron is chosen again", () => {
    expect(shelfAfter("a", { type: "chevron", id: "a", activeId: "active" })).toBeUndefined();
  });
});

/** A tile that waits only on a question, whose tone with the shelf closed is the accent, and one that waits on a permission request. */
const asks = pending(["question", "q"]);
const needs = pending(["permission", "p"]);

describe("what the shelf shows", () => {
  // verifies: FLOW-APPROVE-PERMISSION-R01
  it("shows the oldest pending request, the one whose event came first, whatever order the tile lists them in", () => {
    const view = viewOf([permission("r1"), permission("r2"), question("r3")]);
    const shows = shelfOf(view, pending(["question", "r3"], ["permission", "r2"], ["permission", "r1"]));
    expect(shows).toMatchObject({ state: "permission", request: { request_id: "r1" }, place: { n: 1, m: 3 } });
    // The shown request's tone, whatever the tile's with the shelf closed.
    expect(shelfTone(shows, undefined, asks)).toBe("caution");
  });

  it("skips requests already answered and the ones the tile no longer lists", () => {
    const view = viewOf([
      permission("r1"),
      { type: "permission.decided", request_id: "r1", behavior: "allow", decided_by: "user" },
      permission("r2"),
      question("r3"),
    ]);
    expect(shelfOf(view, pending(["question", "r3"]))).toMatchObject({ state: "question", requestId: "r3" });
    expect(shelfOf(view, pending(["question", "r3"]))).not.toHaveProperty("place.m");
    expect(shelfTone(shelfOf(view, pending(["question", "r3"])), undefined, needs)).toBe("accent");
  });

  // verifies: FLOW-APPROVE-PERMISSION-R11
  it("shows a permission request's own event, with everything the shelf reads from it", () => {
    const request = permission("r1", {
      display_name: "Run a command",
      description: "Run the reconnect tests",
      blocked_path: "C:\\Users\\me\\ersa\\target",
      reason: { kind: "rule", text: "Commands need approval in this project." },
    });
    const shows = shelfOf(viewOf([request]), pending(["permission", "r1"]));
    expect(shows).toEqual({ state: "permission", request: { ...request }, place: undefined });
  });

  // verifies: FLOW-APPROVE-PERMISSION-R21
  it("is loading while the events are read, and says why reading them failed", () => {
    expect(shelfOf(undefined, pending(["permission", "r1"]))).toEqual({ state: "loading" });
    // Opened while Ersa can't reach Core, before anything was read.
    expect(shelfOf(viewOf([], { stream: { state: "offline" } }), pending(["permission", "r1"]))).toEqual({ state: "loading" });
    expect(shelfOf(viewOf([], { stream: { state: "subscribing" } }), pending(["permission", "r1"]))).toEqual({ state: "loading" });
    // Taking the events afresh: what shows is not yet what Core holds (FLOW-READ-TRANSCRIPT-R19).
    expect(shelfOf(viewOf([], { catchingUp: true }), pending(["permission", "r1"]))).toEqual({ state: "loading" });
    expect(shelfOf(viewOf([], { stream: { state: "failed", message: "the session is gone" } }), pending(["permission", "r1"]))).toEqual({
      state: "failed",
      message: "the session is gone",
    });
  });

  // verifies: FLOW-APPROVE-PERMISSION-R21
  it("says reading failed when a lost event did not arrive on subscribing again, and is loading while it does", () => {
    const failed = viewOf([permission("r1")], { stream: { state: "failed", message: "event 1 never arrived", gap: true } });
    expect(shelfOf(failed, pending(["permission", "r1"]))).toEqual({ state: "failed", message: "event 1 never arrived" });
    expect(shelfOf(viewOf([permission("r1")], { stream: { state: "subscribing" } }), pending(["permission", "r1"]))).toEqual({ state: "loading" });
  });

  it("never draws a permission request whose answers or reason can't be read", () => {
    // A request with no flags, one with a suggestion without a label, and one with an unreadable reason: each is
    // a notice in the transcript, never a request the shelf would draw, so the shelf says it can't show it.
    const { flags: _, ...noFlags } = permission("r1") as Extract<Event, { type: "permission.requested" }>;
    const unlabeled = permission("r1", { suggestions: [{ kind: "allow_rule", payload: {} } as never] });
    const reasonless = permission("r1", { reason: { kind: "rule" } as never });
    for (const bad of [noFlags as Event, unlabeled, reasonless]) {
      const view = viewOf([bad]);
      expect(view.transcript.items.map((i) => i.kind)).toEqual(["notice"]);
      expect(shelfOf(view, pending(["permission", "r1"]))).toEqual({ state: "unknown", place: undefined });
    }
  });

  // verifies: FLOW-APPROVE-PERMISSION-R25
  // verifies: FLOW-APPROVE-PERMISSION-R29
  it("says a request can't be shown when its kind is unknown or Core no longer holds its event", () => {
    // A kind a newer Core may report, which this window doesn't know.
    const unknownKind = [{ kind: "approval" as Kind, request_id: "r7" }];
    expect(shelfOf(viewOf([]), unknownKind)).toEqual({ state: "unknown", place: undefined });
    // Its event is not among those held: Core let go of the earliest events, where it was.
    const afterGap: SessionView = {
      ...viewOf([]),
      transcript: { lastSeq: 40, items: [{ kind: "notice", key: "earlier:30", message: t("transcript.earlierGoneNote") }] },
    };
    const late = apply(afterGap.transcript, envelope(permission("r2"), 41));
    expect(shelfOf({ ...afterGap, transcript: late }, pending(["permission", "r1"], ["permission", "r2"]))).toEqual({
      state: "unknown",
      place: { n: 1, m: 2 },
    });
    // With no gap, the request it can't show is newer than every one it can, so the one it can show comes first.
    expect(shelfOf(viewOf([permission("r2")]), pending(["permission", "r1"], ["permission", "r2"]))).toMatchObject({
      state: "permission",
      request: { request_id: "r2" },
      place: { n: 1, m: 2 },
    });
    // With nothing held about it at all, it can't be shown either.
    expect(shelfOf(viewOf([permission("r2")]), pending(["permission", "r1"]))).toEqual({ state: "unknown", place: undefined });
  });
});

/** Lets the fake's answers settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

/** A client that records each call; subscribing answers at once with no events. */
function fakeClient() {
  const calls: { method: Method; params: unknown }[] = [];
  const client: CoreClient = {
    attach: () => new Promise(() => {}),
    call: <M extends Method>(method: M, params?: Params<M>) => {
      calls.push({ method, params });
      return Promise.resolve(method === "session.subscribe" ? {} : null) as never;
    },
  };
  return { client, calls };
}

const subscriptions = (calls: { method: Method; params: unknown }[]) => {
  const open = new Set<string>();
  for (const { method, params } of calls) {
    const { id } = params as { id: string };
    if (method === "session.subscribe") open.add(id);
    if (method === "session.unsubscribe") open.delete(id);
  }
  return open;
};

describe("several requests", () => {
  const decided = (request_id: string): Event => ({ type: "permission.decided", request_id, behavior: "allow", decided_by: "user" });

  /** The shelf across a sequence of the session's views, as the window shows it: what it shows, and its place. */
  function across(steps: [events: Event[], waiting: [Kind, string][]][]) {
    let shown: ShelfShown | undefined;
    return steps.map(([events, waiting]) => {
      const shows = shelfOf(viewOf(events), pending(...waiting), shown?.requests);
      shown = shownAfter(shown, "s1", shows);
      return [shownRequest(shows), "place" in shows ? shows.place : undefined];
    });
  }

  // verifies: FLOW-APPROVE-PERMISSION-R09
  it("counts the shown request's place as answered plus one, of that plus those still waiting, the last reading 3 of 3", () => {
    const [r1, r2, r3] = [permission("r1"), permission("r2"), permission("r3")];
    const all: [Kind, string][] = [
      ["permission", "r1"],
      ["permission", "r2"],
      ["permission", "r3"],
    ];
    expect(
      across([
        [[r1, r2, r3], all],
        // Answered: its event arrives before the tile stops listing it.
        [[r1, r2, r3, decided("r1")], all],
        [[r1, r2, r3, decided("r1")], all.slice(1)],
        [[r1, r2, r3, decided("r1"), decided("r2")], all.slice(2)],
      ]),
    ).toEqual([
      ["r1", { n: 1, m: 3 }],
      ["r2", { n: 2, m: 3 }],
      ["r2", { n: 2, m: 3 }],
      ["r3", { n: 3, m: 3 }],
    ]);
  });

  // verifies: FLOW-APPROVE-PERMISSION-R09
  it("adds a request that arrives while the shelf is open to m, and takes one answered elsewhere from it", () => {
    const [r1, r2, r3] = [permission("r1"), permission("r2"), permission("r3")];
    expect(
      across([
        [[r1, r2], [["permission", "r1"], ["permission", "r2"]]],
        [[r1, r2, r3], [["permission", "r1"], ["permission", "r2"], ["permission", "r3"]]],
        // r2 is answered elsewhere while r1 is shown: one fewer waits behind it, and r1 is still the first.
        [[r1, r2, r3, decided("r2")], [["permission", "r1"], ["permission", "r3"]]],
        [[r1, r2, r3, decided("r2"), decided("r1")], [["permission", "r3"]]],
      ]),
    ).toEqual([
      ["r1", { n: 1, m: 2 }],
      ["r1", { n: 1, m: 3 }],
      ["r1", { n: 1, m: 2 }],
      ["r3", { n: 2, m: 2 }],
    ]);
  });

  // verifies: FLOW-APPROVE-PERMISSION-R09
  it("never counts past m: once every request it knew of is answered, it is settled while the tile catches up", () => {
    const [r1, r2] = [permission("r1"), permission("r2")];
    const both: [Kind, string][] = [
      ["permission", "r1"],
      ["permission", "r2"],
    ];
    expect(
      across([
        [[r1, r2], both],
        [[r1, r2, decided("r1")], both],
        [[r1, r2, decided("r1"), decided("r2")], both],
      ]),
    ).toEqual([
      ["r1", { n: 1, m: 2 }],
      ["r2", { n: 2, m: 2 }],
      [undefined, undefined],
    ]);
    expect(shelfOf(viewOf([r1, r2, decided("r1"), decided("r2")]), pending(...both))).toEqual({ state: "settled" });
  });

  const showing = (id: string): ShelfShows => ({ state: "permission", request: permission(id) as Extract<Event, { type: "permission.requested" }> });
  const asking: ShelfShows = { state: "question", requestId: "rq", questions: [] };

  it("keeps the shown requests while the same shelf is open, and starts afresh for another or after closing", () => {
    const first = shownAfter(undefined, "s1", showing("r1"));
    expect(first?.requests).toEqual(new Set(["r1"]));
    expect(shownAfter(first, "s1", showing("r1"))).toBe(first);
    expect(shownAfter(first, "s1", showing("r2"))?.requests).toEqual(new Set(["r1", "r2"]));
    expect(shownAfter(first, "s2", showing("r9"))).toEqual({ id: "s2", requests: new Set(["r9"]), tone: "caution" });
    expect(shownAfter(first, undefined, undefined)).toBeUndefined();
  });

  // verifies: FLOW-APPROVE-PERMISSION-R34
  it("keeps a settling shelf in the tone of the last request it showed", () => {
    const asked = shownAfter(undefined, "s1", asking);
    expect(shelfTone({ state: "settled" }, asked, needs)).toBe("accent");
    // One it couldn't show is the last on screen too.
    expect(shelfTone({ state: "settled" }, shownAfter(asked, "s1", { state: "unknown" }), asks)).toBe("caution");
  });

  it("keeps the tone its tile has with the shelf closed while it has shown no request", () => {
    for (const [waits, closed] of [[asks, "accent"], [needs, "caution"]] as const) {
      expect(shelfTone({ state: "loading" }, undefined, waits)).toBe(closed);
      expect(shelfTone({ state: "failed", message: "gone" }, undefined, waits)).toBe(closed);
      expect(shelfTone({ state: "settled" }, shownAfter(undefined, "s1", { state: "loading" }), waits)).toBe(closed);
    }
  });
});

describe("following the shelf's session", () => {
  it("follows the open shelf's session, moves with the shelf, and leaves no subscription once it closes", () => {
    const { client, calls } = fakeClient();
    const seen: (SessionView | undefined)[] = [];
    const shelf = shelfFollowing(sharedSubscriptions(client), (v) => seen.push(v));
    shelf.follow("a", true);
    expect(subscriptions(calls)).toEqual(new Set(["a"]));
    shelf.follow("b", true);
    expect(subscriptions(calls)).toEqual(new Set(["b"]));
    shelf.follow(undefined, true);
    expect(subscriptions(calls)).toEqual(new Set());
    // Only the shelf's own sessions were ever asked for: the active session's subscription is the transcript's.
    expect(new Set(calls.map((c) => (c.params as { id: string }).id))).toEqual(new Set(["a", "b"]));
    expect(seen.at(-1)).toBeUndefined();
  });

  it("subscribes once the window is connected, and applies only its own session's events", async () => {
    const { client, calls } = fakeClient();
    let last: SessionView | undefined;
    const shelf = shelfFollowing(sharedSubscriptions(client), (v) => (last = v));
    shelf.follow("s1", false);
    expect(calls).toEqual([]);
    shelf.attached();
    expect(subscriptions(calls)).toEqual(new Set(["s1"]));
    // Core answers with no events: nothing to catch up, and each event shows as it comes.
    await settle();
    shelf.receive(envelope(permission("r1"), 0));
    shelf.receive(envelope(permission("x1"), 1, "other"));
    expect(last?.transcript.items.map((i) => i.key)).toEqual(["permission:r1"]);
  });

  it("keeps a session the transcript and the shelf both follow subscribed until both let go", async () => {
    const { client, calls } = fakeClient();
    const shared = sharedSubscriptions(client);
    let shelfView: SessionView | undefined;
    // The transcript follows "a"; the new-session screen hides it, and the user opens "a"'s shelf.
    const transcript = follow(shared(), "a", () => {});
    transcript.attached();
    const shelf = shelfFollowing(shared, (v) => (shelfView = v));
    shelf.follow("a", true);
    await settle();
    // The user picks another session: the transcript stops, and the shelf, still open, keeps the subscription.
    transcript.stop();
    expect(calls.filter((c) => c.method === "session.unsubscribe")).toEqual([]);
    shelf.receive(envelope(permission("r1"), 0, "a"));
    expect(shelfView?.transcript.items.map((i) => i.key)).toEqual(["permission:r1"]);
    // The shelf closes too: now nobody reads "a", and it is unsubscribed once.
    shelf.follow(undefined, true);
    expect(calls.filter((c) => c.method === "session.unsubscribe").map((c) => c.params)).toEqual([{ id: "a" }]);
  });

  it("subscribes again on Retry", () => {
    const { client, calls } = fakeClient();
    const shelf = shelfFollowing(sharedSubscriptions(client), () => {});
    shelf.follow("a", true);
    shelf.attached();
    expect(calls.filter((c) => c.method === "session.subscribe")).toHaveLength(2);
  });
});
