import { afterEach, describe, expect, it, vi } from "vitest";
import type { CoreHelloResult, Project, Session } from "../protocol/core-api.gen";
import type { AnyNotification, Attachment, BridgeError, CoreClient, CoreEvent, Method } from "./client";
import { type CoreView, connect } from "./connection";
import { treeOf } from "../session/tree";

const hello: CoreHelloResult = {
  core_version: "0.1.0",
  api_version: 1,
  event_projection_version: 1,
  host: { id: "local", name: "devbox", platform: "windows" },
  capabilities: [],
};

const project: Project = { id: "p1", host_id: "local", path: "D:/code/ersa", name: "ersa", vcs: "git", trusted: false };

const session: Session = {
  id: "s1",
  workspace_id: "w1",
  host_id: "local",
  backend: "claude-code",
  model: "opus",
  effort: "medium",
  permission_mode: "default",
  state: "running",
  created_at: "2026-11-01T00:00:00Z",
  archived: false,
  pinned: false,
  unseen: false,
  tile: { state: "running", pending: [] },
};

const status = { sessions_running: 2, sessions_waiting: 1, uptime_s: 5, db_path: "x" };

const launched = () => Promise.resolve<Attachment>({ how: "launched", hello });

/**
 * A client whose answers the test sets per method, whose attaches the test
 * scripts in order (the last repeats), and whose connection the test can drop.
 */
function fakeClient(answers: Partial<Record<Method, () => Promise<unknown>>>, attaches: (() => Promise<Attachment>)[] = [launched]) {
  let onEvent: (event: CoreEvent) => void = () => {};
  let attached = 0;
  const client: CoreClient = {
    attach: (listener) => {
      onEvent = listener;
      const next = attaches[Math.min(attached, attaches.length - 1)] ?? launched;
      attached++;
      return next();
    },
    call: (method) => (answers[method]?.() ?? Promise.reject({ kind: "unavailable", message: `no answer for ${method}` })) as never,
  };
  return {
    client,
    drop: (reason: string) => onEvent({ kind: "lost", reason }),
    notify: (notification: AnyNotification) => onEvent({ kind: "notification", ...notification }),
    attachCount: () => attached,
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

/** Runs `connect` until its promises settle and returns every view it reported. */
async function views(client: CoreClient): Promise<CoreView[]> {
  const seen: CoreView[] = [];
  connect(client, (v) => seen.push(v));
  await settle();
  return seen;
}

const answering = {
  "core.status": () => Promise.resolve(status),
  "project.list": () => Promise.resolve([project]),
  "session.list": () => Promise.resolve([session]),
};

afterEach(() => {
  vi.useRealTimers();
});

describe("connect", () => {
  it("attaches, then shows Core's status, the project list and the session list", async () => {
    const { client } = fakeClient(answering);
    const seen = await views(client);
    expect(seen[0]).toEqual({ phase: "connecting" });
    expect(seen.at(-1)).toEqual({
      phase: "connected",
      link: 1,
      how: "launched",
      hello,
      status,
      projects: { state: "ready", projects: [project] },
      sessions: { state: "ready", sessions: [session] },
    });
  });

  it("says which endpoint it attached to when it is not the user's own", async () => {
    const { client } = fakeClient(answering, [() => Promise.resolve({ how: "attached", label: "replay", hello })]);
    const seen = await views(client);
    expect(seen.at(-1)).toMatchObject({ phase: "connected", label: "replay" });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R31
  it("keeps the last activity a tile carries, and what was listed when one comes without", async () => {
    const { client, notify } = fakeClient({ ...answering, "session.list": () => Promise.resolve([session]) });
    const seen: CoreView[] = [];
    connect(client, (v) => seen.push(v));
    await settle();
    const activity = () => {
      const view = seen.at(-1);
      return view?.phase === "connected" && view.sessions.state === "ready" ? view.sessions.sessions[0]?.last_activity_at : "unread";
    };
    notify({ method: "session.tile", params: { created_at: session.created_at, session_id: "s1", tile: session.tile, last_activity_at: "2026-11-01T14:00:00.000Z" } });
    expect(activity()).toBe("2026-11-01T14:00:00.000Z");
    notify({ method: "session.tile", params: { created_at: session.created_at, session_id: "s1", tile: session.tile } });
    expect(activity()).toBe("2026-11-01T14:00:00.000Z");
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R31
  it("moves a tile for its session's first last activity or a later one, never for an earlier one", async () => {
    const other: Session = { ...session, id: "s0", created_at: "2026-11-02T00:00:00Z", last_activity_at: "2026-11-03T00:00:00.000Z" };
    const { client, notify } = fakeClient({ ...answering, "session.list": () => Promise.resolve([session, other]) });
    const seen: CoreView[] = [];
    connect(client, (v) => seen.push(v));
    await settle();
    const shown = () => {
      const view = seen.at(-1);
      if (view?.phase !== "connected" || view.sessions.state !== "ready") return undefined;
      const sessions = view.sessions.sessions;
      const order = treeOf([], {}, sessions, { groupBy: "none", sortBy: "last_activity", show: "all", now: new Date() }).loose.map((s) => s.id);
      return { order, s1: sessions.find((s) => s.id === "s1")?.last_activity_at };
    };
    const tile = (last_activity_at?: string) =>
      notify({ method: "session.tile", params: { created_at: session.created_at, session_id: "s1", tile: session.tile, ...(last_activity_at ? { last_activity_at } : {}) } });

    // Its first, taken as it comes, though earlier than the date created standing in for it (a fork's first record time).
    tile("2026-10-31T00:00:00.000Z");
    expect(shown()).toEqual({ order: ["s0", "s1"], s1: "2026-10-31T00:00:00.000Z" });
    // A later one moves it.
    tile("2026-11-04T00:00:00.000Z");
    expect(shown()).toEqual({ order: ["s1", "s0"], s1: "2026-11-04T00:00:00.000Z" });
    // An earlier one, as a stopped session's record gives, moves nothing; nor does none.
    tile("2026-11-02T12:00:00.000Z");
    expect(shown()).toEqual({ order: ["s1", "s0"], s1: "2026-11-04T00:00:00.000Z" });
    tile();
    expect(shown()).toEqual({ order: ["s1", "s0"], s1: "2026-11-04T00:00:00.000Z" });
  });

  // verifies: PROTO-CORE-API-R105
  // verifies: PROTO-CORE-API-R106
  it("takes a session's date created from its tile, so it moves date group and place with no list read", async () => {
    let reads = 0;
    // Local times, so the date groups are the same in every time zone.
    const at = (day: number, hour: number) => new Date(2026, 10, day, hour).toISOString();
    const older: Session = { ...session, id: "s0", created_at: at(10, 12) };
    const { client, notify } = fakeClient({ ...answering, "session.list": () => (reads++, Promise.resolve([older, session])) });
    const seen: CoreView[] = [];
    connect(client, (v) => seen.push(v));
    await settle();
    const now = new Date(2026, 10, 15, 12);
    const rail = (groupBy: "date" | "none") => {
      const view = seen.at(-1);
      if (view?.phase !== "connected" || view.sessions.state !== "ready") return undefined;
      const tree = treeOf([], {}, view.sessions.sessions, { groupBy, sortBy: "created", show: "all", now });
      return groupBy === "date"
        ? tree.groups.map((g) => [g.key, g.sessions.map((s) => s.id)])
        : tree.loose.map((s) => s.id);
    };
    // Listed as made today, s1 is newest; corrected to a date before s0, it is older than s0 and in another group.
    notify({ method: "session.tile", params: { session_id: "s1", tile: session.tile, created_at: at(15, 9) } });
    expect(rail("none")).toEqual(["s1", "s0"]);
    expect(rail("date")).toEqual([
      ["today", ["s1"]],
      ["previous_7_days", ["s0"]],
    ]);
    notify({ method: "session.tile", params: { session_id: "s1", tile: session.tile, created_at: at(1, 12) } });
    expect(rail("none")).toEqual(["s0", "s1"]);
    expect(rail("date")).toEqual([
      ["previous_7_days", ["s0"]],
      ["older", ["s1"]],
    ]);
    await settle();
    expect(reads).toBe(1);
  });

  // verifies: PROTO-CORE-API-R84
  it("takes a session's title from its tile, with none when the tile has none, and reads no list for it or a turn's end", async () => {
    let reads = 0;
    const { client, notify } = fakeClient({ ...answering, "session.list": () => (reads++, Promise.resolve([session])) });
    const seen: CoreView[] = [];
    connect(client, (v) => seen.push(v));
    await settle();
    expect(reads).toBe(1);
    const title = () => {
      const view = seen.at(-1);
      return view?.phase === "connected" && view.sessions.state === "ready" ? view.sessions.sessions[0]?.title : "unread";
    };
    notify({ method: "session.tile", params: { created_at: session.created_at, session_id: "s1", tile: session.tile, last_activity_at: "2026-11-01T14:00:00.000Z", title: "From the backend" } });
    expect(title()).toBe("From the backend");
    notify({ method: "session.tile", params: { created_at: session.created_at, session_id: "s1", tile: { state: "running", pending: [] }, title: "Renamed elsewhere" } });
    expect(title()).toBe("Renamed elsewhere");
    notify({ method: "session.tile", params: { created_at: session.created_at, session_id: "s1", tile: session.tile, last_activity_at: "2026-11-01T15:00:00.000Z" } });
    expect(title()).toBeUndefined();
    await settle();
    expect(reads).toBe(1);
  });

  // verifies: PROTO-CORE-API-R204
  it("takes a session's model and permission mode from its tile, reading no list, and keeps both when the tile is an older Core's", async () => {
    let reads = 0;
    const { client, notify } = fakeClient({ ...answering, "session.list": () => (reads++, Promise.resolve([session])) });
    const seen: CoreView[] = [];
    connect(client, (v) => seen.push(v));
    await settle();
    const shown = () => {
      const view = seen.at(-1);
      const listed = view?.phase === "connected" && view.sessions.state === "ready" ? view.sessions.sessions[0] : undefined;
      return [listed?.model, listed?.permission_mode];
    };
    const tile = { created_at: session.created_at, session_id: "s1", tile: session.tile };
    expect(shown()).toEqual(["opus", "default"]);
    notify({ method: "session.tile", params: { ...tile, model: "claude-haiku-5-5", permission_mode: "plan" } });
    expect(shown()).toEqual(["claude-haiku-5-5", "plan"]);
    // An older Core's tile says nothing of either.
    notify({ method: "session.tile", params: tile });
    expect(shown()).toEqual(["claude-haiku-5-5", "plan"]);
    // With a mode and no model, the list has no model for the session.
    notify({ method: "session.tile", params: { ...tile, permission_mode: "plan" } });
    expect(shown()).toEqual([undefined, "plan"]);
    await settle();
    expect(reads).toBe(1);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R31
  it("does not let a list read before a turn's end put back the older last activity", async () => {
    let answer: (sessions: Session[]) => void = () => {};
    let reads = 0;
    const { client, notify } = fakeClient({
      ...answering,
      "session.list": () => (reads++ === 1 ? new Promise<Session[]>((resolve) => (answer = resolve)) : Promise.resolve([session])),
    });
    const seen: CoreView[] = [];
    const connection = connect(client, (v) => seen.push(v));
    await settle();
    const activity = () => {
      const view = seen.at(-1);
      return view?.phase === "connected" && view.sessions.state === "ready" ? view.sessions.sessions[0]?.last_activity_at : "unread";
    };
    // A read starts (a session made elsewhere, say), then the turn ends before it answers.
    connection.reload("sessions");
    notify({ method: "session.tile", params: { created_at: session.created_at, session_id: "s1", tile: session.tile, last_activity_at: "2026-11-01T14:00:00.000Z" } });
    notify({ method: "session.tile", params: { created_at: session.created_at, session_id: "s1", tile: session.tile, last_activity_at: "2026-11-01T15:00:00.000Z" } });
    await settle();
    expect(reads).toBe(2);
    answer([{ ...session, last_activity_at: "2026-11-01T14:00:00.000Z" }]);
    await settle();
    expect(activity()).toBe("2026-11-01T15:00:00.000Z");
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R31
  it("takes a newer last activity from the list, which Core can write before its tile arrives", async () => {
    let reads = 0;
    const later = { ...session, last_activity_at: "2026-11-01T15:00:00.000Z" };
    const { client, notify } = fakeClient({ ...answering, "session.list": () => Promise.resolve(reads++ === 0 ? [session] : [later]) });
    const seen: CoreView[] = [];
    const connection = connect(client, (v) => seen.push(v));
    await settle();
    notify({ method: "session.tile", params: { created_at: session.created_at, session_id: "s1", tile: session.tile, last_activity_at: "2026-11-01T14:00:00.000Z" } });
    connection.reload("sessions");
    await settle();
    const view = seen.at(-1);
    expect(view?.phase === "connected" && view.sessions.state === "ready" && view.sessions.sessions[0]?.last_activity_at).toBe("2026-11-01T15:00:00.000Z");
  });

  it("keeps each session's tile current, and reads the list again for a session it lacks", async () => {
    let listed = 0;
    const created: Session = { ...session, id: "s2", state: "starting", tile: { state: "starting", pending: [] } };
    const { client, notify } = fakeClient({
      ...answering,
      "session.list": () => Promise.resolve(listed++ === 0 ? [session] : [session, created]),
    });
    const seen: CoreView[] = [];
    const forwarded: AnyNotification[] = [];
    connect(client, (v) => seen.push(v), undefined, (n) => forwarded.push(n));
    await settle();

    const waiting = { state: "waiting_user" as const, pending: [{ kind: "permission" as const, request_id: "r1" }] };
    notify({ method: "session.tile", params: { created_at: session.created_at, session_id: "s1", tile: waiting } });
    const last = seen.at(-1);
    expect(last?.phase === "connected" && last.sessions).toEqual({
      state: "ready",
      sessions: [{ ...session, tile: waiting }],
    });

    notify({ method: "session.tile", params: { created_at: created.created_at, session_id: "s2", tile: created.tile } });
    await settle();
    const after = seen.at(-1);
    expect(after?.phase === "connected" && after.sessions.state === "ready" && after.sessions.sessions.map((s) => s.id)).toEqual([
      "s1",
      "s2",
    ]);
    expect(forwarded.map((n) => n.method)).toEqual(["session.tile", "session.tile"]);
  });

  it("reads a list again when asked, keeping only the newest answer", async () => {
    const answers: ((projects: Project[]) => void)[] = [];
    const { client } = fakeClient({ ...answering, "project.list": () => new Promise((r) => answers.push(r)) });
    const seen: CoreView[] = [];
    const connection = connect(client, (v) => seen.push(v));
    await settle();
    connection.reload("projects");
    const added = { ...project, id: "p2", name: "added" };
    answers[1]?.([project, added]);
    answers[0]?.([project]);
    await settle();
    const last = seen.at(-1);
    expect(last?.phase === "connected" && last.projects).toEqual({ state: "ready", projects: [project, added] });
  });

  it("reads the session list once more, not once per tile, while a read is in flight", async () => {
    const answers: ((sessions: Session[]) => void)[] = [];
    const { client, notify } = fakeClient({ ...answering, "session.list": () => new Promise((r) => answers.push(r)) });
    connect(client, () => {});
    await settle();
    for (const id of ["s2", "s3", "s4"]) notify({ method: "session.tile", params: { created_at: session.created_at, session_id: id, tile: session.tile } });
    expect(answers).toHaveLength(1);
    answers[0]?.([session]);
    await settle();
    expect(answers).toHaveLength(2);
  });

  it("reads the list again when a tile arrives while a read is in flight, so the older answer does not win", async () => {
    const answers: ((sessions: Session[]) => void)[] = [];
    const { client, notify } = fakeClient({ ...answering, "session.list": () => new Promise((r) => answers.push(r)) });
    const seen: CoreView[] = [];
    const connection = connect(client, (v) => seen.push(v));
    await settle();
    answers[0]?.([session]);
    await settle();
    connection.reload("sessions");
    const waiting = { state: "waiting_user" as const, pending: [{ kind: "permission" as const, request_id: "r1" }] };
    notify({ method: "session.tile", params: { created_at: session.created_at, session_id: "s1", tile: waiting } });
    // The read in flight was taken before the tile: it answers with the old one.
    answers[1]?.([session]);
    await settle();
    answers[2]?.([{ ...session, tile: waiting }]);
    await settle();
    const last = seen.at(-1);
    expect(answers).toHaveLength(3);
    expect(last?.phase === "connected" && last.sessions).toEqual({ state: "ready", sessions: [{ ...session, tile: waiting }] });
  });

  it("shows a renamed session's new title at once, and a read from before the rename does not put the old one back", async () => {
    const answers: ((sessions: Session[]) => void)[] = [];
    const { client } = fakeClient({ ...answering, "session.list": () => new Promise((r) => answers.push(r)) });
    const seen: CoreView[] = [];
    const connection = connect(client, (v) => seen.push(v));
    await settle();
    answers[0]?.([session]);
    await settle();
    connection.reload("sessions");
    connection.changed("s1", { title: "Renamed" });
    const shown = () => {
      const last = seen.at(-1);
      return last?.phase === "connected" && last.sessions.state === "ready" ? last.sessions.sessions[0]?.title : undefined;
    };
    expect(shown()).toBe("Renamed");
    // The read in flight was taken before the rename.
    answers[1]?.([session]);
    await settle();
    answers[2]?.([{ ...session, title: "Renamed" }]);
    await settle();
    expect(answers).toHaveLength(3);
    expect(shown()).toBe("Renamed");
  });

  it("keeps the list it shows when reading it again fails", async () => {
    let listed = 0;
    const { client } = fakeClient({
      ...answering,
      "session.list": () => (listed++ === 0 ? Promise.resolve([session]) : Promise.reject({ kind: "unavailable", message: "busy" })),
    });
    const seen: CoreView[] = [];
    const connection = connect(client, (v) => seen.push(v));
    await settle();
    connection.reload("sessions");
    await settle();
    const last = seen.at(-1);
    expect(last?.phase === "connected" && last.sessions).toEqual({ state: "ready", sessions: [session] });
  });

  it("fails, rather than breaking the window, on a handshake it cannot read", async () => {
    const { client } = fakeClient(answering, [() => Promise.resolve({ how: "attached", hello: { core_version: "9" } as unknown as CoreHelloResult })]);
    const seen = await views(client);
    expect(seen.at(-1)).toMatchObject({ phase: "failed" });
  });

  it("numbers each connection, so subscriptions know to start again", async () => {
    vi.useFakeTimers();
    const { client, drop } = fakeClient(answering);
    const seen: CoreView[] = [];
    connect(client, (v) => seen.push(v), [100]);
    await vi.runOnlyPendingTimersAsync();
    expect(seen.at(-1)).toMatchObject({ phase: "connected", link: 1 });
    drop("gone");
    await vi.advanceTimersByTimeAsync(100);
    expect(seen.at(-1)).toMatchObject({ phase: "connected", link: 2 });
  });

  it("reports a Core that cannot be reached, and waits for the user", async () => {
    const error: BridgeError = { kind: "unavailable", message: "Core did not start serving" };
    const { client, attachCount } = fakeClient({}, [() => Promise.reject(error)]);
    const seen = await views(client);
    expect(seen.at(-1)).toEqual({ phase: "failed", message: "Core did not start serving" });
    expect(attachCount()).toBe(1);
  });

  it("shows Core's error when the project list fails", async () => {
    const error: BridgeError = { kind: "rpc", error: { code: -32000, message: "boom", data: { kind: "internal", detail: "disk full" } } };
    const { client } = fakeClient({
      "core.status": () => Promise.resolve(status),
      "project.list": () => Promise.reject(error),
    });
    const seen = await views(client);
    const last = seen.at(-1);
    expect(last?.phase === "connected" && last.projects).toEqual({ state: "error", message: "disk full" });
  });

  it("keeps a loss that arrives before attaching finishes", async () => {
    let finish: () => void = () => {};
    const { client, drop } = fakeClient(answering, [
      () => new Promise((r) => (finish = () => r({ how: "attached", hello }))),
      () => new Promise(() => {}),
    ]);
    const seen: CoreView[] = [];
    connect(client, (v) => seen.push(v));
    drop("Core closed the connection");
    finish();
    await settle();
    expect(seen.at(-1)).toEqual({ phase: "lost", reason: "Core closed the connection", hello });
  });

  it("marks the connection lost, and late answers do not undo that", async () => {
    let answer: (projects: Project[]) => void = () => {};
    const { client, drop } = fakeClient(
      { "core.status": () => Promise.resolve(status), "project.list": () => new Promise((r) => (answer = r)) },
      [launched, () => new Promise(() => {})],
    );
    const seen: CoreView[] = [];
    connect(client, (v) => seen.push(v));
    await settle();
    drop("Core closed the connection");
    answer([project]);
    await settle();
    expect(seen.at(-1)).toEqual({ phase: "lost", reason: "Core closed the connection", hello });
  });

  it("attaches again on its own after a loss, backing off while it fails", async () => {
    vi.useFakeTimers();
    const refused: BridgeError = { kind: "unavailable", message: "Core is restarting" };
    const { client, drop, attachCount } = fakeClient(answering, [
      launched,
      () => Promise.reject(refused),
      () => Promise.resolve({ how: "attached", hello }),
    ]);
    const seen: CoreView[] = [];
    connect(client, (v) => seen.push(v), [100, 1_000]);
    await vi.runOnlyPendingTimersAsync();
    drop("Core closed the connection");
    expect(seen.at(-1)?.phase).toBe("lost");

    // First retry after 100 ms fails; the view stays lost, with the new reason.
    await vi.advanceTimersByTimeAsync(100);
    expect(attachCount()).toBe(2);
    expect(seen.at(-1)).toEqual({ phase: "lost", reason: "Core is restarting", hello });

    // The next waits the longer delay, then succeeds.
    await vi.advanceTimersByTimeAsync(999);
    expect(attachCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(attachCount()).toBe(3);
    expect(seen.at(-1)).toMatchObject({ phase: "connected", how: "attached", projects: { state: "ready" } });
  });

  it("stops retrying when stopped", async () => {
    vi.useFakeTimers();
    const { client, drop, attachCount } = fakeClient(answering);
    const connection = connect(client, () => {}, [100]);
    await vi.runOnlyPendingTimersAsync();
    drop("gone");
    connection.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(attachCount()).toBe(1);
  });
});
