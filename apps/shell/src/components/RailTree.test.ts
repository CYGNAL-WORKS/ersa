import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Project, Session } from "../protocol/core-api.gen";
import { RailTree } from "./RailTree";

// What the tree draws from the grouping (session/tree.test.ts covers the grouping, and FLOW-NEW-SESSION-R13 there).
// LAY-SHELL is a layout brief with no requirement IDs.
const project = (id: string, more: Partial<Project> = {}): Project => ({ id, host_id: "local", path: `D:\\${id}`, name: id, vcs: "git", trusted: true, ...more });
const session = (id: string, workspace_id: string, title: string): Session => ({
  id,
  workspace_id,
  host_id: "local",
  backend: "claude-code",
  permission_mode: "default",
  state: "idle",
  created_at: "2026-11-01T09:00:00.000Z",
  archived: false,
  pinned: false,
  unseen: false,
  title,
  tile: { state: "idle", pending: [] },
});
type Props = Parameters<typeof RailTree>[0];
// Unless told otherwise, each project has one session, so it has a heading (LAY-SHELL, Projects).
const render = (props: Partial<Props>) => {
  const projects = props.projects ?? { state: "ready", projects: [project("ersa")] };
  const listed = projects.state === "ready" ? projects.projects : [];
  return renderToStaticMarkup(
    createElement(RailTree, {
      projects,
      sessions: { state: "ready", sessions: listed.map((p) => session(`s-${p.id}`, `w-${p.id}`, `In ${p.id}`)) },
      workspaces: Object.fromEntries(listed.map((p) => [`w-${p.id}`, { project_id: p.id }])),
      onSelect: () => {},
      localHost: "local",
      ...props,
    }),
  );
};

describe("the rail's tree", () => {
  it("names a project's host only when the project is not on the local machine", () => {
    const html = render({
      projects: { state: "ready", projects: [project("ersa"), project("runner", { host_id: "devbox" }), project("other", { host_id: "far" })] },
      // As host.list answers: every host, this machine included; "far" is not listed, so it is named by its id.
      hostNames: { local: "WORKSTATION", devbox: "devbox box" },
    });
    expect(html).toContain('<span class="rail-heading-host">devbox box</span>');
    expect(html).toContain('<span class="rail-heading-host">far</span>');
    expect(html).not.toContain("WORKSTATION");
  });

  it("says a project is not trusted on its heading, and nothing of trust for a trusted one", () => {
    const html = render({ projects: { state: "ready", projects: [project("ersa"), project("stranger", { trusted: false })] } });
    expect(html.match(/Not trusted/g)).toHaveLength(1);
    expect(html.indexOf("stranger")).toBeLessThan(html.indexOf("Not trusted"));
  });

  it("puts a session it can't place after every heading, and holds it back while workspaces are still read", () => {
    const props: Partial<Props> = {
      projects: { state: "ready", projects: [project("ersa"), project("notes")] },
      sessions: { state: "ready", sessions: [session("a", "w-ersa", "Placed"), session("b", "w-unknown", "Unplaced"), session("c", "w-notes", "Noted")] },
      workspaces: { "w-ersa": { project_id: "ersa" }, "w-notes": { project_id: "notes" } },
    };
    const html = render(props);
    expect(html.indexOf("Placed")).toBeLessThan(html.indexOf(">notes<"));
    expect(html.indexOf(">notes<")).toBeLessThan(html.indexOf("Unplaced"));
    expect(render({ ...props, placing: true })).not.toContain("Unplaced");
  });

  it("says why a list could not be read and shows what it could", () => {
    const html = render({
      projects: { state: "error", message: "the database is locked" },
      sessions: { state: "ready", sessions: [session("a", "w", "Still here")] },
    });
    expect(html).toContain("Ersa can&#x27;t read your projects.");
    expect(html).toContain("the database is locked");
    expect(html).toContain("Still here");
    // Its workspaces unread, none of its sessions can be placed: its heading stays, alone, to say so (LAY-SHELL, Projects).
    const failed = render({ workspaceErrors: { ersa: "no answer" }, workspaces: {}, sessions: { state: "ready", sessions: [session("a", "w-ersa", "Unplaced")] } });
    expect(failed).toContain('<span class="rail-heading-name">ersa</span>');
    expect(failed).toContain("Ersa can&#x27;t read this project&#x27;s workspaces.");
    expect(failed).toContain("no answer");
    expect(failed.indexOf("no answer")).toBeLessThan(failed.indexOf("Unplaced"));
  });

  it("says what changing trust does: saving, failing, and the backend keeping its own trust", () => {
    expect(render({ trusting: { ersa: { state: "sending" } } })).toContain('role="status">Saving…</span>');
    const refused = render({ trusting: { ersa: { state: "failed", message: "no project ersa" } } });
    expect(refused).toContain("Ersa can&#x27;t change this project&#x27;s trust.");
    expect(refused).toContain("no project ersa");
  });

  // verifies: FLOW-NEW-SESSION-R40
  it("says beneath a heading whose trust was withdrawn that Claude Code may still trust the folder, collapsed too", () => {
    const note = "Claude Code may still trust this folder when you use it outside Ersa.";
    // Drawn once, and heard from a status region of its own (#480: the drawn words stay as the note folds away).
    const open = '<div class="rail-fold rail-project-note"><p class="rail-project-note-text" aria-hidden="true"><span class="rail-project-note-line">';
    const heard = `<span class="heard-only" role="status">${note}</span>`;
    for (const html of [render({ backendTrusts: ["ersa"] }), render({ backendTrusts: ["ersa"], collapsed: new Set(["ersa"]) })]) {
      expect(html).toContain(open + note + "</span></p>" + heard);
    }
    // Saying nothing, it is there for a screen reader but closed.
    expect(render({})).toContain('<div class="rail-fold rail-project-note" data-folded="true"><p class="rail-project-note-text" aria-hidden="true"><span class="rail-project-note-line"></span></p><span class="heard-only" role="status"></span></div>');
  });

  // Issue #482: the mark's colour says which wait a collapsed heading holds; a listener is told by its name.
  it("names a collapsed heading's mark for the wait it stands for: a permission request or a question", () => {
    const waiting = (id: string, kind: "permission" | "question"): Session => ({
      ...session(id, "w-ersa", id),
      tile: { state: "waiting_user", pending: [{ kind, request_id: `${id}-r` } as Session["tile"]["pending"][number]] },
    });
    const workspaces = { "w-ersa": { project_id: "ersa" } };
    const named = (sessions: Session[]) => render({ sessions: { state: "ready", sessions }, workspaces, collapsed: new Set(["ersa"]) });
    expect(named([waiting("a", "question")])).toMatch(/class="glyph want-glyph[^"]*" data-tone="accent" role="img" aria-label="Has a question"/);
    expect(named([waiting("a", "permission")])).toMatch(/class="glyph want-glyph[^"]*" data-tone="caution" role="img" aria-label="Needs permission"/);
  });

  it("counts a collapsed heading's sessions, and collapsed and not trusted, gives its words to the shield and a tooltip", () => {
    const sessions = { state: "ready" as const, sessions: [session("a", "w-ersa", "One"), session("b", "w-ersa", "Two")] };
    const workspaces = { "w-ersa": { project_id: "ersa" } };
    const trusted = render({ sessions, workspaces, collapsed: new Set(["ersa"]) });
    expect(trusted).toContain('aria-expanded="false"');
    // Each of the status's parts stays in the page and hides by the motion module's motion-hides (DESIGN.md, Exit).
    expect(trusted).toContain('<span class="rail-heading-status motion-hides"><span class="rail-heading-swap"><span class="rail-heading-count motion-hides">2 sessions</span>');
    expect(trusted).not.toContain("rail-heading-shield");

    const untrusted = render({ projects: { state: "ready", projects: [project("ersa", { trusted: false })] }, sessions, workspaces, collapsed: new Set(["ersa"]) });
    // The shield, named for assistive technology, then the same count every collapsed heading shows.
    expect(untrusted).toMatch(/<span class="rail-heading-shield" style="[^"]*" role="img" aria-label="Not trusted">/);
    expect(untrusted).toContain('<span class="rail-heading-trust motion-hides" data-hidden="true">Not trusted</span><span class="rail-heading-count motion-hides">2 sessions</span>');
    // In ersa's heading, after the empty Pinned group drawn closed before it.
    const ersa = untrusted.slice(untrusted.indexOf('<li class="rail-project"'));
    expect(ersa.indexOf("rail-heading-shield")).toBeLessThan(ersa.indexOf("rail-heading-count"));
    // Its words as a tooltip, which assistive technology does not read twice.
    expect(untrusted).toMatch(/<span class="tip rail-heading-tip" aria-hidden="true" style="[^"]*">Not trusted<\/span>/);

    // Expanded, the shield is a plain icon beside its words, and there is no tooltip.
    const open = render({ projects: { state: "ready", projects: [project("ersa", { trusted: false })] }, sessions, workspaces });
    expect(open).toMatch(/<span class="rail-heading-shield" style="[^"]*">/);
    expect(open).toContain('<span class="rail-heading-trust motion-hides">Not trusted</span><span class="rail-heading-count motion-hides" data-hidden="true">2 sessions</span>');
    // Expanded and trusted, the whole place hides, so its gap doesn't cut the name shorter.
    const trustedOpen = render({ sessions, workspaces });
    const ersaOpen = trustedOpen.slice(trustedOpen.indexOf('<li class="rail-project"'));
    expect(ersaOpen).toContain('<span class="rail-heading-status motion-hides" data-hidden="true"><span class="rail-heading-swap"><span class="rail-heading-count motion-hides">2 sessions</span>');
    expect(open).not.toContain("rail-heading-tip");
  });

  it("offers Rename as unavailable, with its reason, while Ersa can't reach Core", () => {
    const html = render({
      sessions: { state: "ready", sessions: [session("a", "w-ersa", "One")] },
      workspaces: { "w-ersa": { project_id: "ersa" } },
      onRename: async () => true,
      offline: true,
      initialTileMenu: "a",
    });
    expect(html).toMatch(/role="menuitem"[^>]*aria-disabled="true"[^>]*>.*Rename.*Available once Ersa reaches your sessions/);
  });

  it("is empty when Ersa can't reach the sessions, and loading while it first connects", () => {
    expect(render({ projects: { state: "unavailable" }, sessions: { state: "unavailable" } })).not.toContain("<p");
    expect(render({ projects: { state: "loading" }, sessions: { state: "loading" } })).toContain("Loading…");
  });

  it("says when nothing archived is there to show, and why the arrangement could not be read or saved", () => {
    expect(render({ show: "archived", sessions: { state: "ready", sessions: [session("s1", "w", "Fix")] } })).toContain("No archived sessions.");
    // With projects but no sessions and no headings to show, the tree is never left blank.
    const none: Parameters<typeof render>[0] = { projects: { state: "ready", projects: [project("ersa")] }, sessions: { state: "ready", sessions: [] } };
    expect(render({ ...none, show: "all" })).toContain("No sessions.</p>");
    expect(render({ ...none, groupBy: "date" })).toContain("No active sessions.</p>");
    expect(render({ ...none, groupBy: "none", show: "all" })).toContain("No sessions.</p>");
    // Grouped by project too: a project with no sessions has no heading (LAY-SHELL, Projects).
    expect(render(none)).toContain("No active sessions.</p>");
    // No note draws beneath Loading, to jump up once the projects arrive.
    const archived = { ...session("s1", "w", "Fix"), archived: true };
    for (const waiting of [
      { ...none, show: "all" as const },
      { ...none, show: "archived" as const },
      { ...none, groupBy: "date" as const, sessions: { state: "ready" as const, sessions: [archived] } },
    ])
      expect(render({ ...waiting, projects: { state: "loading" } })).not.toMatch(/No \w* ?sessions\./);
    // Showing all reads as showing archived does, with no projects too.
    expect(render({ ...none, projects: { state: "ready", projects: [] }, show: "all" })).toContain("No sessions.</p>");
    expect(render({ arrangeProblem: { kind: "read", message: "Core is away" } })).toContain("Ersa can&#x27;t read how you arranged the rail.");
    expect(render({ arrangeProblem: { kind: "save", message: "disk full" } })).toContain("disk full");
  });
});
