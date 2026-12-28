// The new-session screen rendered to markup, as the window would first draw it. What it does as the user acts
// and data arrives is in NewSessionScreen.dom.test.ts; Escape and the keyboard are in the gallery's test in e2e/.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BackendInfo, Choice, Project } from "../protocol/core-api.gen";

import { ContextRing } from "./ContextRing";
import type { UsageWindow } from "../session/limits";
import { NewSessionScreen } from "./NewSessionScreen";
import { SessionControls } from "./SessionControls";

const host = { id: "local", name: "WORKSTATION", platform: "windows" as const };
const ersa: Project = { id: "p1", host_id: "local", path: "C:\\Users\\me\\ersa", name: "ersa", vcs: "git", trusted: true };
const notes: Project = { id: "p2", host_id: "local", path: "C:\\notes", name: "notes", vcs: "none", trusted: false };

const choices = (pairs: [string, string][], dflt: string): Choice[] =>
  pairs.map(([id, label]) => ({ id, label, default: id === dflt }));

const claude = (status: BackendInfo["status"] = "available"): BackendInfo => ({
  name: "claude-code",
  label: "Claude Code",
  version: "2.1.302",
  status,
  tested: { min: "2.1.0", max: "2.1.400" },
  // As Claude Code reports them: its own default entry first, and a model that takes no effort.
  models: [
    { id: "default", label: "Default (recommended)", default: true, resolved: "claude-opus-5-5", efforts: ["medium", "high"] },
    { id: "sonnet", label: "Sonnet", default: false, resolved: "claude-sonnet-5-5", efforts: ["medium", "high"] },
    { id: "haiku-4-5", label: "Haiku 4.5", default: false, resolved: "claude-haiku-4-5" },
  ],
  // No effort marked, as for a CLI that does not say which effort a session given none runs with.
  efforts: choices([["medium", "Medium"], ["high", "High"]], "none"),
  permission_modes: choices([["default", "Manual"], ["acceptEdits", "Accept edits"]], "default"),
});
const copilot = (status: BackendInfo["status"]): BackendInfo => ({
  ...claude(),
  name: "copilot",
  label: "GitHub Copilot",
  version: undefined,
  status,
});

const render = (props: Partial<Parameters<typeof NewSessionScreen>[0]>) =>
  renderToStaticMarkup(
    createElement(NewSessionScreen, {
      hosts: [host],
      localHostId: "local",
      projects: [ersa, notes],
      backends: { local: [claude()] },
      onStart: async () => false,
      onAddProject: async () => undefined,
      ...props,
    }),
  );

/** Each chip's accessible name, "Project: ersa", in order, the backend button's among them. */
const chips = (html: string) =>
  [...html.matchAll(/class="(?:chip|icon-button chip-mark)"[^>]*aria-label="([^"]*)"|aria-label="([^"]*)"[^>]*class="(?:chip|icon-button chip-mark)"/g)].map((m) => m[1] ?? m[2] ?? "");
/** The line above the box, and the session controls' row, each as markup. */
const line = (html: string) => html.match(/<div class="composer-line">.*?<form/)?.[0] ?? "";
const row = (html: string) => html.slice(html.indexOf('class="session-controls"'));

describe("the new-session screen", () => {
  // verifies: FLOW-NEW-SESSION-R01
  it("shows the wordmark, the composer focused, and the controls the session will start with", () => {
    const html = render({});
    expect(html).toContain(">Ersa</h1>");
    expect(html).toMatch(/<textarea[^>]*autofocus/i);
    expect(chips(html)).toEqual([
      "Backend: Claude Code",
      "Host: Local",
      "Project: ersa",
      "Model: Default (recommended)",
      "Effort: Default",
      "Permission mode: Manual",
    ]);
    // No context ring: a backend reports none before a session (docs/design/COMPOSER.md, The context ring).
    expect(html).not.toContain("context-ring");
    // The Worktree checkbox, checked, in place of the workspace chip (issue 412).
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*checked=""/);
    expect(html).toContain("Worktree</label>");
  });

  it("gives the words one line at rest, as in a session, so attach, the words and send read as one row", () => {
    const box = render({}).match(/<textarea[^>]*>/)?.[0] ?? "";
    expect(box).toMatch(/rows="1"/);
    expect(box).not.toMatch(/data-tall/);
  });

  // verifies: FLOW-NEW-SESSION-R02
  it("lists Default first among the efforts, chosen while no level is", () => {
    const html = render({ open: "effort" });
    const options = [...html.matchAll(/data-id="([^"]*)"[^>]*aria-selected="(true|false)"/g)].map((m) => [m[1], m[2]]);
    expect(options).toEqual([
      ["", "true"],
      ["medium", "false"],
      ["high", "false"],
    ]);
    expect(html.indexOf(">Default<")).toBeLessThan(html.indexOf(">Medium<"));
  });

  // verifies: FLOW-NEW-SESSION-R02
  it("leaves the effort chip unavailable, reading None, for a model that takes no effort", () => {
    const html = render({
      projectId: "p1",
      lastUsed: { p1: { host_id: "local", project_id: "p1", workspace: "root", backend: "claude-code", model: "haiku-4-5", effort: "high", permission_mode: "default" } },
    });
    expect(chips(html)).toContain("Effort: None");
    expect(html).toMatch(/aria-label="Effort: None"[^>]*disabled|disabled[^>]*aria-label="Effort: None"/);
  });

  // verifies: FLOW-NEW-SESSION-R01
  it("shows the project New session was chosen for, at the values last used there", () => {
    const html = render({
      projectId: "p1",
      lastUsed: {
        p1: { host_id: "local", project_id: "p1", workspace: "root", backend: "claude-code", model: "sonnet", effort: "medium", permission_mode: "acceptEdits" },
      },
    });
    expect(html).toMatch(/<input[^>]*type="checkbox"/);
    expect(html).not.toMatch(/<input[^>]*type="checkbox"[^>]*checked/);
    expect(chips(html)).toContain("Model: Sonnet");
    expect(chips(html)).toContain("Permission mode: Accept edits");
  });

  // verifies: FLOW-NEW-SESSION-R14
  it("lists the host's projects in the order given, each with its name, path, kind and trust, the chosen one marked, then Add project", () => {
    const html = render({ projectId: "p2", open: "project" });
    const list = html.slice(html.indexOf('role="listbox"'));
    const options = [...list.matchAll(/<li[^>]*role="option"[^>]*>(.*?)<\/li>/g)].map((m) => m[0]);
    expect(options).toHaveLength(3);
    const [first, second, add] = options as [string, string, string];
    expect(first).toContain(">ersa<");
    expect(first).toContain(`>${ersa.path}<`);
    expect(first).toContain(">Git<");
    expect(first).not.toContain("Not trusted");
    expect(first).toContain('aria-selected="false"');
    expect(second).toContain(">notes<");
    expect(second).toContain(`>${notes.path}<`);
    expect(second).toContain(">Folder<");
    expect(second).toContain("Not trusted");
    expect(second).toContain('aria-selected="true"');
    // Without a folder dialog (none is given here) Add project is shown, unavailable, and without its shortcut.
    expect(add).toContain("Add project…");
    expect(add).not.toContain("Ctrl+O");
    expect(add).toContain('aria-disabled="true"');
  });

  // The host filter predates the project list's two lines; it cites nothing so R14's tests are the ones this change adds.
  it("lists only the chosen host's projects", () => {
    const far: Project = { ...ersa, id: "p9", host_id: "far", name: "faraway" };
    const html = render({ projects: [ersa, far, notes], open: "project" });
    expect(html).not.toContain("faraway");
  });

  // verifies: FLOW-NEW-SESSION-R15
  it("chooses the local host's first listed project, the most recently used, when opened for no project", () => {
    const far: Project = { ...ersa, id: "p9", host_id: "far", name: "faraway" };
    expect(chips(render({ projects: [far, notes, ersa] }))).toContain("Project: notes");
  });

  // verifies: FLOW-NEW-SESSION-R06
  it("offers the root workspace only for a project without a workspace adapter", () => {
    const html = render({ projectId: "p2" });
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain("Worktree");
  });

  // verifies: FLOW-NEW-SESSION-R07
  it("lists a missing or failed backend with its status rather than hiding it", () => {
    const html = render({ backends: { local: [claude(), copilot("missing")] }, open: "backend" });
    expect(chips(html)).toContain("Backend: Claude Code");
    expect(html).toMatch(/aria-disabled="true"[^>]*>.*GitHub Copilot.*Not found/);
    const failed = render({ backends: { local: [claude(), copilot("error")] }, open: "backend" });
    expect(failed).toContain("Detection failed");
  });

  // verifies: FLOW-NEW-SESSION-R23
  it("says above the box while the host's backends are detected, and the box is unavailable until they are", () => {
    const detecting = render({ backends: {} });
    expect(detecting).toMatch(/class="composer-status-line">Detecting the backends on this host…</);
    expect(detecting).toMatch(/<textarea[^>]*disabled/);
    const detected = render({});
    expect(detected).not.toContain("Detecting the backends on this host…");
    expect(detected).not.toMatch(/<textarea[^>]*disabled/);
  });

  it("opens the trust question in the status line's place, the box's focus shown by its edge alone", () => {
    const html = render({ backends: {}, initialAsking: "D:/clones/stranger" });
    expect(html).toContain("Trust stranger?");
    expect(html).not.toContain("composer-status-line");
    expect(html).toMatch(/class="composer-box"[^>]*data-quiet-focus/);
  });

  // verifies: FLOW-NEW-SESSION-R07
  it("shows a host's lone backend that is missing, and does not let a message start", () => {
    const html = render({ backends: { local: [claude("missing")] }, open: "backend" });
    expect(chips(html)).toContain("Backend: No backend");
    expect(html).toContain("Not found");
    expect(html).toContain(
      "Ersa can&#x27;t find Claude Code on this host. Install it, and Ersa looks again when you come back to this window.",
    );
    expect(html).toMatch(/<textarea[^>]*disabled/);
  });

  // verifies: FLOW-SIGN-IN-R22
  it("lists a signed-out backend as Signed out, shown and choosable", () => {
    const html = render({ backends: { local: [claude(), { ...copilot("signed_out"), version: "1.0.0" }] }, open: "backend" });
    expect(chips(html)).toContain("Backend: Claude Code");
    // Its status in place of its version, choosable (not aria-disabled), and not marked as failed.
    expect(html).toMatch(/<li[^>]*data-id="copilot"[^>]*>.*GitHub Copilot.*Signed out/);
    expect(html).not.toMatch(/<li[^>]*data-id="copilot"[^>]*aria-disabled="true"/);
    expect(html).not.toMatch(/GitHub Copilot[^<]*<[^>]*>[^<]*1\.0\.0/);
    expect(html).not.toContain("data-failed");
  });

  // verifies: FLOW-SIGN-IN-R22
  it("offers no backend while the lone one is signed out and unchosen, keeping it choosable in the list", () => {
    const html = render({ backends: { local: [claude("signed_out")] }, open: "backend" });
    expect(chips(html)).toContain("Backend: No backend");
    expect(html).toMatch(/<li[^>]*data-id="claude-code"[^>]*>.*Claude Code.*Signed out/);
    expect(html).not.toMatch(/<li[^>]*data-id="claude-code"[^>]*aria-disabled="true"/);
    // Not said to be missing or broken: the sign-in note says it (docs/design/COMPOSER.md).
    expect(html).not.toContain("No backend is available on this host.");
    expect(html).not.toContain("isn&#x27;t working");
    expect(html).not.toContain("composer-status-line");
    expect(html).toMatch(/<textarea[^>]*disabled/);
  });

  // verifies: FLOW-NEW-SESSION-R07
  it("names a backend that failed detection, by its label, when none can run", () => {
    const copilot: BackendInfo = { ...claude("missing"), name: "copilot", label: "GitHub Copilot" };
    const html = render({ backends: { local: [copilot, { ...claude("error"), label: "Claude Code" }] } });
    // The markup escapes the apostrophes.
    expect(html.replaceAll("&#x27;", "'")).toContain("Claude Code isn't working on this host. Check that it's installed, then open New session again.");
    expect(html).not.toContain("No backend is available on this host.");
    expect(html).toMatch(/<textarea[^>]*disabled/);
  });

  // verifies: FLOW-NEW-SESSION-R57
  it("names the backend the session will start with when the host has one backend", () => {
    expect(chips(render({}))).toContain("Backend: Claude Code");
  });

  // verifies: FLOW-NEW-SESSION-R57
  it("shows the backend as its icon alone at the leading edge of the line above the box, not in the row", () => {
    const html = render({});
    // The button, then the status line, in the line above the box; tooltipped by the backend's label.
    expect(line(html)).toMatch(/^<div class="composer-line"><div class="chip-root"><button[^>]*class="icon-button chip-mark"[^>]*aria-label="Backend: Claude Code" title="Claude Code"[^>]*><svg class="icon" data-size="icon-sm"[^>]*><path d="m4\.7144/);
    expect(line(html)).toMatch(/<\/button><\/div><div class="composer-status">/);
    // Its icon alone: no words on the button.
    expect(line(html)).not.toMatch(/chip-value/);
    expect(row(html)).not.toContain("Backend:");
    // Its list opens upward.
    expect(render({ open: "backend" })).toMatch(/class="chip-list"[^>]*data-above="true"/);
  });

  // verifies: FLOW-NEW-SESSION-R23
  it("keeps the backend button's place empty while the host's backends are detected", () => {
    const html = render({ backends: {} });
    expect(line(html)).toMatch(/^<div class="composer-line"><span class="backend-place" aria-hidden="true"><\/span><div class="composer-status">/);
    expect(chips(html)).not.toContain("Backend: No backend");
  });

  it("leaves out the chip for a choice the backend does not offer", () => {
    const html = render({ backends: { local: [{ ...claude(), efforts: [] }] } });
    expect(chips(html).some((c) => c.startsWith("Effort"))).toBe(false);
    expect(chips(html)).toContain("Model: Default (recommended)");
  });

  it("lists a host without projects as one that has nothing to start", () => {
    const remote = { id: "box", name: "BUILDBOX", platform: "linux" as const };
    const html = render({ hosts: [host, remote], open: "host" });
    expect(html).toMatch(/aria-disabled="true"[^>]*>.*BUILDBOX.*No projects/);
  });
});

describe("the context ring", () => {
  it("reads a value it cannot measure as no reading", () => {
    const html = renderToStaticMarkup(createElement(ContextRing, { used: Number.NaN }));
    expect(html).toContain("Context isn&#x27;t reported yet");
    expect(html).not.toContain("NaN");
  });

  // LAY-SHELL, Context; docs/design/COMPOSER.md, The context ring: the ring shows only with a reading, and keeps no
  // room before one.
  it("under a session shows only with a reading: a share, none used included, or a well-formed window", () => {
    const controls = (more: { used?: number; windows?: UsageWindow[] }) =>
      renderToStaticMarkup(
        createElement(SessionControls, {
          hosts: [host],
          localHostId: "local",
          projects: [ersa],
          backends: [claude()],
          values: { host_id: "local", project_id: "p1", workspace: "isolated" },
          onChoose: () => {},
          readOnly: true,
          ...more,
        }),
      );
    expect(controls({})).not.toContain("context-ring");
    expect(controls({ windows: [{ used: 0.4 } as UsageWindow] })).not.toContain("context-ring");
    expect(controls({ used: 0 })).toContain('aria-label="Context: 0 percent used"');
    expect(controls({ windows: [{ id: "five_hour", label: "5-hour limit", used: 0.84 }] })).toContain('aria-label="5-hour limit: 84 percent used"');
  });
});
