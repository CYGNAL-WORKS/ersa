// @vitest-environment jsdom
// The window's wiring for the shelf (FLOW-APPROVE-PERMISSION): closing it from the keyboard, and answering from it.
// An answer sent from the shelf is the session's, so the transcript's card shows it on its way once the session is
// made active.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dropAnimations, fakeAnimations, motionSetting } from "./theme/motion/testing";
import { App } from "./App";
import type { Attachment, CoreClient, CoreEvent, Method } from "./core/client";
import type { Envelope, PermissionRequested } from "./protocol/agent-events.gen";
import type { CoreHelloResult, Session } from "./protocol/core-api.gen";
import { EVENT_VERSION } from "./session/transcript";

const hello: CoreHelloResult = {
  core_version: "0.1.0",
  api_version: 1,
  event_projection_version: 1,
  host: { id: "local", name: "devbox", platform: "windows" },
  capabilities: [],
};

const session = (id: string, created_at: string, tile: Session["tile"]): Session => ({
  id,
  workspace_id: "w-alpha",
  host_id: "local",
  backend: "claude-code",
  model: "opus",
  effort: "medium",
  permission_mode: "default",
  state: tile.state,
  created_at,
  archived: false,
  pinned: false,
  unseen: false,
  tile,
});

const request: PermissionRequested = {
  type: "permission.requested",
  request_id: "r1",
  tool_use_id: "t1",
  tool_name: "Write",
  input: { file_path: "notes.txt", content: "probe" },
  suggestions: [],
  flags: { default_to_no: false, suppress_always_allow: false, requires_user_interaction: false, classifier_approvable: false },
};

const envelope = (event: Envelope["event"], seq: number): Envelope => ({
  v: EVENT_VERSION,
  session_id: "s1",
  seq,
  ts: "2026-11-06T09:00:00Z",
  source: { backend: "claude-code", backend_version: "2.1.302", input: "live" },
  event,
});

const requested = envelope(request, 0);

/**
 * A Core with two sessions: s1 waits on `pending` (one permission request unless given), and s2 is the newest, so
 * it is active at launch.
 */
function fakeCore(
  pending: Session["tile"]["pending"] = [{ kind: "permission", request_id: "r1" }],
  { decide = () => new Promise(() => {}) }: { decide?: () => Promise<unknown> } = {},
) {
  let onEvent: (event: CoreEvent) => void = () => {};
  const calls: { method: Method; params: unknown }[] = [];
  const answers: Partial<Record<Method, (params: never) => unknown>> = {
    "core.status": () => ({ sessions_running: 0, sessions_waiting: 1, uptime_s: 1, db_path: "x" }),
    "project.list": () => [{ id: "alpha", host_id: "local", path: "D:/code/alpha", name: "alpha", vcs: "git", trusted: true }],
    "session.list": () => [
      session("s1", "2026-11-06T09:00:00Z", { state: "waiting_user", pending }),
      session("s2", "2026-11-06T10:00:00Z", { state: "idle", pending: [] }),
    ],
    "workspace.list": () => [{ id: "w-alpha", project_id: "alpha", kind: "root", path: "D:/code/alpha", vcs_ref: "main", state: "ready" }],
    "backend.list": () => [],
    "settings.get": () => ({}),
    "session.subscribe": () => ({ view: "v1", last_seq: 0 }),
    "session.unsubscribe": () => ({}),
  };
  const client: CoreClient = {
    attach: (listener) => {
      onEvent = listener;
      return Promise.resolve<Attachment>({ how: "attached", hello });
    },
    call: (method, params) => {
      calls.push({ method, params });
      // An answer stays on its way unless given: Core never answers it here.
      if (method === "session.decide_permission") return decide() as never;
      const answer = answers[method];
      return (answer ? Promise.resolve(answer(params as never)) : Promise.reject({ kind: "unavailable", message: `no answer for ${method}` })) as never;
    },
  };
  // Core sends s1's events, its request unless given others, to whoever subscribed.
  const send = (...events: Envelope[]) =>
    act(() => {
      for (const event of events.length > 0 ? events : [requested]) onEvent({ kind: "notification", method: "session.event", params: { event } } as CoreEvent);
    });
  // The connection drops; Ersa attaches again by itself.
  const drop = () => act(() => onEvent({ kind: "lost", reason: "gone" }));
  return { client, calls, send, drop };
}

/** Lets every answer the fake gave settle, and the renders they cause. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));

// The open tile measures where its shelf joins it; jsdom lays nothing out.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

afterEach(cleanup);

describe("closing the shelf", () => {
  // verifies: FLOW-APPROVE-PERMISSION-R06
  it("closes on Escape in the shelf, with focus on its chevron", async () => {
    // Motion on, so the shelf slides back rather than going at once.
    document.documentElement.style.setProperty("--motion-settle", "260ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    motionSetting(false);
    fakeAnimations();
    const core = fakeCore();
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();

    const chevron = screen.getByRole("button", { name: /^Request from / });
    fireEvent.click(chevron);
    await settle();
    const shelf = screen.getByRole("dialog", { name: /^Request from / });
    expect(document.activeElement).toBe(shelf);
    fireEvent.keyDown(shelf, { key: "Escape" });
    await settle();
    expect(chevron.getAttribute("aria-expanded")).toBe("false");
    // Sliding back, out of reach: the window no longer holds it open.
    expect(shelf.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(chevron);
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });
});

describe("several requests", () => {
  // verifies: FLOW-APPROVE-PERMISSION-R09
  // verifies: FLOW-APPROVE-PERMISSION-R10
  // verifies: FLOW-APPROVE-PERMISSION-R24
  it("moves on to the next request once the shown one is answered, counting its place, with focus on the shelf", async () => {
    const core = fakeCore([
      { kind: "permission", request_id: "r1" },
      { kind: "permission", request_id: "r2" },
    ]);
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();

    fireEvent.click(screen.getByRole("button", { name: /^Request from / }));
    await settle();
    const second = { ...request, request_id: "r2", tool_use_id: "t2", description: "Write the second file" };
    await core.send(requested, envelope(second, 1));
    const shelf = screen.getByRole("dialog", { name: /^Request from / });
    expect(within(shelf).getByText("1 of 2")).toBeTruthy();

    // Answered from the keyboard: focus is on Allow, which goes with the first request.
    const allow = within(shelf).getByRole("button", { name: "Allow" });
    act(() => allow.focus());
    fireEvent.click(allow);
    // Core records the answer; the tile still lists both until Core lists its sessions again.
    await core.send(envelope({ type: "permission.decided", request_id: "r1", behavior: "allow", decided_by: "user" }, 2));
    expect(within(shelf).getByText("Write the second file")).toBeTruthy();
    expect(within(shelf).getByText("2 of 2")).toBeTruthy();
    expect(document.activeElement).toBe(shelf);
    expect(within(shelf).getByRole("status").textContent).toBe("Permission request, 2 of 2: Write the second file");
  });
});

describe("the shelf across a reconnect", () => {
  // verifies: FLOW-APPROVE-PERMISSION-R09
  it("keeps counting its place from the requests it showed before Core went away", async () => {
    const core = fakeCore([
      { kind: "permission", request_id: "r1" },
      { kind: "permission", request_id: "r2" },
      { kind: "permission", request_id: "r3" },
    ]);
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();

    fireEvent.click(screen.getByRole("button", { name: /^Request from / }));
    await settle();
    const events = [
      requested,
      envelope({ ...request, request_id: "r2", tool_use_id: "t2", description: "Write the second file" }, 1),
      envelope({ ...request, request_id: "r3", tool_use_id: "t3", description: "Write the third file" }, 2),
      envelope({ type: "permission.decided", request_id: "r1", behavior: "allow", decided_by: "user" }, 3),
    ];
    // The first is shown, then answered.
    await core.send(...events.slice(0, 3));
    await core.send(...events.slice(3));
    expect(within(screen.getByRole("dialog", { name: /^Request from / })).getByText("2 of 3")).toBeTruthy();

    // Core goes, and the tiles with it; Ersa attaches again by itself, and the same shelf is open once Core lists them.
    core.drop();
    expect(screen.queryByRole("button", { name: /^Request from / })).toBeNull();
    for (let turn = 0; turn < 200 && !screen.queryByRole("button", { name: /^Request from / }); turn++) await act(() => new Promise((r) => setTimeout(r, 20)));
    await settle();
    await settle();
    await core.send(...events);
    const again = screen.getByRole("dialog", { name: /^Request from / });
    expect(within(again).getByText("Write the second file")).toBeTruthy();
    expect(within(again).getByText("2 of 3")).toBeTruthy();
  });
});

describe("a shelf that has shown no request", () => {
  it("keeps the tone its tile has with the shelf closed while it loads", async () => {
    const core = fakeCore([{ kind: "question", request_id: "rq" }]);
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();

    const chevron = screen.getByRole("button", { name: /^Request from / });
    expect(chevron.dataset.tone).toBe("accent");
    // Loading: Core has not answered the subscribe yet, so no request is shown.
    fireEvent.click(chevron);
    const shelf = screen.getByRole("dialog", { name: /^Request from / });
    expect(within(shelf).getByText("Loading…")).toBeTruthy();
    expect((shelf.closest(".session-item") as HTMLElement).dataset.tone).toBe("accent");
    expect(chevron.dataset.tone).toBe("accent");
  });

  it("keeps the caution tone while it loads when its tile waits on a permission request", async () => {
    const core = fakeCore();
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();

    const chevron = screen.getByRole("button", { name: /^Request from / });
    expect(chevron.dataset.tone).toBe("caution");
    fireEvent.click(chevron);
    const shelf = screen.getByRole("dialog", { name: /^Request from / });
    expect(within(shelf).getByText("Loading…")).toBeTruthy();
    expect((shelf.closest(".session-item") as HTMLElement).dataset.tone).toBe("caution");
  });
});

describe("a question as it settles", () => {
  // verifies: FLOW-APPROVE-PERMISSION-R34
  it("keeps the question's tone on the open tile while the question stays on screen", async () => {
    const core = fakeCore([{ kind: "question", request_id: "rq" }]);
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();

    fireEvent.click(screen.getByRole("button", { name: /^Request from / }));
    await settle();
    await core.send(
      envelope({ type: "question.asked", request_id: "rq", questions: [{ id: "q1", text: "Which branch?", options: [], multi_select: false, takes_text: true }] }, 0),
    );
    const shelf = screen.getByRole("dialog", { name: /^Request from / });
    const tile = shelf.closest(".session-item") as HTMLElement;
    expect(tile.dataset.tone).toBe("accent");
    // Answered elsewhere: the tile still lists it until Core lists its sessions again, and the question stays on screen.
    await core.send(envelope({ type: "question.answered", request_id: "rq", declined: true, answers: [], answered_by: "backend" }, 1));
    expect(within(shelf).getByText("Which branch?")).toBeTruthy();
    expect(tile.dataset.tone).toBe("accent");
  });
});

describe("answering from the shelf", () => {
  // verifies: FLOW-APPROVE-PERMISSION-R18
  it("sends the one answer, and keeps the answers unavailable on the transcript's card once the session is made active", async () => {
    const core = fakeCore();
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();

    fireEvent.click(screen.getByRole("button", { name: /^Request from / }));
    await settle();
    await core.send();
    const shelf = screen.getByRole("dialog", { name: /^Request from / });
    fireEvent.click(within(shelf).getByRole("button", { name: "Allow" }));
    expect(core.calls.filter((c) => c.method === "session.decide_permission").map((c) => c.params)).toEqual([
      { id: "s1", request_id: "r1", behavior: "allow" },
    ]);
    // On its way: neither answer can be chosen again.
    expect(within(shelf).getByRole("button", { name: "Allow" })).toHaveProperty("disabled", true);
    expect(within(shelf).getByRole("button", { name: "Deny" })).toHaveProperty("disabled", true);

    // Making s1 active closes its shelf; its transcript reads the same request, still on its way.
    // The tile, not the heading above it, whose hidden mark is named for the same wait (jsdom has no stylesheet to hide it).
    fireEvent.click(screen.getAllByRole("button", { name: /Needs permission/ }).find((b) => b.classList.contains("session")) as HTMLElement);
    await settle();
    await core.send();
    const card = screen.getByRole("region", { name: "Permission: Write" });
    expect(within(card).getByRole("button", { name: "Allow" })).toHaveProperty("disabled", true);
    expect(within(card).getByRole("button", { name: "Deny" })).toHaveProperty("disabled", true);
    expect(core.calls.filter((c) => c.method === "session.decide_permission")).toHaveLength(1);
  });
});

describe("an answer after Core drops or a call times out", () => {
  const open = async (core: ReturnType<typeof fakeCore>) => {
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Request from / }));
    await settle();
    await core.send();
    return screen.getByRole("dialog", { name: /^Request from / });
  };

  // verifies: FLOW-APPROVE-PERMISSION-R31
  it("doesn't say an answer that got no answer in time was refused, and offers the answers again", async () => {
    const core = fakeCore(undefined, { decide: () => Promise.reject({ kind: "unavailable", message: "Ersa got no answer in time.", sent: true }) });
    const shelf = await open(core);
    fireEvent.click(within(shelf).getByRole("button", { name: "Allow" }));
    await settle();
    expect(within(shelf).queryByText("Your answer wasn't accepted.")).toBeNull();
    expect(within(shelf).queryByText("Ersa got no answer in time.")).toBeNull();
    const note = within(shelf).getByText("Ersa can't tell whether your answer reached the agent. Answer again if this request is still waiting.").closest("p");
    expect(note?.getAttribute("role")).toBe("status");
    // No failure: it leads with a caution glyph, not a problem's.
    expect(note?.querySelector('.glyph[data-tone="caution"]')).toBeTruthy();
    expect(within(shelf).getByRole("button", { name: "Allow" })).toHaveProperty("disabled", false);
    expect(within(shelf).getByRole("button", { name: "Deny" })).toHaveProperty("disabled", false);
  });

  // verifies: FLOW-APPROVE-PERMISSION-R32
  it("offers the answers again once Ersa reaches Core again and the request is still pending", async () => {
    // Core takes the answer, then goes before its decision arrives.
    const core = fakeCore(undefined, { decide: () => Promise.resolve({}) });
    const shelf = await open(core);
    fireEvent.click(within(shelf).getByRole("button", { name: "Allow" }));
    await settle();
    expect(within(shelf).getByRole("button", { name: "Allow" })).toHaveProperty("disabled", true);
    core.drop();
    expect(screen.queryByRole("button", { name: /^Request from / })).toBeNull();
    // Ersa attaches again after its reconnect delay, and Core lists the request still pending; the shelf stays open.
    for (let turn = 0; turn < 200 && !screen.queryByRole("button", { name: /^Request from / }); turn++) await act(() => new Promise((r) => setTimeout(r, 20)));
    await settle();
    await settle();
    await core.send();
    const again = screen.getByRole("dialog", { name: /^Request from / });
    expect(within(again).getByRole("button", { name: "Allow" })).toHaveProperty("disabled", false);
    expect(within(again).getByRole("button", { name: "Deny" })).toHaveProperty("disabled", false);
  });
});

describe("answering a question", () => {
  const asked = envelope(
    {
      type: "question.asked",
      request_id: "rq",
      questions: [
        { id: "q1", text: "Where should it retry?", options: [{ id: "o1", label: "Windows only" }, { id: "o2", label: "Everywhere" }], multi_select: false, takes_text: true },
      ],
    },
    0,
  );
  const answerCalls = (core: ReturnType<typeof fakeCore>) => core.calls.filter((c) => c.method === "session.answer_question").map((c) => c.params);

  // verifies: FLOW-APPROVE-PERMISSION-R16
  it("sends the session's answer from the shelf", async () => {
    const core = fakeCore([{ kind: "question", request_id: "rq" }]);
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();

    fireEvent.click(screen.getByRole("button", { name: /^Request from / }));
    await settle();
    await core.send(asked);
    const shelf = screen.getByRole("dialog", { name: /^Request from / });
    fireEvent.click(within(shelf).getByRole("radio", { name: "Everywhere" }));
    fireEvent.click(within(shelf).getByRole("button", { name: "Answer" }));
    expect(answerCalls(core)).toEqual([{ id: "s1", request_id: "rq", answers: [{ id: "q1", value: "o2", own_words: false }] }]);
  });

  // verifies: FLOW-APPROVE-PERMISSION-R17
  it("sends the active session's answer from its transcript's question card", async () => {
    const core = fakeCore([{ kind: "question", request_id: "rq" }]);
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();

    fireEvent.click(screen.getAllByRole("button", { name: /Has a question/ }).find((b) => b.classList.contains("session")) as HTMLElement);
    await settle();
    await core.send(asked);
    const card = screen.getByRole("region", { name: "Question" });
    fireEvent.change(within(card).getByRole("textbox", { name: "Where should it retry?" }), { target: { value: "Only nightly" } });
    fireEvent.click(within(card).getByRole("button", { name: "Answer" }));
    expect(answerCalls(core)).toEqual([{ id: "s1", request_id: "rq", answers: [{ id: "q1", value: "Only nightly", own_words: true }] }]);
  });
});

describe("the one focal glow", () => {
  const box = () => document.querySelector(".composer-box");
  const open = async (core: ReturnType<typeof fakeCore>) => {
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    fireEvent.click(document.querySelector('[data-session-id="s1"] .session') as HTMLElement);
    await settle();
  };

  it("quiets the composer while the transcript shows an open permission request, whatever the tile says yet", async () => {
    // The tile has not caught up with the request; the transcript shows it open, with its glow.
    const core = fakeCore([]);
    await open(core);
    expect(box()?.hasAttribute("data-quiet-focus")).toBe(false);
    await core.send();
    expect(screen.getByRole("region", { name: "Permission: Write" }).hasAttribute("data-open")).toBe(true);
    expect(box()?.hasAttribute("data-quiet-focus")).toBe(true);
  });

  it("gives the composer its glow back once the transcript shows the request answered, though the tile still waits", async () => {
    const core = fakeCore();
    await open(core);
    await core.send();
    expect(box()?.hasAttribute("data-quiet-focus")).toBe(true);
    await core.send(requested, envelope({ type: "permission.decided", request_id: "r1", behavior: "allow", decided_by: "user" }, 1));
    expect(screen.getByRole("region", { name: "Permission: Write" }).hasAttribute("data-open")).toBe(false);
    expect(box()?.hasAttribute("data-quiet-focus")).toBe(false);
  });
});
