// What the sessions page lists and how it says when a session was last active (FLOW-ORGANIZE-SESSIONS, step 9;
// docs/design/RAIL.md, The sessions page). Free of React, and of the rail's arrangement: the page lists every session
// whatever the rail's grouping, filter or collapsed groups.

import { t } from "../catalog";
import type { Project, Session, Workspace } from "../protocol/core-api.gen";
import { titleOf } from "./tile";
import { calendarDaysApart } from "./tree";

export type SessionsTab = "active" | "archived";

type Listed = Pick<Session, "archived" | "title" | "created_at" | "last_activity_at">;

/** A session's time on the page: its last activity, else its creation. */
const timeOf = (s: Pick<Session, "created_at" | "last_activity_at">) => s.last_activity_at ?? s.created_at;

/** Milliseconds since the epoch, so the two kinds of timestamp compare whatever their precision; 0 if unreadable. */
const millis = (iso: string) => Date.parse(iso) || 0;

/**
 * The rows for a tab and the search text (R16, R17): newest first by last activity, taking creation for it until the
 * session has one, and only those whose title, as the page shows it, contains the text, ignoring case.
 */
export function pageRows<S extends Listed>(sessions: readonly S[], tab: SessionsTab, search: string): S[] {
  return newestMatching(
    sessions.filter((s) => s.archived === (tab === "archived")),
    search,
  );
}

/**
 * Sessions newest first by last activity, taking creation for it until a session has one, and only those whose title,
 * as Ersa shows it ("Untitled session" for none), contains `search`, ignoring case. The sessions page's rule
 * (FLOW-ORGANIZE-SESSIONS-R16, R17) and the Resume list's (FLOW-RESUME-SESSION-R34) are the same rule.
 */
export function newestMatching<S extends Omit<Listed, "archived">>(sessions: readonly S[], search: string): S[] {
  const wanted = search.toLowerCase();
  return sessions.filter((s) => titleOf(s).toLowerCase().includes(wanted)).sort((a, b) => millis(timeOf(b)) - millis(timeOf(a)));
}

/** What a list names a row's place by: the projects and workspaces as last read, and the hosts. */
export interface Places {
  projects?: readonly Project[];
  workspaces: Readonly<Record<string, Pick<Workspace, "project_id">>>;
  /** The local machine's host id: a row on any other host is named with its host. */
  localHost?: string;
  /** Each host's name, by id; a host not listed is named by its id. */
  hostNames?: Readonly<Record<string, string>>;
}

/**
 * Where a row's session ran, as the sessions page and the Resume list name it: its project's name, when the window
 * knows its workspace and project, and its host when that is not the local machine.
 */
export function placeOf(s: Pick<Session, "workspace_id" | "host_id">, places: Places): { project?: string; host?: string } {
  const workspace = places.workspaces[s.workspace_id];
  const project = workspace && places.projects?.find((p) => p.id === workspace.project_id)?.name;
  const local = places.localHost === undefined || s.host_id === places.localHost;
  return { project, host: local ? undefined : (places.hostNames?.[s.host_id] ?? s.host_id) };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// The date reads in the locale the catalog is in, in the user's own time zone.
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

/** When a row's session was last active, as the page words it: "Just now", "5 minutes ago", "Yesterday", then a date. */
export function lastActive(session: Pick<Session, "created_at" | "last_activity_at">, now: Date): string {
  const when = new Date(timeOf(session));
  if (Number.isNaN(when.getTime())) return "";
  const since = now.getTime() - when.getTime();
  // A time ahead of this machine's clock reads as now.
  if (since < MINUTE) return t("rail.sessionsPage.justNowLabel");
  if (since < HOUR) return t("rail.sessionsPage.minutesAgoLabel", { count: Math.floor(since / MINUTE) });
  const days = calendarDaysApart(now, when);
  if (days === 0) return t("rail.sessionsPage.hoursAgoLabel", { count: Math.floor(since / HOUR) });
  if (days === 1) return t("rail.sessionsPage.yesterdayLabel");
  return date.format(when);
}
