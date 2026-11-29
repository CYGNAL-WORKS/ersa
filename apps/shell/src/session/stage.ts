// What the stage shows and how it changes: the active session's transcript, the new-session screen while the user
// has chosen New session or has no session (LAY-SHELL, FLOW-NEW-SESSION), or a page over either: the sessions page or
// the settings page, or the Resume list. Kept free of React so the tests drive each transition; the window holds it
// with `useReducer`.

import type { Attached } from "./attachments";
import type { Sending } from "./follow";
import type { FirstSendFailure } from "./start";

/** What can stand over the stage, in place of the transcript or the new-session screen. */
export type StagePage = "sessions" | "settings" | "resume";

export interface StageState {
  /** The session the stage shows when the new-session screen is not up. */
  activeId?: string;
  /**
   * The new-session screen, while the user has chosen New session for a project (or for none, from the screen
   * shown with no session). `key` is new on each choice, so the screen is drawn afresh and its composer takes focus
   * (FLOW-NEW-SESSION-R01).
   */
  composing?: { projectId?: string; key: number };
  /** The first message on its way, or why it could not start a session. */
  starting?: Sending;
  /** The session just started, until the window follows it: the screen stays, sending, so the stage never blinks. */
  opening?: string;
  /** The session the window follows, as it last said. */
  following?: string;
  /**
   * A session kept alive whose first message did not go through: its composer shows why, and the text and attachments
   * if they are to be sent again, the one Core refused marked (FLOW-SEND-MESSAGE-R10).
   */
  firstSend?: { id: string; text?: string; attachments?: Attached[]; sending: Exclude<Sending, { state: "sending" }> };
  /** The last `composing.key` given. */
  keys: number;
  /**
   * The window has read its first session list since it started, so launch is over: from then on the active session
   * changes only when the user acts, never because sessions arrive (FLOW-NEW-SESSION-R27).
   */
  launched?: true;
  /**
   * The page shown in place of the transcript or the new-session screen: the sessions page (FLOW-ORGANIZE-SESSIONS,
   * step 9), the settings page (LAY-SHELL, The settings page) or the Resume list (FLOW-RESUME-SESSION-R37). The rest
   * of this state stands behind it: the active session stays active (FLOW-ORGANIZE-SESSIONS-R20).
   */
  page?: StagePage;
  /** How many times Resume a session has been taken: each time, the Resume list is read again (R34, R37). */
  resumes: number;
  /**
   * A session chosen on the Resume list is being brought in: until Core answers, Resume a session does nothing, and
   * neither Escape nor Cancel leaves the list (FLOW-RESUME-SESSION-R35, R37).
   */
  bringingIn?: true;
}

export type StageAction =
  | { type: "newSession"; projectId?: string }
  | { type: "allSessions" }
  /** Settings, from the arrange menu until the title bar is built (LAY-SHELL, The arrange button). */
  | { type: "settings" }
  /** Resume a session, from the arrange menu until the title bar is built (FLOW-RESUME-SESSION-R37). */
  | { type: "resume" }
  /** Escape with the Resume list's search field empty, or its Cancel: what stands behind the list shows again. */
  | { type: "back" }
  /** A session chosen on the Resume list is being brought in. */
  | { type: "bringingIn" }
  /** Core answered that bring-in: with the session to open, or with none when it refused (R35). */
  | { type: "broughtIn"; id?: string }
  /** The active session was archived or deleted: the new-session screen takes its place, behind a page if one shows. */
  | { type: "activeLeft" }
  | { type: "select"; id: string }
  /**
   * The session list was read. The first time only, with no session chosen, the newest: a reopened window shows the
   * session that was running when it closed (FLOW-ARCHIVE-DELETE-SESSION, At launch). `newest` is absent when the
   * list has none to show.
   */
  | { type: "listed"; newest?: string }
  | { type: "sending" }
  | { type: "failed"; message: string }
  /** Stop ended the start before the message reached the agent: the screen stays, its message with it, and says nothing. */
  | { type: "stopped" }
  | { type: "started"; id: string; text: string; attachments?: readonly Attached[]; firstSend?: FirstSendFailure }
  /** The window now follows session `id`, so its transcript can show. */
  | { type: "followed"; id: string };

export const initialStage: StageState = { keys: 0, resumes: 0 };

/** Whether a first message is on its way, during which the stage stays where it is. */
export const isStarting = (state: StageState) => state.starting?.state === "sending";

/**
 * Whether the stage shows the new-session screen when no session's transcript is shown: while the user has chosen
 * New session, while a first message is on its way or has just failed, and otherwise with no session while Core is
 * connected. The first two hold through a lost connection, so the screen, and the message in its composer, stay
 * (FLOW-NEW-SESSION-R08).
 */
export function showsScreen(state: Pick<StageState, "composing" | "starting" | "activeId">, connected: boolean): boolean {
  return state.composing !== undefined || state.starting !== undefined || (connected && state.activeId === undefined);
}

/** The new-session screen, drawn afresh. */
const compose = (state: StageState, projectId?: string): StageState => ({ ...state, composing: { projectId, key: state.keys + 1 }, keys: state.keys + 1, starting: undefined });

export function stage(state: StageState, action: StageAction): StageState {
  switch (action.type) {
    case "newSession":
      // A start under way finishes on the screen it began on (its failure or its session belongs there).
      if (isStarting(state)) return state;
      return { ...compose(state, action.projectId), page: undefined };
    case "activeLeft":
      return isStarting(state) ? state : compose(state);
    case "allSessions":
      // Likewise: the screen with a start under way stays until it finishes.
      return isStarting(state) ? state : { ...state, page: "sessions" };
    case "settings":
      // As View all; either page takes the other's place.
      return isStarting(state) ? state : { ...state, page: "settings" };
    case "resume":
      // As Settings, and not while a session chosen on the list is still being brought in. Taken while the list shows,
      // it reads the list again.
      return isStarting(state) || state.bringingIn ? state : { ...state, page: "resume", resumes: state.resumes + 1 };
    case "back":
      // Behind the list is the session or the new-session screen, never another page: the list took that page's place.
      return state.page === "resume" && !state.bringingIn ? { ...state, page: undefined } : state;
    case "bringingIn":
      return { ...state, bringingIn: true };
    case "broughtIn": {
      const done: StageState = { ...state, bringingIn: undefined };
      // Left by then (a tile, New session, View all or Settings), what the window shows doesn't change: the session
      // only joins the rail. Otherwise it opens as a session chosen on the sessions page does.
      if (action.id === undefined || state.page !== "resume") return done;
      return { ...done, activeId: action.id, composing: undefined, starting: undefined, firstSend: undefined, page: undefined };
    }
    case "select":
      // Leaving the screen leaves nothing behind: nothing was created (FLOW-NEW-SESSION-R03).
      if (isStarting(state)) return state;
      // Back to the same session from the sessions page, its composer is as it was: a first message's refusal stays.
      return {
        ...state,
        activeId: action.id,
        composing: undefined,
        starting: undefined,
        firstSend: state.page !== undefined && !state.composing && action.id === state.activeId ? state.firstSend : undefined,
        page: undefined,
      };
    case "listed": {
      // Every list after the first leaves the stage as it is: sessions joining the rail, as a project added from the
      // new-session screen brings them, never take the user off what they are doing (FLOW-NEW-SESSION-R27).
      if (state.launched) return state;
      // Not while a start is on its way or has just failed: the newest session may be the one being started, and
      // the screen, its failure and the message in it stay until the user acts (FLOW-NEW-SESSION-R08).
      const show = state.activeId === undefined && state.starting === undefined && action.newest !== undefined;
      return { ...state, launched: true, ...(show ? { activeId: action.newest } : {}) };
    }
    case "sending":
      return { ...state, starting: { state: "sending" } };
    case "stopped":
      return { ...state, starting: undefined };
    case "failed":
      // The screen stays as it is, so its composer keeps the message (FLOW-NEW-SESSION-R08).
      return { ...state, starting: { state: "failed", message: action.message } };
    case "started": {
      const failed = action.firstSend;
      const refused = failed?.sending.state === "failed" ? failed.sending : undefined;
      const firstSend = failed && {
        id: action.id,
        sending: failed.sending,
        // The attachment Core refused is marked with why, which shows beside it rather than in the status line.
        ...(failed.giveBack
          ? { text: action.text, attachments: action.attachments?.map((a, i) => (refused && i === refused.index ? { ...a, problem: refused.message } : a)) }
          : {}),
      };
      // The session becomes the active one (FLOW-NEW-SESSION-R12); the screen stays until the window follows it,
      // and goes now when the window already does.
      if (state.following === action.id) return { ...state, activeId: action.id, opening: undefined, composing: undefined, starting: undefined, firstSend };
      return { ...state, activeId: action.id, opening: action.id, firstSend };
    }
    case "followed":
      return state.opening === action.id
        ? { ...state, following: action.id, opening: undefined, composing: undefined, starting: undefined }
        : { ...state, following: action.id };
  }
}
