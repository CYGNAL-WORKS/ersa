// How the user has the rail arranged (FLOW-ORGANIZE-SESSIONS, steps 4, 6 and 7): its grouping, its sort, what it shows, and
// the groups collapsed in each grouping. Core keeps it in the user's settings under `rail` (PROTO-CORE-API,
// Settings), so it survives a restart of Ersa and of Core (R13); the window only reads it and sends changes as merge
// patches. Pins and sections are the sessions' own and live in Core's records, not here.

import { useCallback, useEffect, useState } from "react";
import { type Settings, type Unread, objectOr } from "./settings";

/** How the rail groups the sessions after the Pinned group, named as `rail.group_by` names it. */
export type GroupBy = "project" | "section" | "date" | "none";
/** How the tiles are sorted within each group (FLOW-ORGANIZE-SESSIONS-R09), named as `rail.sort_by` names it. */
export type SortBy = "created" | "last_activity" | "name";
/** Which sessions the rail shows (FLOW-ORGANIZE-SESSIONS-R11). */
export type Show = "active" | "archived" | "all";

export const GROUP_BYS: readonly GroupBy[] = ["project", "section", "date", "none"];
export const SORT_BYS: readonly SortBy[] = ["created", "last_activity", "name"];
export const SHOWS: readonly Show[] = ["active", "archived", "all"];

export interface RailArrangement {
  groupBy: GroupBy;
  sortBy: SortBy;
  show: Show;
  /**
   * The keys of the groups collapsed in each grouping (R12): `pinned`, a project's or section's id, `no_section`, or a date group's key. A
   * grouping with none collapsed may be absent.
   */
  collapsed: Partial<Record<GroupBy, readonly string[]>>;
  /**
   * The sessions whose tiles have the tiles beneath them collapsed, by id, the same in every grouping
   * (FLOW-ORGANIZE-SESSIONS-R44); every other tile's are expanded.
   */
  collapsedStarted: readonly string[];
}

/** The choices the arrange menu names: the arrangement but for what is collapsed. */
export type ArrangeChoices = Pick<RailArrangement, "groupBy" | "sortBy" | "show">;

/** What Reset to defaults returns to (R14), and what settings that hold nothing of the rail read as. */
export const DEFAULT_ARRANGEMENT: RailArrangement = { groupBy: "project", sortBy: "created", show: "active", collapsed: {}, collapsedStarted: [] };

/** A JSON merge patch (RFC 7386), as `settings.set` takes it. */
export type Patch = { rail: Record<string, unknown> };

/** The patch that chooses a grouping, a sort or a filter. */
export function choicePatch(choice: { groupBy: GroupBy } | { sortBy: SortBy } | { show: Show }): Patch {
  if ("groupBy" in choice) return { rail: { group_by: choice.groupBy } };
  if ("sortBy" in choice) return { rail: { sort_by: choice.sortBy } };
  return { rail: { show: choice.show } };
}

/** The patch that keeps `keys` as the groups collapsed in `groupBy`; an array replaces the one Core has. */
export function collapsePatch(groupBy: GroupBy, keys: readonly string[]): Patch {
  return { rail: { collapsed: { [groupBy]: [...keys] } } };
}

/** The patch that keeps `ids` as the sessions whose tiles beneath are collapsed (R44); an array replaces the one Core has. */
export function collapseStartedPatch(ids: readonly string[]): Patch {
  return { rail: { collapsed_started: [...ids] } };
}

/**
 * Reset to defaults (R14, R44): each `rail.*` key sent as null, which removes it, so each reads as its default. Pins and
 * sections are not settings, so they stay.
 */
export const RESET_PATCH: Patch = { rail: { group_by: null, sort_by: null, show: null, collapsed: null, collapsed_started: null } };

/** The rail's arrangement in `settings`. Settings are the user's and may hold anything: what does not read is the default. */
export function arrangementOf(settings: unknown): RailArrangement {
  const rail = objectOr(objectOr(settings)?.rail);
  const groupBy = GROUP_BYS.find((g) => g === rail?.group_by) ?? DEFAULT_ARRANGEMENT.groupBy;
  const sortBy = SORT_BYS.find((s) => s === rail?.sort_by) ?? DEFAULT_ARRANGEMENT.sortBy;
  const show = SHOWS.find((s) => s === rail?.show) ?? DEFAULT_ARRANGEMENT.show;
  const stored = objectOr(rail?.collapsed);
  const collapsed: RailArrangement["collapsed"] = {};
  for (const g of GROUP_BYS) {
    const keys = stored?.[g];
    if (Array.isArray(keys)) collapsed[g] = keys.filter((k): k is string => typeof k === "string");
  }
  const started = rail?.collapsed_started;
  const collapsedStarted = Array.isArray(started) ? started.filter((id): id is string => typeof id === "string") : [];
  return { groupBy, sortBy, show, collapsed, collapsedStarted };
}

/** A problem with the arrangement the rail says: it could not be read, or a change could not be saved. */
export interface ArrangeProblem {
  kind: "read" | "save";
  message: string;
}

/**
 * The rail's arrangement as the window shows it, from Core's settings (`settings`), so the rail changes at once and a
 * change Core refuses is dropped. The rail says why a change was refused until its next change, and that the settings
 * can't be read until a later read succeeds or the user changes the arrangement (FLOW-ORGANIZE-SESSIONS, Saving fails).
 * Only the rail's own changes count: another setting's refusal is not the rail's to say.
 */
export function useRailArrangement(settings: Settings) {
  const { change: send, unread } = settings;
  // Why the rail's last change was refused, until its next change.
  const [refused, setRefused] = useState<string>();
  // The failed read the user has changed the arrangement since, which the rail no longer says.
  const [dismissed, setDismissed] = useState<Unread>();
  const problem: ArrangeProblem | undefined =
    unread && unread !== dismissed ? { kind: "read", message: unread.message } : refused !== undefined ? { kind: "save", message: refused } : undefined;
  const change = useCallback(
    (patch: Patch) => {
      setRefused(undefined);
      setDismissed(unread);
      send(patch).catch((message: string) => setRefused(message));
    },
    [send, unread],
  );
  return { arrangement: arrangementOf(settings.settings), reading: settings.reading, problem, change };
}

/** Now, taken again just after each local midnight: what the date groups count from (FLOW-ORGANIZE-SESSIONS-R07). */
export function useLocalDay(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    // A second past midnight, so a timer that fires a little early still lands on the new day.
    const timer = setTimeout(() => setNow(new Date()), next.getTime() - Date.now() + 1000);
    return () => clearTimeout(timer);
  }, [now]);
  return now;
}
