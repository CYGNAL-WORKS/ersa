// @vitest-environment jsdom
// The new-session screen in a DOM: where it starts while the projects' order arrives, and where the user's own
// choice, writing or sending holds it.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropAnimations, ended, fakeAnimations, motionSetting } from "../theme/motion/testing";
import type { BackendInfo, Choice, Project } from "../protocol/core-api.gen";

import { NewSessionScreen } from "./NewSessionScreen";

const host = { id: "local", name: "devbox", platform: "windows" as const };
const project = (id: string): Project => ({ id, host_id: "local", path: `D:/code/${id}`, name: id, vcs: "git", trusted: true });
const [alpha, beta, gamma] = [project("alpha"), project("beta"), project("gamma")];

const choices = (ids: string[]): Choice[] => ids.map((id, i) => ({ id, label: id, default: i === 0 }));
const claude: BackendInfo = {
  name: "claude-code",
  label: "Claude Code",
  version: "2.1.302",
  status: "available",
  tested: { min: "2.1.0", max: "2.1.400" },
  models: choices(["opus"]),
  efforts: choices(["high"]),
  permission_modes: choices(["default"]),
};

type Props = Parameters<typeof NewSessionScreen>[0];
const props = (projects: Project[], more: Partial<Props> = {}): Props => ({
  hosts: [host],
  localHostId: "local",
  projects,
  backends: { local: [claude] },
  onStart: async () => false,
  onAddProject: async () => undefined,
  ...more,
});

/** The project the screen will start the session in, as its chip says. */
const chosen = () => screen.getByRole("button", { name: /^Project:/ }).getAttribute("aria-label");

afterEach(cleanup);

describe("where the new-session screen stays while the projects' order arrives", () => {
  // verifies: FLOW-NEW-SESSION-R15
  it("moves to the most recently used project when the order arrives after it opened", () => {
    const { rerender } = render(createElement(NewSessionScreen, props([alpha, beta])));
    expect(chosen()).toBe("Project: alpha");
    rerender(createElement(NewSessionScreen, props([beta, alpha])));
    expect(chosen()).toBe("Project: beta");
  });

  // verifies: FLOW-NEW-SESSION-R15
  it("keeps a project the user chose", () => {
    const { rerender } = render(createElement(NewSessionScreen, props([alpha, beta, gamma])));
    fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));
    fireEvent.click(screen.getByRole("option", { name: /gamma/ }));
    expect(chosen()).toBe("Project: gamma");
    rerender(createElement(NewSessionScreen, props([beta, alpha, gamma])));
    expect(chosen()).toBe("Project: gamma");
  });

  // verifies: FLOW-NEW-SESSION-R15
  it("stays where it was once the user writes", () => {
    const { rerender } = render(createElement(NewSessionScreen, props([alpha, beta])));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Fix the build" } });
    rerender(createElement(NewSessionScreen, props([beta, alpha])));
    expect(chosen()).toBe("Project: alpha");
  });

  // verifies: FLOW-NEW-SESSION-R15
  it("stays where it was once a message is sent, so a failed send keeps it there", async () => {
    // The message is already written (a failed send gives it back), so sending is the only thing the user does.
    const { rerender } = render(createElement(NewSessionScreen, props([alpha, beta], { initialText: "Fix the build" })));
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    });
    rerender(createElement(NewSessionScreen, props([beta, alpha], { initialText: "Fix the build" })));
    expect(chosen()).toBe("Project: alpha");
  });
});

describe("adding a project from the project chip", () => {
  /** Chooses Add project… from the open project chip, and lets the dialog answer. */
  const addFromChip = async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("option", { name: /Add project…/ }));
    });
  };

  // verifies: FLOW-NEW-SESSION-R42
  // verifies: FLOW-NEW-SESSION-R53
  it("says it is checking a picked folder, then adding it, with the ring, in the status line's place, sending nothing", () => {
    const { rerender } = render(createElement(NewSessionScreen, props([alpha], { adding: { state: "finding" }, initialText: "Fix the build" })));
    const line = () => document.querySelector(".composer-line .composer-status-line");
    expect(line()?.textContent).toBe("Checking the folder…");
    expect(line()?.getAttribute("role")).toBe("status");
    expect(line()?.querySelector('.context-ring[data-turning=""]')).not.toBeNull();
    // The composer's own status line gives way: one line at a time.
    expect(document.querySelectorAll(".composer-status-line")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Send" }).getAttribute("aria-disabled")).toBe("true");
    rerender(createElement(NewSessionScreen, props([alpha], { adding: { state: "adding" }, initialText: "Fix the build" })));
    expect(line()?.textContent).toBe("Adding the project…");
    expect(line()?.querySelector('.context-ring[data-turning=""]')).not.toBeNull();
    rerender(createElement(NewSessionScreen, props([alpha], { initialText: "Fix the build" })));
    expect(line()).toBeNull();
  });

  // verifies: FLOW-NEW-SESSION-R53
  it("says Ersa can't reach the sessions in place of the folder's wait, which that line comes before", () => {
    render(createElement(NewSessionScreen, props([alpha], { adding: { state: "adding" }, away: "reconnecting" })));
    const lines = [...document.querySelectorAll(".composer-status-line")].map((l) => l.textContent);
    expect(lines).toEqual(["Ersa can't reach your sessions. It's trying again."]);
  });

  // verifies: FLOW-NEW-SESSION-R44
  it("says Ersa can't reach the sessions in place of why a folder couldn't be added, and the reason again once it can", () => {
    const failed = { state: "failed" as const, message: "D:/clones/stranger is not a folder" };
    const { rerender } = render(createElement(NewSessionScreen, props([alpha], { adding: failed, away: "reconnecting" })));
    const lines = () => [...document.querySelectorAll(".composer-status-line")].map((l) => l.textContent);
    expect(lines()).toEqual(["Ersa can't reach your sessions. It's trying again."]);
    rerender(createElement(NewSessionScreen, props([alpha], { adding: failed })));
    expect(lines()).toEqual(["D:/clones/stranger is not a folder"]);
  });

  // verifies: FLOW-NEW-SESSION-R27
  it("offers the folder dialog only on the local host: a remote host's folders are not this computer's", async () => {
    const remote = { id: "far", name: "buildbox", platform: "linux" as const };
    const faraway: Project = { ...project("faraway"), host_id: "far", path: "/srv/faraway" };
    const onChooseFolder = vi.fn(async () => ({ kind: "canceled" }) as const);
    render(createElement(NewSessionScreen, props([faraway, alpha], { hosts: [host, remote], projectId: "faraway", onChooseFolder })));
    await addFromChip();
    expect(screen.getByRole("option", { name: /Add project…/ }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "o", ctrlKey: true });
    expect(onChooseFolder).not.toHaveBeenCalled();
  });

  // verifies: FLOW-NEW-SESSION-R27
  it("names a Windows folder by its own name in the trust question", async () => {
    const onChooseFolder = async () => ({ kind: "new", path: "D:\\Clones\\stranger" }) as const;
    render(createElement(NewSessionScreen, props([alpha], { onChooseFolder })));
    await addFromChip();
    const question = screen.getByRole("region", { name: "Trust stranger?" });
    expect(question.textContent).toContain("D:\\Clones\\stranger");
  });

  // verifies: FLOW-NEW-SESSION-R42
  it("sends nothing while the trust question is open, and sends again once it is answered", async () => {
    const onStart = vi.fn(async () => false);
    const onChooseFolder = async () => ({ kind: "new", path: "D:/clones/stranger" }) as const;
    render(createElement(NewSessionScreen, props([alpha], { onChooseFolder, onStart, initialText: "Fix the build" })));
    await addFromChip();
    const words = screen.getByRole("textbox", { name: "Message" });
    words.focus();
    await act(async () => {
      fireEvent.keyDown(words, { key: "Enter" });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    expect(onStart).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("region", { name: "Trust stranger?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => {
      fireEvent.keyDown(words, { key: "Enter" });
    });
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  // verifies: FLOW-NEW-SESSION-R17
  it("cancels the trust question on Escape from the message box, leaving everything as it was", async () => {
    const onAddProject = vi.fn(async () => undefined);
    const onChooseFolder = async () => ({ kind: "new", path: "D:/clones/stranger" }) as const;
    render(createElement(NewSessionScreen, props([alpha], { onChooseFolder, onAddProject, initialText: "Fix the build" })));
    await addFromChip();
    const words = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    words.focus();
    await act(async () => {
      fireEvent.keyDown(words, { key: "Escape" });
    });
    expect(screen.queryByRole("region", { name: /^Trust / })).toBeNull();
    expect(onAddProject).not.toHaveBeenCalled();
    expect(chosen()).toBe("Project: alpha");
    expect(words.value).toBe("Fix the build");
    expect(document.activeElement).toBe(words);
  });

  // verifies: FLOW-NEW-SESSION-R17
  it("leaves the trust question open on an Escape meant for something else", async () => {
    const onChooseFolder = async () => ({ kind: "new", path: "D:/clones/stranger" }) as const;
    render(createElement(NewSessionScreen, props([alpha], { onChooseFolder })));
    await addFromChip();
    // From outside the screen, such as the quit question in the rail.
    const elsewhere = document.body.appendChild(document.createElement("button"));
    try {
      fireEvent.keyDown(elsewhere, { key: "Escape" });
      expect(screen.getByRole("region", { name: "Trust stranger?" })).toBeTruthy();
      // An open chip's list, which closes itself instead.
      fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
      fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(screen.getByRole("region", { name: "Trust stranger?" })).toBeTruthy();
    } finally {
      elsewhere.remove();
    }
  });

  // verifies: FLOW-NEW-SESSION-R18
  it("chooses a found project even before Core's list has it", async () => {
    const beyond: Project = project("beyond");
    const onChooseFolder = async () => ({ kind: "found", project: beyond }) as const;
    render(createElement(NewSessionScreen, props([alpha], { onChooseFolder })));
    await addFromChip();
    expect(chosen()).toBe("Project: beyond");
  });
});

describe("what the user chose on the new-session screen when the project changes", () => {
  const offering: BackendInfo = {
    ...claude,
    models: [
      { id: "default", label: "Default (recommended)", default: true, efforts: ["low", "high"] },
      { id: "opus", label: "Opus 5.5", default: false, efforts: ["low", "high"] },
    ],
    efforts: ["low", "high"].map((id) => ({ id, label: id, default: false })),
    permission_modes: [
      { id: "default", label: "Manual", default: true },
      { id: "plan", label: "Plan", default: false },
    ],
  };
  const pick = (chip: string, option: RegExp) => {
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${chip}:`) }));
    fireEvent.click(screen.getByRole("option", { name: option }));
  };
  const label = (chip: string) => screen.getByRole("button", { name: new RegExp(`^${chip}:`) }).getAttribute("aria-label");

  // verifies: FLOW-NEW-SESSION-R02
  // verifies: FLOW-NEW-SESSION-R19
  // verifies: FLOW-NEW-SESSION-R32
  it("keeps the model, effort and permission mode chosen before the project was added, and starts with them", async () => {
    const beyond = project("beyond");
    const onStart = vi.fn(async () => true);
    // The project last started at the defaults, as the first session of a new install leaves it.
    const lastUsed = { beyond: { host_id: "local", project_id: "beyond", workspace: "isolated" as const, backend: "claude-code", model: "default", permission_mode: "default" } };
    render(createElement(NewSessionScreen, props([], { backends: { local: [offering] }, lastUsed, onStart, onChooseFolder: async () => ({ kind: "found", project: beyond }) as const })));
    pick("Model", /Opus 5.5/);
    pick("Effort", /low/);
    pick("Permission mode", /Plan/);
    fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("option", { name: /Add project…/ }));
    });
    expect(chosen()).toBe("Project: beyond");
    expect([label("Model"), label("Effort"), label("Permission mode")]).toEqual(["Model: Opus 5.5", "Effort: low", "Permission mode: Plan"]);

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Fix the build" } });
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    });
    expect(onStart).toHaveBeenCalledWith("Fix the build", expect.objectContaining({ project_id: "beyond", model: "opus", effort: "low", permission_mode: "plan" }), []);
  });

  // verifies: FLOW-NEW-SESSION-R02
  // verifies: FLOW-NEW-SESSION-R32
  it("keeps them when another project is chosen, and takes the rest from what that project last used", () => {
    const lastUsed = { beta: { host_id: "local", project_id: "beta", workspace: "root" as const, backend: "claude-code", model: "opus", effort: "high", permission_mode: "default" } };
    render(createElement(NewSessionScreen, props([alpha, beta], { backends: { local: [offering] }, lastUsed })));
    pick("Permission mode", /Plan/);
    pick("Project", /beta/);
    expect((screen.getByRole("checkbox", { name: "Worktree" }) as HTMLInputElement).checked).toBe(false);
    expect([label("Model"), label("Effort"), label("Permission mode")]).toEqual(["Model: Opus 5.5", "Effort: high", "Permission mode: Plan"]);
    // Default effort chosen on the screen is a choice too: it stays none over the project's last level.
    pick("Effort", /Default/);
    pick("Project", /alpha/);
    pick("Project", /beta/);
    expect([label("Effort"), label("Permission mode")]).toEqual(["Effort: Default", "Permission mode: Plan"]);
  });
});

describe("a backend chosen on the new-session screen", () => {
  // verifies: FLOW-NEW-SESSION-R02
  // verifies: FLOW-NEW-SESSION-R32
  it("drops the model and permission mode chosen for the backend before it, so they don't follow a project change", () => {
    const other: BackendInfo = {
      ...claude,
      name: "copilot",
      label: "Copilot",
      models: [
        { id: "auto", label: "Auto", default: true },
        { id: "opus", label: "Opus via Copilot", default: false },
      ],
      permission_modes: [
        { id: "manual", label: "Manual", default: true },
        { id: "plan", label: "Plan", default: false },
      ],
    };
    const mine: BackendInfo = {
      ...claude,
      models: [
        { id: "default", label: "Default (recommended)", default: true },
        { id: "opus", label: "Opus 5.5", default: false },
      ],
      permission_modes: [
        { id: "default", label: "Manual", default: true },
        { id: "plan", label: "Plan", default: false },
      ],
    };
    render(createElement(NewSessionScreen, props([alpha, beta], { backends: { local: [mine, other] } })));
    const label = (chip: string) => screen.getByRole("button", { name: new RegExp(`^${chip}:`) }).getAttribute("aria-label");
    const pick = (chip: string, option: RegExp) => {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${chip}:`) }));
      fireEvent.click(screen.getByRole("option", { name: option }));
    };
    pick("Model", /Opus 5.5/);
    pick("Permission mode", /Plan/);
    pick("Backend", /Copilot/);
    pick("Project", /beta/);
    expect([label("Backend"), label("Model"), label("Permission mode")]).toEqual(["Backend: Copilot", "Model: Auto", "Permission mode: Manual"]);
  });
});

describe("the effort chip on the new-session screen", () => {
  // verifies: FLOW-NEW-SESSION-R02
  it("goes back to no level when Default is chosen, and keeps a level only while the model takes it", () => {
    const backend: BackendInfo = {
      ...claude,
      models: [
        { id: "default", label: "Default (recommended)", default: true, efforts: ["low", "high"] },
        { id: "haiku-4-5", label: "Haiku 4.5", default: false },
      ],
      efforts: ["low", "high"].map((id) => ({ id, label: id, default: false })),
    };
    render(createElement(NewSessionScreen, props([alpha], { backends: { local: [backend] } })));
    const effort = () => screen.getByRole("button", { name: /^Effort:/ });
    expect(effort().getAttribute("aria-label")).toBe("Effort: Default");

    fireEvent.click(effort());
    fireEvent.click(screen.getByRole("option", { name: /high/ }));
    expect(effort().getAttribute("aria-label")).toBe("Effort: high");
    fireEvent.click(effort());
    fireEvent.click(screen.getByRole("option", { name: /Default/ }));
    expect(effort().getAttribute("aria-label")).toBe("Effort: Default");

    // A model that takes no effort: the chip stays, unavailable, reading None.
    fireEvent.click(screen.getByRole("button", { name: /^Model:/ }));
    fireEvent.click(screen.getByRole("option", { name: /Haiku 4.5/ }));
    expect(effort().getAttribute("aria-label")).toBe("Effort: None");
    expect(effort().hasAttribute("disabled")).toBe(true);
  });
});

// The trust question beneath the sign-in note (docs/design/COMPOSER.md, The sign-in note): with the note the room above
// the box is in the column and the question takes its place there; when the note goes, the question fits itself
// afresh, so the room is not held at the question's height in the column with no note to keep it there.
describe("the trust question when the sign-in note goes", () => {
  it("fits itself afresh, so the room above the box goes back to opening upward", () => {
    const signedOut = { local: [{ ...claude, status: "signed_out" as const }] };
    const { rerender } = render(createElement(NewSessionScreen, props([alpha], { backends: signedOut, initialAsking: "D:\Clones\stranger" })));
    const section = screen.getByRole("region", { name: "New session" });
    expect(section.hasAttribute("data-noted")).toBe(true);
    expect(section.hasAttribute("data-tight")).toBe(true);
    rerender(createElement(NewSessionScreen, props([alpha], { initialAsking: "D:\Clones\stranger" })));
    expect(section.hasAttribute("data-noted")).toBe(false);
    expect(section.hasAttribute("data-tight")).toBe(false);
  });
});

// The sign-in note leaves the way it came (docs/design/COMPOSER.md, The sign-in note; DESIGN.md, Motion: Exit), as it
// does under a session, through the motion module's presence: when a backend can run it stays, out of reach, while it
// plays its arrive back over motion-settle, and goes once that ends; signed out again part-way, it turns around; with
// reduced motion, even turned on part-way, it goes at once. The status line keeps its place beneath it until it has gone.
describe("the sign-in note as it goes", () => {
  const signedOut = { local: [{ ...claude, status: "signed_out" as const }] };
  beforeEach(() => {
    document.documentElement.style.setProperty("--motion-settle", "260ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    document.documentElement.style.setProperty("--space-xs", "4px");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });
  const leave = (reduce: boolean) => {
    const setting = motionSetting(reduce);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(NewSessionScreen, props([alpha], { backends: signedOut })));
    const section = screen.getByRole("region", { name: "New session" });
    expect(section.querySelector(".composer-note:not([data-leaving]) .sign-in-note")).not.toBeNull();
    rerender(createElement(NewSessionScreen, props([alpha])));
    const exits = () => runs.filter((r) => r.el.classList.contains("composer-note"));
    return { section, setting, exits, rerender };
  };

  it("stays, out of reach, playing its arrive back over motion-settle, then goes", async () => {
    const { section, exits } = leave(false);
    const row = section.querySelector<HTMLElement>(".composer-note");
    expect(row?.hasAttribute("data-leaving")).toBe(true);
    expect(row?.hasAttribute("inert")).toBe(true);
    expect(row?.querySelector(".sign-in-note")).not.toBeNull();
    expect(exits().map((r) => [r.keyframes, r.options])).toEqual([
      [[{ opacity: 0, translate: "0 4px" }, { opacity: 1, translate: "0 0" }], { duration: 260, easing: "ease-out", direction: "reverse", fill: "forwards" }],
    ]);
    // It no longer says the box is unavailable, and holds nothing open meanwhile.
    expect(section.hasAttribute("data-noted")).toBe(false);
    await act(async () => {
      exits()[0]!.animation.finish();
      await ended();
    });
    expect(section.querySelector(".composer-note")).toBeNull();
  });

  it("turns around, in reach again, when the backend is signed out again part-way", () => {
    const { section, exits, rerender } = leave(false);
    rerender(createElement(NewSessionScreen, props([alpha], { backends: signedOut })));
    expect(exits()[0]!.playbackRate).toBe(-1);
    const row = section.querySelector<HTMLElement>(".composer-note");
    expect(row?.hasAttribute("inert")).toBe(false);
    expect(row?.hasAttribute("data-leaving")).toBe(false);
  });

  it("goes at once with reduced motion, and when reduced motion is turned on part-way", async () => {
    expect(leave(true).section.querySelector(".composer-note")).toBeNull();
    cleanup();
    const { section, setting } = leave(false);
    await act(async () => {
      setting.turn(true);
      await ended();
    });
    expect(section.querySelector(".composer-note")).toBeNull();
  });
});

// The status line in the line above the new-session screen's box leaves the way it came, as a session's does (#480;
// docs/design/COMPOSER.md, The status line): a picked folder's wait, once the project is added, plays its arrive back,
// out of reach and unheard, then goes.
describe("the folder's wait as it leaves", () => {
  beforeEach(() => {
    document.documentElement.style.setProperty("--motion-settle", "260ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    document.documentElement.style.setProperty("--space-xs", "4px");
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });

  it("plays its arrive back once the project is added, then goes; at once with reduced motion", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(NewSessionScreen, props([alpha], { adding: { state: "adding" } })));
    const frame = document.querySelector(".composer-line .composer-status-frame");
    rerender(createElement(NewSessionScreen, props([alpha])));
    expect(frame?.isConnected).toBe(true);
    expect([frame?.hasAttribute("inert"), frame?.getAttribute("aria-hidden")]).toEqual([true, "true"]);
    const exit = runs.find((r) => r.el === frame);
    expect([exit?.keyframes, exit?.options]).toEqual([
      [
        { opacity: 0, translate: "0 4px" },
        { opacity: 1, translate: "0 0" },
      ],
      { duration: 260, easing: "ease-out", direction: "reverse", fill: "forwards" },
    ]);
    exit?.animation.finish();
    await act(ended);
    expect(frame?.isConnected).toBe(false);
  });

  it("goes at once with reduced motion on", () => {
    motionSetting(true);
    const { rerender } = render(createElement(NewSessionScreen, props([alpha], { adding: { state: "adding" } })));
    rerender(createElement(NewSessionScreen, props([alpha])));
    expect(document.querySelector(".composer-line .composer-status-line")).toBeNull();
  });
});

// The trust question comes and goes by fade and growth (#101; docs/design/COMPOSER.md, The trust question; DESIGN.md,
// Motion: Exit and Resize): its room eases open from nothing as it arrives; answered, it stays, out of reach, while it
// fades out over motion-settle and the room closes, with focus already back in the words.
describe("the trust question as it comes and goes", () => {
  let runs: ReturnType<typeof fakeAnimations> = [];
  beforeEach(() => {
    runs = [];
    document.documentElement.style.setProperty("--motion-settle", "260ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    // jsdom lays nothing out: the card's room is 200px tall, and 80px part-way through easing.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const easing = runs.some((r) => r.el === this && r.state === "running" && "height" in r.keyframes[0]!);
      const height = !this.classList.contains("new-session-trust") ? 0 : easing ? 80 : 200;
      return { top: 0, bottom: height, left: 0, right: 0, width: 0, height, x: 0, y: 0, toJSON: () => ({}) };
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });
  const room = () => document.querySelector<HTMLElement>(".new-session-trust");
  const words = () => screen.getByRole("textbox", { name: "Message" });
  const ask = async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("option", { name: /Add project…/ }));
    });
  };
  const open = async (reduce = false) => {
    const setting = motionSetting(reduce);
    runs = fakeAnimations();
    const folders = ["D:\\Clones\\stranger", "D:\\Clones\\other"];
    render(createElement(NewSessionScreen, props([alpha], { onChooseFolder: async () => ({ kind: "new", path: folders.shift()! }) })));
    await ask();
    const ofRoom = () => runs.filter((r) => r.el.classList.contains("new-session-trust"));
    const sizes = () => ofRoom().filter((r) => "height" in r.keyframes[0]!);
    const fades = () => ofRoom().filter((r) => "opacity" in r.keyframes[0]!);
    return { setting, sizes, fades };
  };
  const cancel = () => fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  it("grows open from nothing over motion-settle", async () => {
    const { sizes } = await open();
    expect(sizes().map((r) => [r.keyframes, r.options])).toEqual([[[{ height: "0px" }, { height: "200px" }], { duration: 260, easing: "ease-out" }]]);
    expect(room()?.hasAttribute("data-easing")).toBe(true);
  });

  it("canceled, stays out of reach, fading as its room closes, then goes; focus is in the words at once", async () => {
    const { sizes, fades } = await open();
    // Open all the way.
    await act(async () => {
      sizes()[0]!.animation.finish();
      await ended();
    });
    cancel();
    expect(document.activeElement).toBe(words());
    expect([room()?.hasAttribute("inert"), room()?.getAttribute("aria-hidden")]).toEqual([true, "true"]);
    expect(room()?.textContent).toContain("Trust stranger?");
    expect(fades().map((r) => [r.keyframes, r.options])).toEqual([
      [[{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: "ease-out", direction: "reverse", fill: "forwards" }],
    ]);
    expect(sizes()[1]!.keyframes).toEqual([{ height: "200px" }, { height: "0px" }]);
    // Held closed until the card has gone, so it never springs open for a frame.
    expect(sizes()[1]!.options).toEqual({ duration: 260, easing: "ease-out", fill: "forwards" });
    await act(async () => {
      sizes()[1]!.animation.finish();
      fades()[0]!.animation.finish();
      await ended();
    });
    expect(room()).toBeNull();
  });

  it("asked again part-way, turns around naming the new folder, with focus on Cancel", async () => {
    const { sizes, fades } = await open();
    await act(async () => {
      sizes()[0]!.animation.finish();
      await ended();
    });
    cancel();
    const leaving = room();
    await ask();
    expect(document.querySelectorAll(".new-session-trust")).toHaveLength(1);
    expect(room()).toBe(leaving);
    expect(fades()[0]!.playbackRate).toBe(-1);
    expect([room()?.hasAttribute("inert"), room()?.hasAttribute("aria-hidden")]).toEqual([false, false]);
    expect(room()?.textContent).toContain("Trust other?");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    // The close it was in is dropped, and the room opens again from where it had got to.
    expect(sizes()[1]!.state).toBe("canceled");
    expect(sizes()[2]!.keyframes).toEqual([{ height: "80px" }, { height: "200px" }]);
  });

  // The sign-in note puts the room above the box in the column (jsdom's zero room does for "too tight").
  const signedOut = { local: [{ ...claude, status: "signed_out" as const }] };

  it("keeps the screen tight until it has gone, so the column closes with it", async () => {
    motionSetting(false);
    runs = fakeAnimations();
    render(createElement(NewSessionScreen, props([alpha], { backends: signedOut, onChooseFolder: async () => ({ kind: "new", path: "D:/clones/stranger" }) })));
    await ask();
    const section = screen.getByRole("region", { name: "New session" });
    expect(section.hasAttribute("data-tight")).toBe(true);
    cancel();
    expect(section.hasAttribute("data-tight")).toBe(true);
    await act(async () => {
      for (const run of runs.filter((r) => r.el === room())) run.animation.finish();
      await ended();
    });
    expect(room()).toBeNull();
    expect(section.hasAttribute("data-tight")).toBe(false);
  });

  it("is followed by the sign-in note's room as it grows, which starts no ease of its own", async () => {
    // The room holds 300px with the question in it and 100px without.
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("new-session-above-content") ? (this.querySelector(".new-session-trust") ? 300 : 100) : 0;
      },
    });
    try {
      motionSetting(false);
      runs = fakeAnimations();
      render(createElement(NewSessionScreen, props([alpha], { backends: signedOut, onChooseFolder: async () => ({ kind: "new", path: "D:/clones/stranger" }) })));
      await ask();
      expect(runs.filter((r) => r.el === room() && "height" in r.keyframes[0]!)).toHaveLength(1);
      expect(runs.filter((r) => r.el.classList.contains("new-session-above"))).toEqual([]);
    } finally {
      delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    }
  });

  it("goes at once with reduced motion", async () => {
    const { sizes } = await open(true);
    cancel();
    expect(room()).toBeNull();
    expect(sizes()).toEqual([]);
  });
});

describe("the first send carrying the composer to the foot (COMPOSER.md, The first send)", () => {
  let runs: ReturnType<typeof fakeAnimations>;
  beforeEach(() => {
    motionSetting(false);
    runs = fakeAnimations();
    document.documentElement.style.setProperty("--motion-slow", "400ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
  });
  afterEach(() => {
    dropAnimations();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute("style");
  });

  /** jsdom lays nothing out: the column shows 200 px down beneath the wordmark, and at 560 at the foot. */
  function placed() {
    const section = document.querySelector<HTMLElement>(".new-session")!;
    const column = document.querySelector<HTMLElement>(".new-session-start")!;
    column.getBoundingClientRect = () => ({ top: section.hasAttribute("data-sent") ? 560 : 200 }) as DOMRect;
    const top = document.querySelector<HTMLElement>(".new-session-top")!;
    top.getBoundingClientRect = () => ({ height: 180 }) as DOMRect;
    return { section, column, top };
  }
  const carries = () => runs.filter((r) => r.el.classList.contains("new-session-start")).map((r) => r.keyframes[0]);

  it("holds the session controls in the composer's column, as a session does, so the column is one anatomy in both", () => {
    render(createElement(NewSessionScreen, props([alpha])));
    expect(document.querySelector(".new-session-start .composer .session-controls")).not.toBeNull();
  });

  it("moves the column to the foot at the press, over motion-slow with motion-ease-out, the wordmark's row keeping its height", () => {
    const { rerender } = render(createElement(NewSessionScreen, props([alpha])));
    const { section, top } = placed();
    expect(section.hasAttribute("data-sent")).toBe(false);
    rerender(createElement(NewSessionScreen, props([alpha], { starting: { state: "sending" } })));
    expect(section.hasAttribute("data-sent")).toBe(true);
    expect(carries()).toEqual([{ transform: "translateY(-360px)" }]);
    expect(runs[0]!.options).toEqual({ duration: 400, easing: "ease-out" });
    expect(top.style.flex).toBe("0 1 180px");
    // Its progress changing as it starts moves nothing more.
    rerender(createElement(NewSessionScreen, props([alpha], { starting: { state: "sending", progress: { phase: "starting" } } })));
    expect(carries()).toHaveLength(1);
  });

  // verifies: FLOW-NEW-SESSION-R08
  it("moves it back beneath the wordmark when the start fails or is stopped, the message in the box and the reason above it", () => {
    const { rerender } = render(createElement(NewSessionScreen, props([alpha], { initialText: "Fix the build" })));
    const { section, top } = placed();
    rerender(createElement(NewSessionScreen, props([alpha], { initialText: "Fix the build", starting: { state: "sending" } })));
    rerender(createElement(NewSessionScreen, props([alpha], { initialText: "Fix the build", starting: { state: "failed", message: "Claude Code could not start." } })));
    expect(section.hasAttribute("data-sent")).toBe(false);
    expect(top.style.flex).toBe("");
    expect(carries()).toEqual([{ transform: "translateY(-360px)" }, { transform: "translateY(360px)" }]);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe("Fix the build");
    expect(screen.getByRole("alert").textContent).toContain("Claude Code could not start.");
    // Stopped: back again too.
    rerender(createElement(NewSessionScreen, props([alpha], { initialText: "Fix the build", starting: { state: "sending" } })));
    rerender(createElement(NewSessionScreen, props([alpha], { initialText: "Fix the build" })));
    expect(carries()).toHaveLength(4);
  });

  it("moves nothing for any other change: a project chosen, backends listed again", () => {
    const { rerender } = render(createElement(NewSessionScreen, props([alpha, beta])));
    placed();
    fireEvent.click(screen.getByRole("button", { name: /^Project:/ }));
    fireEvent.click(screen.getByRole("option", { name: /beta/ }));
    rerender(createElement(NewSessionScreen, props([alpha, beta], { backends: { local: [{ ...claude, version: "2.1.303" }] } })));
    expect(carries()).toEqual([]);
  });

  it("keeps keyboard focus in the box and takes typing while the column moves and waits", () => {
    const { rerender } = render(createElement(NewSessionScreen, props([alpha])));
    placed();
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    box.focus();
    rerender(createElement(NewSessionScreen, props([alpha], { starting: { state: "sending" } })));
    expect(document.activeElement).toBe(box);
    expect(box.disabled).toBe(false);
    fireEvent.change(box, { target: { value: "and the tests" } });
    expect(box.value).toBe("and the tests");
  });

  it("with reduced motion, puts the column at the foot at once", () => {
    motionSetting(true);
    const { rerender } = render(createElement(NewSessionScreen, props([alpha])));
    const { section } = placed();
    rerender(createElement(NewSessionScreen, props([alpha], { starting: { state: "sending" } })));
    expect(section.hasAttribute("data-sent")).toBe(true);
    expect(runs).toEqual([]);
  });
});

describe("the first message above the composer while the session starts (COMPOSER.md, The first send)", () => {
  let runs: ReturnType<typeof fakeAnimations>;
  beforeEach(() => {
    motionSetting(false);
    runs = fakeAnimations();
    document.documentElement.style.setProperty("--motion-settle", "240ms");
    document.documentElement.style.setProperty("--motion-quick", "120ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
  });
  afterEach(() => {
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });

  const notes = { path: "D:/code/alpha/notes.md", name: "notes.md", kind: "file" as const, detail: "12 lines" };
  const pasted = { path: "pasted:1", name: "Pasted image", kind: "image" as const, detail: "1 KB", inline: { media_type: "image/png", data: "iVBORw0KGgo=" } };
  const message = { text: "Fix the build", attachments: [notes, pasted] };
  const sending = { state: "sending" as const, progress: { phase: "copying" as const, share: 0.5 } };
  const sent = () => document.querySelector(".new-session-sent");
  const row = () => document.querySelector(".new-session-sent .transcript-start-row");

  // verifies: FLOW-NEW-SESSION-R57
  it("stands as a sent message, its attachments above its words, fading in as a sent message does", () => {
    render(createElement(NewSessionScreen, props([alpha], { starting: sending, first: { message, row: { step: "session" } } })));
    const bubble = screen.getByRole("group", { name: "You" });
    expect(bubble.classList.contains("transcript-user")).toBe(true);
    expect(bubble.hasAttribute("data-arrived")).toBe(true);
    expect(bubble.querySelector(".transcript-text")?.textContent).toBe("Fix the build");
    // The file by its name; the pasted image as itself.
    expect(bubble.querySelector(".transcript-attachments")?.textContent).toContain("notes.md");
    expect(bubble.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    // Nothing in it takes focus, and the layer takes no part in the tab order.
    expect(sent()?.querySelector("button, [tabindex]")).toBeNull();
    // The unseen header stands where the session's will, hidden from assistive technology.
    expect(sent()?.querySelector(".transcript-header")?.getAttribute("aria-hidden")).toBe("true");
  });

  // verifies: FLOW-NEW-SESSION-R58
  it("says the step beneath the message, and the status line says nothing of the message on its way", () => {
    const { rerender } = render(createElement(NewSessionScreen, props([alpha], { starting: sending, onStop: () => {}, first: { message, row: { step: "worktree" } } })));
    expect(row()?.textContent).toBe("Creating worktree…");
    // The thinking row's anatomy: the turning ring, then the words.
    expect(row()?.classList.contains("thinking-row")).toBe(true);
    expect(row()?.querySelector(".tool-mark[data-state='running']")).not.toBeNull();
    // A copy reported in `starting` is not said in the status line: the start row says it.
    expect(document.querySelector(".composer-status-line")).toBeNull();
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    rerender(createElement(NewSessionScreen, props([alpha], { starting: sending, onStop: () => {}, first: { message, row: { step: "session" } } })));
    // The new words crossfade in over the old, which leave in the same place.
    const words = row()!.querySelectorAll(".transcript-start-words > *");
    expect([...words].map((w) => w.textContent)).toEqual(["Creating worktree…", "Starting session…"]);
    expect(words[1]?.hasAttribute("data-arriving")).toBe(true);
    expect(runs.some((r) => r.el === words[0] && r.options.duration === 120)).toBe(true);
    rerender(createElement(NewSessionScreen, props([alpha], { starting: sending, onStop: () => {}, first: { message, row: { step: "copying", share: 0.4 } } })));
    expect(row()?.textContent).toContain("Copying attachments, 40 percent done…");
    // The share changes in place, as the status line's does.
    rerender(createElement(NewSessionScreen, props([alpha], { starting: sending, onStop: () => {}, first: { message, row: { step: "copying", share: 0.6 } } })));
    expect(row()?.querySelector(".transcript-start-words > :not([inert])")?.textContent).toBe("Copying attachments, 60 percent done…");
  });

  // verifies: FLOW-NEW-SESSION-R59
  it("fades out over motion-settle when the start fails, as the column goes back", async () => {
    const { rerender } = render(createElement(NewSessionScreen, props([alpha], { starting: sending, first: { message, row: { step: "session" } } })));
    const layer = sent();
    rerender(createElement(NewSessionScreen, props([alpha], { starting: { state: "failed", message: "Claude Code could not start." } })));
    const fade = runs.find((r) => r.el === layer);
    expect(fade?.options).toMatchObject({ duration: 240, easing: "ease-out", direction: "reverse" });
    expect(layer?.hasAttribute("inert")).toBe(true);
    await act(async () => fade?.animation.finish());
    expect(sent()).toBeNull();
  });

  it("shows only while the message is on its way", () => {
    render(createElement(NewSessionScreen, props([alpha], { first: { message, row: { step: "session" } } })));
    expect(sent()).toBeNull();
  });
});
