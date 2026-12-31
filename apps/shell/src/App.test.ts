// @vitest-environment jsdom
// The window's wiring, rendered in a DOM against a fake Core: what App hands the new-session screen.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropAnimations, ended, fakeAnimations, motionSetting } from "./theme/motion/testing";
import { App } from "./App";
import { titleMenuItem } from "./components/TitleMenu.testing";
import { mergePatch } from "./session/settings";
import type { Attachment, CoreClient, CoreEvent, Method } from "./core/client";
import type { DragDrop, ShellControl } from "./core/shell";
import type { BackendInfo, CoreHelloResult, Project, Session, Tile, Workspace } from "./protocol/core-api.gen";
import type { Envelope } from "./protocol/agent-events.gen";
import { EVENT_VERSION } from "./session/transcript";
import { t } from "./catalog";

const hello: CoreHelloResult = {
  core_version: "0.1.0",
  api_version: 1,
  event_projection_version: 1,
  host: { id: "local", name: "devbox", platform: "windows" },
  capabilities: [],
};

const project = (id: string): Project => ({ id, host_id: "local", path: `D:/code/${id}`, name: id, vcs: "git", trusted: true });
const root = (project_id: string): Workspace => ({ id: `w-${project_id}`, project_id, kind: "root", path: `D:/code/${project_id}`, vcs_ref: "main", state: "ready" });
const session = (id: string, project_id: string, created_at: string): Session => ({
  id,
  workspace_id: `w-${project_id}`,
  host_id: "local",
  backend: "claude-code",
  model: "opus",
  effort: "medium",
  permission_mode: "default",
  state: "ended",
  created_at,
  archived: false,
  pinned: false,
  unseen: false,
  tile: { state: "ended", pending: [] },
});

// Core lists alpha first; beta has the newest session, so the screen lists beta first.
const projects = [project("alpha"), project("beta"), project("gamma")];
const sessions = [session("s1", "alpha", "2026-11-01T09:00:00Z"), session("s2", "beta", "2026-11-02T09:00:00Z")];

type Answers = Partial<Record<Method, (params: never) => unknown>>;

/**
 * A Core that answers the reads App makes at launch, attaches once (or each time, with `reattach`), and can drop
 * the connection. `more` adds or replaces answers; `calls` records every request, in order.
 */
function fakeCore(more: Answers = {}, { reattach = false } = {}) {
  let onEvent: (event: CoreEvent) => void = () => {};
  let attaches = 0;
  const calls: { method: Method; params: unknown }[] = [];
  let settings: unknown = {};
  const answers: Answers = {
    "core.status": () => ({ sessions_running: 0, sessions_waiting: 0, uptime_s: 1, db_path: "x" }),
    "project.list": () => projects,
    "session.list": () => sessions,
    "workspace.list": (params: { project_id: string }) => [root(params.project_id)],
    "backend.list": () => [],
    // Settings as Core keeps them: each patch merged in, and read back on the next connection.
    "settings.get": () => settings,
    "settings.set": (params: { patch: unknown }) => {
      settings = mergePatch(settings, params.patch);
      return {};
    },
    ...more,
  };
  const client: CoreClient = {
    attach: (listener) => {
      onEvent = listener;
      // Attaching again after a loss never answers: Core stays away.
      return attaches++ === 0 || reattach ? Promise.resolve<Attachment>({ how: "attached", hello }) : new Promise(() => {});
    },
    call: (method, params) => {
      calls.push({ method, params });
      const answer = answers[method];
      if (!answer) return Promise.reject({ kind: "unavailable", message: `no answer for ${method}` }) as never;
      // An answer that throws is Core refusing the request.
      return new Promise((resolve) => resolve(answer(params as never))) as never;
    },
  };
  return { client, calls, drop: () => act(() => onEvent({ kind: "lost", reason: "gone" })), emit: (event: CoreEvent) => act(() => onEvent(event)) };
}

/** Lets every answer the fake gave settle, and the renders they cause. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));

/** The project chip's list, in order, opened if it is not. */
function projectList(): string[] {
  const chip = screen.getByRole("button", { name: /^Project:/ });
  if (chip.getAttribute("aria-expanded") !== "true") fireEvent.click(chip);
  const list = screen.getByRole("listbox", { name: "Project" });
  return within(list)
    .getAllByRole("option")
    .map((o) => o.getAttribute("data-id"))
    .filter((id): id is string => id !== null);
}

async function openScreen() {
  const core = fakeCore();
  render(createElement(App, { client: core.client }));
  await settle();
  await settle();
  // The newest session shows at launch; New session opens the screen.
  fireEvent.click(within(screen.getByRole("navigation", { name: "Rail" })).getByRole("button", { name: "New session" }));
  return core;
}

afterEach(cleanup);

describe("the projects App gives the new-session screen", () => {
  // verifies: FLOW-NEW-SESSION-R14
  it("lists them most recently used first, by the sessions Core lists", async () => {
    await openScreen();
    expect(projectList()).toEqual(["beta", "alpha", "gamma"]);
  });

  // verifies: FLOW-NEW-SESSION-R14
  it("keeps that order while the session list cannot be read, rather than falling back to Core's", async () => {
    const core = await openScreen();
    expect(projectList()).toEqual(["beta", "alpha", "gamma"]);
    core.drop();
    await settle();
    expect(projectList()).toEqual(["beta", "alpha", "gamma"]);
  });
});

// Adding a project from the new-session screen (FLOW-NEW-SESSION-R17 to R20, R27): the sequence against a fake Core, with
// the Shell's folder dialog replaced by a stand-in that answers each pick in turn with a folder or a cancel (null).

const claude: BackendInfo = {
  name: "claude-code",
  label: "Claude Code",
  version: "2.1.302",
  status: "available",
  tested: { min: "2.1.0", max: "2.1.400" },
  models: [{ id: "opus", label: "Opus", default: true }],
  efforts: [{ id: "high", label: "High", default: true }],
  permission_modes: [{ id: "default", label: "Manual", default: true }],
};

/** A Shell whose folder dialog answers each pick with the next of `picks`, then with a cancel. */
function fakeShell(...picks: (string | null)[]) {
  return {
    onWindowBack: () => () => {},
    onQuitRequested: () => () => {},
    quitHeard: async () => {},
    show: async () => false,
    hide: async () => {},
    quit: async () => {},
    openLink: () => {},
    openDiagnosticLog: async () => {},
    pickFolder: vi.fn(async () => picks.shift() ?? null),
    pickFiles: vi.fn(async (_images: boolean) => [] as string[]),
    onDragDrop: vi.fn((_handler: (event: DragDrop) => void) => () => {}),
  } satisfies ShellControl;
}

/**
 * The new-session screen with `listed` as Core's projects and no sessions, a backend to start with, and the
 * project.find and project.add answers a real Core gives: a folder added is found and listed after.
 */
async function screenWith(listed: Project[], shell?: ShellControl, more: Answers = {}) {
  const known = [...listed];
  const core = fakeCore({
    "project.list": () => known,
    "session.list": () => [],
    "backend.list": () => [claude],
    "project.find": (params: { path: string }) => known.find((p) => p.path === params.path) ?? null,
    "project.add": (params: { host_id: string; path: string; trusted: boolean }) => {
      const added: Project = { id: "p-new", host_id: params.host_id, path: params.path, name: "stranger", vcs: "git", trusted: params.trusted };
      known.push(added);
      return added;
    },
    ...more,
  });
  render(createElement(App, { client: core.client, shell }));
  await settle();
  await settle();
  return core;
}

const chipValue = () => screen.getByRole("button", { name: /^Project:/ }).getAttribute("aria-label");
const words = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
const methods = (core: { calls: { method: Method }[] }) => core.calls.map((c) => c.method);
const paramsOf = (core: { calls: { method: Method; params: unknown }[] }, method: Method) => core.calls.find((c) => c.method === method)?.params;
const trustQuestion = () => screen.queryByRole("region", { name: /^Trust / });

/** Chooses Add project… from the project chip's list, and lets the dialog and Core answer. */
async function addFromChip() {
  const chip = screen.getByRole("button", { name: /^Project:/ });
  if (chip.getAttribute("aria-expanded") !== "true") fireEvent.click(chip);
  fireEvent.click(screen.getByRole("option", { name: /Add project…/ }));
  await settle();
}

describe("adding a project from the new-session screen", () => {
  // Ersa lists only its own sessions (FLOW-RESUME-SESSION-R24): a project's folder brings none with it, so adding it reads
  // the projects again and not the sessions.
  it("reads the projects again once the project is added, and not the sessions", async () => {
    const core = await screenWith([project("alpha")], fakeShell("D:/clones/stranger"));
    await addFromChip();
    const before = methods(core);
    fireEvent.click(within(screen.getByRole("region", { name: "Trust stranger?" })).getByRole("button", { name: "Trust" }));
    await settle();
    await settle();
    const after = methods(core).slice(before.length);
    expect(after).toContain("project.add");
    expect(after.lastIndexOf("project.list")).toBeGreaterThan(after.indexOf("project.add"));
    expect(after).not.toContain("session.list");
  });

  // verifies: FLOW-NEW-SESSION-R27
  it("stays on the screen, the message and focus with it, once the project is added", async () => {
    await screenWith([], fakeShell("D:/clones/stranger"), {
      "workspace.list": (params: { project_id: string }) => [root(params.project_id)],
    });
    fireEvent.change(words(), { target: { value: "Tidy the readme" } });
    await addFromChip();
    fireEvent.click(within(screen.getByRole("region", { name: "Trust stranger?" })).getByRole("button", { name: "Trust" }));
    await settle();
    await settle();
    const rail = screen.getByRole("navigation", { name: "Rail" });
    // No tile came with the project, and the new-session screen stays as it was.
    expect(rail.querySelectorAll("[data-session-id]").length).toBe(0);
    expect(words().value).toBe("Tidy the readme");
    expect(chipValue()).toBe("Project: stranger");
    expect(rail.contains(document.activeElement)).toBe(false);
  });
  it("lists the projects again when an add got no answer in time, so one Core added after all joins the list", async () => {
    const known = [project("alpha")];
    const core = await screenWith(known, fakeShell("D:/clones/stranger"), {
      "project.list": () => known,
      // Core adds the project, but its answer comes too late: the request timed out.
      "project.add": (params: { host_id: string; path: string; trusted: boolean }) => {
        known.push({ id: "p-new", host_id: params.host_id, path: params.path, name: "stranger", vcs: "git", trusted: params.trusted });
        throw { kind: "unavailable", message: "Ersa got no answer in time.", sent: true };
      },
    });
    await addFromChip();
    const before = methods(core).filter((m) => m === "project.list").length;
    fireEvent.click(within(screen.getByRole("region", { name: "Trust stranger?" })).getByRole("button", { name: "Trust" }));
    await settle();
    await settle();
    expect(methods(core).filter((m) => m === "project.list").length).toBe(before + 1);
    expect(projectList()).toContain("p-new");
  });

  // verifies: FLOW-NEW-SESSION-R27
  it("opens the folder dialog from Add project…, asks about trust for a new folder, then adds it trusted and chooses it", async () => {
    const shell = fakeShell("D:/clones/stranger");
    const core = await screenWith([project("alpha")], shell);
    await addFromChip();
    expect(shell.pickFolder).toHaveBeenCalledTimes(1);
    expect(paramsOf(core, "project.find")).toEqual({ host_id: "local", path: "D:/clones/stranger" });

    // The question is asked before anything is added.
    const question = screen.getByRole("region", { name: "Trust stranger?" });
    expect(methods(core)).not.toContain("project.add");

    fireEvent.click(within(question).getByRole("button", { name: "Trust" }));
    await settle();
    expect(paramsOf(core, "project.add")).toEqual({ host_id: "local", path: "D:/clones/stranger", trusted: true });
    expect(trustQuestion()).toBeNull();
    expect(chipValue()).toBe("Project: stranger");
    expect(document.activeElement).toBe(words());
  });

  // verifies: FLOW-NEW-SESSION-R24
  it("asks as the CLI does: the folder's path, the safety check, and what agents can do there, and nothing more", async () => {
    await screenWith([project("alpha")], fakeShell("D:/clones/stranger"));
    await addFromChip();
    const question = screen.getByRole("region", { name: "Trust stranger?" });
    const lines = [...question.querySelectorAll("p")].map((p) => p.textContent);
    expect(lines).toEqual([
      "Trust stranger?",
      "D:/clones/stranger",
      "Is this a project you created or one you trust, like your own code, a well-known open source project, or work from your team? If not, review what's in this folder first.",
      "Agents will be able to read, edit, and run files here.",
    ]);
    expect(question.textContent).not.toMatch(/repositor/i);
  });

  // verifies: FLOW-NEW-SESSION-R25
  it("offers Cancel, focused, then Trust, which adds the project trusted, and no way to add it untrusted", async () => {
    const core = await screenWith([project("alpha")], fakeShell("D:/clones/stranger", "D:/clones/stranger"));
    await addFromChip();
    let question = screen.getByRole("region", { name: "Trust stranger?" });
    const answers = within(question).getAllByRole("button");
    expect(answers.map((b) => b.textContent)).toEqual(["Cancel", "Trust"]);
    // Neither answer is primary: trusting is never the default.
    expect(answers.map((b) => b.getAttribute("data-variant"))).toEqual(["quiet", "quiet"]);
    expect(document.activeElement).toBe(answers[0]);

    // The arrows move between the answers; Cancel, as Enter on it does, adds nothing.
    fireEvent.keyDown(answers[0]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(answers[1]);
    fireEvent.keyDown(answers[1]!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(answers[0]);
    // Away from the answers, as in the explanation when it scrolls, the arrows are left alone.
    fireEvent.keyDown(question.querySelector(".trust-question-body")!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(answers[0]);
    fireEvent.click(answers[0]!);
    await settle();
    expect(trustQuestion()).toBeNull();
    expect(methods(core)).not.toContain("project.add");

    await addFromChip();
    question = screen.getByRole("region", { name: "Trust stranger?" });
    fireEvent.click(within(question).getByRole("button", { name: "Trust" }));
    await settle();
    expect(core.calls.filter((c) => c.method === "project.add").map((c) => c.params)).toEqual([
      { host_id: "local", path: "D:/clones/stranger", trusted: true },
    ]);
    expect(chipValue()).toBe("Project: stranger");
  });

  // verifies: FLOW-NEW-SESSION-R27
  it("opens the folder dialog on Ctrl+O, the shortcut shown beside Add project…", async () => {
    const shell = fakeShell("D:/clones/stranger");
    await screenWith([project("alpha")], shell);
    fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));
    expect(screen.getByRole("option", { name: /Add project…/ }).textContent).toContain("Ctrl+O");
    fireEvent.keyDown(words(), { key: "o", ctrlKey: true });
    await settle();
    expect(shell.pickFolder).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("region", { name: "Trust stranger?" })).toBeTruthy();
  });

  // verifies: FLOW-NEW-SESSION-R27
  it("takes no Ctrl+O while the quit question stands over the screen", async () => {
    let quitRequested = () => {};
    const shell = {
      ...fakeShell("D:/clones/stranger"),
      onQuitRequested: (handler: () => void) => {
        quitRequested = handler;
        return () => {};
      },
    };
    // A session running when Quit is chosen, so the window asks first (FLOW-CLOSE-AND-QUIT-R04).
    const running: Session = { ...session("s1", "alpha", "2026-11-01T00:00:00Z"), state: "running", tile: { state: "running", pending: [] } };
    let lists = 0;
    await screenWith([project("alpha")], shell, { "session.list": () => (lists++ === 0 ? [] : [running]) });
    await act(async () => quitRequested());
    await settle();
    expect(screen.getByRole("region", { name: "Quit Ersa?" })).toBeTruthy();
    fireEvent.keyDown(words(), { key: "o", ctrlKey: true });
    await settle();
    expect(shell.pickFolder).not.toHaveBeenCalled();
    expect(trustQuestion()).toBeNull();
  });

  /** A Core answer that waits until the test settles it. */
  const later = <T,>() => {
    let settleWith: (value: T | Promise<never>) => void = () => {};
    const promise = new Promise<T>((resolve) => (settleWith = resolve));
    return { promise, resolve: (value: T) => settleWith(value), reject: (error: unknown) => settleWith(Promise.reject(error)) };
  };
  const starts = {
    "workspace.create": (params: { project_id: string }) => ({ ...root(params.project_id), id: "w-new", kind: "isolated", vcs_ref: "ersa/new" }),
    "session.create": (params: { workspace_id: string }) => ({ ...session("s-new", "alpha", "2026-11-03T09:00:00Z"), workspace_id: params.workspace_id }),
    "session.send": () => ({ turn: 1 }),
  };
  const sendButton = () => screen.getByRole("button", { name: "Send" });
  /** Enter in the message box, as the user sends; whether a session started shows in Core's calls. */
  const pressEnter = async () => {
    fireEvent.keyDown(words(), { key: "Enter" });
    await settle();
    await settle();
  };

  // verifies: FLOW-NEW-SESSION-R42
  // verifies: FLOW-NEW-SESSION-R53
  it("sends nothing while a picked folder is being found, before the trust question opens", async () => {
    const find = later<Project | null>();
    const core = await screenWith([project("alpha")], fakeShell("D:/clones/stranger"), { ...starts, "project.find": () => find.promise });
    fireEvent.change(words(), { target: { value: "Fix the build" } });
    await addFromChip();
    expect(trustQuestion()).toBeNull();
    expect(sendButton().getAttribute("aria-disabled")).toBe("true");
    // The screen says what it is doing meanwhile (issue #483).
    expect(document.querySelector(".composer-line .composer-status-line")?.textContent).toBe("Checking the folder…");
    await pressEnter();
    expect(methods(core)).not.toContain("workspace.create");
    find.resolve(null);
    await settle();
    expect(screen.getByRole("region", { name: "Trust stranger?" })).toBeTruthy();
  });

  // verifies: FLOW-NEW-SESSION-R42
  // verifies: FLOW-NEW-SESSION-R53
  it("sends nothing after Trust while the folder is being added, and sends again once adding fails", async () => {
    const add = later<Project>();
    const core = await screenWith([project("alpha")], fakeShell("D:/clones/stranger"), { ...starts, "project.add": () => add.promise });
    fireEvent.change(words(), { target: { value: "Fix the build" } });
    await addFromChip();
    fireEvent.click(within(screen.getByRole("region", { name: "Trust stranger?" })).getByRole("button", { name: "Trust" }));
    await settle();
    expect(trustQuestion()).toBeNull();
    expect(sendButton().getAttribute("aria-disabled")).toBe("true");
    // The screen says what it is doing meanwhile (issue #483).
    expect(document.querySelector(".composer-line .composer-status-line")?.textContent).toBe("Adding the project…");
    await pressEnter();
    expect(methods(core)).not.toContain("workspace.create");
    add.reject({ kind: "invalid_params", message: "Ersa couldn't add the folder." });
    await settle();
    await settle();
    expect(sendButton().getAttribute("aria-disabled")).toBeNull();
    await pressEnter();
    expect(methods(core)).toContain("workspace.create");
  });

  // verifies: FLOW-NEW-SESSION-R43
  it("opens no folder dialog from Add project or Ctrl+O while the trust question is open or the folder is being added", async () => {
    const shell = fakeShell("D:/clones/stranger", "D:/clones/other");
    const add = later<Project>();
    await screenWith([project("alpha")], shell, { "project.add": () => add.promise });
    await addFromChip();
    expect(screen.getByRole("region", { name: "Trust stranger?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));
    fireEvent.click(screen.getByRole("option", { name: /Add project…/ }));
    fireEvent.keyDown(words(), { key: "o", ctrlKey: true });
    await settle();
    expect(shell.pickFolder).toHaveBeenCalledTimes(1);
    fireEvent.click(within(screen.getByRole("region", { name: "Trust stranger?" })).getByRole("button", { name: "Trust" }));
    await settle();
    fireEvent.keyDown(words(), { key: "o", ctrlKey: true });
    await settle();
    expect(shell.pickFolder).toHaveBeenCalledTimes(1);
    expect(trustQuestion()).toBeNull();
  });

  // verifies: FLOW-NEW-SESSION-R27
  it("leaves Add project unavailable, without its shortcut, when there is no folder dialog to open", async () => {
    await screenWith([project("alpha")]);
    fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));
    const add = screen.getByRole("option", { name: /Add project…/ });
    expect(add.getAttribute("aria-disabled")).toBe("true");
    expect(add.textContent).not.toContain("Ctrl+O");
  });

  // verifies: FLOW-NEW-SESSION-R17
  it("changes nothing when the folder dialog is canceled", async () => {
    const core = await screenWith([project("alpha")], fakeShell(null));
    fireEvent.change(words(), { target: { value: "Fix the build" } });
    await addFromChip();
    expect(methods(core)).not.toContain("project.find");
    expect(methods(core)).not.toContain("project.add");
    expect(trustQuestion()).toBeNull();
    expect(chipValue()).toBe("Project: alpha");
    expect(words().value).toBe("Fix the build");
    expect(document.activeElement).toBe(words());
  });

  // verifies: FLOW-NEW-SESSION-R17
  it.each([
    ["Cancel", () => fireEvent.click(screen.getByRole("button", { name: "Cancel" }))],
    ["Escape", () => fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Escape" })],
  ])("changes nothing when the trust question is closed with %s", async (_, close) => {
    const core = await screenWith([project("alpha")], fakeShell("D:/clones/stranger"));
    fireEvent.change(words(), { target: { value: "Fix the build" } });
    await addFromChip();
    close();
    await settle();
    expect(trustQuestion()).toBeNull();
    expect(methods(core)).not.toContain("project.add");
    expect(chipValue()).toBe("Project: alpha");
    expect(words().value).toBe("Fix the build");
    expect(document.activeElement).toBe(words());
  });

  // verifies: FLOW-NEW-SESSION-R18
  it("chooses a folder that is already a project without asking about trust", async () => {
    const core = await screenWith([project("alpha"), project("beta")], fakeShell("D:/code/beta"));
    expect(chipValue()).toBe("Project: alpha");
    await addFromChip();
    expect(paramsOf(core, "project.find")).toEqual({ host_id: "local", path: "D:/code/beta" });
    expect(trustQuestion()).toBeNull();
    expect(methods(core)).not.toContain("project.add");
    expect(chipValue()).toBe("Project: beta");
  });

  // verifies: FLOW-NEW-SESSION-R19
  it("with no project, offers to choose a folder, and sending opens the dialog and keeps the message", async () => {
    const shell = fakeShell("D:/clones/stranger");
    const core = await screenWith([], shell);
    expect(chipValue()).toBe("Project: Choose a folder");
    fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));
    const options = within(screen.getByRole("listbox", { name: "Project" })).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Add project…Ctrl+O"]);
    fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));

    fireEvent.change(words(), { target: { value: "Fix the build" } });
    await act(async () => {
      fireEvent.keyDown(words(), { key: "Enter" });
    });
    await settle();
    expect(shell.pickFolder).toHaveBeenCalledTimes(1);
    expect(words().value).toBe("Fix the build");

    fireEvent.click(screen.getByRole("button", { name: "Trust" }));
    await settle();
    expect(chipValue()).toBe("Project: stranger");
    // The message waits for the user to send it: nothing was started.
    expect(words().value).toBe("Fix the build");
    expect(methods(core)).not.toContain("workspace.create");
    expect(methods(core)).not.toContain("session.create");
  });

  // verifies: FLOW-NEW-SESSION-R20
  it("offers no field for typing a folder path, on the screen or in the rail", async () => {
    await screenWith([], fakeShell());
    expect(screen.getAllByRole("textbox").map((t) => t.getAttribute("aria-label"))).toEqual(["Message"]);
  });

  it("says why when Core can't look the folder up, and adds nothing", async () => {
    const core = await screenWith([project("alpha")], fakeShell("D:/clones/stranger"), {
      "project.find": () => {
        throw { kind: "rpc", error: { code: -32602, message: "project.find: invalid params", data: { detail: "D:/clones/stranger is not a folder" } } };
      },
    });
    await addFromChip();
    expect(screen.getByRole("alert").textContent).toBe("D:/clones/stranger is not a folder");
    expect(trustQuestion()).toBeNull();
    expect(methods(core)).not.toContain("project.add");
    expect(chipValue()).toBe("Project: alpha");
  });

  // verifies: FLOW-NEW-SESSION-R44
  it("drops why a folder could not be added once another project is chosen, also on the next New session", async () => {
    let refusals = 0;
    await screenWith([project("alpha"), project("beta")], fakeShell("D:/clones/stranger", "D:/clones/other"), {
      "project.find": (params: { path: string }) => {
        refusals += 1;
        throw { kind: "rpc", error: { code: -32602, message: "project.find: invalid params", data: { detail: `${params.path} is not a folder` } } };
      },
    });
    await addFromChip();
    expect(screen.getByRole("alert").textContent).toBe("D:/clones/stranger is not a folder");
    // Said as a refused message is: the status line, led by a glyph in danger.
    expect(screen.getByRole("alert").classList.contains("composer-status-line")).toBe(true);
    expect(screen.getByRole("alert").querySelector(".glyph")?.getAttribute("data-tone")).toBe("danger");
    fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));
    fireEvent.click(screen.getByRole("option", { name: /beta/ }));
    expect(chipValue()).toBe("Project: beta");
    expect(screen.queryByRole("alert")).toBeNull();
    // The screen drawn afresh by New session does not bring the old reason back.
    fireEvent.click(within(screen.getByRole("navigation", { name: "Rail" })).getByRole("button", { name: "New session" }));
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
    // A later failure says so again.
    await addFromChip();
    expect(refusals).toBe(2);
    expect(screen.getByRole("alert").textContent).toBe("D:/clones/other is not a folder");
  });

  // verifies: FLOW-NEW-SESSION-R44
  it("keeps why a folder could not be added through a canceled dialog, and drops it once a message is sent", async () => {
    const refused = {
      "project.find": (params: { path: string }) => {
        throw { kind: "rpc", error: { code: -32602, message: "project.find: invalid params", data: { detail: `${params.path} is not a folder` } } };
      },
    };
    // The second pick is a cancel.
    await screenWith([project("alpha")], fakeShell("D:/clones/stranger", null), refused);
    await addFromChip();
    const reason = "D:/clones/stranger is not a folder";
    expect(screen.getByRole("alert").textContent).toBe(reason);
    await addFromChip();
    expect(screen.getByRole("alert").textContent).toBe(reason);
    fireEvent.change(words(), { target: { value: "Fix the build" } });
    await act(async () => {
      fireEvent.keyDown(words(), { key: "Enter" });
    });
    await settle();
    expect(screen.queryByText(reason)).toBeNull();
  });

  // verifies: FLOW-NEW-SESSION-R44
  it("says why when the folder dialog can't open, until another folder is picked", async () => {
    const shell = fakeShell("D:/clones/stranger");
    shell.pickFolder.mockRejectedValueOnce(new Error("The dialog plugin is not allowed."));
    await screenWith([project("alpha")], shell);
    await addFromChip();
    expect(screen.getByRole("alert").textContent).toContain("The dialog plugin is not allowed.");
    // Picking a folder again moves past it: the folder is asked about instead.
    await addFromChip();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(trustQuestion()).toBeTruthy();
  });
});

// The rail's wiring (LAY-SHELL, The rail; FLOW-NEW-SESSION-R13): App hands the tree the sessions and the workspaces it
// read, so each session sits under its own project. session/tree.test.ts covers the grouping itself.
// LAY-SHELL, The foot; issue #483: a Retry that is under way says so, rather than leaving the foot empty.
describe("the rail's foot after Retry", () => {
  it("shows Ersa trying again while the retry attaches, where it showed nothing", async () => {
    let attaches = 0;
    const client: CoreClient = {
      // The first attach fails; the retry never answers.
      attach: () => (attaches++ === 0 ? Promise.reject({ kind: "unavailable", message: "Core did not start." }) : new Promise(() => {})),
      call: () => new Promise(() => {}) as never,
    };
    render(createElement(App, { client }));
    await settle();
    const rail = screen.getByRole("navigation", { name: "Rail" });
    fireEvent.click(within(rail).getByRole("button", { name: "Retry" }));
    await settle();
    expect(attaches).toBe(2);
    expect(within(rail).queryByRole("button", { name: "Retry" })).toBeNull();
    const trying = rail.querySelector(".rail-foot .problem.rail-foot-trying");
    expect(trying?.textContent).toBe("Ersa can't reach your sessions. It's trying again.");
    expect(trying?.closest("[role=status]")).not.toBeNull();
  });
});

describe("the tree App draws in the rail", () => {
  /** Each project heading's name with how many tiles sit beneath it, in the rail's order. */
  function headings(): [string, number][] {
    const tree = screen.getByRole("region", { name: "Projects and sessions" });
    // The Pinned group, empty, is drawn closed and hidden from everyone, so it is not one of the headings shown.
    return [...tree.querySelectorAll(".rail-project:not([data-folded] > *)")].map((group) => [
      group.querySelector(".rail-heading-name")?.textContent ?? "",
      group.querySelectorAll(".session").length,
    ]);
  }

  // verifies: FLOW-NEW-SESSION-R13
  it("puts each session Core lists under its own project, by the workspaces App read", async () => {
    render(createElement(App, { client: fakeCore().client }));
    await settle();
    await settle();
    expect(headings()).toEqual([
      ["alpha", 1],
      ["beta", 1],
    ]);
    // Every session is placed, so none sits at the end under no heading.
    const tree = screen.getByRole("region", { name: "Projects and sessions" });
    expect(tree.querySelectorAll(":scope > .rail-tiles")).toHaveLength(0);
  });

  // A session another session started (harness tools' start_session): Core lists it in a new isolated workspace of
  // the starting session's project and sends its tile. It joins the rail under that project, newest of all, and the
  // session the person has open stays the active one.
  // verifies: FLOW-CO-WORK-R01
  it("puts a session another session started under its project without making it the active session", async () => {
    const starter = { ...session("s1", "alpha", "2026-11-01T09:00:00Z"), title: "Lead the work", state: "idle" as const };
    const started = { ...session("s-co", "alpha", "2026-11-09T09:00:00Z"), workspace_id: "w-co", title: "Helper", state: "running" as const };
    const isolated = { ...root("alpha"), id: "w-co", kind: "isolated" as const, vcs_ref: "ersa/w-co" };
    let listed: Session[] = [starter];
    const core = fakeCore({
      "session.list": () => listed,
      "workspace.list": (params: { project_id: string }) => [root(params.project_id), ...(listed.length > 1 && params.project_id === "alpha" ? [isolated] : [])],
    });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    expect(screen.getByRole("heading", { name: "Lead the work" })).toBeTruthy();

    listed = [starter, started];
    core.emit({ kind: "notification", method: "session.tile", params: { session_id: "s-co", tile: { state: "running", pending: [] }, title: "Helper", created_at: "2026-11-09T09:00:00Z" } } as CoreEvent);
    for (let turn = 0; turn < 20 && !document.querySelector('[data-session-id="s-co"]'); turn++) await settle();
    const tree = screen.getByRole("region", { name: "Projects and sessions" });
    const alpha = [...tree.querySelectorAll(".rail-project")].find((group) => group.querySelector(".rail-heading-name")?.textContent === "alpha");
    expect(alpha?.querySelector('[data-session-id="s-co"]')?.textContent).toContain("Helper");
    expect(headings()[0]).toEqual(["alpha", 2]);
    expect(screen.getByRole("heading", { name: "Lead the work" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Helper" })).toBeNull();
  });

  // A session made by another window: its workspace is read before its tile is drawn, so it never sits at the end
  // first. A tile already at the end stays where it is meanwhile.
  async function unknownAtFirst(lists: boolean) {
    const made = { ...root("alpha"), id: "w-new", kind: "isolated" as const };
    const stranded = { ...session("lost", "alpha", "2026-11-01T09:00:00Z"), workspace_id: "w-lost" };
    const fresh = { ...session("fresh", "alpha", "2026-11-08T09:00:00Z"), workspace_id: "w-new" };
    const later: (() => void)[] = [];
    let listed = [stranded];
    let holding = false;
    const core = fakeCore({
      "session.list": () => listed,
      "workspace.list": (params: { project_id: string }) => {
        if (!holding) return [root(params.project_id)];
        const answer = [root(params.project_id), ...(lists && params.project_id === "alpha" ? [made] : [])];
        return new Promise((resolve) => later.push(() => resolve(answer)));
      },
    });
    render(createElement(App, { client: core.client }));
    for (let turn = 0; turn < 20 && !document.querySelector('[data-session-id="lost"]'); turn++) await settle();
    await settle();
    const tile = document.querySelector('[data-session-id="lost"]');
    expect(tile).not.toBeNull();
    holding = true;
    listed = [stranded, fresh];
    core.emit({ kind: "notification", method: "session.tile", params: { session_id: "fresh", tile: { state: "idle", pending: [] }, created_at: "2026-11-08T09:00:00Z" } } as CoreEvent);
    for (let turn = 0; turn < 20 && later.length < projects.length; turn++) await settle();
    const tree = screen.getByRole("region", { name: "Projects and sessions" });
    expect(later).toHaveLength(projects.length);
    expect(tree.querySelector('[data-session-id="fresh"]')).toBeNull();
    expect(tree.querySelector('[data-session-id="lost"]')).toBe(tile);
    await act(async () => later.forEach((answer) => answer()));
    await settle();
    await settle();
    return tree;
  }

  it("holds a new session's tile back until the read for its workspace answers, then draws it under its project", async () => {
    const tree = await unknownAtFirst(true);
    expect(headings()[0]).toEqual(["alpha", 1]);
    expect(tree.querySelector('.rail-project [data-session-id="fresh"]')).not.toBeNull();
  });

  // verifies: FLOW-NEW-SESSION-R13
  it("puts a session it starts under its project as soon as Core lists it, while the first message is still on its way", async () => {
    const made = { ...session("s-new", "alpha", "2026-11-03T09:00:00Z"), workspace_id: "w-new", state: "idle" as const };
    let created = false;
    const core = await screenWith([project("alpha")], undefined, {
      "workspace.create": (params: { project_id: string }) => ({ ...root(params.project_id), id: "w-new", kind: "isolated", vcs_ref: "ersa/new" }),
      "session.create": () => ((created = true), made),
      "session.list": () => (created ? [made] : []),
      "session.send": () => new Promise(() => {}),
    });
    fireEvent.change(words(), { target: { value: "Fix it" } });
    fireEvent.keyDown(words(), { key: "Enter" });
    await settle();
    await settle();
    core.emit({ kind: "notification", method: "session.tile", params: { session_id: "s-new", tile: { state: "idle", pending: [] }, created_at: "2026-11-03T09:00:00Z" } } as CoreEvent);
    await settle();
    await settle();
    const tree = screen.getByRole("region", { name: "Projects and sessions" });
    expect(tree.querySelector('.rail-project [data-session-id="s-new"]')).not.toBeNull();
  });

  it("draws a session no read lists at the end, once the reads have answered", async () => {
    const tree = await unknownAtFirst(false);
    expect(tree.querySelector(':scope > .rail-tiles [data-session-id="fresh"]')).not.toBeNull();
  });
});

// The effort a new session names (FLOW-NEW-SESSION-R47): the host's backend marks Medium as its default effort, as
// Claude Code does, which the chip reads; a session started with none chosen names none, so the backend's own setting
// stands, and a level chosen, the marked one included, is named.
describe("the effort App starts a new session with", () => {
  const levels = ["low", "medium", "high"];
  const marking: BackendInfo = {
    ...claude,
    models: [{ id: "default", label: "Default (recommended)", default: true, efforts: levels }],
    efforts: [
      { id: "low", label: "Low", default: false },
      { id: "medium", label: "Medium", default: true },
      { id: "high", label: "High", default: false },
    ],
  };
  const starting = {
    "backend.list": () => [marking],
    "session.create": (params: { workspace_id: string }) => ({ ...session("s-new", "alpha", "2026-11-03T09:00:00Z"), workspace_id: params.workspace_id }),
    "session.send": () => ({ turn: 1 }),
  };
  const effort = () => screen.getByRole("button", { name: /^Effort:/ });
  const send = async (text: string) => {
    fireEvent.change(words(), { target: { value: text } });
    fireEvent.keyDown(words(), { key: "Enter" });
    await settle();
    await settle();
  };

  // verifies: FLOW-NEW-SESSION-R47
  it("names none with none chosen, while the chip reads the marked level", async () => {
    const core = await screenWith([{ ...project("alpha"), vcs: "none" }], undefined, starting);
    expect(effort().getAttribute("aria-label")).toBe("Effort: Medium");
    fireEvent.click(effort());
    // The levels alone, the marked one marked.
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Low", "Medium", "High"]);
    expect(screen.getByRole("option", { name: "Medium" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(screen.getByRole("option", { name: "Medium" }), { key: "Escape" });
    await send("Fix the build");
    expect(paramsOf(core, "session.create")).toMatchObject({ workspace_id: "w-alpha" });
    expect(paramsOf(core, "session.create")).not.toHaveProperty("effort");
  });

  // verifies: FLOW-NEW-SESSION-R47
  it("names the marked level once the user chooses it", async () => {
    const core = await screenWith([{ ...project("alpha"), vcs: "none" }], undefined, starting);
    fireEvent.click(effort());
    fireEvent.click(screen.getByRole("option", { name: "Medium" }));
    expect(effort().getAttribute("aria-label")).toBe("Effort: Medium");
    await send("Fix the build");
    expect(paramsOf(core, "session.create")).toMatchObject({ workspace_id: "w-alpha", effort: "medium" });
  });
});

// The Worktree checkbox (issue 412): checked, App asks Core for a new workspace and names no base branch, so Core makes it
// from the repository's default branch; unchecked, the session starts in the project's own folder.
describe("the workspace App starts a new session in", () => {
  const starting = {
    "workspace.create": (params: { project_id: string }) => ({ ...root(params.project_id), id: "w-new", kind: "isolated", vcs_ref: "ersa/new" }),
    "session.create": (params: { workspace_id: string }) => ({ ...session("s-new", "alpha", "2026-11-03T09:00:00Z"), workspace_id: params.workspace_id }),
    "session.send": () => ({ turn: 1 }),
  };
  const worktree = () => screen.queryByRole("checkbox", { name: "Worktree" }) as HTMLInputElement | null;
  const send = async (text: string) => {
    fireEvent.change(words(), { target: { value: text } });
    fireEvent.keyDown(words(), { key: "Enter" });
    await settle();
    await settle();
  };

  // verifies: FLOW-NEW-SESSION-R38
  // verifies: FLOW-NEW-SESSION-R04
  it("is a new isolated workspace by default, which Core makes from the default branch: no branch is read or named", async () => {
    const core = await screenWith([project("alpha")], undefined, starting);
    expect(worktree()?.checked).toBe(true);
    await send("Fix the build");
    expect(paramsOf(core, "workspace.create")).toEqual({ project_id: "alpha" });
    expect(paramsOf(core, "session.create")).toMatchObject({ workspace_id: "w-new" });
  });

  // verifies: FLOW-NEW-SESSION-R37
  // verifies: FLOW-NEW-SESSION-R05
  it("is the project folder with the box unchecked, and no workspace is made", async () => {
    const core = await screenWith([project("alpha")], undefined, starting);
    fireEvent.click(worktree()!);
    expect(worktree()?.checked).toBe(false);
    await send("What does this do?");
    expect(methods(core)).not.toContain("workspace.create");
    expect(paramsOf(core, "session.create")).toMatchObject({ workspace_id: "w-alpha" });
  });

  // verifies: FLOW-NEW-SESSION-R06
  it("is the project folder for a project with no workspace adapter, which shows no checkbox", async () => {
    const core = await screenWith([{ ...project("alpha"), vcs: "none" }], undefined, starting);
    expect(worktree()).toBeNull();
    await send("What does this do?");
    expect(methods(core)).not.toContain("workspace.create");
    expect(paramsOf(core, "session.create")).toMatchObject({ workspace_id: "w-alpha" });
  });

  // verifies: FLOW-NEW-SESSION-R02
  it("comes back as the user last left it for the project, and starts checked for one with none", async () => {
    const core = await screenWith([project("alpha"), project("beta")], undefined, starting);
    fireEvent.click(worktree()!);
    await send("What does this do?");
    expect(JSON.stringify(paramsOf(core, "settings.set"))).toContain('"workspace":"root"');

    fireEvent.click(within(screen.getByRole("navigation", { name: "Rail" })).getByRole("button", { name: "New session" }));
    fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));
    fireEvent.click(screen.getByRole("option", { name: /alpha/ }));
    await settle();
    expect(worktree()?.checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));
    fireEvent.click(screen.getByRole("option", { name: /beta/ }));
    expect(worktree()?.checked).toBe(true);
  });
});

// LAY-SHELL, The rail (New session, Collapsing): a layout brief, so no requirement IDs.
describe("the rail's New session and collapsing", () => {
  const rail = () => screen.getByRole("navigation", { name: "Rail" });
  const toggle = (name: string) => within(rail()).getByRole("button", { name: new RegExp(`^${name}`) });

  it("offers New session at the rail's top once Ersa has connected, and opens the new-session screen", async () => {
    render(createElement(App, { client: fakeCore().client }));
    const top = within(rail()).getByRole("button", { name: "New session" });
    expect(top.getAttribute("aria-disabled")).toBe("true");
    await settle();
    await settle();
    expect(top.getAttribute("aria-disabled")).toBeNull();
    // The newest session shows at launch; New session leaves it for the screen.
    expect(screen.queryByRole("region", { name: "New session" })).toBeNull();
    fireEvent.click(top);
    expect(screen.getByRole("region", { name: "New session" })).toBeTruthy();
  });

  it("collapses a heading's sessions and expands them again, saying which it is, and keeps it across a reconnect", async () => {
    const core = fakeCore({}, { reattach: true });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    expect(toggle("beta").getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle("beta"));
    expect(toggle("beta").getAttribute("aria-expanded")).toBe("false");
    // Collapsed, it says how many sessions it holds, and its tiles take no focus.
    expect(toggle("beta").textContent).toContain("1 session");
    const tiles = document.getElementById(toggle("beta").getAttribute("aria-controls") ?? "");
    expect(tiles?.hasAttribute("inert")).toBe(true);

    // Ersa loses Core and reaches it again: the tree is read afresh, and beta is still collapsed.
    core.drop();
    expect(screen.queryByRole("button", { name: /^beta/ })).toBeNull();
    await act(() => new Promise((r) => setTimeout(r, 700)));
    await settle();
    await settle();
    expect(toggle("beta").getAttribute("aria-expanded")).toBe("false");
    expect(toggle("alpha").getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(toggle("beta"));
    expect(toggle("beta").getAttribute("aria-expanded")).toBe("true");
    expect(toggle("beta").closest(".rail-project")?.hasAttribute("data-collapsed")).toBe(false);
  });
});

// FLOW-ORGANIZE-SESSIONS (steps 4, 6 to 8; Nothing to show): the arrange menu, kept in Core's settings.
describe("arranging the rail", () => {
  const rail = () => screen.getByRole("navigation", { name: "Rail" });
  const toggle = (name: string) => within(rail()).getByRole("button", { name: new RegExp(`^${name}`) });
  const headings = () => [...rail().querySelectorAll(".rail-heading-name")].filter((h) => !h.closest("[inert]")).map((h) => h.textContent);
  const tiles = () => [...rail().querySelectorAll<HTMLElement>("[data-session-id]")].map((el) => el.dataset.sessionId);
  const sets = (core: ReturnType<typeof fakeCore>) => core.calls.filter((c) => c.method === "settings.set").map((c) => (c.params as { patch: unknown }).patch);
  // Opens the arrange menu, then a submenu, and chooses one of its options.
  const choose = (submenu: string, option: string) => {
    fireEvent.click(within(rail()).getByRole("button", { name: "Arrange sessions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(`^${submenu}`) }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: option }));
  };
  const reset = () => {
    fireEvent.click(within(rail()).getByRole("button", { name: "Arrange sessions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Reset to defaults" }));
  };
  async function open(more: Parameters<typeof fakeCore>[0] = {}) {
    const core = fakeCore(more, { reattach: true });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    return core;
  }
  async function reconnect(core: ReturnType<typeof fakeCore>) {
    core.drop();
    await act(() => new Promise((r) => setTimeout(r, 700)));
    await settle();
    await settle();
  }
  // Today is 2 November 2026, local time, so s2 was made today and s1 yesterday.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 2, 15));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R13
  it("groups as chosen in the arrange menu, which names the choice, and still does after Ersa reconnects to Core", async () => {
    const core = await open({ "session.list": () => [session("s1", "alpha", new Date(2026, 10, 1, 9).toISOString()), session("s2", "beta", new Date(2026, 10, 2, 9).toISOString())] });
    expect(headings()).toEqual(["alpha", "beta"]);
    fireEvent.click(within(rail()).getByRole("button", { name: "Arrange sessions" }));
    expect(screen.getByRole("menuitem", { name: /^Group by/ }).textContent).toContain("Project");
    fireEvent.click(screen.getByRole("menuitem", { name: /^Group by/ }));
    expect(screen.getByRole("menuitemradio", { name: "Project" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Date" }));
    expect(headings()).toEqual(["Today", "Yesterday"]);
    expect(tiles()).toEqual(["s2", "s1"]);
    expect(sets(core)).toEqual([{ rail: { group_by: "date" } }]);

    await reconnect(core);
    expect(headings()).toEqual(["Today", "Yesterday"]);
    choose("Group by", "None");
    expect(headings()).toEqual([]);
    expect(tiles()).toEqual(["s2", "s1"]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R09
  // verifies: FLOW-ORGANIZE-SESSIONS-R13
  it("sorts as chosen in the arrange menu, which names the choice, and still does after Ersa reconnects to Core", async () => {
    const named = (id: string, title: string, at: string) => ({ ...session(id, "alpha", at), title });
    const core = await open({ "session.list": () => [named("s1", "Beta", "2026-11-01T09:00:00Z"), named("s2", "Gamma", "2026-11-01T10:00:00Z"), named("s3", "Alpha", "2026-11-01T08:00:00Z")] });
    expect(tiles()).toEqual(["s2", "s1", "s3"]);
    fireEvent.click(within(rail()).getByRole("button", { name: "Arrange sessions" }));
    expect(screen.getByRole("menuitem", { name: /^Sort by/ }).textContent).toContain("Date created");
    fireEvent.click(screen.getByRole("menuitem", { name: /^Sort by/ }));
    expect(screen.getByRole("menuitemradio", { name: "Date created" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Name" }));
    expect(tiles()).toEqual(["s3", "s1", "s2"]);
    expect(sets(core)).toEqual([{ rail: { sort_by: "name" } }]);
    await reconnect(core);
    expect(tiles()).toEqual(["s3", "s1", "s2"]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R31
  it("moves a tile sorted by last activity when Core reports a new one, and not as the session's tile changes", async () => {
    const quiet = { ...session("s1", "alpha", "2026-11-01T09:00:00Z"), last_activity_at: "2026-11-01T12:00:00.000Z" };
    const core = await open({ "session.list": () => [quiet, session("s2", "alpha", "2026-11-01T10:00:00Z")], "settings.get": () => ({ rail: { sort_by: "last_activity" } }) });
    expect(tiles()).toEqual(["s1", "s2"]);
    const tile = (more: object) => act(async () => core.emit({ kind: "notification", method: "session.tile", params: { session_id: "s2", tile: { state: "running", pending: [] }, created_at: "2026-11-01T10:00:00Z", ...more } } as CoreEvent));
    await tile({});
    expect(tiles()).toEqual(["s1", "s2"]);
    await tile({ last_activity_at: "2026-11-01T13:00:00.000Z" });
    expect(tiles()).toEqual(["s2", "s1"]);
  });

  // verifies: PROTO-CORE-API-R84
  it("shows a title a tile carries on the tile, in the header and on the sessions page, sorted to its place, reading no list", async () => {
    const named = (id: string, title: string, at: string) => ({ ...session(id, "alpha", at), title });
    // s2 is the newest, so it is the active session, its title in the transcript header.
    const core = await open({
      "session.list": () => [named("s1", "Beta", "2026-11-01T09:00:00Z"), named("s2", "Gamma", "2026-11-01T10:00:00Z"), named("s3", "Delta", "2026-11-01T08:00:00Z")],
      "settings.get": () => ({ rail: { sort_by: "name" } }),
    });
    expect(tiles()).toEqual(["s1", "s3", "s2"]);
    expect(screen.getByRole("heading", { name: "Gamma" })).toBeTruthy();
    const reads = () => core.calls.filter((c) => c.method === "session.list").length;
    const before = reads();
    // A name the backend generated reaches the window on the tile that ends the turn.
    await act(async () =>
      core.emit({
        kind: "notification",
        method: "session.tile",
        params: { session_id: "s2", tile: { state: "idle", pending: [] }, last_activity_at: "2026-11-01T13:00:00.000Z", title: "Alpha", created_at: "2026-11-01T10:00:00Z" },
      } as CoreEvent),
    );
    await settle();
    expect(tiles()).toEqual(["s2", "s1", "s3"]);
    expect(rail().querySelector('[data-session-id="s2"]')?.textContent).toContain("Alpha");
    expect(screen.getByRole("heading", { name: "Alpha" })).toBeTruthy();
    fireEvent.click(within(rail()).getByRole("button", { name: "Arrange sessions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "View all" }));
    await settle();
    expect([...document.querySelectorAll(".sessions-page-title")].map((el) => el.textContent)).toContain("Alpha");
    expect(reads()).toBe(before);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R12
  it("keeps a collapsed group to the grouping it was collapsed in", async () => {
    const core = await open();
    fireEvent.click(toggle("alpha"));
    choose("Group by", "Date");
    expect(toggle("Yesterday").getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle("Today"));
    choose("Group by", "Project");
    expect(toggle("alpha").getAttribute("aria-expanded")).toBe("false");
    expect(toggle("beta").getAttribute("aria-expanded")).toBe("true");
    choose("Group by", "Date");
    expect(toggle("Today").getAttribute("aria-expanded")).toBe("false");
    expect(sets(core)).toContainEqual({ rail: { collapsed: { project: ["alpha"] } } });
    expect(sets(core)).toContainEqual({ rail: { collapsed: { date: ["today"] } } });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R14
  it("resets the grouping, the filter and every collapsed group, and keeps the pins", async () => {
    const pinned = { ...session("s1", "alpha", "2026-11-01T09:00:00Z"), pinned: true };
    const core = await open({ "session.list": () => [pinned, session("s2", "beta", "2026-11-02T09:00:00Z")] });
    fireEvent.click(toggle("beta"));
    choose("Show", "All");
    choose("Group by", "None");
    reset();
    await settle();
    expect(sets(core).at(-1)).toEqual({ rail: { group_by: null, sort_by: null, show: null, collapsed: null, collapsed_started: null } });
    expect(headings()).toEqual(["Pinned", "beta"]);
    expect(toggle("beta").getAttribute("aria-expanded")).toBe("true");
    expect(tiles()).toEqual(["s1", "s2"]);
    fireEvent.click(within(rail()).getByRole("button", { name: "Arrange sessions" }));
    expect(screen.getByRole("menuitem", { name: /^Show/ }).textContent).toContain("Active");
    expect(core.calls.map((c) => c.method)).not.toContain("session.arrange");
  });

  describe("the tiles beneath a tile", () => {
    // s1, in alpha, started s3 and s4; s4 waits on a permission request.
    const started = (id: string, at: string, more: Partial<Session> = {}): Session => ({ ...session(id, "alpha", at), started_by: "s1", ...more });
    const waiting: Session["tile"] = { state: "waiting_user", pending: [{ kind: "permission", request_id: "r1" } as Session["tile"]["pending"][number]] };
    const line = [...sessions, started("s3", "2026-11-02T10:00:00Z"), started("s4", "2026-11-02T11:00:00Z", { state: "waiting_user", tile: waiting })];
    const count = () => within(rail()).getByRole("button", { name: /started sessions$/ });
    const beneath = () => document.getElementById(count().getAttribute("aria-controls") ?? "");
    const shownBeneath = () => [...(beneath()?.querySelectorAll<HTMLElement>("[data-session-id]") ?? [])].map((el) => el.dataset.sessionId);
    const glyph = () => count().querySelector(".want-glyph");

    // verifies: FLOW-ORGANIZE-SESSIONS-R40
    // verifies: FLOW-ORGANIZE-SESSIONS-R43
    it("shows how many tiles are beneath a tile, collapses and expands them, and marks the count while one needing you is collapsed", async () => {
      const core = await open({ "session.list": () => line });
      // Beneath s1, in alpha's group, newest first; s1 keeps its own place.
      expect(tiles()).toEqual(["s1", "s4", "s3", "s2"]);
      expect(shownBeneath()).toEqual(["s4", "s3"]);
      expect(count().closest("[data-session-id]")?.getAttribute("data-session-id")).toBe("s1");
      expect(count().querySelector(".session-count-figure")?.textContent).toBe("2");
      expect(count().getAttribute("aria-expanded")).toBe("true");
      expect(beneath()?.hasAttribute("inert")).toBe(false);
      // Expanded, the count carries no mark, though s4 needs the user: its own tile shows it.
      expect(count().getAttribute("aria-labelledby")?.split(" ")).toHaveLength(1);
      expect(glyph()?.hasAttribute("data-hidden")).toBe(true);
      fireEvent.click(count());
      const collapsed = within(rail()).getByRole("button", { name: "Needs permission 2 started sessions" });
      expect(collapsed.getAttribute("aria-expanded")).toBe("false");
      expect(beneath()?.hasAttribute("inert")).toBe(true);
      expect(beneath()?.hasAttribute("data-folded")).toBe(true);
      expect(glyph()?.getAttribute("data-tone")).toBe("caution");
      expect(glyph()?.hasAttribute("data-hidden")).toBe(false);
      expect(sets(core)).toEqual([{ rail: { collapsed_started: ["s1"] } }]);
      fireEvent.click(collapsed);
      expect(count().getAttribute("aria-expanded")).toBe("true");
      expect(beneath()?.hasAttribute("inert")).toBe(false);
      expect(sets(core).at(-1)).toEqual({ rail: { collapsed_started: [] } });
    });

    // verifies: FLOW-ORGANIZE-SESSIONS-R43
    it("counts three tiles beneath, with no mark while none of them needs you", async () => {
      await open({ "session.list": () => [...sessions, started("s3", "2026-11-02T10:00:00Z"), started("s4", "2026-11-02T11:00:00Z"), started("s5", "2026-11-02T12:00:00Z")] });
      expect(count().querySelector(".session-count-figure")?.textContent).toBe("3");
      fireEvent.click(count());
      expect(within(rail()).getByRole("button", { name: "3 started sessions" }).getAttribute("aria-expanded")).toBe("false");
      expect(glyph()?.hasAttribute("data-hidden")).toBe(true);
    });

    // verifies: FLOW-ORGANIZE-SESSIONS-R44
    it("keeps the tiles beneath collapsed in every grouping, across a restart of Core and of Ersa, and Reset to defaults expands them", async () => {
      // Never collapsed: expanded.
      const core = await open({ "session.list": () => line });
      expect(count().getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(count());
      choose("Group by", "Date");
      expect(count().getAttribute("aria-expanded")).toBe("false");
      choose("Group by", "None");
      expect(count().getAttribute("aria-expanded")).toBe("false");
      // Core restarts: the window reads the settings again.
      await reconnect(core);
      expect(count().getAttribute("aria-expanded")).toBe("false");
      reset();
      await settle();
      expect(sets(core).at(-1)).toEqual({ rail: { group_by: null, sort_by: null, show: null, collapsed: null, collapsed_started: null } });
      expect(count().getAttribute("aria-expanded")).toBe("true");
      cleanup();

      // Ersa restarts: a new window reads what Core kept.
      await open({ "session.list": () => line, "settings.get": () => ({ rail: { group_by: "date", collapsed_started: ["s1"] } }) });
      expect(count().getAttribute("aria-expanded")).toBe("false");
      expect(beneath()?.hasAttribute("inert")).toBe(true);
    });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R11
  it("shows active, archived or all sessions, never closing the active session, and says when there are no active ones", async () => {
    const gone = { ...session("s1", "alpha", "2026-11-01T09:00:00Z"), archived: true };
    const listed = [gone, session("s2", "beta", "2026-11-02T09:00:00Z")];
    await open({ "session.list": () => listed });
    expect(tiles()).toEqual(["s2"]);
    expect(screen.getByRole("region", { name: /transcript/i })).toBeTruthy();
    choose("Show", "Archived");
    expect(tiles()).toEqual(["s1"]);
    // The active session stays active, though its tile left the rail.
    expect(screen.queryByRole("region", { name: "New session" })).toBeNull();
    choose("Show", "All");
    // Each under its project: alpha's first, as Core lists the projects.
    expect(tiles()).toEqual(["s1", "s2"]);
    expect(rail().querySelector('[data-session-id="s1"] [aria-label="Archived"]')).not.toBeNull();

    cleanup();

    // Every session archived: showing active ones, the rail says there are none, and no project has a heading.
    await open({ "session.list": () => listed.map((s) => ({ ...s, archived: true })) });
    expect(within(rail()).getByText("No active sessions.")).toBeTruthy();
    expect(headings()).toEqual([]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R21
  it.each([
    ["active", "Archived", [{ rail: { show: "archived" } }, { rail: { show: "active" } }]],
    ["archived", "All", [{ rail: { show: "archived" } }, { rail: { show: "all" } }]],
  ] as const)("goes by what is shown when a session has started: from %s, %s chosen while it starts", async (from, chosen, expected) => {
    let created = () => {};
    const gate = new Promise<void>((resolve) => (created = resolve));
    const core = await open({
      "backend.list": () => [claude],
      "workspace.create": (params: { project_id: string }) => ({ ...root(params.project_id), id: "w-new", kind: "isolated", vcs_ref: "ersa/new" }),
      "session.create": async (params: { workspace_id: string }) => {
        await gate;
        return { ...session("s-new", "beta", "2026-11-02T14:00:00Z"), workspace_id: params.workspace_id };
      },
      "session.send": () => ({ turn: 1 }),
    });
    if (from === "archived") choose("Show", "Archived");
    fireEvent.click(within(rail()).getByRole("button", { name: "New session" }));
    fireEvent.change(words(), { target: { value: "Fix the build" } });
    fireEvent.keyDown(words(), { key: "Enter" });
    await settle();
    await settle();
    expect(methods(core)).toContain("session.create");
    choose("Show", chosen);
    await settle();
    created();
    await settle();
    await settle();
    expect(sets(core).filter((p) => JSON.stringify(p).includes("show"))).toEqual(expected);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R21
  it("switches to showing active sessions when a session starts while it shows archived ones only", async () => {
    const core = await open({
      "backend.list": () => [claude],
      "workspace.create": (params: { project_id: string }) => ({ ...root(params.project_id), id: "w-new", kind: "isolated", vcs_ref: "ersa/new" }),
      "session.create": (params: { workspace_id: string }) => ({ ...session("s-new", "beta", "2026-11-02T14:00:00Z"), workspace_id: params.workspace_id }),
      "session.send": () => ({ turn: 1 }),
    });
    choose("Show", "Archived");
    fireEvent.click(within(rail()).getByRole("button", { name: "New session" }));
    fireEvent.change(words(), { target: { value: "Fix the build" } });
    fireEvent.keyDown(words(), { key: "Enter" });
    await settle();
    await settle();
    expect(methods(core)).toContain("session.create");
    expect(sets(core).filter((p) => JSON.stringify(p).includes("show"))).toEqual([{ rail: { show: "archived" } }, { rail: { show: "active" } }]);
    fireEvent.click(within(rail()).getByRole("button", { name: "Arrange sessions" }));
    expect(screen.getByRole("menuitem", { name: /^Show/ }).textContent).toContain("Active");
  });
});

// FLOW-ORGANIZE-SESSIONS (step 2; Variations and errors); docs/design/RAIL.md (A tile: More; Menus).
describe("a tile's menu, and renaming on the tile", () => {
  const titled = sessions.map((s, i) => ({ ...s, title: i === 0 ? "Fix the build" : "Write the notes" }));
  const rail = () => screen.getByRole("navigation", { name: "Rail" });
  // A tile is named by its backend first, then its title; More is named for it too, so the tile is found by its class.
  const tile = (title: string) => [...rail().querySelectorAll<HTMLElement>(".session")].find((el) => el.textContent?.includes(title)) as HTMLElement;
  const field = () => screen.queryByRole("textbox", { name: "Session title" }) as HTMLInputElement | null;
  const renames = (core: ReturnType<typeof fakeCore>) => core.calls.filter((c) => c.method === "session.set_title").map((c) => c.params);
  async function open(more: Parameters<typeof fakeCore>[0] = {}) {
    const core = fakeCore({ "session.list": () => titled, ...more });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    return core;
  }

  // verifies: FLOW-ORGANIZE-SESSIONS-R02
  it("renames the session through session.set_title when Rename is chosen and Enter pressed", async () => {
    const core = await open({ "session.set_title": (params: { title: string }) => ({ title: params.title }) });
    fireEvent.click(within(rail()).getByRole("button", { name: "More for Fix the build" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Rename/ }));
    expect(field()?.value).toBe("Fix the build");
    expect(document.activeElement).toBe(field());
    fireEvent.change(field() as HTMLInputElement, { target: { value: "Fix the flaky build" } });
    fireEvent.keyDown(field() as HTMLInputElement, { key: "Enter" });
    await settle();
    expect(renames(core)).toEqual([{ id: "s1", title: "Fix the flaky build" }]);
    expect(field()).toBeNull();
  });

  // Issue #483: Core answers with the title as the backend lists it, and its tile carries it from then on
  // (PROTO-CORE-API-R84), so the rail shows it from the answer with no list read.
  it("shows the title Core answers with, and reads the session list no more for a rename", async () => {
    const core = await open({ "session.set_title": () => ({ title: "Fix the flaky build (listed)" }) });
    const lists = () => core.calls.filter((c) => c.method === "session.list").length;
    const listed = lists();
    fireEvent.click(within(rail()).getByRole("button", { name: "More for Fix the build" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Rename/ }));
    fireEvent.change(field() as HTMLInputElement, { target: { value: "Fix the flaky build" } });
    fireEvent.keyDown(field() as HTMLInputElement, { key: "Enter" });
    await settle();
    await settle();
    expect(tile("Fix the flaky build (listed)")).toBeTruthy();
    expect(lists()).toBe(listed);
  });

  it("turns the title into a field with F2, and Escape restores it, sending nothing", async () => {
    const core = await open();
    fireEvent.keyDown(tile("Write the notes"), { key: "F2" });
    fireEvent.change(field() as HTMLInputElement, { target: { value: "Something else" } });
    fireEvent.keyDown(field() as HTMLInputElement, { key: "Escape" });
    expect(field()).toBeNull();
    expect(tile("Write the notes")).toBeTruthy();
    expect(renames(core)).toEqual([]);
  });

  it("keeps the field open with the reason when the backend refuses the title", async () => {
    await open({
      "session.set_title": () => {
        // Core refuses a session whose record is gone with invalid_state (PROTO-CORE-API, Methods).
        throw { kind: "rpc", error: { code: -32010, message: "session.set_title: Claude Code has no record of this session any more." } };
      },
    });
    fireEvent.keyDown(tile("Fix the build"), { key: "F2" });
    fireEvent.change(field() as HTMLInputElement, { target: { value: "Fix it" } });
    fireEvent.keyDown(field() as HTMLInputElement, { key: "Enter" });
    await settle();
    expect(field()?.value).toBe("Fix it");
    // Said beneath the tile, which the field points to.
    const reason = document.getElementById(field()?.getAttribute("aria-errormessage") ?? "");
    expect(reason?.getAttribute("role")).toBe("alert");
    expect(reason?.textContent).toContain("no record of this session");
  });

  it("opens the same menu by right-click, the context-menu key and Shift+F10, and gives focus back to the tile", async () => {
    // Motion on, so the closed menu is still there, fading out, to be read.
    document.documentElement.style.setProperty("--motion-quick", "120ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    motionSetting(false);
    fakeAnimations();
    await open();
    const menu = () => screen.queryByRole("menu", { name: "More for Fix the build" });
    fireEvent.contextMenu(tile("Fix the build"), { clientX: 40, clientY: 80 });
    expect(menu()).toBeTruthy();
    // From the pointer, focus goes to the menu.
    expect(document.activeElement).toBe(menu());
    fireEvent.keyDown(menu() as HTMLElement, { key: "Escape" });
    expect(document.activeElement).toBe(tile("Fix the build"));
    // It fades out where it was, not under More, hidden from assistive technology meanwhile.
    expect(document.querySelector('.menu[aria-label="More for Fix the build"]')?.getAttribute("data-place")).toBe("point");
    await settle();

    for (const press of [{ key: "ContextMenu" }, { key: "F10", shiftKey: true }]) {
      fireEvent.keyDown(tile("Fix the build"), press);
      // The key may send its own contextmenu event after the keydown: the menu stays at the tile, on its first item.
      fireEvent.contextMenu(tile("Fix the build"), { clientX: 0, clientY: 0 });
      expect(menu()?.getAttribute("data-place")).toBe("below");
      // From the keyboard, focus goes to the first item, Pin (LAY-SHELL, A tile's menu).
      expect(document.activeElement?.textContent).toBe("Pin");
      fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
      expect(document.activeElement).toBe(tile("Fix the build"));
    }
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });

  it("keeps the field while a rename is on its way, even on Escape, so a refusal still shows its reason", async () => {
    let refuse: (error: unknown) => void = () => {};
    const core = await open({ "session.set_title": () => new Promise((_, reject) => (refuse = reject)) });
    fireEvent.keyDown(tile("Fix the build"), { key: "F2" });
    fireEvent.change(field() as HTMLInputElement, { target: { value: "Fix it" } });
    fireEvent.keyDown(field() as HTMLInputElement, { key: "Enter" });
    await settle();
    expect(renames(core)).toEqual([{ id: "s1", title: "Fix it" }]);
    fireEvent.keyDown(field() as HTMLInputElement, { key: "Escape" });
    expect(field()?.value).toBe("Fix it");
    await act(async () => refuse({ kind: "rpc", error: { code: -32010, message: "session.set_title: Claude Code has no record of this session any more." } }));
    await settle();
    const reason = document.getElementById(field()?.getAttribute("aria-errormessage") ?? "");
    expect(reason?.textContent).toContain("no record of this session");
  });

  it("offers Rename on a starting session, and shows Core's refusal in the field until the backend has named it", async () => {
    const starting = titled.map((s, i) => (i === 0 ? { ...s, state: "starting" as const, tile: { state: "starting" as const, pending: [] } } : s));
    const core = await open({
      "session.list": () => starting,
      "session.set_title": () => {
        // Core refuses a session its backend has not named yet with invalid_state (PROTO-CORE-API, Methods).
        throw { kind: "rpc", error: { code: -32010, message: "session.set_title: the backend has not named this session yet" } };
      },
    });
    fireEvent.click(within(rail()).getByRole("button", { name: "More for Fix the build" }));
    const item = screen.getByRole("menuitem", { name: /^Rename/ });
    expect(item.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(item);
    fireEvent.change(field() as HTMLInputElement, { target: { value: "Fix it" } });
    fireEvent.keyDown(field() as HTMLInputElement, { key: "Enter" });
    await settle();
    expect(renames(core)).toEqual([{ id: "s1", title: "Fix it" }]);
    expect(field()?.value).toBe("Fix it");
    const reason = document.getElementById(field()?.getAttribute("aria-errormessage") ?? "");
    expect(reason?.textContent).toContain("has not named this session yet");
  });

  // Two sessions of two backends, the second of which can't rename one: Core says so in `backend.list`.
  const antigravity: BackendInfo = { ...claude, name: "antigravity", label: "Antigravity" };
  const ofTwoBackends = titled.map((s, i) => (i === 1 ? { ...s, backend: "antigravity" } : s));
  const heading = (title: string) => screen.getByRole("heading", { level: 1, name: title });

  // verifies: FLOW-ORGANIZE-SESSIONS-R52
  it("offers no rename for a session whose backend can't rename one, in the rail, on the sessions page or in the header", async () => {
    await open({ "session.list": () => ofTwoBackends, "backend.list": () => [claude, { ...antigravity, cannot: ["rename"] }] });
    const itemsOf = (within_: HTMLElement, title: string) => {
      fireEvent.click(within(within_).getByRole("button", { name: `More for ${title}` }));
      const menu = screen.getByRole("menu", { name: `More for ${title}` });
      const items = [...menu.querySelectorAll(":scope > li > [role=menuitem] .menu-label")].map((el) => el.textContent);
      fireEvent.keyDown(menu, { key: "Escape" });
      return items;
    };
    // The newest session, Antigravity's, is active at launch: its title in the header is text.
    expect(heading("Write the notes").tabIndex).toBe(-1);
    fireEvent.click(heading("Write the notes"));
    fireEvent.keyDown(heading("Write the notes"), { key: "F2" });
    expect(field()).toBeNull();

    const renamed = itemsOf(rail(), "Fix the build");
    expect(renamed).toContain("Rename");
    expect(itemsOf(rail(), "Write the notes")).toEqual(renamed.filter((label) => label !== "Rename"));
    // F2 does nothing: the tile leaves the key alone, where one it takes is prevented.
    expect(fireEvent.keyDown(tile("Write the notes"), { key: "F2" })).toBe(true);
    expect(field()).toBeNull();

    // Claude Code's session keeps its rename, on its tile and in the header.
    fireEvent.click(tile("Fix the build"));
    await settle();
    fireEvent.click(heading("Fix the build"));
    expect(field()?.value).toBe("Fix the build");
    fireEvent.keyDown(field() as HTMLInputElement, { key: "Escape" });

    fireEvent.click(within(rail()).getByRole("button", { name: "Arrange sessions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "View all" }));
    await settle();
    const page = document.querySelector<HTMLElement>(".sessions-page") as HTMLElement;
    const row = itemsOf(page, "Fix the build");
    expect(row).toContain("Rename");
    expect(itemsOf(page, "Write the notes")).toEqual(row.filter((label) => label !== "Rename"));
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R53
  it("puts the title back, focus where it was edited, when Core says the backend can't rename a session while its title is edited", async () => {
    let answer: (listed: BackendInfo[]) => void = () => {};
    const core = await open({ "session.list": () => ofTwoBackends, "backend.list": () => new Promise((resolve) => (answer = resolve)) });
    // Nothing listed yet: Rename is offered as for any other.
    fireEvent.keyDown(tile("Write the notes"), { key: "F2" });
    expect(field()?.value).toBe("Write the notes");
    await act(async () => answer([claude, { ...antigravity, cannot: ["rename"] }]));
    await settle();
    expect(field()).toBeNull();
    expect(document.activeElement).toBe(tile("Write the notes"));
    expect(renames(core)).toEqual([]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R53
  it("puts the title back on the sessions page's row, with focus, when Core says the backend can't rename the session while it is edited there", async () => {
    let answer: (listed: BackendInfo[]) => void = () => {};
    const core = await open({ "session.list": () => ofTwoBackends, "backend.list": () => new Promise((resolve) => (answer = resolve)) });
    fireEvent.click(within(rail()).getByRole("button", { name: "Arrange sessions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "View all" }));
    await settle();
    const page = document.querySelector<HTMLElement>(".sessions-page") as HTMLElement;
    fireEvent.click(within(page).getByRole("button", { name: "More for Write the notes" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Rename/ }));
    expect(page.contains(field())).toBe(true);
    await act(async () => answer([claude, { ...antigravity, cannot: ["rename"] }]));
    await settle();
    expect(field()).toBeNull();
    expect(page.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.textContent).toContain("Write the notes");
    expect(renames(core)).toEqual([]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R53
  it("puts the header's title back, with focus, when Core says the backend can't rename the session while it is edited there", async () => {
    let answer: (listed: BackendInfo[]) => void = () => {};
    const core = await open({ "session.list": () => ofTwoBackends, "backend.list": () => new Promise((resolve) => (answer = resolve)) });
    fireEvent.click(heading("Write the notes"));
    expect(field()?.value).toBe("Write the notes");
    await act(async () => answer([claude, { ...antigravity, cannot: ["rename"] }]));
    await settle();
    expect(field()).toBeNull();
    expect(document.activeElement).toBe(heading("Write the notes"));
    expect(renames(core)).toEqual([]);
  });

  // A stand-in clipboard: a test never touches the real one.
  function stubClipboard(): string[] {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: (text: string) => (written.push(text), Promise.resolve()) },
    });
    return written;
  }

  // verifies: FLOW-RESUME-SESSION-R16
  it("copies the backend's id for the session with Copy session ID, after Move to section and before Archive", async () => {
    const written = stubClipboard();
    const core = await open({ "session.list": () => titled.map((s, i) => (i === 0 ? { ...s, backend_session_id: "9f2c4e1a-backend" } : s)) });
    fireEvent.click(within(rail()).getByRole("button", { name: "More for Fix the build" }));
    const labels = screen.getAllByRole("menuitem").map((item) => item.firstChild?.textContent);
    expect(labels.indexOf("Copy session ID")).toBe(labels.indexOf("Move to section") + 1);
    expect(labels.indexOf("Archive")).toBe(labels.indexOf("Copy session ID") + 1);
    const asked = core.calls.length;
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: /^Copy session ID/ }));
    });
    expect(written).toEqual(["9f2c4e1a-backend"]);
    // Choosing it closes the menu, and asks Core nothing.
    expect(screen.queryByRole("menu", { name: "More for Fix the build" })).toBeNull();
    expect(core.calls.slice(asked)).toEqual([]);
  });

  // verifies: FLOW-RESUME-SESSION-R16
  it("shows Copy session ID unavailable, saying why, while Core lists no id", async () => {
    const written = stubClipboard();
    await open();
    fireEvent.click(within(rail()).getByRole("button", { name: "More for Write the notes" }));
    const item = screen.getByRole("menuitem", { name: /^Copy session ID/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("Available once the backend saves this session");
    await act(async () => {
      fireEvent.click(item);
    });
    expect(written).toEqual([]);
  });

  // verifies: FLOW-RESUME-SESSION-R21
  it("takes the session's id from a tile, and drops it when a tile carries none, with no list read", async () => {
    const written = stubClipboard();
    const core = await open();
    const lists = () => core.calls.filter((c) => c.method === "session.list").length;
    const listed = lists();
    const id = titled[1]!.id;
    const tile = (more: object) =>
      act(async () =>
        core.emit({ kind: "notification", method: "session.tile", params: { session_id: id, tile: { state: "idle", pending: [] }, title: "Write the notes", created_at: titled[1]!.created_at, ...more } } as CoreEvent),
      );
    const item = () => {
      fireEvent.click(within(rail()).getByRole("button", { name: "More for Write the notes" }));
      return screen.getByRole("menuitem", { name: /^Copy session ID/ });
    };
    await tile({ backend_session_id: "7d1e-fork-record" });
    const copy = item();
    expect(copy.getAttribute("aria-disabled")).toBeNull();
    await act(async () => {
      fireEvent.click(copy);
    });
    expect(written).toEqual(["7d1e-fork-record"]);
    // A tile that carries none means Core carries none any more.
    await tile({});
    expect(item().getAttribute("aria-disabled")).toBe("true");
    expect(lists()).toBe(listed);
  });
});

// Archiving and unarchiving (FLOW-ARCHIVE-DELETE-SESSION, steps 1 to 3), against a fake Core whose list changes as
// Core's would.
describe("archiving a session from its tile, and an archived session read-only", () => {
  const rail = () => screen.getByRole("navigation", { name: "Rail" });
  const titled = (archived: { [id: string]: boolean } = {}) =>
    sessions.map((s, i) => ({ ...s, title: i === 0 ? "Fix the build" : "Write the notes", archived: archived[s.id] ?? false }));
  const tileNamed = (title: string) => [...rail().querySelectorAll<HTMLElement>(".session")].find((el) => el.textContent?.includes(title));
  const callsOf = (core: ReturnType<typeof fakeCore>, method: Method) => core.calls.filter((c) => c.method === method).map((c) => c.params);
  const composerBox = () => screen.queryByRole("textbox", { name: "Message" });
  async function open(list: { current: Session[] }, more: Parameters<typeof fakeCore>[0] = {}) {
    const core = fakeCore({ "session.list": () => list.current, ...more });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    return core;
  }
  function chooseArchive(title: string, item: RegExp) {
    fireEvent.click(within(rail()).getByRole("button", { name: `More for ${title}` }));
    fireEvent.click(screen.getByRole("menuitem", { name: item }));
  }

  it("archives through session.set_archived, and the tile leaves the rail once Core lists it archived", async () => {
    const list = { current: titled() };
    const core = await open(list, {
      "session.set_archived": (params: { id: string; archived: boolean }) => {
        list.current = titled({ [params.id]: params.archived });
        return list.current.find((s) => s.id === params.id);
      },
    });
    // The newest, Write the notes, is active; Fix the build is not.
    chooseArchive("Fix the build", /^Archive/);
    await settle();
    expect(callsOf(core, "session.set_archived")).toEqual([{ id: "s1", archived: true }]);
    expect(tileNamed("Fix the build")).toBeUndefined();
    expect(tileNamed("Write the notes")).toBeTruthy();
  });

  it.each([
    // The rail reads Fix the build (alpha), Write the notes (beta), Read the logs (gamma). From the middle the next tile
    // takes focus; from the last, with no next, the previous does.
    ["Write the notes", "Read the logs"],
    ["Read the logs", "Write the notes"],
  ])("moves keyboard focus from %s, archived from its menu, to %s", async (archived, next) => {
    const three = (marks: { [id: string]: boolean } = {}) => [
      ...titled(marks),
      { ...session("s3", "gamma", "2026-11-03T09:00:00Z"), title: "Read the logs", archived: marks.s3 ?? false },
    ];
    const list = { current: three() };
    await open(list, {
      "session.set_archived": (params: { id: string; archived: boolean }) => {
        list.current = three({ [params.id]: params.archived });
        return list.current.find((s) => s.id === params.id);
      },
    });
    // Fix the build is active, so the stage stays on it.
    fireEvent.click(tileNamed("Fix the build") as HTMLElement);
    await settle();
    const more = within(rail()).getByRole("button", { name: `More for ${archived}` });
    more.focus();
    chooseArchive(archived, /^Archive/);
    expect(document.activeElement).toBe(more);
    await settle();
    expect(tileNamed(archived)).toBeUndefined();
    expect(document.activeElement).toBe(tileNamed(next));
  });

  it("moves focus past tiles folded away in a collapsed group when a tile is archived", async () => {
    const three = (marks: { [id: string]: boolean } = {}) => [
      ...titled(marks),
      { ...session("s3", "gamma", "2026-11-03T09:00:00Z"), title: "Read the logs", archived: marks.s3 ?? false },
    ];
    const list = { current: three() };
    await open(list, {
      "session.set_archived": (params: { id: string; archived: boolean }) => {
        list.current = three({ [params.id]: params.archived });
        return list.current.find((s) => s.id === params.id);
      },
    });
    // Write the notes sits between the two, folded away with beta.
    fireEvent.click(tileNamed("Read the logs") as HTMLElement);
    fireEvent.click(within(rail()).getByRole("button", { name: /^beta/ }));
    await settle();
    expect(within(rail()).getByRole("button", { name: /^beta/ }).getAttribute("aria-expanded")).toBe("false");
    within(rail()).getByRole("button", { name: "More for Fix the build" }).focus();
    chooseArchive("Fix the build", /^Archive/);
    await settle();
    expect(tileNamed("Fix the build")).toBeUndefined();
    expect(document.activeElement).toBe(tileNamed("Read the logs"));
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R43
  it("moves focus past tiles folded away beneath a collapsed count when a tile is archived", async () => {
    // In alpha: X, then A with B and C beneath it, collapsed, then D.
    const line = (archived: { [id: string]: boolean } = {}) =>
      [
        { ...session("x", "alpha", "2026-11-01T12:00:00Z"), title: "X" },
        { ...session("a", "alpha", "2026-11-01T09:00:00Z"), title: "A" },
        { ...session("b", "alpha", "2026-11-01T10:00:00Z"), title: "B", started_by: "a" },
        { ...session("c", "alpha", "2026-11-01T11:00:00Z"), title: "C", started_by: "a" },
        { ...session("d", "alpha", "2026-11-01T08:00:00Z"), title: "D" },
      ].map((s) => ({ ...s, archived: archived[s.id] ?? false }));
    const list = { current: line() };
    await open(list, {
      "settings.get": () => ({ rail: { collapsed_started: ["a"] } }),
      "session.set_archived": (params: { id: string; archived: boolean }) => {
        list.current = line({ [params.id]: params.archived });
        return list.current.find((s) => s.id === params.id);
      },
    });
    expect(within(rail()).getByRole("button", { name: "2 started sessions" }).getAttribute("aria-expanded")).toBe("false");
    within(rail()).getByRole("button", { name: "More for D" }).focus();
    chooseArchive("D", /^Archive/);
    await settle();
    expect(tileNamed("D")).toBeUndefined();
    expect(document.activeElement).toBe(tileNamed("A"));
  });

  it("shows the new-session screen when the active session is archived", async () => {
    const list = { current: titled() };
    await open(list, {
      "session.set_archived": (params: { id: string; archived: boolean }) => {
        list.current = titled({ [params.id]: params.archived });
        return list.current.find((s) => s.id === params.id);
      },
    });
    expect(composerBox()).toBeTruthy();
    chooseArchive("Write the notes", /^Archive/);
    await settle();
    expect(tileNamed("Write the notes")).toBeUndefined();
    // The new-session screen's session controls name a project chip; a session's are read-only and name no host list.
    expect(screen.getByRole("button", { name: /^Project:/ })).toBeTruthy();
    expect(screen.queryByText("This session is archived. Resume it to send a message.")).toBeNull();
  });

  it("keeps the tile and says why when Core refuses to archive", async () => {
    const list = { current: titled() };
    await open(list, {
      "session.set_archived": () => {
        throw { kind: "rpc", error: { code: -32010, message: "session.set_archived: the session is being deleted" } };
      },
    });
    chooseArchive("Fix the build", /^Archive/);
    await settle();
    expect(tileNamed("Fix the build")).toBeTruthy();
    const alert = within(rail()).getByRole("alert");
    expect(alert.textContent).toContain("Ersa can't archive this session.");
    expect(alert.textContent).toContain("being deleted");
  });

  // verifies: FLOW-NEW-SESSION-R54
  it("opens with the newest session that is not archived", async () => {
    await open({ current: titled({ s2: true }) });
    expect(tileNamed("Write the notes")).toBeUndefined();
    expect(screen.getByRole("heading", { name: "Fix the build" })).toBeTruthy();
  });

  // verifies: FLOW-NEW-SESSION-R54
  it("opens with the newest of several by date created, whatever order Core lists them in", async () => {
    // Core lists oldest first; listed newest first, the pick is the same.
    for (const listed of [titled(), titled().reverse()]) {
      await open({ current: listed });
      expect(screen.getByRole("heading", { name: "Write the notes" })).toBeTruthy();
      cleanup();
    }
  });

  /** The active session, Write the notes, archived elsewhere: a new session's tile makes App read the list again. */
  async function archivedWhileOpen(more: Parameters<typeof fakeCore>[0] = {}) {
    const list = { current: titled() };
    const core = await open(list, more);
    list.current = titled({ s2: true });
    core.emit({ kind: "notification", method: "session.tile", params: { session_id: "s9", tile: { state: "idle", pending: [] }, created_at: "2026-11-03T09:00:00Z" } } as CoreEvent);
    await settle();
    return { core, list };
  }

  // verifies: FLOW-SEND-MESSAGE-R25
  it("gives back the words that were in the box when an archived session is resumed", async () => {
    const list = { current: titled() };
    const core = await open(list, {
      "session.subscribe": () => ({ last_seq: -1 }),
      "session.resume": () => {
        list.current = titled();
        return list.current[1];
      },
    });
    fireEvent.change(words(), { target: { value: "Half a thought" } });
    // Archived elsewhere while it shows: a new session's tile makes App read the list again.
    list.current = titled({ s2: true });
    core.emit({ kind: "notification", method: "session.tile", params: { session_id: "s9", tile: { state: "idle", pending: [] }, created_at: "2026-11-03T09:00:00Z" } } as CoreEvent);
    await settle();
    expect(composerBox()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await settle();
    await settle();
    expect(words().value).toBe("Half a thought");
  });

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R02
  it("shows an archived session's transcript with a note and Resume in place of the composer", async () => {
    await archivedWhileOpen();
    expect(screen.getByRole("heading", { name: "Write the notes" })).toBeTruthy();
    expect(composerBox()).toBeNull();
    expect(screen.getByText("This session is archived. Resume it to send a message.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
  });

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R02
  it("keeps the note in place of the composer after a reconnect, until the sessions are listed again", async () => {
    const list = { current: titled() };
    // After the reconnect, the list is slow to answer.
    let hold = false;
    const core = fakeCore({ "session.list": () => (hold ? new Promise(() => {}) : list.current) }, { reattach: true });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    list.current = titled({ s2: true });
    core.emit({ kind: "notification", method: "session.tile", params: { session_id: "s9", tile: { state: "idle", pending: [] }, created_at: "2026-11-03T09:00:00Z" } } as CoreEvent);
    await settle();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();

    hold = true;
    const lists = () => callsOf(core, "session.list").length;
    const before = lists();
    core.drop();
    // Ersa attaches again after its reconnect delay and asks for the sessions, which have not answered.
    for (let turn = 0; turn < 200 && lists() === before; turn++) await act(() => new Promise((r) => setTimeout(r, 20)));
    await settle();
    expect(lists()).toBeGreaterThan(before);
    expect(composerBox()).toBeNull();
    expect(screen.getByText("This session is archived. Resume it to send a message.")).toBeTruthy();
  });

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R02
  it("leaves the session archived and says why when Core refuses the resume", async () => {
    const { core } = await archivedWhileOpen({
      "session.resume": () => {
        throw { kind: "rpc", error: { code: -32010, message: "session.resume: resuming a session arrives with milestone M1" } };
      },
    });
    const resume = screen.getByRole("button", { name: "Resume" });
    resume.focus();
    fireEvent.click(resume);
    // Unavailable while Core answers, but never disabled, which would drop keyboard focus.
    expect(resume.getAttribute("aria-disabled")).toBe("true");
    expect(resume.hasAttribute("disabled")).toBe(false);
    // Pressing it again meanwhile sends nothing more.
    fireEvent.click(resume);
    await settle();
    expect(callsOf(core, "session.resume")).toEqual([{ id: "s2" }]);
    // Focus comes back to Resume once it can be pressed again.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Resume" }));
    const alert = screen.getAllByRole("alert").find((a) => a.classList.contains("composer-status-problem"));
    expect(alert?.textContent).toContain("Ersa can't resume this session.");
    expect(alert?.textContent).toContain("milestone M1");
    expect(composerBox()).toBeNull();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
  });

  // verifies: PROTO-CORE-API-R80
  it("says above the note that the session's folder is gone when Core refuses the resume for it", async () => {
    await archivedWhileOpen({
      "session.resume": () => {
        throw { kind: "rpc", error: { code: -32000, message: "session.resume: the session's folder no longer exists", data: { kind: "invalid_state", reason: "folder_gone" } } };
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await settle();
    const alert = screen.getAllByRole("alert").find((a) => a.classList.contains("composer-status-problem"));
    expect(alert?.textContent).toBe("Ersa can't resume this session. This session's folder no longer exists. Put the folder back, then try again.");
    expect(composerBox()).toBeNull();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
  });

  // verifies: PROTO-CORE-API-R80
  it.each([
    ["branch_gone", "The branch or commit this session's folder had checked out no longer exists, so the folder can't be put back. Start a new session to go on."],
    ["branch_in_use", "This session's branch is checked out in another folder. Switch that folder to another branch, then try again."],
  ])("says above the note why a put-away folder can't come back when Core refuses the resume for %s", async (reason, said) => {
    await archivedWhileOpen({
      "session.resume": () => {
        throw { kind: "rpc", error: { code: -32000, message: "session.resume: core's own words", data: { kind: "invalid_state", reason } } };
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await settle();
    const alert = screen.getAllByRole("alert").find((a) => a.classList.contains("composer-status-problem"));
    expect(alert?.textContent).toBe(`Ersa can't resume this session. ${said}`);
    expect(alert?.textContent).not.toContain("core's own words");
    expect(composerBox()).toBeNull();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
  });

  // FLOW-CLEAN-UP-R21: the note's words while its own Resume waits for the session's folder to be put back.
  const archivedLine = "This session is archived. Resume it to send a message.";
  const puttingBack = "Putting the session's folder back…";
  // The note's words as shown: the line not shown is faded out and hidden from assistive technology.
  const noteWords = () => document.querySelector(".archived-words [data-shown]")?.textContent;
  const heard = () => document.querySelector(".archived-note [role='status']")?.textContent;
  const reportPuttingBack = (core: ReturnType<typeof fakeCore>, session = "s2") =>
    act(() => core.emit({ kind: "notification", method: "session.send_progress", params: { session_id: session, phase: "putting_back" } }));

  // verifies: FLOW-CLEAN-UP-R21
  it("says the folder is being put back while its Resume is unanswered, and archived again after a refusal", async () => {
    let refuse: (error: unknown) => void = () => {};
    const { core } = await archivedWhileOpen({
      "session.resume": () =>
        new Promise((_, reject) => {
          refuse = reject;
        }),
    });
    expect(noteWords()).toBe(archivedLine);
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await settle();
    // Resuming, with nothing reported yet: the archived line stays.
    expect(noteWords()).toBe(archivedLine);
    expect(heard()).toBe("");
    // Another session's report changes nothing here.
    await reportPuttingBack(core, "s1");
    expect(noteWords()).toBe(archivedLine);
    await reportPuttingBack(core);
    expect(noteWords()).toBe(puttingBack);
    expect(heard()).toBe(puttingBack);
    // The row keeps Resume where it was, still unavailable.
    expect(screen.getByRole("button", { name: "Resuming…" }).getAttribute("aria-disabled")).toBe("true");

    await act(async () => refuse({ kind: "rpc", error: { code: -32000, message: "session.resume: no", data: { kind: "invalid_state", reason: "branch_gone" } } }));
    await settle();
    expect(noteWords()).toBe(archivedLine);
    expect(heard()).toBe("");
    // A report with no Resume under way here leaves the archived line.
    await reportPuttingBack(core);
    expect(noteWords()).toBe(archivedLine);
  });

  // verifies: FLOW-CLEAN-UP-R21
  it("keeps saying the folder is being put back when the user leaves the session and returns to it", async () => {
    const { core } = await archivedWhileOpen({ "session.resume": () => new Promise(() => {}) });
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await settle();
    await reportPuttingBack(core);
    expect(noteWords()).toBe(puttingBack);

    fireEvent.click(tileNamed("Fix the build") as HTMLElement);
    await settle();
    expect(document.querySelector(".archived-note")).toBeNull();
    fireEvent.click(within(rail()).getByRole("button", { name: "Arrange sessions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Show/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "All" }));
    fireEvent.click(tileNamed("Write the notes") as HTMLElement);
    await settle();
    expect(noteWords()).toBe(puttingBack);
  });

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R03
  it("brings the composer back once Core accepts the resume and lists the session unarchived, sending nothing else", async () => {
    const holder: { list?: { current: Session[] } } = {};
    const { core, list } = await archivedWhileOpen({
      "session.resume": () => {
        // Core clears the mark as it accepts the resume.
        if (holder.list) holder.list.current = titled();
        return {};
      },
    });
    holder.list = list;
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await settle();
    await settle();
    expect(composerBox()).toBeTruthy();
    // The pin and the section stay: neither session.set_archived nor session.arrange was sent.
    expect(callsOf(core, "session.set_archived")).toEqual([]);
    expect(callsOf(core, "session.arrange")).toEqual([]);
  });
});

// FLOW-ORGANIZE-SESSIONS (step 1; Variations and errors: Saving fails); docs/design/RAIL.md (A group heading).
describe("pinning a session from its tile", () => {
  const rail = () => screen.getByRole("navigation", { name: "Rail" });
  const more = (title: string) => within(rail()).getByRole("button", { name: `More for ${title}` });
  // The group a tile is in, by its heading's name; a tile is found by its title.
  const groupOf = (title: string) =>
    [...rail().querySelectorAll<HTMLElement>(".session")]
      .find((el) => el.textContent?.includes(title))
      ?.closest(".rail-project")
      ?.querySelector(".rail-heading-name")?.textContent;
  const arranges = (core: ReturnType<typeof fakeCore>) => core.calls.filter((c) => c.method === "session.arrange").map((c) => c.params);
  // Core keeps the pins: session.arrange changes what session.list answers, as it does.
  async function open(refuse?: string) {
    let listed = sessions.map((s, i) => ({ ...s, title: i === 0 ? "Fix the build" : "Write the notes" }));
    const core = fakeCore({
      "session.list": () => listed,
      "session.arrange": (params: { id: string; pinned: boolean }) => {
        if (refuse) throw { kind: "rpc", error: { code: -32010, message: refuse } };
        listed = listed.map((s) => (s.id === params.id ? { ...s, pinned: params.pinned } : s));
        return listed.find((s) => s.id === params.id);
      },
    });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    return core;
  }

  // verifies: FLOW-ORGANIZE-SESSIONS-R01
  it("moves a pinned tile to a leading Pinned group, and Unpin returns it to its project", async () => {
    const core = await open();
    // Nothing pinned: no Pinned group.
    expect(within(rail()).queryByRole("button", { name: /^Pinned/ })).toBeNull();
    expect(groupOf("Fix the build")).toBe("alpha");
    fireEvent.click(more("Fix the build"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    await settle();
    await settle();
    expect(arranges(core)).toEqual([{ id: "s1", pinned: true }]);
    expect(groupOf("Fix the build")).toBe("Pinned");
    // It leads the rail, before every project; its project, with no other tile, has no heading.
    const headings = [...rail().querySelectorAll(".rail-heading-name")].map((el) => el.textContent);
    expect(headings).toEqual(["Pinned", "beta"]);
    expect(groupOf("Write the notes")).toBe("beta");

    fireEvent.click(more("Fix the build"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));
    await settle();
    await settle();
    expect(arranges(core)).toEqual([
      { id: "s1", pinned: true },
      { id: "s1", pinned: false },
    ]);
    expect(groupOf("Fix the build")).toBe("alpha");
    expect(within(rail()).queryByRole("button", { name: /^Pinned/ })).toBeNull();
  });

  it("gives keyboard focus to the moved tile, or to the Pinned heading while that group is collapsed", async () => {
    await open();
    const tileOf = (title: string) => [...rail().querySelectorAll<HTMLElement>(".session")].find((el) => el.textContent?.includes(title));
    tileOf("Fix the build")?.focus();
    fireEvent.keyDown(tileOf("Fix the build") as HTMLElement, { key: "F10", shiftKey: true });
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    await settle();
    await settle();
    expect(groupOf("Fix the build")).toBe("Pinned");
    expect(document.activeElement).toBe(tileOf("Fix the build"));

    const pinned = within(rail()).getByRole("button", { name: /^Pinned/ });
    fireEvent.click(pinned);
    tileOf("Write the notes")?.focus();
    fireEvent.keyDown(tileOf("Write the notes") as HTMLElement, { key: "F10", shiftKey: true });
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    await settle();
    await settle();
    expect(groupOf("Write the notes")).toBe("Pinned");
    expect(document.activeElement).toBe(within(rail()).getByRole("button", { name: /^Pinned/ }));
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R48
  it.each([
    ["the count of the tile it now sits beneath", false],
    ["the heading of its group, which holds that tile collapsed too", true],
  ] as const)("gives keyboard focus, as a moved tile lands beneath a tile whose tiles beneath are collapsed, to %s", async (_, groupCollapsed) => {
    // s3 and s4 were started by s1; s3, pinned, sits apart in the Pinned group until it is unpinned.
    let listed: Session[] = [
      { ...session("s1", "alpha", "2026-11-01T09:00:00Z"), title: "Fix the build" },
      { ...session("s3", "alpha", "2026-11-01T10:00:00Z"), title: "Check the installer", started_by: "s1", pinned: true },
      { ...session("s4", "alpha", "2026-11-01T11:00:00Z"), title: "Write the changelog", started_by: "s1" },
    ];
    const core = fakeCore({
      "session.list": () => listed,
      "settings.get": () => ({ rail: { collapsed_started: ["s1"], ...(groupCollapsed ? { collapsed: { project: ["alpha"] } } : {}) } }),
      "session.arrange": (params: { id: string; pinned: boolean }) => {
        listed = listed.map((s) => (s.id === params.id ? { ...s, pinned: params.pinned } : s));
        return listed.find((s) => s.id === params.id);
      },
    });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    const count = within(rail()).getByRole("button", { name: "1 started session" });
    const tile = [...rail().querySelectorAll<HTMLElement>(".session")].find((el) => el.textContent?.includes("Check the installer"));
    tile?.focus();
    fireEvent.keyDown(tile as HTMLElement, { key: "F10", shiftKey: true });
    fireEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));
    await settle();
    await settle();
    expect(within(rail()).getByRole("button", { name: "2 started sessions" })).toBe(count);
    expect(document.activeElement).toBe(groupCollapsed ? within(rail()).getByRole("button", { name: /^alpha/ }) : count);
  });

  it("slides each moved tile and heading from where it was over motion-settle with motion-ease-in-out", async () => {
    // Motion on: with reduced motion, or where the window can't say, nothing slides.
    motionSetting(false);
    await open();
    // jsdom lays nothing out: each slid element sits at its order on the page, and the motion tokens are set here.
    document.documentElement.style.setProperty("--motion-settle", "240ms");
    document.documentElement.style.setProperty("--motion-ease-in-out", "ease-in-out");
    const order = () => [...document.querySelectorAll<HTMLElement>("[data-slide]")];
    const rect = vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return order().indexOf(this) * 10;
    });
    const slid: { slide: string | undefined; keyframes: Keyframe[]; options: KeyframeAnimationOptions }[] = [];
    HTMLElement.prototype.animate = function (this: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
      slid.push({ slide: this.dataset.slide, keyframes, options });
      return {} as Animation;
    } as never;
    try {
      const before = order().map((el) => el.dataset.slide);
      fireEvent.click(more("Write the notes"));
      fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
      await settle();
      await settle();
      const after = order().map((el) => el.dataset.slide);
      // Every element that had a place and moved slides from it; the Pinned heading is new, so it appears in place.
      const moved = after.filter((key) => key !== "pinned" && before.indexOf(key) !== after.indexOf(key));
      expect(moved).toContain("session:s2");
      expect(slid.flatMap((s) => s.slide ?? []).sort()).toEqual([...moved].sort());
      // beta's heading, with no tile left beneath it, fades out where it sat (DESIGN.md: nothing pops out).
      expect(slid.filter((s) => s.slide === undefined).map((s) => s.keyframes)).toEqual([[{ opacity: 1 }, { opacity: 0 }]]);
      const tile = slid.find((s) => s.slide === "session:s2");
      expect(tile?.keyframes).toEqual([{ transform: `translateY(${(before.indexOf("session:s2") - after.indexOf("session:s2")) * 10}px)` }, { transform: "none" }]);
      expect(tile?.options).toEqual({ duration: 240, easing: "ease-in-out" });
    } finally {
      vi.unstubAllGlobals();
      rect.mockRestore();
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
      document.documentElement.removeAttribute("style");
    }
  });

  it("slides nothing when Core refuses the pin, or when the user asked for reduced motion", async () => {
    const animate = vi.fn(() => ({}) as Animation);
    HTMLElement.prototype.animate = animate as never;
    document.documentElement.style.setProperty("--motion-settle", "240ms");
    document.documentElement.style.setProperty("--motion-ease-in-out", "ease-in-out");
    const position = vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      // Each element sits at its order among every element on the page, so a note added above a tile moves it.
      return [...document.querySelectorAll("*")].indexOf(this) * 10;
    });
    const reduce = (on: boolean) => vi.stubGlobal("matchMedia", (query: string) => ({ matches: on && query.includes("reduce") }) as MediaQueryList);
    try {
      reduce(true);
      await open();
      fireEvent.click(more("Write the notes"));
      fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
      await settle();
      await settle();
      expect(groupOf("Write the notes")).toBe("Pinned");
      expect(animate).not.toHaveBeenCalled();
      cleanup();

      reduce(false);
      await open("session.arrange: the session is being deleted");
      fireEvent.click(more("Write the notes"));
      fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
      await settle();
      await settle();
      expect(within(rail()).getByRole("alert").textContent).toContain("the session is being deleted");
      expect(animate).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      position.mockRestore();
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
      document.documentElement.removeAttribute("style");
    }
  });

  it("makes Pin and Unpin unavailable on every tile while a pin is saved", async () => {
    let answer: () => void = () => {};
    const core = fakeCore({
      "session.list": () => sessions.map((s, i) => ({ ...s, title: i === 0 ? "Fix the build" : "Write the notes" })),
      "session.arrange": (params: { id: string; pinned: boolean }) =>
        new Promise((resolve) => (answer = () => resolve({ ...sessions[0], title: "Fix the build", pinned: params.pinned }))),
    });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    fireEvent.click(more("Fix the build"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    await settle();
    fireEvent.click(more("Write the notes"));
    const item = screen.getByRole("menuitem", { name: /^Pin/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("Saving…");
    await act(async () => answer());
  });

  it("collapses the Pinned group like any group", async () => {
    await open();
    fireEvent.click(more("Fix the build"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    await settle();
    await settle();
    const pinned = within(rail()).getByRole("button", { name: /^Pinned/ });
    fireEvent.click(pinned);
    expect(pinned.getAttribute("aria-expanded")).toBe("false");
    expect(pinned.textContent).toContain("1 session");
    expect(document.getElementById(pinned.getAttribute("aria-controls") ?? "")?.hasAttribute("inert")).toBe(true);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R15
  it("leaves the tile where Core has it and says why when Core refuses the pin", async () => {
    const core = await open("session.arrange: the session is being deleted");
    fireEvent.click(more("Fix the build"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    await settle();
    await settle();
    expect(arranges(core)).toEqual([{ id: "s1", pinned: true }]);
    expect(groupOf("Fix the build")).toBe("alpha");
    expect(within(rail()).queryByRole("button", { name: /^Pinned/ })).toBeNull();
    const alert = within(rail()).getByRole("alert");
    expect(alert.textContent).toContain("Ersa can't pin this session.");
    expect(alert.textContent).toContain("the session is being deleted");
    // Trying again takes the old reason away.
    fireEvent.click(more("Fix the build"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    expect(within(rail()).queryByRole("alert")).toBeNull();
    await settle();
  });
});

// The composer while Ersa can't reach the sessions (FLOW-SEND-MESSAGE-R06): App tells it so whichever view holds it.
describe("the composer App draws when Core is lost", () => {
  // verifies: FLOW-SEND-MESSAGE-R06
  it("says Ersa can't reach the sessions and is unavailable on the new-session screen", async () => {
    // A host with a backend to run, so the box is available until Core is lost.
    const core = await screenWith([project("alpha")]);
    // Chosen with New session, the screen stays while Core is away.
    fireEvent.click(within(screen.getByRole("navigation", { name: "Rail" })).getByRole("button", { name: "New session" }));
    const message = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(screen.getByRole("region", { name: "New session" })).toBeTruthy();
    expect(message().disabled).toBe(false);
    core.drop();
    await settle();
    expect(screen.getByRole("region", { name: "New session" })).toBeTruthy();
    expect(document.querySelector(".composer-status-line")?.textContent).toBe("Ersa can't reach your sessions. It's trying again.");
    expect(message().disabled).toBe(true);
  });

  // verifies: FLOW-SEND-MESSAGE-R06
  it("says Ersa can't reach the sessions and is unavailable under a session", async () => {
    const core = fakeCore();
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    // The newest session shows at launch.
    const message = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(message().disabled).toBe(false);
    core.drop();
    await settle();
    expect(document.querySelector(".composer-status-line")?.textContent).toBe("Ersa can't reach your sessions. It's trying again.");
    expect(message().disabled).toBe(true);
  });
});

// Sending and stopping under a session (FLOW-SEND-MESSAGE-R03, R18 to R20): App holds stop from the send until the
// turn shows, Enter still sends while the agent works, the status line says what waits, and stop stops one turn.
describe("sending while the agent works under a session App draws", () => {
  // An event on s2, the session shown at launch.
  const on = (seq: number, event: Envelope["event"]): CoreEvent =>
    ({
      kind: "notification",
      method: "session.event",
      params: {
        event: { v: EVENT_VERSION, session_id: "s2", seq, ts: "2026-11-14T09:00:00Z", source: { backend: "claude-code", backend_version: "2.1.302", input: "live" }, event },
      },
    }) as CoreEvent;
  const tile = (more: Partial<Tile>): CoreEvent =>
    ({ kind: "notification", method: "session.tile", params: { session_id: "s2", tile: { state: "running", pending: [], ...more } } }) as CoreEvent;
  const running = (waiting?: number) => sessions.map((s) => (s.id === "s2" ? { ...s, state: "running" as const, tile: { state: "running" as const, pending: [], ...(waiting ? { waiting } : {}) } } : s));
  const message = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
  const statusText = () => document.querySelector(".composer-status-line")?.textContent ?? null;
  const enter = async (text: string) => {
    fireEvent.change(message(), { target: { value: text } });
    await act(async () => {
      fireEvent.keyDown(message(), { key: "Enter" });
    });
    await settle();
  };
  const open = async (more: Parameters<typeof fakeCore>[0], shell?: ShellControl) => {
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }), ...more });
    render(createElement(App, { client: core.client, shell }));
    await settle();
    await settle();
    return core;
  };

  // verifies: FLOW-SIGN-IN-R16
  it("says by the backend's label that it wasn't signed in, in place of the backend's message, for an error that asks to log in", async () => {
    // The host lists the session's backend signed out, by a label of its own, so the line can only have it from there.
    const signedOut: BackendInfo = { ...claude, label: "Claude Code (work)", status: "signed_out" };
    const core = await open({ "backend.list": () => [signedOut] });
    const login = "Not logged in · Please run /login";
    await core.emit(on(0, { type: "error", code: "authentication_failed", message: login, recoverable: true, action: "log_in" }));
    const transcript = screen.getByRole("region", { name: "Transcript" });
    const line = within(transcript).getByRole("alert");
    expect(line.textContent).toBe("Claude Code (work) wasn't signed in.");
    expect(transcript.textContent).not.toContain(login);
    // Any other error shows the backend's own message, as before.
    await core.emit(on(1, { type: "error", code: "backend_error", message: "Overloaded", recoverable: true }));
    expect(within(transcript).getAllByRole("alert").map((a) => a.textContent)).toEqual(["Claude Code (work) wasn't signed in.", "Overloaded"]);
  });

  // verifies: FLOW-SEND-MESSAGE-R03
  // verifies: FLOW-SEND-MESSAGE-R18
  it("keeps stop shown when Core answers the send before the turn shows, and Enter sends the next message", async () => {
    const core = await open({ "session.send": () => ({ turn: 1 }) });
    // The turn's turn.started never arrives.
    await enter("Fix the build");
    const composer = screen.getByRole("form", { name: "Composer" });
    expect(within(composer).getByRole("button", { name: "Stop" })).toBeTruthy();
    await enter("And the tests");
    expect(core.calls.filter((c) => c.method === "session.send").map((c) => c.params)).toEqual([
      { id: "s2", text: "Fix the build" },
      { id: "s2", text: "And the tests" },
    ]);
    // Cleared once the session accepted it, and stop is still offered.
    expect(message().value).toBe("");
    expect(within(composer).getByRole("button", { name: "Stop" })).toBeTruthy();
  });

  // verifies: FLOW-SEND-MESSAGE-R19
  it("says how many messages wait from the session's tile after a reload, naming none it didn't send", async () => {
    const core = await open({ "session.list": () => running(1) });
    expect(statusText()).toBe("1 message waiting");
    await core.emit(tile({ waiting: 2 }));
    expect(statusText()).toBe("2 messages waiting");
    await core.emit(tile({}));
    expect(statusText()).toBe(null);
  });

  // verifies: FLOW-SEND-MESSAGE-R19
  it("names the one message this window sent while it waits, by its first line, until the backend takes it in", async () => {
    const core = await open({ "session.list": () => running(), "session.send": () => ({}) });
    await core.emit(on(0, { type: "turn.started", turn: 1, trigger: "user" }));
    await enter("\n  Then update   the changelog and the release notes\nThen tag the release");
    await core.emit(tile({ waiting: 1 }));
    // Its first line, whole: the status line cuts it with an ellipsis where the line ends.
    expect(statusText()).toBe("Waiting: Then update the changelog and the release notes");
    // Another window sends one too: two wait, said as a count.
    await core.emit(tile({ waiting: 2 }));
    expect(statusText()).toBe("2 messages waiting");
    // The backend takes both in, in one message: neither is named again.
    await core.emit(on(1, { type: "user.message", origin: "human", text: "Then update the changelog and the release notes" }));
    await core.emit(tile({ waiting: 1 }));
    expect(statusText()).toBe("1 message waiting");
    await core.emit(tile({}));
    expect(statusText()).toBe(null);
  });

  // verifies: FLOW-SEND-MESSAGE-R19
  it("names a message with no words by its first attachment", async () => {
    const shell = fakeShell("D:/code/beta");
    const core = await open(
      {
        "session.list": () => running(),
        "session.send": () => ({}),
        "attachment.inspect": () => ({ path: "D:/code/beta/notes.md", name: "notes.md", kind: "file", size_bytes: 900, lines: 12, copied: false }),
      },
      shell,
    );
    shell.pickFiles.mockImplementation(async () => ["D:/code/beta/notes.md"]);
    await core.emit(on(0, { type: "turn.started", turn: 1, trigger: "user" }));
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add files…" }));
    await settle();
    await enter("");
    await core.emit(tile({ waiting: 1 }));
    expect(statusText()).toBe("Waiting: notes.md");
  });

  // verifies: FLOW-SEND-MESSAGE-R03
  it("offers stop again for a message sent while a stopped turn winds down, which cancels that message", async () => {
    const core = await open({ "session.list": () => running(), "session.interrupt": () => ({}), "session.send": () => new Promise(() => {}) });
    await core.emit(on(0, { type: "turn.started", turn: 1, trigger: "user" }));
    const composer = screen.getByRole("form", { name: "Composer" });
    await act(async () => {
      fireEvent.click(within(composer).getByRole("button", { name: "Stop" }));
    });
    await settle();
    expect(within(composer).getByRole("button", { name: "Stopping…" })).toBeTruthy();
    // A message sent now is on its way: stop cancels it.
    await enter("Do this instead");
    await act(async () => {
      fireEvent.click(within(composer).getByRole("button", { name: "Stop" }));
    });
    await settle();
    expect(core.calls.filter((c) => c.method === "session.interrupt")).toHaveLength(2);
    expect(within(composer).getByRole("button", { name: "Stopping…" })).toBeTruthy();
  });

  // verifies: FLOW-SEND-MESSAGE-R20
  // verifies: FLOW-SEND-MESSAGE-R21
  it("interrupts only the running turn when stop is chosen while a message waits, once until that turn ends", async () => {
    const core = await open({ "session.list": () => running(1), "session.interrupt": () => ({}) });
    await core.emit(on(0, { type: "turn.started", turn: 1, trigger: "user" }));
    const composer = screen.getByRole("form", { name: "Composer" });
    const before = core.calls.length;
    await act(async () => {
      fireEvent.click(within(composer).getByRole("button", { name: "Stop" }));
    });
    await settle();
    // Stop shows it was chosen, and a second choice sends nothing: it would stop the waiting message's turn.
    const chosen = within(composer).getByRole("button", { name: "Stopping…" });
    expect(chosen.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      fireEvent.click(chosen);
    });
    await settle();
    expect(core.calls.slice(before)).toEqual([{ method: "session.interrupt", params: { id: "s2" } }]);
    // The message still waits, and runs next.
    expect(statusText()).toBe("1 message waiting");
    await core.emit(on(1, { type: "turn.completed", turn: 1, outcome: "interrupted", duration_ms: 1, is_error: true }));
    await core.emit(on(2, { type: "user.message", origin: "human", text: "Then update the changelog" }));
    await core.emit(on(3, { type: "turn.started", turn: 2, trigger: "user" }));
    await core.emit(tile({}));
    // The next turn can be stopped in its turn.
    await act(async () => {
      fireEvent.click(within(composer).getByRole("button", { name: "Stop" }));
    });
    await settle();
    expect(core.calls.slice(before).map((c) => c.method)).toEqual(["session.interrupt", "session.interrupt"]);
  });
});

// Attachments under a session and on the new-session screen (FLOW-SEND-MESSAGE-R07, R10, R13, R16, R23).
describe("the attachments App gives the composer", () => {
  const inspected: Record<string, unknown> = {
    "D:/code/beta/notes.md": { path: "D:/code/beta/notes.md", name: "notes.md", kind: "file", size_bytes: 900, lines: 12, copied: false },
    "C:/pics/shot.png": { path: "C:/pics/shot.png", name: "shot.png", kind: "image", size_bytes: 2048, media_type: "image/png", copied: false },
    // In beta's folder by its path, but a junction elsewhere: Core says sending copies it.
    "D:/code/beta/src": { path: "D:/code/beta/src", name: "src", kind: "folder", copied: true },
  };
  const inspect = (params: { host_id: string; path: string; workspace_id?: string }) => {
    // Exactly one of the workspace and the host.
    if ((params.host_id === undefined) === (params.workspace_id === undefined)) throw new Error("name one of workspace or host");
    if (params.host_id !== undefined && params.host_id !== "local") throw new Error("wrong host");
    const info = inspected[params.path] as Record<string, unknown> | undefined;
    if (!info) throw { kind: "rpc", error: { code: -32000, message: "attachment.inspect: missing", data: { kind: "not_found", detail: "This file no longer exists." } } };
    // Without a workspace Core says every file and folder is copied.
    if (params.workspace_id === undefined) return { ...info, copied: info.kind !== "image" };
    return info;
  };
  const choose = async (name: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    fireEvent.click(screen.getByRole("menuitem", { name }));
    await settle();
  };
  const shown = () => Array.from(document.querySelectorAll(".composer-attachment")).map((li) => li.textContent);

  // verifies: FLOW-SEND-MESSAGE-R07
  // verifies: FLOW-SEND-MESSAGE-R13
  it("opens the system's dialog for each choice, reads only the paths picked, and sends them with the message", async () => {
    const shell = fakeShell("D:/code/beta/src");
    shell.pickFiles.mockImplementation(async (images: boolean) => (images ? ["C:/pics/shot.png"] : ["D:/code/beta/notes.md"]));
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }), "session.send": () => ({ turn: 1 }), "attachment.inspect": inspect });
    render(createElement(App, { client: core.client, shell }));
    await settle();
    await settle();
    await choose("Add files…");
    await choose("Add images…");
    await choose("Add a folder…");
    expect(shell.pickFiles.mock.calls).toEqual([[false], [true]]);
    expect(shell.pickFolder).toHaveBeenCalledTimes(1);
    expect(core.calls.filter((c) => c.method === "attachment.inspect").map((c) => c.params)).toEqual([
      { path: "D:/code/beta/notes.md", workspace_id: "w-beta" },
      { path: "C:/pics/shot.png", workspace_id: "w-beta" },
      { path: "D:/code/beta/src", workspace_id: "w-beta" },
    ]);
    // R17: the note follows what Core says for the session's workspace; an image goes inline.
    expect(shown()).toEqual(["notes.md12 lines", "shot.png2 KB", "srcFolderWill be copied into the workspace's .ersa folder"]);
    fireEvent.change(words(), { target: { value: "Look" } });
    await act(async () => {
      fireEvent.keyDown(words(), { key: "Enter" });
    });
    await settle();
    expect(paramsOf(core, "session.send")).toEqual({
      id: "s2",
      text: "Look",
      attachments: [
        { kind: "file", path: "D:/code/beta/notes.md" },
        { kind: "image", path: "C:/pics/shot.png" },
        { kind: "folder", path: "D:/code/beta/src" },
      ],
    });
  });

  // verifies: FLOW-SEND-MESSAGE-R10
  it("attaches a path Core can't read marked with why, holding the message, and a canceled dialog attaches nothing", async () => {
    const shell = fakeShell();
    shell.pickFiles.mockResolvedValueOnce([]).mockResolvedValueOnce(["D:/code/beta/gone.md"]);
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }), "attachment.inspect": inspect });
    render(createElement(App, { client: core.client, shell }));
    await settle();
    await settle();
    await choose("Add files…");
    expect(shown()).toEqual([]);
    await choose("Add files…");
    expect(shown()).toEqual(["gone.mdThis file no longer exists."]);
    fireEvent.change(words(), { target: { value: "Look" } });
    fireEvent.keyDown(words(), { key: "Enter" });
    await settle();
    expect(methods(core)).not.toContain("session.send");
  });

  // verifies: FLOW-SEND-MESSAGE-R23
  it("says a file or folder dialog that fails to open is not a cancel, logs why, and clears it on the next attach", async () => {
    const shell = fakeShell();
    const broken = new Error("dialog plugin: permission denied");
    shell.pickFiles.mockRejectedValueOnce(broken).mockResolvedValueOnce([]);
    shell.pickFolder.mockRejectedValueOnce(broken);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }), "attachment.inspect": inspect });
    render(createElement(App, { client: core.client, shell }));
    await settle();
    await settle();
    const line = () => document.querySelector(".composer-status-line");
    await choose("Add files…");
    expect(shown()).toEqual([]);
    expect(line()?.getAttribute("role")).toBe("alert");
    expect(line()?.textContent).toBe("Ersa couldn't open the dialog to add attachments. Try again.");
    expect(line()?.querySelector('.glyph[data-tone="danger"]')).not.toBeNull();
    expect(logged).toHaveBeenCalledWith(broken);
    // A dialog that opens and is canceled clears it.
    await choose("Add files…");
    expect(line()).toBeNull();
    await choose("Add a folder…");
    expect(line()?.textContent).toBe("Ersa couldn't open the dialog to add attachments. Try again.");
    expect(methods(core)).not.toContain("attachment.inspect");
    logged.mockRestore();
  });

  // verifies: FLOW-SEND-MESSAGE-R10
  // verifies: PROTO-CORE-API-R44
  it("shows a folder Core refuses, as one holding the workspace, as that attachment's refusal and nothing else", async () => {
    const shell = fakeShell("D:/code");
    const holds = { kind: "rpc", error: { code: -32000, message: "attachment.inspect: D:/code holds the session's workspace", data: { kind: "attachment_refused" } } };
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }), "attachment.inspect": () => Promise.reject(holds) });
    render(createElement(App, { client: core.client, shell }));
    await settle();
    await settle();
    await choose("Add a folder…");
    expect(shown()).toEqual(["codeD:/code holds the session's workspace"]);
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual(["D:/code holds the session's workspace"]);
    expect(document.querySelector(".composer-status-line")).toBeNull();
  });

  // verifies: FLOW-SEND-MESSAGE-R08
  // verifies: FLOW-SEND-MESSAGE-R13
  it("reads the files dropped on the box as the dialog's, for the session's workspace, and attaches them", async () => {
    const shell = fakeShell();
    let emit: (event: DragDrop) => void = () => {};
    shell.onDragDrop.mockImplementation((handler) => ((emit = handler), () => {}));
    vi.spyOn(HTMLFormElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 100, right: 400, bottom: 200 } as DOMRect);
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }), "attachment.inspect": inspect });
    render(createElement(App, { client: core.client, shell }));
    await settle();
    await settle();
    act(() => emit({ type: "over", x: 10, y: 150 }));
    expect(screen.getByRole("form", { name: "Composer" }).hasAttribute("data-drag-over")).toBe(true);
    act(() => emit({ type: "drop", x: 10, y: 150, paths: ["D:/code/beta/notes.md", "D:/code/beta/src"] }));
    await settle();
    expect(core.calls.filter((c) => c.method === "attachment.inspect").map((c) => c.params)).toEqual([
      { path: "D:/code/beta/notes.md", workspace_id: "w-beta" },
      { path: "D:/code/beta/src", workspace_id: "w-beta" },
    ]);
    expect(shown()).toEqual(["notes.md12 lines", "srcFolderWill be copied into the workspace's .ersa folder"]);
    vi.restoreAllMocks();
  });

  // verifies: FLOW-SEND-MESSAGE-R08
  it("takes files dropped on the new-session screen's box, read on its host for a new workspace", async () => {
    const shell = fakeShell();
    let emit: (event: DragDrop) => void = () => {};
    shell.onDragDrop.mockImplementation((handler) => ((emit = handler), () => {}));
    vi.spyOn(HTMLFormElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 100, right: 400, bottom: 200 } as DOMRect);
    const core = await screenWith([project("alpha")], shell, {
      "attachment.inspect": (params: { path: string }) => ({ path: params.path, name: "notes.md", kind: "file", size_bytes: 9, lines: 1, copied: true }),
    });
    // The Worktree box starts checked: a new workspace.
    expect((screen.getByRole("checkbox", { name: "Worktree" }) as HTMLInputElement).checked).toBe(true);
    act(() => emit({ type: "drop", x: 10, y: 150, paths: ["D:/code/alpha/notes.md"] }));
    await settle();
    expect(core.calls.filter((c) => c.method === "attachment.inspect").map((c) => c.params)).toEqual([{ host_id: "local", path: "D:/code/alpha/notes.md" }]);
    expect(shown()).toEqual(["notes.md1 lineWill be copied into the workspace's .ersa folder"]);
    vi.restoreAllMocks();
  });

  // verifies: FLOW-SEND-MESSAGE-R29
  it("shows where a session's message is", async () => {
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }), "session.send": () => new Promise(() => {}) });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    fireEvent.change(words(), { target: { value: "Look" } });
    fireEvent.keyDown(words(), { key: "Enter" });
    await settle();
    core.emit({ kind: "notification", method: "session.send_progress", params: { session_id: "s2", phase: "copying", copied_bytes: 1, total_bytes: 2 } });
    expect(document.querySelector(".composer-status-line")?.textContent).toBe("Copying attachments, 50 percent done…");
    core.emit({ kind: "notification", method: "session.send_progress", params: { session_id: "s2", phase: "starting" } });
    expect(document.querySelector(".composer-status-line")?.textContent).toBe("Starting the backend…");
    cleanup();
  });

  // verifies: FLOW-CLEAN-UP-R05
  it("says the session's folder is being put back while the message waits for it, then that the backend is starting", async () => {
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }), "session.send": () => new Promise(() => {}) });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    fireEvent.change(words(), { target: { value: "Go on" } });
    fireEvent.keyDown(words(), { key: "Enter" });
    await settle();
    core.emit({ kind: "notification", method: "session.send_progress", params: { session_id: "s2", phase: "putting_back" } });
    const line = () => document.querySelector(".composer-status-line");
    expect(line()?.textContent).toBe("Putting the session's folder back…");
    // No share to show, so the ring turns, as it does while the backend starts.
    expect(line()?.querySelector(".context-ring[data-turning]")).toBeTruthy();
    core.emit({ kind: "notification", method: "session.send_progress", params: { session_id: "s2", phase: "starting" } });
    expect(line()?.textContent).toBe("Starting the backend…");
  });

  // verifies: FLOW-SEND-MESSAGE-R10
  // verifies: FLOW-SEND-MESSAGE-R25
  // verifies: FLOW-RESUME-SESSION-R39
  it("keeps a message's attachments through a switch, the one Core refused meanwhile marked with why", async () => {
    const shell = fakeShell();
    shell.pickFiles.mockResolvedValue(["D:/code/beta/notes.md"]);
    let refuse: (error: unknown) => void = () => {};
    const core = fakeCore({
      "session.subscribe": () => ({ last_seq: -1 }),
      "attachment.inspect": inspect,
      "session.send": () => new Promise((_, reject) => (refuse = reject)),
    });
    render(createElement(App, { client: core.client, shell }));
    await settle();
    await settle();
    await choose("Add files…");
    fireEvent.change(words(), { target: { value: "Look" } });
    await act(async () => {
      fireEvent.keyDown(words(), { key: "Enter" });
    });
    await settle();
    fireEvent.click(document.querySelector('[data-session-id="s1"] .session') as HTMLElement);
    await settle();
    expect(shown()).toEqual([]);
    await act(async () => refuse({ kind: "rpc", error: { code: -32000, message: "session.send: refused", data: { kind: "attachment_refused", detail: "This file is too large.", index: 0 } } }));
    await settle();
    fireEvent.click(document.querySelector('[data-session-id="s2"] .session') as HTMLElement);
    await settle();
    await settle();
    expect(words().value).toBe("Look");
    expect(shown()).toEqual(["notes.mdThis file is too large."]);
  });
});

// A new session's first message with attachments (FLOW-SEND-MESSAGE-R10, R13 to R15).
describe("the attachments of a new session's first message", () => {
  const notes = { path: "D:/code/alpha/notes.md", name: "notes.md", kind: "file", size_bytes: 900, lines: 12, copied: true };
  const start = (send: () => unknown) => {
    // Core lists the session once it is created, alive and idle.
    let created = false;
    const made = { ...session("s-new", "alpha", "2026-11-03T09:00:00Z"), workspace_id: "w-new", state: "idle" as const };
    return {
      // Judged against the project's root workspace: inside it.
      "attachment.inspect": (params: { workspace_id?: string }) => (params.workspace_id === "w-alpha" ? { ...notes, copied: false } : notes),
      "workspace.create": (params: { project_id: string }) => ({ ...root(params.project_id), id: "w-new", kind: "isolated", path: "D:/ws/alpha-1", vcs_ref: "ersa/new" }),
      "session.create": () => ((created = true), made),
      "session.subscribe": () => ({ last_seq: -1 }),
      "settings.set": () => ({}),
      "session.send": send,
      "session.list": () => (created ? [made] : []),
    };
  };
  const attachNotes = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Attach", exact: true } as never));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add files…" }));
    await settle();
  };
  const shown = () => Array.from(document.querySelectorAll(".composer-attachment")).map((li) => li.textContent);
  const sendIt = async () => {
    // Started in a new workspace, which the first message makes: the Worktree box as it starts, checked.
    expect((screen.getByRole("checkbox", { name: "Worktree" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(words(), { target: { value: "Look" } });
    fireEvent.keyDown(words(), { key: "Enter" });
    await settle();
    await settle();
    await settle();
  };
  const shellWith = () => {
    const shell = fakeShell();
    shell.pickFiles.mockResolvedValue(["D:/code/alpha/notes.md"]);
    return shell;
  };

  // verifies: FLOW-SEND-MESSAGE-R17
  it("asks Core about the project folder's workspace when it is chosen, and about none for a new workspace", async () => {
    const core = await screenWith([project("alpha")], shellWith(), start(() => ({ turn: 1 })));
    // The Worktree box: unchecked, the project folder; checked, a new workspace.
    const worktree = () => screen.getByRole("checkbox", { name: "Worktree" });
    fireEvent.click(worktree());
    await attachNotes();
    expect(shown()).toEqual(["notes.md12 lines"]);
    // Choosing a new workspace after: judged for another, it is taken to be copied.
    fireEvent.click(worktree());
    expect(shown()).toEqual(["notes.md12 linesWill be copied into the workspace's .ersa folder"]);
    fireEvent.click(screen.getByRole("button", { name: "Remove notes.md" }));
    await attachNotes();
    expect(shown()).toEqual(["notes.md12 linesWill be copied into the workspace's .ersa folder"]);
    expect(core.calls.filter((c) => c.method === "attachment.inspect").map((c) => c.params)).toEqual([
      { path: "D:/code/alpha/notes.md", workspace_id: "w-alpha" },
      { host_id: "local", path: "D:/code/alpha/notes.md" },
    ]);
  });

  // verifies: FLOW-SEND-MESSAGE-R13
  it("sends them with the first message", async () => {
    const core = await screenWith([project("alpha")], shellWith(), start(() => ({ turn: 1 })));
    await attachNotes();
    await sendIt();
    expect(paramsOf(core, "session.send")).toEqual({ id: "s-new", text: "Look", attachments: [{ kind: "file", path: "D:/code/alpha/notes.md" }] });
  });

  // verifies: FLOW-SEND-MESSAGE-R10
  it("opens the session with the message given back, the refused attachment marked and its reason said once", async () => {
    const refused = { kind: "rpc", error: { code: -32000, message: "session.send: refused", data: { kind: "attachment_refused", detail: "This file is too large.", index: 0 } } };
    await screenWith([project("alpha")], shellWith(), start(() => Promise.reject(refused)));
    await attachNotes();
    await sendIt();
    expect(screen.queryByRole("region", { name: "New session" })).toBeNull();
    expect(words().value).toBe("Look");
    expect(shown()).toEqual(["notes.mdThis file is too large."]);
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual(["This file is too large."]);
  });

  // verifies: FLOW-SEND-MESSAGE-R25
  it("keeps a refused first message, its attachment marked and the reason, through the new-session screen and back", async () => {
    const refused = { kind: "rpc", error: { code: -32000, message: "session.send: refused", data: { kind: "attachment_refused", detail: "This file is too large.", index: 0 } } };
    await screenWith([project("alpha")], shellWith(), start(() => Promise.reject(refused)));
    await attachNotes();
    await sendIt();
    fireEvent.click(within(screen.getByRole("navigation", { name: "Rail" })).getByRole("button", { name: "New session" }));
    await settle();
    expect(shown()).toEqual([]);
    fireEvent.click(document.querySelector('[data-session-id="s-new"] .session') as HTMLElement);
    await settle();
    await settle();
    expect(words().value).toBe("Look");
    expect(shown()).toEqual(["notes.mdThis file is too large."]);
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual(["This file is too large."]);
  });

  // verifies: FLOW-SEND-MESSAGE-R25
  it("keeps a refused first message's reason through a switch and back", async () => {
    const refused = { kind: "rpc", error: { code: -32000, message: "session.send: the backend could not be started: it exited", data: { kind: "invalid_state" } } };
    await screenWith([project("alpha")], shellWith(), start(() => Promise.reject(refused)));
    await sendIt();
    expect(document.querySelector(".composer-status-line")?.textContent).toBe("the backend could not be started: it exited");
    fireEvent.click(within(screen.getByRole("navigation", { name: "Rail" })).getByRole("button", { name: "New session" }));
    await settle();
    fireEvent.click(document.querySelector('[data-session-id="s-new"] .session') as HTMLElement);
    await settle();
    await settle();
    expect(words().value).toBe("Look");
    expect(document.querySelector(".composer-status-line")?.textContent).toBe("the backend could not be started: it exited");
  });

  // verifies: FLOW-SEND-MESSAGE-R25
  it("keeps a refused first message and its reason through a page and back", async () => {
    const refused = { kind: "rpc", error: { code: -32000, message: "session.send: the backend could not be started: it exited", data: { kind: "invalid_state" } } };
    await screenWith([project("alpha")], shellWith(), start(() => Promise.reject(refused)));
    await sendIt();
    fireEvent.click(within(screen.getByRole("navigation", { name: "Rail" })).getByRole("button", { name: "Arrange sessions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "View all" }));
    await settle();
    fireEvent.click(document.querySelector('[data-session-id="s-new"] .session') as HTMLElement);
    await settle();
    await settle();
    expect(words().value).toBe("Look");
    expect(document.querySelector(".composer-status-line")?.textContent).toBe("the backend could not be started: it exited");
  });

  // verifies: FLOW-NEW-SESSION-R58
  it("opens the session with why, and not the message, when the backend already has the first message", async () => {
    const internal = { kind: "rpc", error: { code: -32603, message: "session.send: the turn was not projected", data: { kind: "internal" } } };
    await screenWith([project("alpha")], shellWith(), start(() => Promise.reject(internal)));
    await attachNotes();
    await sendIt();
    expect(screen.queryByRole("region", { name: "New session" })).toBeNull();
    expect(words().value).toBe("");
    expect(shown()).toEqual([]);
    expect(document.querySelector(".composer-status-line")?.textContent).toContain("the turn was not projected");
    // The status line says why; the start row does not say the session is starting meanwhile (FLOW-NEW-SESSION-R58).
    expect(document.querySelector(".transcript-start-row")).toBeNull();
  });

  // verifies: FLOW-SEND-MESSAGE-R15
  it("opens the session saying Ersa can't tell whether the first message arrived, the message kept", async () => {
    const lost = { kind: "unavailable", message: "Ersa got no answer in time.", sent: true };
    await screenWith([project("alpha")], shellWith(), start(() => Promise.reject(lost)));
    await attachNotes();
    await sendIt();
    expect(screen.queryByRole("region", { name: "New session" })).toBeNull();
    expect(document.querySelector(".composer-status-line")?.textContent).toBe("Ersa can't tell whether your message reached the agent. If it did, the transcript shows it.");
    expect(words().value).toBe("Look");
    expect(shown()).toEqual(["notes.md12 linesWill be copied into the workspace's .ersa folder"]);
  });
});

describe("reading the paths picked", () => {
  // verifies: FLOW-SEND-MESSAGE-R13
  it("asks Core about at most 8 at once, queuing the rest, and attaches them all in the order picked", async () => {
    const shell = fakeShell();
    const picked = Array.from({ length: 10 }, (_, i) => `D:/code/beta/f${i}.md`);
    shell.pickFiles.mockResolvedValue(picked);
    const answers: (() => void)[] = [];
    const core = fakeCore({
      "session.subscribe": () => ({ last_seq: -1 }),
      "attachment.inspect": (params: { path: string }) =>
        new Promise((r) => answers.push(() => r({ path: params.path, name: params.path.slice(-6), kind: "file", size_bytes: 1 }))),
    });
    const inspects = () => core.calls.filter((c) => c.method === "attachment.inspect").length;
    render(createElement(App, { client: core.client, shell }));
    await settle();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Attach", exact: true } as never));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add files…" }));
    await settle();
    expect(inspects()).toBe(8);
    // One answered, the next queued one goes.
    answers[0]?.();
    await settle();
    expect(inspects()).toBe(9);
    // Answered out of order, they still attach in the order picked.
    for (const answer of answers.slice(1).reverse()) answer();
    await settle();
    answers[9]?.();
    await settle();
    expect(inspects()).toBe(10);
    expect(Array.from(document.querySelectorAll(".attachment-name")).map((n) => n.textContent)).toEqual(picked.map((p) => p.slice(-6)));
  });
});

// A send Core refuses, on the composer's status line (PROTO-CORE-API, Errors).
describe("a refused send App's composer says", () => {
  const refuseWith = (message: string, reason?: string) => () =>
    Promise.reject({ kind: "rpc", error: { code: -32000, message, data: { kind: "invalid_state", ...(reason ? { reason } : {}) } } });

  async function sendRefused(send: () => Promise<never>) {
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }), "session.send": send });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    fireEvent.change(words(), { target: { value: "Fix the build" } });
    await act(async () => {
      fireEvent.keyDown(words(), { key: "Enter" });
    });
    await settle();
    return document.querySelector(".composer-status-line")?.textContent;
  }

  // verifies: PROTO-CORE-API-R80
  it("says a refusal with a reason in the catalog's words, not Core's message", async () => {
    const line = await sendRefused(refuseWith("session.send: another connection is sending to session s2", "send_in_progress"));
    expect(line).toBe("A message is already on its way to this session from another window. Try again once it's sent.");
  });

  // verifies: PROTO-CORE-API-R80
  it("says the session's folder is gone in the catalog's words, and keeps the session and the message", async () => {
    const line = await sendRefused(refuseWith("session.send: the session's folder D:\gone no longer exists", "folder_gone"));
    expect(line).toBe("This session's folder no longer exists. Put the folder back, then try again.");
    expect(words().value).toBe("Fix the build");
    expect(screen.getByRole("navigation", { name: "Rail" }).querySelectorAll(".session").length).toBe(sessions.length);
  });

  // verifies: PROTO-CORE-API-R80
  it("says why a put-away folder can't come back in the catalog's words, and keeps the message", async () => {
    const gone = await sendRefused(refuseWith("session.send: the branch ersa/fix no longer exists", "branch_gone"));
    expect(gone).toBe("The branch or commit this session's folder had checked out no longer exists, so the folder can't be put back. Start a new session to go on.");
    expect(words().value).toBe("Fix the build");
    cleanup();
    const inUse = await sendRefused(refuseWith("session.send: the branch ersa/fix is checked out in another worktree", "branch_in_use"));
    expect(inUse).toBe("This session's branch is checked out in another folder. Switch that folder to another branch, then try again.");
    expect(words().value).toBe("Fix the build");
  });

  // Core's side of a failed start carrying no reason is PROTO-CORE-API-R88, verified in Core's tests.
  it("says why the backend could not be started, from the adapter, when the refusal has no reason", async () => {
    const line = await sendRefused(refuseWith("session.send: the backend could not be started: Claude Code is not signed in"));
    expect(line).toBe("the backend could not be started: Claude Code is not signed in");
  });
});

// A send that settles while the user is on another session (#796; FLOW-RESUME-SESSION, The backend fails to start):
// coming back, the composer holds what it held, and the reason when the send failed, as if they had stayed.
describe("a send that settles while another session shows", () => {
  const refusal = (message: string, reason?: string) => ({ kind: "rpc", error: { code: -32000, message, data: { kind: "invalid_state", ...(reason ? { reason } : {}) } } });
  const show = async (id: string) => {
    fireEvent.click(document.querySelector(`[data-session-id="${id}"] .session`) as HTMLElement);
    await settle();
    await settle();
  };
  const line = () => document.querySelector(".composer-status-line")?.textContent ?? null;

  /** Writes to the session shown at launch (s2, the newest), sends, and shows s1 before Core answers the send. */
  async function sendAndLeave() {
    let answer: (value: unknown) => void = () => {};
    let refuse: (error: unknown) => void = () => {};
    const core = fakeCore({
      "session.subscribe": () => ({ last_seq: -1 }),
      "session.send": () => new Promise((resolve, reject) => ((answer = resolve), (refuse = reject))),
    });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    fireEvent.change(words(), { target: { value: "Fix the build" } });
    await act(async () => {
      fireEvent.keyDown(words(), { key: "Enter" });
    });
    await settle();
    await show("s1");
    expect(words().value).toBe("");
    return { core, answer: (v: unknown) => act(async () => answer(v)), refuse: (e: unknown) => act(async () => refuse(e)) };
  }

  // verifies: FLOW-SEND-MESSAGE-R05
  // verifies: FLOW-SEND-MESSAGE-R25
  // verifies: FLOW-RESUME-SESSION-R39
  it("keeps a message whose start failed, with the backend's reason, for the session's return", async () => {
    const { refuse } = await sendAndLeave();
    await refuse(refusal("session.send: the backend could not be started: Claude Code is not signed in"));
    await settle();
    expect(line()).toBeNull();
    await show("s2");
    expect(words().value).toBe("Fix the build");
    expect(line()).toBe("the backend could not be started: Claude Code is not signed in");
  });

  // verifies: FLOW-SEND-MESSAGE-R25
  // verifies: FLOW-SEND-MESSAGE-R05
  it("keeps a refused message, with the reason in the catalog's words, for the session's return", async () => {
    const { refuse } = await sendAndLeave();
    await refuse(refusal("session.send: the session's folder D:\gone no longer exists", "folder_gone"));
    await settle();
    await show("s2");
    expect(words().value).toBe("Fix the build");
    expect(line()).toBe("This session's folder no longer exists. Put the folder back, then try again.");
  });

  // verifies: FLOW-SEND-MESSAGE-R25
  // verifies: FLOW-SEND-MESSAGE-R05
  it("does not put back a message Core accepted meanwhile", async () => {
    const { answer } = await sendAndLeave();
    await answer({ turn: 1 });
    await settle();
    await show("s2");
    expect(words().value).toBe("");
    expect(line()).toBeNull();
  });

  // verifies: FLOW-SEND-MESSAGE-R25
  // verifies: FLOW-SEND-MESSAGE-R05
  it("shows a message still on its way on return, and its reason once it fails", async () => {
    const { refuse } = await sendAndLeave();
    await show("s2");
    expect(words().value).toBe("Fix the build");
    // Still on its way, as if the user had stayed: stop is offered in send's place, so it is not sent twice.
    const composer = screen.getByRole("form", { name: "Composer" });
    expect(within(composer).getByRole("button", { name: "Stop" })).toBeTruthy();
    await refuse(refusal("session.send: the backend could not be started: it exited"));
    await settle();
    expect(words().value).toBe("Fix the build");
    expect(line()).toBe("the backend could not be started: it exited");
  });

  // verifies: FLOW-SEND-MESSAGE-R25
  it("shows on return how far a message on its way got while the user was away", async () => {
    const { core } = await sendAndLeave();
    core.emit({ kind: "notification", method: "session.send_progress", params: { session_id: "s2", phase: "starting" } });
    await settle();
    await show("s2");
    expect(line()).toBe("Starting the backend…");
  });

  // verifies: FLOW-SEND-MESSAGE-R25
  // verifies: FLOW-SEND-MESSAGE-R05
  it("clears a message still on its way on return once Core accepts it", async () => {
    const { answer } = await sendAndLeave();
    await show("s2");
    expect(words().value).toBe("Fix the build");
    await answer({ turn: 1 });
    await settle();
    expect(words().value).toBe("");
    expect(line()).toBeNull();
  });

  // verifies: FLOW-SEND-MESSAGE-R15
  // verifies: FLOW-SEND-MESSAGE-R25
  it("keeps a message Ersa can't tell reached the agent, and says so on return", async () => {
    const { refuse } = await sendAndLeave();
    await refuse({ kind: "rpc", error: { code: -32000, message: "session.send: delivery unknown", data: { kind: "delivery_unknown" } } });
    await settle();
    await show("s2");
    expect(words().value).toBe("Fix the build");
    expect(line()).toBe("Ersa can't tell whether your message reached the agent. If it did, the transcript shows it.");
  });

  // verifies: FLOW-SEND-MESSAGE-R25
  it("keeps the words through the new-session screen and back, and the screen has none of them", async () => {
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }) });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    fireEvent.change(words(), { target: { value: "Half a thought" } });
    fireEvent.click(within(screen.getByRole("navigation", { name: "Rail" })).getByRole("button", { name: "New session" }));
    await settle();
    expect(words().value).toBe("");
    await show("s2");
    expect(words().value).toBe("Half a thought");
  });

  // verifies: FLOW-SEND-MESSAGE-R25
  it.each(["View all", "Resume a session", "Settings"])("keeps the words through %s's page and back", async (item) => {
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }) });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    fireEvent.change(words(), { target: { value: "Half a thought" } });
    // View all is the arrange menu's; Resume a session and Settings are the title bar's File menu's.
    if (item === "View all") {
      fireEvent.click(within(screen.getByRole("navigation", { name: "Rail" })).getByRole("button", { name: "Arrange sessions" }));
      fireEvent.click(screen.getByRole("menuitem", { name: item }));
    } else fireEvent.click(titleMenuItem("File", item));
    await settle();
    await settle();
    await show("s2");
    expect(words().value).toBe("Half a thought");
  });

  // verifies: FLOW-SEND-MESSAGE-R23
  // verifies: FLOW-SEND-MESSAGE-R25
  it("does not keep the line saying the attach dialog failed through a switch", async () => {
    const shell = fakeShell();
    shell.pickFiles.mockRejectedValue(new Error("the dialog failed"));
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }) });
    render(createElement(App, { client: core.client, shell }));
    await settle();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add files…" }));
    await settle();
    expect(line()).toBe("Ersa couldn't open the dialog to add attachments. Try again.");
    await show("s1");
    await show("s2");
    expect(line()).toBeNull();
  });

  // verifies: FLOW-SEND-MESSAGE-R23
  // verifies: FLOW-SEND-MESSAGE-R25
  it("does not keep the line saying the attach dialog failed through a page and back", async () => {
    const shell = fakeShell();
    shell.pickFiles.mockRejectedValue(new Error("the dialog failed"));
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }) });
    render(createElement(App, { client: core.client, shell }));
    await settle();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add files…" }));
    await settle();
    expect(line()).toBe("Ersa couldn't open the dialog to add attachments. Try again.");
    fireEvent.click(within(screen.getByRole("navigation", { name: "Rail" })).getByRole("button", { name: "Arrange sessions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "View all" }));
    await settle();
    await show("s2");
    expect(line()).toBeNull();
  });

  // verifies: FLOW-SEND-MESSAGE-R25
  // verifies: FLOW-SEND-MESSAGE-R05
  it("keeps the words written and not sent through a switch, and only for their session", async () => {
    const core = fakeCore({ "session.subscribe": () => ({ last_seq: -1 }) });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    fireEvent.change(words(), { target: { value: "Half a thought" } });
    await show("s1");
    expect(words().value).toBe("");
    await show("s2");
    expect(words().value).toBe("Half a thought");
  });
});

// Withdrawing trust from a project's heading (FLOW-NEW-SESSION-R40, R41), against a fake Core that keeps each project's trust.
describe("withdrawing trust", () => {
  const note = "Claude Code may still trust this folder when you use it outside Ersa.";
  /** The note beneath a project's heading, empty when it says nothing. */
  const noteOf = (name: string) => screen.getByRole("button", { name: `More for ${name}` }).closest("li")?.querySelector(".rail-project-note [role=status]")?.textContent;

  async function withdraw(name: string) {
    fireEvent.click(screen.getByRole("button", { name: `More for ${name}` }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Don't trust" }));
    await settle();
    await settle();
  }

  // verifies: FLOW-NEW-SESSION-R40
  // verifies: FLOW-NEW-SESSION-R41
  it("says beneath the heading that Claude Code may still trust the folder, with no session running, until trusted again", async () => {
    const trusted = new Map(projects.map((p) => [p.id, true]));
    const core = fakeCore({
      "project.list": () => projects.map((p) => ({ ...p, trusted: trusted.get(p.id) ?? true })),
      "project.set_trust": (params: { id: string; trusted: boolean }) => {
        trusted.set(params.id, params.trusted);
        return {};
      },
    });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    expect(noteOf("alpha")).toBe("");

    // Every session is ended, so nothing runs that started trusted.
    await withdraw("alpha");
    expect(core.calls).toContainEqual({ method: "project.set_trust", params: { id: "alpha", trusted: false } });
    expect(noteOf("alpha")).toBe(note);
    expect(noteOf("beta")).toBe("");

    // It stays while the heading is collapsed, and through Core's lists being read again.
    fireEvent.click(screen.getByRole("button", { name: /^alpha/ }));
    core.emit({ kind: "notification", method: "session.changed", params: sessions[0] } as never);
    await settle();
    expect(noteOf("alpha")).toBe(note);

    // Trusted again, it no longer applies.
    fireEvent.click(screen.getByRole("button", { name: "More for alpha" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Trust…" }));
    fireEvent.click(screen.getByRole("button", { name: "Trust" }));
    await settle();
    await settle();
    expect(noteOf("alpha")).toBe("");
  });

  // verifies: FLOW-NEW-SESSION-R41
  it("shows no note for a project that was already untrusted when Ersa started", async () => {
    const core = fakeCore({ "project.list": () => projects.map((p) => ({ ...p, trusted: p.id !== "alpha" })) });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    // Not trusted, as after a withdrawal in an earlier run, but nothing was withdrawn in this one.
    expect(screen.getByRole("button", { name: "More for alpha" }).closest("li")?.textContent).toContain("Not trusted");
    expect(noteOf("alpha")).toBe("");
  });

  // verifies: FLOW-NEW-SESSION-R40
  it("says nothing when Core refuses the withdrawal", async () => {
    const core = fakeCore({
      "project.set_trust": () => {
        throw { kind: "rpc", error: { code: -32602, message: "project.set_trust: no project alpha" } };
      },
    });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    await withdraw("alpha");
    expect(noteOf("alpha")).toBe("");
    expect(screen.getByText("Ersa can't change this project's trust.")).toBeTruthy();
  });
});

// New session at the rail's top while Ersa can't reach Core (docs/design/RAIL.md, The rail; DESIGN.md: an
// unavailable control keeps focus and says why).
describe("New session while Core is away", () => {
  it("keeps keyboard focus, says why it is unavailable, and opens nothing", async () => {
    const rail = () => screen.getByRole("navigation", { name: "Rail" });
    const core = fakeCore();
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    const newSession = () => within(rail()).getByRole("button", { name: "New session" });
    newSession().focus();
    expect(newSession().getAttribute("aria-disabled")).toBeNull();
    core.drop();
    await settle();
    expect(document.activeElement).toBe(newSession());
    expect(newSession().getAttribute("aria-disabled")).toBe("true");
    expect(newSession().hasAttribute("disabled")).toBe(false);
    expect(within(rail()).getByRole("button", { name: "New session", description: "Available once Ersa reaches your sessions" })).toBe(newSession());
    // The newest session stays; choosing New session meanwhile opens no new-session screen.
    fireEvent.click(newSession());
    await settle();
    expect(screen.queryByRole("region", { name: "New session" })).toBeNull();
  });
});

// The model chip on the new-session screen when a listed model stands for the backend's default (FLOW-NEW-SESSION-R46):
// the chip reads that model, the list has no Default row, and a session nobody chose a model for starts with the default.
describe("the default model on the new-session screen", () => {
  const standsIn: BackendInfo = {
    ...claude,
    models: [
      { id: "default", label: "Default (recommended)", default: true, resolved: "claude-opus-5-5" },
      { id: "opus", label: "Opus 5.5", default: false, resolved: "claude-opus-5-5" },
      { id: "sonnet", label: "Sonnet 5.5", default: false, resolved: "claude-sonnet-5-5" },
    ],
  };
  const starting = {
    "backend.list": () => [standsIn],
    "workspace.create": (params: { project_id: string }) => ({ ...root(params.project_id), id: "w-new", kind: "isolated", vcs_ref: "ersa/new" }),
    "session.create": (params: { workspace_id: string }) => ({ ...session("s-new", "alpha", "2026-11-03T09:00:00Z"), workspace_id: params.workspace_id }),
    "session.send": () => ({ turn: 1 }),
  };
  const model = () => screen.getByRole("button", { name: /^Model:/ });
  const send = async () => {
    fireEvent.change(words(), { target: { value: "Fix the build" } });
    fireEvent.keyDown(words(), { key: "Enter" });
    await settle();
    await settle();
  };

  // verifies: FLOW-NEW-SESSION-R46
  it("reads and marks the listed model, lists no Default, and starts with the backend's default choice", async () => {
    const core = await screenWith([project("alpha")], undefined, starting);
    expect(model().getAttribute("aria-label")).toBe("Model: Opus 5.5");
    fireEvent.click(model());
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Opus 5.5", "Sonnet 5.5"]);
    expect(screen.getByRole("option", { selected: true }).textContent).toBe("Opus 5.5");
    // Choosing the marked row changes nothing: the session still starts with the default.
    fireEvent.click(screen.getByRole("option", { name: "Opus 5.5" }));
    await send();
    expect(paramsOf(core, "session.create")).toMatchObject({ model: "default" });
  });

  // verifies: FLOW-NEW-SESSION-R46
  it("starts with the row's own choice when another row is chosen", async () => {
    const core = await screenWith([project("alpha")], undefined, starting);
    fireEvent.click(model());
    fireEvent.click(screen.getByRole("option", { name: "Sonnet 5.5" }));
    expect(model().getAttribute("aria-label")).toBe("Model: Sonnet 5.5");
    await send();
    expect(paramsOf(core, "session.create")).toMatchObject({ model: "sonnet" });
  });

  // verifies: PROTO-CORE-API-R204
  // verifies: FLOW-NEW-SESSION-R33
  it("names the model and permission mode the backend reports once the session has started", async () => {
    const started = { ...session("s-new", "alpha", "2026-11-03T09:00:00Z"), workspace_id: "w-new", model: "default", model_request: "default", permission_mode: "default" };
    let listed: Session[] = [];
    const core = await screenWith([project("alpha")], undefined, {
      ...starting,
      "backend.list": () => [{ ...standsIn, permission_modes: [...claude.permission_modes, { id: "plan", label: "Plan", default: false }] }],
      "session.create": () => ((listed = [started]), started),
      "session.list": () => listed,
    });
    await send();
    const mode = () => screen.getByRole("button", { name: /^Permission mode:/ }).getAttribute("aria-label");
    // Listed as it started, before the backend said what it runs on: Core's own request.
    expect([model().getAttribute("aria-label"), mode()]).toEqual(["Model: Opus 5.5", "Permission mode: Manual"]);
    const params = { session_id: "s-new", tile: started.tile, created_at: started.created_at, model: "claude-sonnet-5-5", permission_mode: "plan" };
    await act(async () => core.emit({ kind: "notification", method: "session.tile", params }));
    expect([model().getAttribute("aria-label"), mode()]).toEqual(["Model: Sonnet 5.5", "Permission mode: Plan"]);
  });
});

describe("a message from another session", () => {
  const from = (seq: number, peer: object): CoreEvent =>
    ({
      kind: "notification",
      method: "session.event",
      params: {
        event: { v: EVENT_VERSION, session_id: "s2", seq, ts: "2026-12-30T09:00:00Z", source: { backend: "claude-code", backend_version: "2.1.330", input: "live" }, event: { type: "user.message", origin: "peer_session", text: "Done.", peer } },
      },
    }) as CoreEvent;
  const opener = (name: string) => screen.queryByRole("button", { name: `Open ${name}` });
  const shown = async (listed = sessions) => {
    const core = fakeCore({ "session.list": () => listed, "session.subscribe": () => ({ view: "v1", last_seq: -1 }), "session.unsubscribe": () => ({}) });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    return core;
  };

  // verifies: FLOW-CO-WORK-R04
  it("opens the session that sent it from its header, with focus on that session's composer", async () => {
    const core = await shown();
    await core.emit(from(0, { address: "uds:a", name: "planner", session_id: "s1" }));
    opener("planner")!.focus();
    fireEvent.click(opener("planner")!);
    await settle();
    await settle();
    expect(document.querySelector('.session[aria-current="true"]')?.closest("[data-session-id]")?.getAttribute("data-session-id")).toBe("s1");
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
  });

  // verifies: FLOW-CO-WORK-R04
  it("opens an archived session too, which has no composer, with focus in the rail", async () => {
    const core = await shown(sessions.map((s) => (s.id === "s1" ? { ...s, archived: true } : s)));
    await core.emit(from(0, { address: "uds:a", name: "planner", session_id: "s1" }));
    opener("planner")!.focus();
    fireEvent.click(opener("planner")!);
    await settle();
    await settle();
    expect(opener("planner")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    expect(screen.getByRole("navigation", { name: "Rail" }).contains(document.activeElement)).toBe(true);
  });

  // verifies: FLOW-CO-WORK-R04
  it("only says who sent it when the window lists no such session, or Core knows none", async () => {
    const core = await shown();
    await core.emit(from(0, { address: "uds:b", name: "deleted", session_id: "s9" }));
    await core.emit(from(1, { address: "uds:c", name: "elsewhere" }));
    expect([opener("deleted"), opener("elsewhere")]).toEqual([null, null]);
    expect(screen.getByRole("group", { name: "Message from deleted" }).textContent).toContain("From deleted");
    expect(screen.getByRole("group", { name: "Message from elsewhere" }).textContent).toContain("From elsewhere");
  });

  // verifies: FLOW-CO-WORK-R04
  it("keeps its header, unavailable and still holding focus, while Ersa can't reach Core", async () => {
    const core = await shown();
    await core.emit(from(0, { address: "uds:a", name: "planner", session_id: "s1" }));
    opener("planner")!.focus();
    core.drop();
    await settle();
    expect(document.activeElement).toBe(opener("planner"));
    expect(opener("planner")!.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(opener("planner")!);
    await settle();
    expect(opener("planner")).not.toBeNull();
  });
});

// A session chosen again (FLOW-READ-TRANSCRIPT-R18): App keeps what it showed of each session, and its follower starts
// from it.
describe("a session chosen again", () => {
  const on = (seq: number, text: string): CoreEvent =>
    ({
      kind: "notification",
      method: "session.event",
      params: {
        event: { v: EVENT_VERSION, session_id: "s2", seq, ts: "2026-11-14T09:00:00Z", source: { backend: "claude-code", backend_version: "2.1.302", input: "live" }, event: { type: "user.message", origin: "human", text } },
      },
    }) as CoreEvent;
  const choose = async (id: string) => {
    fireEvent.click(document.querySelector(`[data-session-id="${id}"] .session`) as HTMLElement);
    await settle();
  };

  // verifies: FLOW-READ-TRANSCRIPT-R18
  it("shows what the window last showed before Core answers, and subscribes from after its last event", async () => {
    // Core answers every subscribe but s2's third, which stays unanswered: what shows then is what the window kept.
    let s2Subscribes = 0;
    const subscribe = (params: { id: string }) => (params.id === "s2" && ++s2Subscribes === 2 ? new Promise(() => {}) : { view: "v1", last_seq: params.id === "s2" ? 1 : -1 });
    const core = fakeCore({ "session.subscribe": subscribe, "session.unsubscribe": () => ({}) });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    await core.emit(on(0, "Fix the build"));
    await core.emit(on(1, "And the tests"));
    const transcript = () => screen.getByRole("region", { name: "Transcript" });
    const said = () => within(transcript()).getAllByRole("group", { name: "You" }).map((g) => g.textContent);
    expect(said()).toEqual(["Fix the build", "And the tests"]);
    await choose("s1");
    expect(within(transcript()).queryAllByRole("group", { name: "You" })).toEqual([]);
    await choose("s2");
    expect(said()).toEqual(["Fix the build", "And the tests"]);
    expect(core.calls.filter((c) => c.method === "session.subscribe").map((c) => c.params)).toEqual([
      { id: "s2", from_seq: 0 },
      { id: "s1", from_seq: 0 },
      { id: "s2", from_seq: 2 },
    ]);
  });

  // verifies: FLOW-READ-TRANSCRIPT-R18
  // verifies: FLOW-READ-TRANSCRIPT-R19
  it("takes the events afresh when Core answers the session chosen again with another view", async () => {
    // Core rebuilt s2's view while s1 was shown: the new view holds more events than the window kept, so only its
    // name says they are not the same events.
    let s2Subscribes = 0;
    const subscribe = (params: { id: string }) => {
      if (params.id !== "s2") return { view: "v1", last_seq: -1 };
      return ++s2Subscribes === 1 ? { view: "v1", last_seq: 1 } : { view: "v2", last_seq: 5 };
    };
    const core = fakeCore({ "session.subscribe": subscribe, "session.unsubscribe": () => ({}) });
    render(createElement(App, { client: core.client }));
    await settle();
    await settle();
    await core.emit(on(0, "Fix the build"));
    await core.emit(on(1, "And the tests"));
    await choose("s1");
    await choose("s2");
    await settle();
    expect(core.calls.filter((c) => c.method === "session.subscribe").map((c) => c.params)).toEqual([
      { id: "s2", from_seq: 0 },
      { id: "s1", from_seq: 0 },
      { id: "s2", from_seq: 2 },
      { id: "s2", from_seq: 0 },
    ]);
    // What the window kept shows until the new view's events are all in, then they show in one change (R19).
    const said = () => within(screen.getByRole("region", { name: "Transcript" })).queryAllByRole("group", { name: "You" }).map((g) => g.textContent);
    expect(said()).toEqual(["Fix the build", "And the tests"]);
    for (let seq = 0; seq < 5; seq += 1) await core.emit(on(seq, `Rebuilt ${seq}`));
    expect(said()).toEqual(["Fix the build", "And the tests"]);
    await core.emit(on(5, "Rebuilt 5"));
    expect(said()).toEqual(["Rebuilt 0", "Rebuilt 1", "Rebuilt 2", "Rebuilt 3", "Rebuilt 4", "Rebuilt 5"]);
  });
});

// The quit question leaves the way it came (#101; DESIGN.md, Motion: Exit): back down toward the rail's foot over
// motion-quick, with focus already back where it was.
describe("the quit question as it closes", () => {
  beforeEach(() => {
    document.documentElement.style.setProperty("--motion-quick", "120ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    document.documentElement.style.setProperty("--space-xs", "4px");
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });
  const card = () => document.querySelector<HTMLElement>(".quit-question");
  const cancelButton = () => within(card()!).getByRole("button", { name: "Cancel", hidden: true });
  const open = async (reduce = false) => {
    motionSetting(reduce);
    const runs = fakeAnimations();
    let quitRequested = () => {};
    const shell = {
      ...fakeShell(),
      onQuitRequested: (handler: () => void) => {
        quitRequested = handler;
        return () => {};
      },
    };
    // A session running when Quit is chosen, so the window asks first (FLOW-CLOSE-AND-QUIT-R04).
    const running: Session = { ...session("s1", "alpha", "2026-11-01T00:00:00Z"), state: "running", tile: { state: "running", pending: [] } };
    let lists = 0;
    await screenWith([project("alpha")], shell, { "session.list": () => (lists++ === 0 ? [] : [running]) });
    act(() => words().focus());
    const ask = async () => {
      await act(async () => quitRequested());
      await settle();
    };
    await ask();
    return { ask, exits: () => runs.filter((r) => r.el.classList.contains("quit-question")) };
  };

  it("stays, out of reach, sliding back down as it fades, then goes; focus is back at once", async () => {
    const { exits } = await open();
    expect(document.activeElement).toBe(cancelButton());
    fireEvent.click(cancelButton());
    expect(document.activeElement).toBe(words());
    expect([card()?.hasAttribute("inert"), card()?.getAttribute("aria-hidden")]).toEqual([true, "true"]);
    expect(card()?.textContent).toContain(t("quit.busyDetail", { count: 1, number: "1" }));
    expect(exits().map((r) => [r.keyframes, r.options])).toEqual([
      [
        [{ opacity: 0, translate: "0 4px" }, { opacity: 1, translate: "0 0" }],
        { duration: 120, easing: "ease-out", direction: "reverse", fill: "forwards" },
      ],
    ]);
    await act(async () => {
      exits()[0]!.animation.finish();
      await ended();
    });
    expect(card()).toBeNull();
  });

  it("asked again part-way, turns around with focus on Cancel, and gives it back again", async () => {
    const { ask, exits } = await open();
    fireEvent.click(cancelButton());
    const leaving = card();
    await ask();
    expect(document.querySelectorAll(".quit-question")).toHaveLength(1);
    expect(card()).toBe(leaving);
    expect(exits()[0]!.playbackRate).toBe(-1);
    expect(card()?.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(cancelButton());
    fireEvent.click(cancelButton());
    expect(document.activeElement).toBe(words());
  });

  it("goes at once with reduced motion", async () => {
    await open(true);
    fireEvent.click(cancelButton());
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(words());
  });
});

// The first send from the new-session screen (FLOW-NEW-SESSION-R57 to R59; docs/design/COMPOSER.md, The first send):
// at the press the message leaves the box for the transcript area, with the start row beneath it saying where the
// start is; the box keeps focus and takes typing, and what it holds goes on to the session's composer.
describe("what the box holds as a new session's first send hands over to the session", () => {
  const alphaRoot = { ...project("alpha"), vcs: "none" as const };
  const made = { ...session("s-new", "alpha", "2026-11-03T09:00:00Z"), state: "idle" as const };
  /** A start Core holds until `create()` answers it; `create` refused when `refuse` is given. */
  async function heldStart(send: () => unknown = () => ({ turn: 1 }), more: Record<string, (params: never) => unknown> = {}, refuse?: string) {
    let create = () => {};
    const created = new Promise<void>((done) => (create = done));
    let listed = false;
    const core = await screenWith([alphaRoot], undefined, {
      "session.create": () =>
        created.then(() => {
          if (refuse !== undefined) throw refusal(refuse);
          listed = true;
          return made;
        }),
      "session.list": () => (listed ? [made] : []),
      "session.send": send,
      "session.stop": () => ({}),
      "session.remove": () => ({}),
      ...more,
    });
    return { core, create: () => act(async () => create()) };
  }
  const shownTranscript = () => document.querySelector(".transcript");
  const refusal = (message: string) => ({ kind: "rpc", error: { code: -32000, message, data: { kind: "invalid_state" } } });
  /** The first message standing above the screen's composer, and its start row. */
  const sentOnScreen = () => document.querySelector(".new-session-sent .transcript-user");
  const startRow = () => document.querySelector(".transcript-start-room:not([data-leaving]) .transcript-start-row");
  const send = async (text: string) => {
    words().focus();
    fireEvent.change(words(), { target: { value: text } });
    fireEvent.keyDown(words(), { key: "Enter" });
    await settle();
  };
  const event = (seq: number, inner: Envelope["event"]): CoreEvent =>
    ({
      kind: "notification",
      method: "session.event",
      params: {
        event: { v: EVENT_VERSION, session_id: "s-new", seq, ts: "2026-11-14T09:00:00Z", source: { backend: "claude-code", backend_version: "2.1.302", input: "live" }, event: inner },
      },
    }) as CoreEvent;

  // verifies: FLOW-NEW-SESSION-R57
  it("takes the message out of the box at the press, as a sent message above the composer, the box empty and taking typing", async () => {
    await heldStart();
    await send("Fix it");
    // Still starting: the message stands as a sent message, fading in, and the box is empty with focus.
    expect(sentOnScreen()?.textContent).toBe("Fix it");
    expect(sentOnScreen()?.getAttribute("aria-label")).toBe("You");
    expect(sentOnScreen()?.hasAttribute("data-arrived")).toBe(true);
    expect(words().closest(".new-session")).not.toBeNull();
    expect(words().value).toBe("");
    expect(document.activeElement).toBe(words());
    fireEvent.change(words(), { target: { value: "and the tests" } });
    expect(words().value).toBe("and the tests");
    // The message is not in the box too.
    expect(words().value).not.toContain("Fix it");
  });

  // verifies: FLOW-NEW-SESSION-R58
  // verifies: FLOW-SEND-MESSAGE-R29
  it("says where the start is in the start row, Creating worktree then Starting session, and nothing of it in the status line", async () => {
    let make: (w: Workspace) => void = () => {};
    const isolated = { ...root("alpha"), id: "w-new", kind: "isolated" as const, vcs_ref: "ersa/new" };
    const core = await screenWith([project("alpha")], undefined, {
      "workspace.create": () => new Promise((done) => (make = done)),
      "session.create": () => session("s-new", "alpha", "2026-11-03T09:00:00Z"),
      "session.send": () => new Promise(() => {}),
    });
    await send("Fix it");
    expect(startRow()?.textContent).toBe("Creating worktree…");
    expect(startRow()?.getAttribute("role")).toBe("status");
    // The status line says nothing of the start, and stop is offered.
    expect(document.querySelector(".new-session .composer-status-line")).toBeNull();
    expect(within(screen.getByRole("form", { name: "Composer" })).getByRole("button", { name: "Stop" })).toBeTruthy();
    await act(async () => make(isolated));
    await settle();
    expect(startRow()?.textContent).toBe("Starting session…");
    // Core reports the attachments' copy: the start row says how far, in the status line's words, not the status line.
    await core.emit({ kind: "notification", method: "session.send_progress", params: { session_id: "s-new", phase: "copying", copied_bytes: 1, total_bytes: 2 } });
    expect(startRow()?.textContent).toBe("Copying attachments, 50 percent done…");
    await core.emit({ kind: "notification", method: "session.send_progress", params: { session_id: "s-new", phase: "copying", copied_bytes: 3, total_bytes: 4 } });
    expect(startRow()?.textContent).toBe("Copying attachments, 75 percent done…");
    await core.emit({ kind: "notification", method: "session.send_progress", params: { session_id: "s-new", phase: "starting" } });
    expect(startRow()?.textContent).toBe("Starting session…");
    expect(document.querySelector(".new-session .composer-status-line")).toBeNull();
  });

  // verifies: FLOW-NEW-SESSION-R58
  it("says Starting session from the press with the project folder chosen", async () => {
    await heldStart();
    await send("Fix it");
    expect(startRow()?.textContent).toBe("Starting session…");
  });

  // verifies: FLOW-NEW-SESSION-R59
  it("hands the message to the session's transcript without fading it in again, the start row giving way once events show", async () => {
    const { core, create } = await heldStart(undefined, { "session.subscribe": () => ({ last_seq: -1 }) });
    await send("Fix it");
    fireEvent.change(words(), { target: { value: "and the tests" } });
    await create();
    await settle();
    await settle();
    expect(shownTranscript()).not.toBeNull();
    // The transcript has nothing yet: the message stands where it was, not fading in again, still saying the session
    // starts, with stop offered and nothing said of loading.
    const held = shownTranscript()?.querySelector(".transcript-user");
    expect(held?.textContent).toBe("Fix it");
    expect(held?.hasAttribute("data-arrived")).toBe(false);
    expect(startRow()?.textContent).toBe("Starting session…");
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(within(screen.getByRole("form", { name: "Composer" })).getByRole("button", { name: "Stop" })).toBeTruthy();
    await core.emit(event(0, { type: "user.message", origin: "human", text: "Fix it" }));
    await core.emit(event(1, { type: "turn.started", turn: 1 } as Envelope["event"]));
    await settle();
    // The transcript's own first message takes its place, as it stands, and the start row goes.
    const own = shownTranscript()?.querySelectorAll(".transcript-user");
    expect(own?.length).toBe(1);
    expect(own?.[0]?.textContent).toBe("Fix it");
    expect(own?.[0]?.hasAttribute("data-arrived")).toBe(false);
    expect(startRow()).toBeNull();
    // What was written meanwhile is in the session's composer, which has focus.
    expect(words().closest(".new-session")).toBeNull();
    expect(words().value).toBe("and the tests");
    expect(document.activeElement).toBe(words());
    // A later message fades in as a sent message does.
    await core.emit(event(2, { type: "user.message", origin: "human", text: "Then the docs" }));
    expect(shownTranscript()?.querySelectorAll(".transcript-user")[1]?.hasAttribute("data-arrived")).toBe(true);
  });

  // verifies: FLOW-NEW-SESSION-R59
  // verifies: FLOW-NEW-SESSION-R08
  it("gives the message back to the box ahead of what was written meanwhile when the start fails, with why", async () => {
    const { create } = await heldStart(undefined, {}, "session.create: model is not one this backend offers");
    await send("Fix it");
    fireEvent.change(words(), { target: { value: "and the tests" } });
    await create();
    await settle();
    await settle();
    expect(words().closest(".new-session")).not.toBeNull();
    expect(words().value).toBe("Fix it\nand the tests");
    expect(sentOnScreen()).toBeNull();
    expect(startRow()).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("model is not one this backend offers");
  });

  // verifies: FLOW-NEW-SESSION-R59
  it("gives the message back to the box ahead of what was written meanwhile when stop ends the start, saying nothing", async () => {
    const { core, create } = await heldStart();
    await send("Fix it");
    fireEvent.change(words(), { target: { value: "and the tests" } });
    fireEvent.click(within(screen.getByRole("form", { name: "Composer" })).getByRole("button", { name: "Stop" }));
    await create();
    await settle();
    await settle();
    expect(methods(core)).not.toContain("session.send");
    expect(words().closest(".new-session")).not.toBeNull();
    expect(words().value).toBe("Fix it\nand the tests");
    expect(sentOnScreen()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // verifies: FLOW-SEND-MESSAGE-R02
  it("leaves the session's box empty when nothing was written meanwhile, the message having gone", async () => {
    const { create } = await heldStart();
    await send("Fix it");
    await create();
    await settle();
    await settle();
    expect(shownTranscript()).not.toBeNull();
    expect(words().value).toBe("");
  });

  // verifies: FLOW-NEW-SESSION-R08
  it("gives the message back in the session's box, ahead of what was written meanwhile, when the first send fails after the session exists", async () => {
    const { create } = await heldStart(() => {
      // Refused, not unknown: the session ran, so it is kept and the message is given back (FLOW-NEW-SESSION-R08).
      throw { message: "the backend refused it" };
    });
    await send("Fix it");
    fireEvent.change(words(), { target: { value: "now" } });
    await create();
    await settle();
    await settle();
    expect(shownTranscript()).not.toBeNull();
    expect(words().value).toBe("Fix it\nnow");
    // Back in the box, it no longer stands in the transcript.
    expect(shownTranscript()?.querySelector(".transcript-user")).toBeNull();
    expect(startRow()).toBeNull();
  });

  it("shows a session chosen from the rail afterwards as history, not as just started", async () => {
    const { create } = await heldStart();
    await send("Fix it");
    await create();
    await settle();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "New session in alpha" }));
    await settle();
    fireEvent.click(document.querySelector<HTMLElement>('[data-session-id="s-new"] .session')!);
    await settle();
    expect(shownTranscript()?.hasAttribute("data-fresh")).toBe(false);
  });
});

describe("an attachment picked while a new session starts", () => {
  it("lands in the session's composer when it arrives after the session has taken the screen's place", async () => {
    const alphaRoot = { ...project("alpha"), vcs: "none" as const };
    const made = { ...session("s-new", "alpha", "2026-11-03T09:00:00Z"), state: "idle" as const };
    let create = () => {};
    const created = new Promise<void>((done) => (create = done));
    let listed = false;
    const shell = fakeShell();
    let pick = (_paths: string[]) => {};
    shell.pickFiles.mockImplementation(() => new Promise<string[]>((done) => (pick = done)));
    await screenWith([alphaRoot], shell, {
      "session.create": () => created.then(() => ((listed = true), made)),
      "session.list": () => (listed ? [made] : []),
      "session.send": () => ({ turn: 1 }),
      "attachment.inspect": () => ({ path: "D:/code/alpha/notes.md", name: "notes.md", kind: "file", size_bytes: 900, lines: 12, copied: false }),
    });
    fireEvent.change(words(), { target: { value: "Fix it" } });
    fireEvent.keyDown(words(), { key: "Enter" });
    await settle();
    // Attach opened while the session starts; the file is picked only once the session has taken the screen's place.
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add files…" }));
    await settle();
    await act(async () => create());
    await settle();
    await settle();
    expect(document.querySelector(".transcript")).not.toBeNull();
    await act(async () => pick(["D:/code/alpha/notes.md"]));
    await settle();
    await settle();
    expect(document.querySelector(".composer .composer-attachment")?.textContent).toContain("notes.md");
  });
});
