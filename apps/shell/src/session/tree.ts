// The rail's tree, decided from Core's projects, workspaces and sessions and the rail's arrangement (LAY-SHELL, The
// rail; FLOW-ORGANIZE-SESSIONS): the pinned sessions, the groups with headings, and the sessions under none. The
// component only draws this.

import type { Project, Section, Session, Workspace } from "../protocol/core-api.gen";
import { newestFirst, timeOf } from "./controls";
import { DEFAULT_ARRANGEMENT, type GroupBy, type Show, type SortBy } from "./arrangement";
import { t } from "../catalog";
import { wantTone } from "./tile";

/** A date group's key, also its key among the collapsed groups (PROTO-CORE-API, Settings). */
export type DateKey = "today" | "yesterday" | "previous_7_days" | "older";
export const DATE_KEYS: readonly DateKey[] = ["today", "yesterday", "previous_7_days", "older"];

/** "No section"'s key, also its key among the collapsed groups (PROTO-CORE-API, Settings). */
const NO_SECTION_KEY = "no_section" as const;

/**
 * A group with a heading, after the Pinned group: a project, a section, "No section", or a date group. Its `key` is
 * its collapsed-group key: a project's or section's id, `no_section`, or a date group's key.
 */
export type Group =
  | { kind: "project"; key: string; project: Project; sessions: Session[] }
  | { kind: "section"; key: string; section: Section; sessions: Session[] }
  | { kind: "no_section"; key: typeof NO_SECTION_KEY; sessions: Session[] }
  | { kind: "date"; key: DateKey; sessions: Session[] };

export interface Tree {
  /** The pinned sessions shown, in the chosen sort: they lead the rail in the Pinned group and appear nowhere else (FLOW-ORGANIZE-SESSIONS-R01). */
  pinned: Session[];
  /** The groups with headings, in order, each with its sessions in the chosen sort. Grouped by project, a project may have none. */
  groups: Group[];
  /**
   * The sessions under no heading, in the chosen sort: grouped by project, those whose project the window can't tell, at
   * the end; grouped by none, every session not pinned (R08).
   */
  loose: Session[];
  /**
   * The started sessions whose tiles sit beneath another tile, by the id of the tile they sit beneath, each list in the
   * chosen sort (FLOW-ORGANIZE-SESSIONS-R40, R42). They are in none of the lists above: only the tile they sit beneath
   * is, placed by its own session alone. A tile with none beneath it is not here.
   */
  beneath: ReadonlyMap<string, readonly Session[]>;
}

/** How the tree is arranged: the grouping, the sort and the filter of the rail's arrangement, and today, for date groups. */
export interface TreeArrangement {
  groupBy: GroupBy;
  sortBy: SortBy;
  show: Show;
  /** Now, whose local date the date groups count from. */
  now: Date;
  /** The sections, as Core lists them, in the order they were made: the groups when grouping by section. */
  sections?: readonly Section[];
  /** The projects whose workspaces could not be read: each keeps its heading, with no tiles, to say so. */
  unread?: ReadonlySet<string>;
}

/**
 * The tree. The filter leaves out what it does not show, pinned sessions too (R11). A pinned session is in the
 * Pinned group, wherever it belongs. Grouped by project, any other belongs to the project of its workspace; one whose
 * workspace is not known, or whose workspace's project is not listed, is loose, so a session is never missing from
 * the rail. Only a project with tiles beneath it has its group, or one whose workspaces could not be read, whose
 * heading says so (LAY-SHELL, Projects). Grouped by date, each is in its date group (R07), and only groups with
 * sessions are there. Grouped by section, every section has its group, empty or not and whatever the filter, in
 * the order Core lists them, which is the order they were made; then "No section", while it holds a session, for one
 * in none or in a section Core no longer lists (R04). Pinning changes none of this: unpinned, a session is back where
 * it belongs.
 */
export function treeOf(
  projects: readonly Project[],
  workspaces: Readonly<Record<string, Pick<Workspace, "project_id">>>,
  sessions: readonly Session[],
  { groupBy, sortBy, show, now, sections = [], unread }: TreeArrangement = { ...DEFAULT_ARRANGEMENT, now: new Date() },
): Tree {
  const pinned: Session[] = [];
  const loose: Session[] = [];
  const shown = sessions.filter((s) => shows(show, s));
  const topOf = topsOf(shown, groupBy === "section" ? sections : undefined);
  const beneath = new Map<string, Session[]>();
  const byProject = new Map<string, Session[]>(projects.map((p) => [p.id, []]));
  const byDate = new Map<DateKey, Session[]>(DATE_KEYS.map((k) => [k, []]));
  const bySection = new Map<string, Session[]>(sections.map((section) => [section.id, []]));
  const inNone: Session[] = [];
  for (const s of sortedBy(shown, sortBy)) {
    // A started session's tile sits beneath its top tile, in that tile's group; the sort keeps them in order (R42).
    const top = topOf.get(s.id);
    if (top !== undefined) {
      const under = beneath.get(top) ?? [];
      under.push(s);
      beneath.set(top, under);
      continue;
    }
    if (s.pinned) {
      pinned.push(s);
      continue;
    }
    if (groupBy === "date") {
      byDate.get(dateGroupOf(s.created_at, now))?.push(s);
      continue;
    }
    if (groupBy === "section") {
      (bySection.get(s.section_id ?? "") ?? inNone).push(s);
      continue;
    }
    const projectId = groupBy === "project" ? workspaces[s.workspace_id]?.project_id : undefined;
    const group = projectId === undefined ? undefined : byProject.get(projectId);
    if (group) group.push(s);
    else loose.push(s);
  }
  const groups: Group[] =
    groupBy === "project"
      ? projects
          .map((project) => ({ kind: "project" as const, key: project.id, project, sessions: byProject.get(project.id) ?? [] }))
          .filter((g) => g.sessions.length > 0 || unread?.has(g.key))
      : groupBy === "date"
        ? DATE_KEYS.map((key) => ({ kind: "date" as const, key, sessions: byDate.get(key) ?? [] })).filter((g) => g.sessions.length > 0)
        : groupBy === "section"
          ? [
              ...sections.map((section) => ({ kind: "section" as const, key: section.id, section, sessions: bySection.get(section.id) ?? [] })),
              ...(inNone.length > 0 ? [{ kind: "no_section" as const, key: NO_SECTION_KEY as typeof NO_SECTION_KEY, sessions: inNone }] : []),
            ]
          : [];
  return { pinned, groups, loose, beneath };
}

/**
 * The sessions whose tiles sit beneath `id`'s tile in the rail as arranged, as `treeOf` places them: those a move of it
 * to a section takes along, so they stay beneath it (FLOW-ORGANIZE-SESSIONS-R50). `sections` is given while grouping
 * by section, as for `treeOf`.
 */
export function beneathOf(sessions: readonly Session[], id: string, show: Show, sections: readonly Section[] | undefined): Session[] {
  const shown = sessions.filter((s) => shows(show, s));
  const tops = topsOf(shown, sections);
  return shown.filter((s) => tops.get(s.id) === id);
}

/**
 * For each shown session whose tile sits beneath another, the id of that tile (FLOW-ORGANIZE-SESSIONS, Where a started
 * session sits). A started session sits beneath its starting session when the rail shows that session and the user
 * has not placed the two apart (R41); its starting session's tile, or the tile that one sits beneath, is the tile it
 * sits beneath, so tiles nest one level only (R40). `sections`, given while grouping by section, sets apart two
 * sessions in different sections, a section Core no longer lists counting as "No section", as the groups do.
 */
function topsOf(shown: readonly Session[], sections: readonly Section[] | undefined): Map<string, string> {
  const byId = new Map(shown.map((s) => [s.id, s]));
  const listed = new Set(sections?.map((section) => section.id));
  const sectionOf = (s: Session) => (s.section_id !== undefined && s.section_id !== null && listed.has(s.section_id) ? s.section_id : NO_SECTION_KEY);
  // A session started by itself has no starting session (R49).
  const rawStarterOf = (s: Session) => (s.started_by === undefined || s.started_by === s.id ? undefined : byId.get(s.started_by));
  const looped = loopsOf(shown, rawStarterOf);
  // The session a shown session sits beneath, when it nests at all.
  const starterOf = (s: Session): Session | undefined => {
    const starter = rawStarterOf(s);
    // A line that leads back round, which Core never lists, and what its sessions started, sit in their own places
    // (R49), whatever the user placed where. So no line followed below ever comes back on itself.
    if (!starter || looped.has(s.id) || looped.has(starter.id)) return undefined;
    // Pinned while its starting session is not: the user placed it apart. The other way, it follows its starting session.
    if (s.pinned && !starter.pinned) return undefined;
    if (sections && sectionOf(s) !== sectionOf(starter)) return undefined;
    return starter;
  };
  const tops = new Map<string, string>();
  for (const s of shown) {
    // Up the line to the session that sits in its own place: the tile it sits beneath (R40).
    let top = s;
    for (let next = starterOf(top); next; next = starterOf(top)) top = next;
    if (top !== s) tops.set(s.id, top.id);
  }
  return tops;
}

/** The ids of the sessions whose starting sessions lead back round to them (FLOW-ORGANIZE-SESSIONS-R49). */
function loopsOf(shown: readonly Session[], starterOf: (s: Session) => Session | undefined): Set<string> {
  const looped = new Set<string>();
  const walked = new Set<string>();
  for (const s of shown) {
    // Up from s, until a session walked before: a loop is found once, on the walk that first comes round to it.
    const path: string[] = [];
    for (let at: Session | undefined = s; at && !walked.has(at.id); at = starterOf(at)) {
      walked.add(at.id);
      path.push(at.id);
      const next = starterOf(at);
      const from = next ? path.indexOf(next.id) : -1;
      if (from >= 0) for (const id of path.slice(from)) looped.add(id);
    }
  }
  return looped;
}

// The user's locale, as the webview reports it (R09).
const names = new Intl.Collator();

/** A session's last activity, for sorting: its creation until a turn has ended (R09). */
function lastActivityOf(session: Session): string {
  return session.last_activity_at ?? session.created_at;
}

function byName(a: Session, b: Session): number {
  // Untitled sessions go last, and tie with each other.
  if (!a.title || !b.title) return (a.title ? 0 : 1) - (b.title ? 0 : 1);
  return names.compare(a.title, b.title);
}

/** Each sort: what it reads of a session, and how it compares two; a tie keeps the order it is given (R09). */
const SORTS: Record<SortBy, { read: (s: Session) => string | undefined; compare: (a: Session, b: Session) => number }> = {
  created: { read: (s) => s.created_at, compare: () => 0 },
  last_activity: { read: lastActivityOf, compare: (a, b) => timeOf(lastActivityOf(b)) - timeOf(lastActivityOf(a)) },
  name: { read: (s) => s.title, compare: byName },
};

/** The sessions in the chosen sort, ties by date created, newest first (R09), since a sort keeps the order of equals. */
function sortedBy(sessions: readonly Session[], sortBy: SortBy): Session[] {
  return newestFirst(sessions).sort(SORTS[sortBy].compare);
}

/** What the chosen sort reads of a session, its tie-break included: while it holds, the tile keeps its place (FLOW-ORGANIZE-SESSIONS-R31). */
export function sortValueOf(session: Session, sortBy: SortBy): string {
  return `${SORTS[sortBy].read(session)}/${session.created_at}`;
}

/** Whether the filter shows the session (R11): showing All, an archived one too, its tile marked as archived. */
function shows(show: Show, session: Session): boolean {
  // A session from an older Core may carry no archived mark: it is not archived.
  return show === "all" || (show === "archived") === (session.archived === true);
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * The date group of a session created at `createdAt`, by its local date against today's (R07): Today, Yesterday,
 * Previous 7 days for the six days before those, else Older. By creation, so a session never changes group as it
 * works; one created later than now, by a clock set wrong, is Today.
 */
export function dateGroupOf(createdAt: string, now: Date): DateKey {
  const created = new Date(createdAt);
  const days = calendarDaysApart(now, created);
  if (Number.isNaN(days)) return "older";
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return days <= 7 ? "previous_7_days" : "older";
}

/** Calendar days from `earlier` to `later` in local time; rounded, since a day across a daylight-saving change is 23 or 25 hours. */
export function calendarDaysApart(later: Date, earlier: Date): number {
  return Math.round((localMidnight(later) - localMidnight(earlier)) / DAY);
}

function localMidnight(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

/** What a collapsed group heading says of the sessions it holds (LAY-SHELL, Collapsing). */
export interface Collapsed {
  count: number;
  /** When any of them needs the user, the tone of what they want: a permission request's over a question's. */
  tone?: "accent" | "caution";
  /** The mark's accessible name: which wait the tone stands for, since a colour alone says nothing to a listener. */
  want?: string;
}

/** What a collapsed heading says: how many sessions it holds, and the tone and name of the mark that leads the count. */
export function collapsedOf(sessions: readonly Session[]): Collapsed {
  const pending = sessions.flatMap((s) => s.tile.pending);
  const tones = sessions.filter((s) => s.tile.pending.length > 0).map((s) => wantTone(s.tile.pending));
  const tone = tones.includes("caution") ? "caution" : tones.length > 0 ? "accent" : undefined;
  // A permission request is named first, as it wins the tone; questions alone are named so; any other mix is a kind
  // this window doesn't know, named for none.
  const want =
    pending.length === 0
      ? undefined
      : pending.some((p) => p.kind === "permission")
        ? t("rail.tile.permissionWant")
        : pending.every((p) => p.kind === "question")
          ? t("rail.tile.questionWant")
          : t("rail.tile.needsYouWant");
  return { count: sessions.length, tone, want };
}
