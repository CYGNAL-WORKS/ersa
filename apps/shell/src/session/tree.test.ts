import { describe, expect, it } from "vitest";
import type { Project, Section, Session } from "../protocol/core-api.gen";
import { DEFAULT_ARRANGEMENT } from "./arrangement";
import { type Tree, type TreeArrangement, collapsedOf, dateGroupOf, treeOf } from "./tree";

const project = (id: string): Project => ({ id, host_id: "local", path: `D:\\${id}`, name: id, vcs: "git", trusted: true });
const session = (id: string, workspace_id: string, created_at: string): Session => ({
  id,
  workspace_id,
  host_id: "local",
  backend: "claude-code",
  permission_mode: "default",
  state: "idle",
  created_at,
  archived: false,
  pinned: false,
  unseen: false,
  tile: { state: "idle", pending: [] },
});
const ids = (sessions: readonly Session[]) => sessions.map((s) => s.id);
const byGroup = (tree: Tree) => tree.groups.map((g) => [g.key, ids(g.sessions)]);

describe("the rail's tree", () => {
  const projects = [project("ersa"), project("engine"), project("notes")];
  // Two workspaces of ersa and one of engine; notes has none with a session.
  const workspaces = { "w-root": { project_id: "ersa" }, "w-fix": { project_id: "ersa" }, "w-engine": { project_id: "engine" } };
  const sessions = [
    session("old", "w-root", "2026-11-01T09:00:00.000Z"),
    session("engine", "w-engine", "2026-11-01T12:00:00.000Z"),
    session("new", "w-fix", "2026-11-01T11:00:00.000Z"),
    session("mid", "w-root", "2026-11-01T10:00:00.000Z"),
  ];

  // verifies: FLOW-NEW-SESSION-R13
  // verifies: FLOW-ORGANIZE-SESSIONS-R08
  it("puts each session under its own project, across its workspaces, newest first", () => {
    const tree = treeOf(projects, workspaces, sessions);
    expect(byGroup(tree)).toEqual([
      ["ersa", ["new", "mid", "old"]],
      ["engine", ["engine"]],
    ]);
    expect(tree.loose).toEqual([]);
  });

  it("leaves archived sessions out while showing active sessions, its default", () => {
    const archived = sessions.map((s) => (s.id === "mid" || s.id === "engine" ? { ...s, archived: true } : s));
    const tree = treeOf(projects, workspaces, [...archived, { ...session("lost", "w-gone", "2026-11-01T13:00:00.000Z"), archived: true }]);
    expect(byGroup(tree)).toEqual([
      ["ersa", ["new", "old"]],
    ]);
    expect(tree.loose).toEqual([]);
  });

  it("keeps the projects in the order Core lists them, whatever their sessions", () => {
    const reversed = [...projects].reverse();
    expect(treeOf(reversed, workspaces, sessions).groups.map((g) => g.key)).toEqual(["engine", "ersa"]);
  });

  it("leaves out a project with no tiles beneath it, in every filter: no sessions, or only pinned ones", () => {
    expect(treeOf(projects, workspaces, []).groups).toEqual([]);
    const pinnedOnly = sessions.map((s) => (s.id === "engine" ? { ...s, pinned: true } : s));
    expect(treeOf(projects, workspaces, pinnedOnly).groups.map((g) => g.key)).toEqual(["ersa"]);
  });

  it("keeps the heading of a project whose workspaces could not be read, to say so, with its sessions at the end", () => {
    const tree = treeOf(projects, { "w-engine": { project_id: "engine" } }, sessions, { ...DEFAULT_ARRANGEMENT, now: new Date(), unread: new Set(["ersa"]) });
    expect(byGroup(tree)).toEqual([
      ["ersa", []],
      ["engine", ["engine"]],
    ]);
    expect(ids(tree.loose)).toEqual(["new", "mid", "old"]);
  });

  it("puts a session whose project it can't tell at the end, newest first, rather than drop it", () => {
    // w-gone is not known (its project's workspaces were not read); w-other names a project Core does not list.
    const tree = treeOf(projects, { ...workspaces, "w-other": { project_id: "removed" } }, [
      ...sessions,
      session("unknown", "w-gone", "2026-11-01T08:00:00.000Z"),
      session("orphan", "w-other", "2026-11-01T13:00:00.000Z"),
    ]);
    expect(ids(tree.loose)).toEqual(["orphan", "unknown"]);
    expect(tree.groups.flatMap((g) => ids(g.sessions))).not.toContain("unknown");
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R01
  it("leads with the pinned sessions, newest first, and shows them under neither their project nor the end", () => {
    const pin = (s: Session): Session => ({ ...s, pinned: true });
    const tree = treeOf(projects, workspaces, [
      pin(sessions[0]!),
      sessions[1]!,
      sessions[2]!,
      pin(sessions[3]!),
      pin(session("unknown", "w-gone", "2026-11-01T08:00:00.000Z")),
    ]);
    expect(ids(tree.pinned)).toEqual(["mid", "old", "unknown"]);
    expect(byGroup(tree)).toEqual([
      ["ersa", ["new"]],
      ["engine", ["engine"]],
    ]);
    expect(tree.loose).toEqual([]);
    // Pinning changes neither its project nor its section: unpinned, a session is back under its project.
    expect(treeOf(projects, workspaces, sessions).groups[0]?.sessions.map((s) => s.id)).toEqual(["new", "mid", "old"]);
  });

  it("has no pinned sessions while none is pinned", () => {
    expect(treeOf(projects, workspaces, sessions).pinned).toEqual([]);
  });

  it("puts every session at the end when no project could be read", () => {
    const tree = treeOf([], workspaces, sessions);
    expect(tree.groups).toEqual([]);
    expect(ids(tree.loose)).toEqual(["engine", "new", "mid", "old"]);
  });
});

describe("the rail's tree as the user arranges it", () => {
  const projects = [project("ersa"), project("engine")];
  const workspaces = { "w-ersa": { project_id: "ersa" }, "w-engine": { project_id: "engine" } };
  // Local times, so the tests hold in any time zone: today is 7 November 2026, a little after midnight.
  const now = new Date(2026, 10, 7, 0, 30);
  const at = (day: number, hour = 12) => new Date(2026, 10, day, hour).toISOString();
  const archived = (s: Session): Session => ({ ...s, archived: true });
  const pinned = (s: Session): Session => ({ ...s, pinned: true });

  // verifies: FLOW-ORGANIZE-SESSIONS-R07
  it("groups by the local date each session was created: Today, Yesterday, Previous 7 days and Older, only those with sessions", () => {
    const sessions = [
      session("just-now", "w-ersa", new Date(2026, 10, 7, 0, 5).toISOString()),
      session("late-last-night", "w-engine", new Date(2026, 10, 6, 23, 55).toISOString()),
      // Work moves no session: only the day it was created counts.
      { ...session("two-days", "w-ersa", at(5)), last_activity_at: now.toISOString() },
      session("seven-days", "w-gone", at(0, 1)),
      { ...session("eight-days", "w-ersa", new Date(2026, 9, 30, 23, 0).toISOString()), last_activity_at: now.toISOString() },
    ];
    const tree = treeOf(projects, workspaces, sessions, { groupBy: "date", sortBy: "created", show: "active", now });
    expect(byGroup(tree)).toEqual([
      ["today", ["just-now"]],
      ["yesterday", ["late-last-night"]],
      ["previous_7_days", ["two-days", "seven-days"]],
      ["older", ["eight-days"]],
    ]);
    expect(tree.groups.every((g) => g.kind === "date")).toBe(true);
    expect(tree.loose).toEqual([]);
    // Only the groups with sessions are there.
    expect(byGroup(treeOf(projects, workspaces, [sessions[0]!, sessions[4]!], { groupBy: "date", sortBy: "created", show: "active", now }))).toEqual([
      ["today", ["just-now"]],
      ["older", ["eight-days"]],
    ]);
  });

  it("puts a session created later than now in Today, and one it can't date in Older", () => {
    expect(dateGroupOf(new Date(2026, 10, 9).toISOString(), now)).toBe("today");
    expect(dateGroupOf("not a date", now)).toBe("older");
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R08
  it("grouped by none, shows one list with no headings after the Pinned group", () => {
    const sessions = [session("a", "w-ersa", at(1)), pinned(session("p", "w-engine", at(2))), session("b", "w-gone", at(3)), session("c", "w-engine", at(4))];
    const tree = treeOf(projects, workspaces, sessions, { groupBy: "none", sortBy: "created", show: "active", now });
    expect(ids(tree.pinned)).toEqual(["p"]);
    expect(tree.groups).toEqual([]);
    expect(ids(tree.loose)).toEqual(["c", "b", "a"]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R11
  it("shows active sessions only, archived sessions only, or both, the Pinned group included", () => {
    const sessions = [
      session("live", "w-ersa", at(1)),
      archived(session("gone", "w-ersa", at(2))),
      pinned(archived(session("pinned-gone", "w-engine", at(3)))),
      pinned(session("pinned-live", "w-engine", at(4))),
    ];
    const arranged = (show: "active" | "archived" | "all") => treeOf(projects, workspaces, sessions, { groupBy: "project", sortBy: "created", show, now });
    expect([ids(arranged("active").pinned), byGroup(arranged("active"))]).toEqual([["pinned-live"], [["ersa", ["live"]]]]);
    // Only projects with sessions shown have a heading, whatever the filter (LAY-SHELL, Projects).
    expect([ids(arranged("archived").pinned), byGroup(arranged("archived"))]).toEqual([["pinned-gone"], [["ersa", ["gone"]]]]);
    expect([ids(arranged("all").pinned), byGroup(arranged("all"))]).toEqual([["pinned-live", "pinned-gone"], [["ersa", ["gone", "live"]]]]);
  });
});

describe("the rail's tree grouped by section", () => {
  const projects = [project("ersa")];
  const workspaces = { "w-ersa": { project_id: "ersa" } };
  const now = new Date(2026, 10, 7, 12, 0);
  const at = (day: number) => new Date(2026, 10, day, 9).toISOString();
  // Core lists the sections in the order they were made (PROTO-CORE-API, Sections): "Zebra" first, though it sorts
  // last by name, and "Empty", made second, holds nothing.
  const sections: Section[] = [
    { id: "zebra", name: "Zebra", created_at: at(1) },
    { id: "empty", name: "Empty", created_at: at(2) },
    { id: "alpha", name: "Alpha", created_at: at(3) },
  ];
  const sectioned = (s: Session, section_id: string): Session => ({ ...s, section_id });
  const arranged = (sessions: Session[], show: "active" | "archived" | "all" = "active") =>
    treeOf(projects, workspaces, sessions, { groupBy: "section", sortBy: "created", show, now, sections });

  // verifies: FLOW-ORGANIZE-SESSIONS-R04
  it("shows every section, empty or not, in the order they were made, then No section for sessions in none", () => {
    const sessions = [
      sectioned(session("a1", "w-ersa", at(1)), "alpha"),
      sectioned(session("a2", "w-ersa", at(4)), "alpha"),
      session("loose", "w-ersa", at(2)),
      sectioned(session("z1", "w-ersa", at(3)), "zebra"),
      // Its section is not in the list Core gave: it is in none, never missing.
      sectioned(session("stale", "w-ersa", at(5)), "gone"),
      { ...sectioned(session("pinned", "w-ersa", at(6)), "alpha"), pinned: true },
    ];
    const tree = arranged(sessions);
    expect(byGroup(tree)).toEqual([
      ["zebra", ["z1"]],
      ["empty", []],
      ["alpha", ["a2", "a1"]],
      ["no_section", ["stale", "loose"]],
    ]);
    expect(tree.groups.map((g) => g.kind)).toEqual(["section", "section", "section", "no_section"]);
    expect(ids(tree.pinned)).toEqual(["pinned"]);
    expect(tree.loose).toEqual([]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R04
  // verifies: FLOW-ORGANIZE-SESSIONS-R32
  it("shows every section whatever the filter, and No section only while it holds a session", () => {
    const sessions = [sectioned(session("a1", "w-ersa", at(1)), "alpha"), { ...session("old", "w-ersa", at(2)), archived: true }];
    expect(byGroup(arranged(sessions, "active"))).toEqual([
      ["zebra", []],
      ["empty", []],
      ["alpha", ["a1"]],
    ]);
    expect(byGroup(arranged(sessions, "archived"))).toEqual([
      ["zebra", []],
      ["empty", []],
      ["alpha", []],
      ["no_section", ["old"]],
    ]);
  });
});

describe("the tiles' order within a group", () => {
  const projects = [project("ersa"), project("engine")];
  const workspaces = { w1: { project_id: "ersa" }, w2: { project_id: "engine" } };
  const made = (id: string, hour: number, more: Partial<Session> = {}, workspace = "w1"): Session => ({
    ...session(id, workspace, `2026-11-01T${String(hour).padStart(2, "0")}:00:00.000Z`),
    ...more,
  });
  const arranged = (sessions: Session[], sortBy: "created" | "last_activity" | "name", groupBy: "project" | "date" | "none" = "none") =>
    treeOf(projects, workspaces, sessions, { groupBy, sortBy, show: "active", now: new Date("2026-11-01T15:00:00.000Z") });

  // verifies: FLOW-ORGANIZE-SESSIONS-R09
  it("sorts by date created, newest first", () => {
    expect(ids(arranged([made("a", 9), made("c", 11), made("b", 10)], "created").loose)).toEqual(["c", "b", "a"]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R09
  it("sorts by last activity, newest first, taking a session's creation until it has one", () => {
    const sessions = [
      made("worked", 8, { last_activity_at: "2026-11-01T14:00:00.000Z" }),
      made("fresh", 13, { created_at: "2026-11-01T13:45:00.000Z" }),
      made("stale", 13, { last_activity_at: "2026-11-01T13:30:00.000Z" }),
    ];
    expect(ids(arranged(sessions, "last_activity").loose)).toEqual(["worked", "fresh", "stale"]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R09
  it("orders times, not their text, when a backend's time has no fraction", () => {
    // As text "12:00:00Z" sorts after "12:00:00.500Z", though it is earlier.
    const plain = { ...made("plain", 12), created_at: "2026-11-01T12:00:00Z" };
    const fraction = { ...made("fraction", 12), created_at: "2026-11-01T12:00:00.500Z" };
    expect(ids(arranged([plain, fraction], "created").loose)).toEqual(["fraction", "plain"]);
    expect(ids(arranged([plain, fraction], "last_activity").loose)).toEqual(["fraction", "plain"]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R09
  it("sorts by name in locale order, with untitled sessions last", () => {
    const sessions = [made("zebra", 9, { title: "Zebra" }), made("none", 13), made("blank", 12, { title: "" }), made("eclair", 10, { title: "\u00c9clair" }), made("apple", 11, { title: "apple" })];
    expect(ids(arranged(sessions, "name").loose)).toEqual(["apple", "eclair", "zebra", "none", "blank"]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R09
  it("breaks a tie by date created, newest first, in every sort", () => {
    const at = "2026-11-01T14:00:00.000Z";
    expect(ids(arranged([made("old", 8, { last_activity_at: at }), made("new", 9, { last_activity_at: at })], "last_activity").loose)).toEqual(["new", "old"]);
    expect(ids(arranged([made("old", 8, { title: "Same" }), made("new", 9, { title: "Same" })], "name").loose)).toEqual(["new", "old"]);
    expect(ids(arranged([made("old", 8), made("new", 9)], "name").loose)).toEqual(["new", "old"]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R09
  it("sorts within each group, the Pinned group too, and leaves the groups' order alone", () => {
    const sessions = [
      made("e-b", 9, { title: "B" }, "w2"),
      made("e-a", 8, { title: "A" }, "w2"),
      made("r-b", 11, { title: "B" }),
      made("r-a", 10, { title: "A" }),
      made("p-b", 13, { title: "B", pinned: true }),
      made("p-a", 12, { title: "A", pinned: true }),
    ];
    const tree = arranged(sessions, "name", "project");
    expect(ids(tree.pinned)).toEqual(["p-a", "p-b"]);
    expect(byGroup(tree)).toEqual([
      ["ersa", ["r-a", "r-b"]],
      ["engine", ["e-a", "e-b"]],
    ]);
    expect(byGroup(arranged(sessions.filter((s) => !s.pinned), "name", "date"))).toEqual([["today", ["r-a", "e-a", "r-b", "e-b"]]]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R31
  it("keeps a tile's place through everything but a new last activity", () => {
    const quiet = made("quiet", 9, { last_activity_at: "2026-11-01T14:00:00.000Z" });
    const busy = made("busy", 10, { last_activity_at: "2026-11-01T13:00:00.000Z" });
    const before = ids(arranged([quiet, busy], "last_activity").loose);
    expect(before).toEqual(["quiet", "busy"]);
    const streaming: Session = { ...busy, state: "running", last_event_seq: 40, tile: { state: "running", pending: [{ kind: "permission", request_id: "r" }], cost_usd_total: 1 } };
    expect(ids(arranged([quiet, streaming], "last_activity").loose)).toEqual(before);
    const ended = { ...streaming, state: "idle" as const, last_activity_at: "2026-11-01T14:30:00.000Z" };
    expect(ids(arranged([quiet, ended], "last_activity").loose)).toEqual(["busy", "quiet"]);
  });
});

// LAY-SHELL, Collapsing: a layout brief, so no requirement IDs.
describe("what a collapsed heading says", () => {
  const waiting = (id: string, kinds: ("permission" | "question" | "elicitation")[]): Session => ({
    ...session(id, "w", "2026-11-01T09:00:00.000Z"),
    tile: { state: "waiting_user", pending: kinds.map((kind, i) => ({ kind, request_id: `${id}-${i}` }) as Session["tile"]["pending"][number]) },
  });

  it("counts every session it holds, with no mark when none needs the user", () => {
    expect(collapsedOf([session("a", "w", "x"), session("b", "w", "y"), session("c", "w", "z")])).toEqual({ count: 3, tone: undefined, want: undefined });
    expect(collapsedOf([])).toEqual({ count: 0, tone: undefined, want: undefined });
  });

  it("marks the count in the accent when the only wants are questions", () => {
    expect(collapsedOf([session("a", "w", "x"), waiting("q", ["question"]), waiting("q2", ["question", "question"])])).toEqual({ count: 3, tone: "accent", want: "Has a question" });
  });

  it("marks it caution when any session wants a permission, over a question", () => {
    expect(collapsedOf([waiting("q", ["question"]), waiting("p", ["permission"])])).toEqual({ count: 2, tone: "caution", want: "Needs permission" });
    expect(collapsedOf([waiting("both", ["question", "permission"])])).toEqual({ count: 1, tone: "caution", want: "Needs permission" });
  });

  // The mark's accessible name says which wait it stands for, since the tone alone is a colour.
  it("marks a kind of request this window doesn't know as caution, named for no kind in particular", () => {
    expect(collapsedOf([waiting("u", ["elicitation"])])).toEqual({ count: 1, tone: "caution", want: "Needs you" });
    expect(collapsedOf([waiting("u", ["elicitation"]), waiting("q", ["question"])])).toMatchObject({ tone: "caution", want: "Needs you" });
    expect(collapsedOf([waiting("u", ["elicitation"]), waiting("p", ["permission"])])).toMatchObject({ want: "Needs permission" });
  });
});

describe("the tiles beneath a tile", () => {
  const projects = [project("ersa"), project("engine")];
  const workspaces = { "w-ersa": { project_id: "ersa" }, "w-engine": { project_id: "engine" } };
  const now = new Date(2026, 10, 7, 12, 0);
  const at = (hours: number, day = 7) => new Date(2026, 10, day, hours).toISOString();
  const started = (id: string, by: string, created: string, more: Partial<Session> = {}): Session => ({ ...session(id, "w-ersa", created), started_by: by, ...more });
  const arranged = (sessions: Session[], more: Partial<TreeArrangement> = {}) =>
    treeOf(projects, workspaces, sessions, { groupBy: "project", sortBy: "created", show: "active", now, ...more });
  const beneath = (tree: Tree) => Object.fromEntries([...tree.beneath].map(([id, under]) => [id, ids(under)]));

  // verifies: FLOW-ORGANIZE-SESSIONS-R40
  // verifies: FLOW-ORGANIZE-SESSIONS-R42
  it("sits a started session beneath its starting session's tile, in that tile's group, which keeps its own place", () => {
    const tree = arranged([
      session("lead", "w-ersa", at(9)),
      session("other", "w-ersa", at(10)),
      started("first", "lead", at(11)),
      // In engine's workspace, but beneath lead, in ersa's group.
      { ...started("second", "lead", at(12)), workspace_id: "w-engine" },
    ]);
    // lead keeps its place by its own date created, after other, though its started sessions are newer.
    expect(byGroup(tree)).toEqual([
      ["ersa", ["other", "lead"]],
    ]);
    expect(beneath(tree)).toEqual({ lead: ["second", "first"] });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R40
  it("nests a line two deep beneath the one top tile, so tiles nest one level only", () => {
    const tree = arranged([session("top", "w-ersa", at(9)), started("child", "top", at(10)), started("grandchild", "child", at(11))]);
    expect(byGroup(tree)[0]).toEqual(["ersa", ["top"]]);
    expect(beneath(tree)).toEqual({ top: ["grandchild", "child"] });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R42
  it.each([
    ["created", ["c", "b", "a"]],
    ["last_activity", ["a", "c", "b"]],
    ["name", ["b", "a", "c"]],
  ] as const)("sorts the tiles beneath a tile by the rail's sort: %s", (sortBy, order) => {
    const tree = arranged(
      [
        session("top", "w-ersa", at(8)),
        started("a", "top", at(9), { title: "Mango", last_activity_at: at(15) }),
        started("b", "top", at(10), { title: "Apple" }),
        started("c", "top", at(11), { title: "Zebra", last_activity_at: at(13) }),
      ],
      { sortBy },
    );
    expect(beneath(tree)).toEqual({ top: order });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R40
  // verifies: FLOW-ORGANIZE-SESSIONS-R42
  it("grouped by date, sits a started session in its starting session's date group, though made after midnight", () => {
    const tree = arranged([session("top", "w-ersa", at(23, 6)), started("next-day", "top", at(1, 7)), session("today", "w-ersa", at(2, 7))], { groupBy: "date" });
    expect(byGroup(tree)).toEqual([
      ["today", ["today"]],
      ["yesterday", ["top"]],
    ]);
    expect(beneath(tree)).toEqual({ top: ["next-day"] });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R40
  it("grouped by none, sits it beneath its starting session's tile in the one list", () => {
    const tree = arranged([session("top", "w-ersa", at(9)), started("s", "top", at(10))], { groupBy: "none" });
    expect(ids(tree.loose)).toEqual(["top"]);
    expect(beneath(tree)).toEqual({ top: ["s"] });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R40
  // verifies: FLOW-ORGANIZE-SESSIONS-R41
  it("follows a pinned starting session into the Pinned group, and shows a started session pinned alone in its own place", () => {
    const tree = arranged([
      { ...session("pinned-top", "w-ersa", at(9)), pinned: true },
      started("follows", "pinned-top", at(10)),
      { ...started("both-pinned", "pinned-top", at(11)), pinned: true },
      session("top", "w-ersa", at(8)),
      { ...started("apart", "top", at(12)), pinned: true },
    ]);
    expect(ids(tree.pinned)).toEqual(["apart", "pinned-top"]);
    expect(byGroup(tree)[0]).toEqual(["ersa", ["top"]]);
    expect(beneath(tree)).toEqual({ "pinned-top": ["both-pinned", "follows"] });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R41
  it("grouped by section, shows a started session in another section, No section counting as one, in its own place", () => {
    const sections: Section[] = [
      { id: "x", name: "X", created_at: at(1) },
      { id: "y", name: "Y", created_at: at(2) },
    ];
    const listed = [
      { ...session("top", "w-ersa", at(8)), section_id: "x" },
      { ...started("same", "top", at(9)), section_id: "x" },
      { ...started("other", "top", at(10)), section_id: "y" },
      started("none", "top", at(11)),
      session("loose-top", "w-ersa", at(7)),
      started("with-none", "loose-top", at(12)),
      { ...started("from-none", "loose-top", at(13)), section_id: "x" },
    ];
    const bySection = arranged(listed, { groupBy: "section", sections });
    expect(byGroup(bySection)).toEqual([
      ["x", ["from-none", "top"]],
      ["y", ["other"]],
      ["no_section", ["none", "loose-top"]],
    ]);
    expect(beneath(bySection)).toEqual({ top: ["same"], "loose-top": ["with-none"] });
    // Sections set apart only while grouping by section.
    expect(beneath(arranged(listed, { sections }))).toEqual({ top: ["none", "other", "same"], "loose-top": ["from-none", "with-none"] });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R41
  it.each([
    ["archived while the rail shows active sessions", "active", { archived: true }, {}],
    ["active while the rail shows archived sessions", "archived", {}, { archived: true }],
  ] as const)("shows a started session in its own place when its starting session is %s", (_, show, top, child) => {
    const tree = arranged([{ ...session("top", "w-ersa", at(9)), ...top }, { ...started("child", "top", at(10)), ...child }], { show });
    expect(byGroup(tree)[0]).toEqual(["ersa", ["child"]]);
    expect(beneath(tree)).toEqual({});
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R40
  it("showing all, nests an archived started session beneath an active one", () => {
    const tree = arranged([session("top", "w-ersa", at(9)), { ...started("child", "top", at(10)), archived: true }], { show: "all" });
    expect(beneath(tree)).toEqual({ top: ["child"] });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R41
  it("shows a started session whose starting session isn't listed, as a dormant or deleted one isn't, in its own place, and its own started sessions beneath it", () => {
    const tree = arranged([started("orphan", "gone", at(9)), started("child", "orphan", at(10))]);
    expect(byGroup(tree)[0]).toEqual(["ersa", ["orphan"]]);
    expect(beneath(tree)).toEqual({ orphan: ["child"] });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R49
  it("takes a session started by itself as started by none, and shows a line that leads back round, and what it started, each in its own place", () => {
    const tree = arranged([
      started("a", "b", at(9)),
      started("b", "a", at(10)),
      started("from-loop", "a", at(11)),
      started("self", "self", at(12)),
      started("from-self", "self", at(13)),
    ]);
    expect(byGroup(tree)[0]).toEqual(["ersa", ["self", "from-loop", "b", "a"]]);
    // A session started by itself has no starting session, so what it started sits beneath it.
    expect(beneath(tree)).toEqual({ self: ["from-self"] });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R49
  it("shows each session of a line that leads back round in its own place though one is pinned, and nests beneath what one of them started", () => {
    const tree = arranged([
      { ...started("a", "b", at(9)), pinned: true },
      started("b", "a", at(10)),
      started("from-loop", "b", at(11)),
      started("grandchild", "from-loop", at(12)),
    ]);
    expect(ids(tree.pinned)).toEqual(["a"]);
    expect(byGroup(tree)[0]).toEqual(["ersa", ["from-loop", "b"]]);
    expect(beneath(tree)).toEqual({ "from-loop": ["grandchild"] });
  });
});
