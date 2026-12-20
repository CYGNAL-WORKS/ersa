import { describe, expect, it } from "vitest";
import { type StageAction, type StageState, initialStage, showsScreen, stage } from "./stage";

const run = (actions: StageAction[], from: StageState = initialStage) => actions.reduce(stage, from);

/** The first message sent from the new-session screen. */
const SENT = { text: "Fix the build", attachments: [] };

describe("the sessions page on the stage", () => {
  const onPage = run([{ type: "listed", newest: "s1" }, { type: "allSessions" }]);

  // verifies: FLOW-ORGANIZE-SESSIONS-R20
  it("shows over the active session, which stays active", () => {
    expect(onPage.page).toBe("sessions");
    expect(onPage.activeId).toBe("s1");
    expect(onPage.composing).toBeUndefined();
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R18
  it("gives way when a session is chosen, which becomes the active one", () => {
    const chosen = stage(onPage, { type: "select", id: "s2" });
    expect(chosen.page).toBeUndefined();
    expect(chosen.activeId).toBe("s2");
  });

  it("gives way to New session", () => {
    const composing = stage(onPage, { type: "newSession" });
    expect(composing.page).toBeUndefined();
    expect(composing.composing).toBeDefined();
  });

  it("stays when the active session is archived or deleted from it, with the new-session screen behind it", () => {
    const left = stage(onPage, { type: "activeLeft" });
    expect(left.page).toBe("sessions");
    expect(left.composing).toBeDefined();
  });

  // verifies: FLOW-ORGANIZE-SESSIONS-R16
  it("waits for a start under way, which finishes on the screen it began on", () => {
    const sending = run([{ type: "newSession", projectId: "p1" }, { type: "sending", message: SENT }]);
    expect(stage(sending, { type: "allSessions" }).page).toBeUndefined();
  });
});

// LAY-SHELL, The settings page: it stands over the stage as the sessions page does, and New session, View all or its own
// Close leaves it.
describe("the settings page on the stage", () => {
  const onSettings = run([{ type: "listed", newest: "s1" }, { type: "settings" }]);

  it("shows over the active session, which stays active", () => {
    expect(onSettings.page).toBe("settings");
    expect(onSettings.activeId).toBe("s1");
    expect(onSettings.composing).toBeUndefined();
  });

  it("gives way to a chosen session, to New session and to View all", () => {
    expect(stage(onSettings, { type: "select", id: "s2" }).page).toBeUndefined();
    expect(stage(onSettings, { type: "select", id: "s2" }).activeId).toBe("s2");
    expect(stage(onSettings, { type: "newSession" }).page).toBeUndefined();
    expect(stage(onSettings, { type: "allSessions" }).page).toBe("sessions");
  });

  it("closes to the session or the new-session screen behind it, never another page", () => {
    const closed = stage(onSettings, { type: "closeSettings" });
    expect(closed.page).toBeUndefined();
    expect(closed.activeId).toBe("s1");
    const fromPage = run([{ type: "listed", newest: "s1" }, { type: "allSessions" }, { type: "settings" }, { type: "closeSettings" }]);
    expect(fromPage.page).toBeUndefined();
    // Closing is the settings page's own: it leaves another page as it is.
    const onPage = run([{ type: "allSessions" }]);
    expect(stage(onPage, { type: "closeSettings" })).toBe(onPage);
  });

  it("takes the sessions page's place when chosen from it", () => {
    expect(stage(run([{ type: "allSessions" }]), { type: "settings" }).page).toBe("settings");
  });

  it("stays when the active session is archived or deleted, with the new-session screen behind it", () => {
    const left = stage(onSettings, { type: "activeLeft" });
    expect(left.page).toBe("settings");
    expect(left.composing).toBeDefined();
  });

  it("waits for a start under way, as the sessions page does", () => {
    const sending = run([{ type: "newSession", projectId: "p1" }, { type: "sending", message: SENT }]);
    expect(stage(sending, { type: "settings" }).page).toBeUndefined();
  });
});

describe("the stage", () => {
  // verifies: FLOW-NEW-SESSION-R01
  it("draws the screen afresh on each New session, so its composer takes focus each time", () => {
    const first = run([{ type: "newSession", projectId: "p1" }]);
    const again = stage(first, { type: "newSession", projectId: "p2" });
    const same = stage(again, { type: "newSession", projectId: "p2" });
    expect(new Set([first.composing?.key, again.composing?.key, same.composing?.key]).size).toBe(3);
    expect(same.composing?.projectId).toBe("p2");
  });

  // verifies: FLOW-NEW-SESSION-R08
  // verifies: FLOW-SEND-MESSAGE-R03
  it("keeps the screen as it was when stop ends a start, saying nothing", () => {
    const sending = run([{ type: "newSession", projectId: "p1" }, { type: "sending", message: SENT }]);
    const stopped = stage(sending, { type: "stopped" });
    expect(stopped.composing).toEqual(sending.composing);
    expect(stopped.starting).toBeUndefined();
    expect(stopped.activeId).toBeUndefined();
  });

  it("keeps the screen as it was when a start fails, with the failure shown", () => {
    const sending = run([{ type: "newSession", projectId: "p1" }, { type: "sending", message: SENT }]);
    const failed = stage(sending, { type: "failed", message: "the backend could not be started: not logged in" });
    // The same screen, not drawn afresh: its composer, and the message in it, stay.
    expect(failed.composing).toEqual(sending.composing);
    expect(failed.starting).toEqual({ state: "failed", message: "the backend could not be started: not logged in" });
    expect(failed.activeId).toBeUndefined();
  });

  // verifies: FLOW-NEW-SESSION-R12
  it("makes a started session the active one, and shows it once the window follows it", () => {
    const started = run([
      { type: "listed", newest: "s-old" },
      { type: "newSession", projectId: "p1" },
      { type: "sending", message: SENT },
      { type: "started", id: "s-new", held: true },
    ]);
    // Still the screen, sending, until the transcript can show: never an empty stage between them.
    expect(started).toMatchObject({ activeId: "s-new", opening: "s-new", starting: { state: "sending" } });
    expect(started.composing).toBeDefined();
    expect(stage(started, { type: "followed", id: "s-old" })).toMatchObject({ opening: "s-new", starting: { state: "sending" } });
    const shown = stage(started, { type: "followed", id: "s-new" });
    expect(shown).toMatchObject({ activeId: "s-new", composing: undefined, starting: undefined, opening: undefined });
  });

  // verifies: FLOW-NEW-SESSION-R12
  it("settles the first session ever started, whose tile arrives before its start does", () => {
    // No session yet: the default screen. While the first message is on its way, Core's tile for the new session
    // makes the window read the list again, which offers the newest session before the start has answered.
    let state = run([{ type: "sending", message: SENT }, { type: "listed", newest: "s-new" }]);
    expect(state.activeId).toBeUndefined();
    state = stage(state, { type: "started", id: "s-new", held: true });
    state = stage(state, { type: "followed", id: "s-new" });
    expect(state).toMatchObject({ activeId: "s-new", starting: undefined, opening: undefined, composing: undefined });
    // The stage is free again.
    expect(stage(state, { type: "select", id: "s-other" }).activeId).toBe("s-other");
  });

  it("settles a start at once when the window already follows the session", () => {
    const state = run([{ type: "followed", id: "s1" }, { type: "newSession" }, { type: "sending", message: SENT }, { type: "started", id: "s1", held: true }]);
    expect(state).toMatchObject({ activeId: "s1", starting: undefined, opening: undefined, composing: undefined });
  });

  // verifies: FLOW-NEW-SESSION-R08
  it("keeps the screen, its failure and its text when the first session ever started fails", () => {
    // The failed start's tile reaches the window before the start answers.
    const state = run([
      { type: "sending", message: SENT },
      { type: "listed", newest: "s-doomed" },
      { type: "failed", message: "the backend could not be started: not logged in" },
      { type: "listed", newest: "s-doomed" },
    ]);
    expect(state.activeId).toBeUndefined();
    expect(state.starting).toEqual({ state: "failed", message: "the backend could not be started: not logged in" });
  });

  // verifies: FLOW-NEW-SESSION-R03
  it("leaves the screen for a chosen session, and stays while a start is on its way", () => {
    const composing = run([{ type: "newSession", projectId: "p1" }]);
    expect(stage(composing, { type: "select", id: "s1" })).toMatchObject({ activeId: "s1", composing: undefined });
    const sending = stage(composing, { type: "sending", message: SENT });
    expect(stage(sending, { type: "select", id: "s1" })).toBe(sending);
    // New session for another project waits too: the start's outcome belongs to the screen it began on.
    expect(stage(sending, { type: "newSession", projectId: "p2" })).toBe(sending);
  });

  // verifies: FLOW-NEW-SESSION-R54
  it("shows the newest session at launch only when none is chosen", () => {
    expect(run([{ type: "listed", newest: "s1" }]).activeId).toBe("s1");
    expect(run([{ type: "select", id: "s2" }, { type: "listed", newest: "s1" }]).activeId).toBe("s2");
  });

  // verifies: FLOW-NEW-SESSION-R54
  it("keeps the new-session screen in view when New session was chosen before the first list", () => {
    const state = run([{ type: "newSession", projectId: "p1" }, { type: "listed", newest: "s1" }]);
    expect(state.composing).toBeDefined();
    expect(state.launched).toBe(true);
    expect(showsScreen(state, true)).toBe(true);
  });

  // verifies: FLOW-NEW-SESSION-R55
  it("leaves the stage as it is for every list after the first, even with no session active", () => {
    // A fresh install: the first list is empty, so the screen shown with no session is up.
    const fresh = run([{ type: "listed" }]);
    expect(fresh.activeId).toBeUndefined();
    expect(showsScreen(fresh, true)).toBe(true);
    // An added project's sessions join the rail: the screen stays.
    const later = stage(fresh, { type: "listed", newest: "s-recorded" });
    expect(later).toBe(fresh);
    expect(showsScreen(later, true)).toBe(true);
    // Launch is over once, whatever the first list held.
    const reopened = run([{ type: "listed", newest: "s1" }, { type: "newSession" }]);
    expect(stage(reopened, { type: "listed", newest: "s2" })).toBe(reopened);
  });

  // verifies: FLOW-NEW-SESSION-R08
  it("keeps the screen up through a lost connection while the first message is on its way or has failed", () => {
    // The first session ever, from the screen shown with no session: nothing chosen, nothing active.
    const sending = run([{ type: "sending", message: SENT }]);
    expect(showsScreen(sending, false)).toBe(true);
    expect(showsScreen(stage(sending, { type: "failed", message: "Core is not connected." }), false)).toBe(true);
    // Without a start, the screen shown for having no session waits for Core.
    expect(showsScreen(initialStage, false)).toBe(false);
    expect(showsScreen(initialStage, true)).toBe(true);
    expect(showsScreen(run([{ type: "newSession" }]), false)).toBe(true);
  });
});

// FLOW-RESUME-SESSION-R46, R35: the Resume list stands over the stage as the settings page does, and Escape or Cancel
// shows what stands behind it.
describe("the Resume list on the stage", () => {
  const onResume = run([{ type: "listed", newest: "s1" }, { type: "resume" }]);

  // verifies: FLOW-RESUME-SESSION-R46
  it("shows over the active session, which stays active, and asks for the list to be read", () => {
    expect(onResume.page).toBe("resume");
    expect(onResume.activeId).toBe("s1");
    expect(onResume.composing).toBeUndefined();
    expect(onResume.resumes).toBe(1);
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("reads the list again when chosen while it shows", () => {
    const again = stage(onResume, { type: "resume" });
    expect(again.page).toBe("resume");
    expect(again.resumes).toBe(2);
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("takes the place of the sessions page or the settings page", () => {
    expect(run([{ type: "listed", newest: "s1" }, { type: "allSessions" }, { type: "resume" }]).page).toBe("resume");
    expect(run([{ type: "listed", newest: "s1" }, { type: "settings" }, { type: "resume" }]).page).toBe("resume");
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("shows what stands behind it on Escape or Cancel: the session, or the new-session screen, and never another page", () => {
    const back = stage(onResume, { type: "back" });
    expect(back.page).toBeUndefined();
    expect(back.activeId).toBe("s1");
    expect(back.composing).toBeUndefined();
    const fromScreen = run([{ type: "listed", newest: "s1" }, { type: "newSession", projectId: "p1" }, { type: "resume" }, { type: "back" }]);
    expect(fromScreen.page).toBeUndefined();
    expect(fromScreen.composing?.projectId).toBe("p1");
    // Opened over the sessions page, it took that page's place: what is behind it is the session.
    const fromPage = run([{ type: "listed", newest: "s1" }, { type: "allSessions" }, { type: "resume" }, { type: "back" }]);
    expect(fromPage.page).toBeUndefined();
    expect(fromPage.activeId).toBe("s1");
    // Escape on another page is that page's own.
    const settings = run([{ type: "listed", newest: "s1" }, { type: "settings" }]);
    expect(stage(settings, { type: "back" })).toBe(settings);
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("is left by a tile, New session, View all or Settings", () => {
    expect(stage(onResume, { type: "select", id: "s2" })).toMatchObject({ page: undefined, activeId: "s2" });
    expect(stage(onResume, { type: "newSession" }).page).toBeUndefined();
    expect(stage(onResume, { type: "allSessions" }).page).toBe("sessions");
    expect(stage(onResume, { type: "settings" }).page).toBe("settings");
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("stays as sessions join the rail and the list is read again, and with the new-session screen behind it when the active session leaves", () => {
    expect(stage(onResume, { type: "listed", newest: "s9" })).toBe(onResume);
    const left = stage(onResume, { type: "activeLeft" });
    expect(left.page).toBe("resume");
    expect(left.composing).toBeDefined();
    expect(stage(left, { type: "back" }).composing).toBeDefined();
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("does nothing while a first message is on its way", () => {
    const sending = run([{ type: "newSession", projectId: "p1" }, { type: "sending", message: SENT }]);
    expect(stage(sending, { type: "resume" })).toBe(sending);
  });

  // verifies: FLOW-RESUME-SESSION-R46, FLOW-RESUME-SESSION-R35
  it("does nothing while a session chosen on it is being brought in, and Escape and Cancel wait too", () => {
    const bringing = stage(onResume, { type: "bringingIn" });
    expect(bringing.bringingIn).toBe(true);
    expect(stage(bringing, { type: "resume" })).toBe(bringing);
    expect(stage(bringing, { type: "back" })).toBe(bringing);
  });

  // verifies: FLOW-RESUME-SESSION-R35
  it("gives way to the session brought in, which becomes the active one", () => {
    const opened = run([{ type: "bringingIn" }, { type: "broughtIn", id: "s7" }], onResume);
    expect(opened).toMatchObject({ page: undefined, activeId: "s7", composing: undefined });
    expect(opened.bringingIn).toBeUndefined();
    // Over the new-session screen too.
    const fromScreen = run([{ type: "newSession", projectId: "p1" }, { type: "resume" }, { type: "bringingIn" }, { type: "broughtIn", id: "s7" }], onResume);
    expect(fromScreen).toMatchObject({ page: undefined, activeId: "s7", composing: undefined });
  });

  // verifies: FLOW-RESUME-SESSION-R35
  it("stays, saying why, when the bring-in is refused", () => {
    const refused = run([{ type: "bringingIn" }, { type: "broughtIn" }], onResume);
    expect(refused).toMatchObject({ page: "resume", activeId: "s1" });
    expect(refused.bringingIn).toBeUndefined();
  });

  // verifies: FLOW-RESUME-SESSION-R35
  it("changes nothing in view when the session arrives after the user left the list", () => {
    for (const leave of [{ type: "select", id: "s2" }, { type: "newSession" }, { type: "allSessions" }, { type: "settings" }] as StageAction[]) {
      const left = run([{ type: "bringingIn" }, leave], onResume);
      const arrived = stage(left, { type: "broughtIn", id: "s7" });
      expect(arrived).toEqual({ ...left, bringingIn: undefined });
    }
  });

  // verifies: FLOW-RESUME-SESSION-R46
  it("can't be chosen again after leaving until the session chosen on it has been brought in", () => {
    const left = run([{ type: "bringingIn" }, { type: "select", id: "s2" }], onResume);
    expect(stage(left, { type: "resume" })).toBe(left);
    expect(run([{ type: "broughtIn", id: "s7" }, { type: "resume" }], left).page).toBe("resume");
  });
});

describe("a session this window has just started from the new-session screen", () => {
  const started = run([
    { type: "listed", newest: "s-old" },
    { type: "newSession", projectId: "p1" },
    { type: "sending", message: SENT },
    { type: "started", id: "s-new", held: true },
    { type: "followed", id: "s-new" },
  ]);

  it("is fresh once shown, so its first catch-up shows as watched", () => {
    expect(started).toMatchObject({ activeId: "s-new", fresh: "s-new" });
    // As fresh when the window already followed it by the time its start answered.
    const followedFirst = run([{ type: "newSession" }, { type: "sending", message: SENT }, { type: "followed", id: "s-new" }, { type: "started", id: "s-new", held: true }]);
    expect(followedFirst).toMatchObject({ activeId: "s-new", fresh: "s-new" });
  });

  it("is no longer fresh once the user leaves it, even for itself, nor after another way in", () => {
    expect(stage(started, { type: "select", id: "s-old" }).fresh).toBeUndefined();
    expect(stage(started, { type: "select", id: "s-new" }).fresh).toBeUndefined();
    expect(stage(started, { type: "newSession" }).fresh).toBeUndefined();
    expect(stage(started, { type: "activeLeft" }).fresh).toBeUndefined();
    expect(run([{ type: "resume" }, { type: "broughtIn", id: "s-old" }], started).fresh).toBeUndefined();
    // A page over it and back leaves it as it is: the transcript was drawn already.
    expect(run([{ type: "allSessions" }], started).fresh).toBe("s-new");
  });

  it("is never set by a session chosen, resumed or listed", () => {
    expect(run([{ type: "listed", newest: "s1" }, { type: "select", id: "s2" }]).fresh).toBeUndefined();
    expect(run([{ type: "resume" }, { type: "broughtIn", id: "s3" }]).fresh).toBeUndefined();
  });
});

describe("the first message of a session starting from the new-session screen", () => {
  const sending = run([{ type: "newSession", projectId: "p1" }, { type: "sending", message: SENT }]);

  // verifies: FLOW-NEW-SESSION-R57
  // verifies: FLOW-NEW-SESSION-R58
  it("stands in the transcript area from the press, with the step the start is at", () => {
    expect(sending.first).toEqual({ message: SENT, step: "session" });
    const worktree = stage(sending, { type: "step", step: "worktree" });
    expect(worktree.first).toEqual({ message: SENT, step: "worktree" });
    expect(stage(worktree, { type: "step", step: "session" }).first).toEqual({ message: SENT, step: "session" });
    // A step told once no start is under way says nothing.
    expect(stage(initialStage, { type: "step", step: "worktree" }).first).toBeUndefined();
  });

  // verifies: FLOW-NEW-SESSION-R59
  it("goes when the start fails or is stopped, since the message goes back to the box", () => {
    const worktree = stage(sending, { type: "step", step: "worktree" });
    expect(stage(worktree, { type: "failed", message: "no" }).first).toBeUndefined();
    expect(stage(worktree, { type: "stopped" }).first).toBeUndefined();
    expect(stage(sending, { type: "failed", message: "no" }).first).toBeUndefined();
    expect(stage(sending, { type: "stopped" }).first).toBeUndefined();
  });

  // verifies: FLOW-NEW-SESSION-R58
  // verifies: FLOW-NEW-SESSION-R59
  it("stays, saying the session is starting, once the session has started", () => {
    const started = run([{ type: "step", step: "worktree" }, { type: "started", id: "s-new", held: true }, { type: "followed", id: "s-new" }], sending);
    expect(started.first).toEqual({ message: SENT, step: "session" });
  });

  // verifies: FLOW-NEW-SESSION-R60
  it("holds the screen, with the first message and its step, against every way off it until the start ends", () => {
    const worktree = run([{ type: "listed", newest: "s-old" }, { type: "step", step: "worktree" }], sending);
    // New session, a session's tile, View all, Settings and Resume a session change nothing on the stage.
    for (const action of [{ type: "newSession" }, { type: "newSession", projectId: "p2" }, { type: "select", id: "s-old" }, { type: "allSessions" }, { type: "settings" }, { type: "resume" }] as StageAction[]) {
      expect(stage(worktree, action)).toBe(worktree);
    }
    // Once the start ends, they act again.
    const failed = stage(worktree, { type: "failed", message: "no" });
    expect(stage(failed, { type: "select", id: "s-old" })).toMatchObject({ activeId: "s-old", composing: undefined });
    expect(stage(failed, { type: "allSessions" }).page).toBe("sessions");
  });

  // verifies: FLOW-NEW-SESSION-R59
  it("goes at the start when its first message was given back to the session's composer", () => {
    expect(stage(sending, { type: "started", id: "s-new", held: false }).first).toBeUndefined();
  });

  it("goes when the session started is left", () => {
    const started = run([{ type: "started", id: "s-new", held: true }, { type: "followed", id: "s-new" }], sending);
    expect(stage(started, { type: "select", id: "s-old" }).first).toBeUndefined();
    expect(stage(started, { type: "newSession" }).first).toBeUndefined();
    expect(stage(started, { type: "activeLeft" }).first).toBeUndefined();
  });
});
