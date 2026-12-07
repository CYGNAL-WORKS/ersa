import { describe, expect, it } from "vitest";
import { DEFAULT_ARRANGEMENT, arrangementOf, collapsePatch, collapseStartedPatch, RESET_PATCH, choicePatch } from "./arrangement";
import { mergePatch } from "./settings";

describe("the rail's arrangement in Core's settings", () => {
  it("reads the defaults from settings that hold none of the rail's keys", () => {
    expect(arrangementOf({})).toEqual(DEFAULT_ARRANGEMENT);
    expect(arrangementOf(undefined)).toEqual(DEFAULT_ARRANGEMENT);
    expect(DEFAULT_ARRANGEMENT).toEqual({ groupBy: "project", sortBy: "created", show: "active", collapsed: {}, collapsedStarted: [] });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R13
  it("reads back the grouping, the sort, the filter and each grouping's collapsed groups it saved, as a restart does", () => {
    let settings: unknown = { new_session: { last_used: {} } };
    for (const patch of [choicePatch({ groupBy: "date" }), choicePatch({ sortBy: "last_activity" }), choicePatch({ show: "all" }), collapsePatch("date", ["today", "pinned"]), collapsePatch("project", ["p1"])])
      settings = mergePatch(settings, patch);
    expect(settings).toEqual({
      new_session: { last_used: {} },
      rail: { group_by: "date", sort_by: "last_activity", show: "all", collapsed: { date: ["today", "pinned"], project: ["p1"] } },
    });
    expect(arrangementOf(settings)).toEqual({ groupBy: "date", sortBy: "last_activity", show: "all", collapsed: { date: ["today", "pinned"], project: ["p1"] }, collapsedStarted: [] });
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R13
  it("reads back grouping by section and the sections collapsed in it, No section included", () => {
    const settings = mergePatch(mergePatch({}, choicePatch({ groupBy: "section" })), collapsePatch("section", ["s1", "no_section"]));
    expect(settings).toEqual({ rail: { group_by: "section", collapsed: { section: ["s1", "no_section"] } } });
    expect(arrangementOf(settings)).toEqual({ groupBy: "section", sortBy: "created", show: "active", collapsed: { section: ["s1", "no_section"] }, collapsedStarted: [] });
  });

  it("reads a value it does not know as the default, since settings are the user's and may hold anything", () => {
    const odd = { rail: { group_by: "folder", show: 3, collapsed: { project: ["p1", 7], date: "today", none: null } } };
    expect(arrangementOf(odd)).toEqual({ groupBy: "project", sortBy: "created", show: "active", collapsed: { project: ["p1"] }, collapsedStarted: [] });
    expect(arrangementOf({ rail: { collapsed_started: ["s1", 2, null] } }).collapsedStarted).toEqual(["s1"]);
    expect(arrangementOf({ rail: { collapsed_started: "s1" } }).collapsedStarted).toEqual([]);
    expect(arrangementOf({ rail: "flat" })).toEqual(DEFAULT_ARRANGEMENT);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R44
  it("reads back the tiles whose tiles beneath are collapsed, the same whatever the grouping, as a restart does", () => {
    const settings = mergePatch(mergePatch({ rail: { group_by: "date" } }, collapseStartedPatch(["s1", "s2"])), choicePatch({ groupBy: "section" }));
    expect(settings).toEqual({ rail: { group_by: "section", collapsed_started: ["s1", "s2"] } });
    expect(arrangementOf(settings).collapsedStarted).toEqual(["s1", "s2"]);
    // A new list replaces the one Core has, so expanding one keeps the rest.
    expect(arrangementOf(mergePatch(settings, collapseStartedPatch(["s2"]))).collapsedStarted).toEqual(["s2"]);
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R14
  // verifies: FLOW-ORGANIZE-SESSIONS-R44
  it("resets the grouping, the sort, the filter, every collapsed group and every collapsed tile, and nothing outside the rail's keys", () => {
    expect(RESET_PATCH).toEqual({ rail: { group_by: null, sort_by: null, show: null, collapsed: null, collapsed_started: null } });
    const settings = {
      new_session: { last_used: { p1: { host_id: "local" } } },
      rail: { group_by: "none", sort_by: "name", show: "archived", collapsed: { none: ["pinned"] }, collapsed_started: ["s1"] },
    };
    const reset = mergePatch(settings, RESET_PATCH);
    expect(reset).toEqual({ new_session: { last_used: { p1: { host_id: "local" } } }, rail: {} });
    expect(arrangementOf(reset)).toEqual({ groupBy: "project", sortBy: "created", show: "active", collapsed: {}, collapsedStarted: [] });
  });

  it("merges a patch as RFC 7386 does: objects merge, arrays and values replace, null removes", () => {
    expect(mergePatch({ a: { b: 1, c: [1, 2] } }, { a: { c: [3], d: null } })).toEqual({ a: { b: 1, c: [3] } });
    expect(mergePatch("text", { a: 1 })).toEqual({ a: 1 });
    expect(mergePatch({ a: 1 }, null)).toBeNull();
  });
});
