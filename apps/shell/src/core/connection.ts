// What the window knows about Core, and how it gets there: attach (or
// launch), handshake, then read Core's status, the project list and the
// session list, keeping the sessions' tiles current from `session.tile`;
// when the connection drops, attach again on its own with backoff.
// Kept free of React so the tests drive it with a fake client.

import { t } from "../catalog";
import type { CoreHelloResult, CoreStatusResult, Project, Session } from "../protocol/core-api.gen";
import { checkSessions, checkTile, helloReadable } from "./checks";
import { type AnyNotification, type Attachment, type CoreClient, type CoreEvent, describeError } from "./client";

export type ProjectsView =
  | { state: "loading" }
  | { state: "ready"; projects: Project[] }
  | { state: "error"; message: string }
  /** Core is not connected; the rail's foot already says why. */
  | { state: "unavailable" };

export type SessionsView =
  | { state: "loading" }
  | { state: "ready"; sessions: Session[] }
  | { state: "error"; message: string }
  | { state: "unavailable" };

/** The last activity to show, given the one shown and a new report: a session's first is taken as it
 * comes, and after that only a later one, so a tile never moves back (FLOW-ORGANIZE-SESSIONS-R31). Core's
 * times are RFC 3339 UTC, which sort as text the way they sort as times. */
function laterActivity(shown: string | undefined, reported: string | undefined): string | undefined {
  if (reported === undefined) return shown;
  if (shown === undefined) return reported;
  return reported > shown ? reported : shown;
}

/**
 * A list read before a turn's end carries an older last activity than the tile that reported it, so the newer stays
 * and the tile doesn't slide back (FLOW-ORGANIZE-SESSIONS-R31). Core writes these times at one width, so text orders them.
 */
function keepingActivity(listed: Session[], shown: SessionsView): Session[] {
  if (shown.state !== "ready") return listed;
  const known = new Map(shown.sessions.map((s) => [s.id, s.last_activity_at]));
  return listed.map((s) => {
    const at = laterActivity(known.get(s.id), s.last_activity_at);
    return at === s.last_activity_at ? s : { ...s, last_activity_at: at };
  });
}

export type CoreView =
  | { phase: "connecting" }
  | {
      phase: "connected";
      /** Counts attaches: a new number means a new connection, on which subscriptions start again. */
      link: number;
      how: Attachment["how"];
      /** The endpoint's label, when the window is attached to one other than the user's own. */
      label?: string;
      hello: CoreHelloResult;
      /** Absent until `core.status` answers, or if it failed. */
      status?: CoreStatusResult;
      projects: ProjectsView;
      sessions: SessionsView;
    }
  /** Was connected; the connection dropped, and attaching again is under way. */
  | { phase: "lost"; reason: string; hello: CoreHelloResult }
  /** Could not attach or launch at all; the user decides when to try again. */
  | { phase: "failed"; message: string };

/** How long to wait before each attempt to attach again after a loss. The last repeats. */
export const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

/** A running connection: read a list again after changing it, or stop. */
export interface Connection {
  /** Reads the list again, if connected; Core does not announce new projects or sessions. */
  reload(list: "projects" | "sessions"): void;
  /**
   * Shows session `id` with the fields Core answered a change to it with (a rename's title, an arrangement), at once,
   * with no list read; a read already in flight may answer with the session from before, so it is followed by another.
   */
  changed(id: string, fields: Partial<Session>): void;
  /** After this, neither `update` nor `onNotification` is called again. */
  stop(): void;
}

/**
 * Connects and reports each step through `update`, and passes every
 * notification from the current connection to `onNotification`.
 */
export function connect(
  client: CoreClient,
  update: (view: CoreView) => void,
  delays: readonly number[] = RECONNECT_DELAYS_MS,
  onNotification: (notification: AnyNotification) => void = () => {},
): Connection {
  let current: CoreView = { phase: "connecting" };
  let stopped = false;
  // Each attach gets a number; answers and events from an older one are ignored.
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The current attach's way to read each list again; nothing until connected.
  let reload: (list: "projects" | "sessions") => void = () => {};
  let changed: (id: string, fields: Partial<Session>) => void = () => {};

  const set = (view: CoreView) => {
    if (stopped) return;
    current = view;
    update(view);
  };

  const retryLater = (retry: number) => {
    const delay = delays[Math.min(retry, delays.length - 1)] ?? 0;
    timer = setTimeout(() => attach(retry + 1), delay);
  };

  const lose = (reason: string, hello: CoreHelloResult, retry: number) => {
    set({ phase: "lost", reason, hello });
    retryLater(retry);
  };

  /** Attaches; `retry` counts attempts since the last loss (0 for the first attach). */
  const attach = (retry: number) => {
    if (stopped) return;
    const mine = ++generation;
    const live = () => !stopped && mine === generation;
    // A loss can arrive before attach() resolves: the Shell reports it as
    // soon as the link drops, which may be during the handshake's reply.
    let lostEarly: string | null = null;

    // Only change the view while this attach is still the connected one,
    // so a late answer cannot undo a lost connection.
    const patch = (change: (view: Extract<CoreView, { phase: "connected" }>) => CoreView) => {
      if (live() && current.phase === "connected") set(change(current));
    };

    // Each read of the project list gets a number, so an older answer that
    // arrives late cannot replace a newer one.
    const reads = { projects: 0 };
    const listProjects = () => {
      const read = ++reads.projects;
      const latest = () => read === reads.projects;
      client.call("project.list").then(
        (projects) => latest() && patch((view) => ({ ...view, projects: { state: "ready", projects } })),
        (error) => latest() && patch((view) => ({ ...view, projects: { state: "error", message: describeError(error) } })),
      );
    };
    // One session read at a time: asking again while one is in flight
    // reads once more after it, so a burst of tiles costs two reads, not one each.
    let sessionRead: "idle" | "reading" | "again" = "idle";
    const listSessions = () => {
      if (sessionRead !== "idle") {
        sessionRead = "again";
        return;
      }
      sessionRead = "reading";
      const done = () => {
        const again = sessionRead === "again";
        sessionRead = "idle";
        if (again && live()) listSessions();
      };
      client.call("session.list").then(
        (sessions) => {
          patch((view) => ({ ...view, sessions: { state: "ready", sessions: keepingActivity(checkSessions(sessions), view.sessions) } }));
          done();
        },
        // A failed reread keeps the list the rail already shows.
        (error) => {
          patch((view) =>
            view.sessions.state === "ready" ? view : { ...view, sessions: { state: "error", message: describeError(error) } },
          );
          done();
        },
      );
    };

    const onEvent = (event: CoreEvent) => {
      if (!live()) return;
      if (event.kind === "notification") {
        if (event.method === "session.tile") {
          const session_id = event.params.session_id;
          const tile = checkTile(event.params.tile);
          const { last_activity_at, title, created_at, backend_session_id, model, permission_mode } = event.params;
          const known =
            current.phase === "connected" &&
            current.sessions.state === "ready" &&
            current.sessions.sessions.some((s) => s.id === session_id);
          // A tile for a session the list lacks means a session was created
          // since it was read: read it again.
          if (known) {
            // A read in flight may answer with a list older than this
            // tile; read once more after it so the newer tile is not lost.
            if (sessionRead !== "idle") listSessions();
            patch((view) =>
              view.sessions.state === "ready"
                ? {
                    ...view,
                    sessions: {
                      state: "ready",
                      // A tile carries the session's last activity as Core lists it, and that is how the rail
                      // hears of a new one. Core may report an earlier one (a stopped session's record time) or
                      // none (a record with no conversation left), but the rail moves a tile only for its first
                      // or a later one, so it keeps the later of the two (FLOW-ORGANIZE-SESSIONS-R31). Every tile carries the session's current title, absent
                      // while it has none (PROTO-CORE-API-R83), so the rail, the header and the sessions page show a
                      // rename or a generated name from it, with no list read (PROTO-CORE-API-R84). Every tile carries the
                      // date created (PROTO-CORE-API-R105), corrected when Core reads the record (R106), so the rail groups
                      // and sorts by it with no list read (FLOW-ORGANIZE-SESSIONS-R07, R09); one that is not text keeps what was listed.
                      // Every tile carries the backend's id as the list does, absent while Core carries none, so Copy
                      // session ID follows it with no list read (FLOW-RESUME-SESSION-R20, R21).
                      // Every tile carries the model and the permission mode as the list has them, so the session
                      // controls name what the backend reports after the list was read (PROTO-CORE-API-R204). A tile
                      // with no permission mode is an older Core's, which says nothing of either.
                      sessions: view.sessions.sessions.map((s) => {
                        if (s.id !== session_id) return s;
                        const { title: _listed, backend_session_id: _listedId, model: listedModel, ...rest } = s;
                        const settings =
                          typeof permission_mode === "string"
                            ? { permission_mode, ...(typeof model === "string" ? { model } : {}) }
                            : listedModel === undefined
                              ? {}
                              : { model: listedModel };
                        return {
                          ...rest,
                          ...settings,
                          tile,
                          last_activity_at: laterActivity(s.last_activity_at, last_activity_at),
                          created_at: typeof created_at === "string" ? created_at : s.created_at,
                          ...(title === undefined ? {} : { title }),
                          ...(typeof backend_session_id === "string" ? { backend_session_id } : {}),
                        };
                      }),
                    },
                  }
                : view,
            );
          } else if (current.phase === "connected") {
            listSessions();
          }
        }
        onNotification(event);
        return;
      }
      if (current.phase === "connected") lose(event.reason, current.hello, 0);
      else lostEarly = event.reason;
    };

    client.attach(onEvent).then(
      ({ how, label, hello }) => {
        if (!live()) return;
        if (!helloReadable(hello)) {
          set({ phase: "failed", message: t("rail.foot.handshakeError") });
          return;
        }
        if (lostEarly !== null) {
          lose(lostEarly, hello, retry);
          return;
        }
        set({
          phase: "connected",
          link: mine,
          how,
          ...(label === undefined ? {} : { label }),
          hello,
          projects: { state: "loading" },
          sessions: { state: "loading" },
        });
        client.call("core.status").then(
          (status) => patch((view) => ({ ...view, status })),
          // Nothing shows the counts while all is well; a failed read has nothing to report.
          () => {},
        );
        listProjects();
        listSessions();
        reload = (list) => (list === "projects" ? listProjects() : listSessions());
        changed = (id, fields) => {
          // Core answered with the fields as it lists them, so the patch is the list as Core has it: no read is needed.
          // A read already in flight may answer with the list from before the change; read once more after it, as a
          // tile does, so the change is not lost.
          if (sessionRead !== "idle") listSessions();
          patch((view) =>
            view.sessions.state === "ready"
              ? {
                  ...view,
                  sessions: { state: "ready", sessions: view.sessions.sessions.map((s) => (s.id === id ? { ...s, ...fields } : s)) },
                }
              : view,
          );
        };
      },
      (error) => {
        if (!live()) return;
        // Reattaching after a loss keeps trying; a first attach that fails
        // waits for the user.
        if (current.phase === "lost") lose(describeError(error), current.hello, retry);
        else set({ phase: "failed", message: describeError(error) });
      },
    );
  };

  set(current);
  attach(0);

  return {
    reload: (list) => reload(list),
    changed: (id, fields) => changed(id, fields),
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
