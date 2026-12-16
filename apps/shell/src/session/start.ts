// Starting a session from the new-session screen (FLOW-NEW-SESSION): nothing exists until the first message is
// sent; then the workspace (none for the root workspace), the session with the chosen values, and the message as
// its first turn. A start that fails takes back what it made and says why in the backend's own words.
// Kept free of React so the tests drive it with a fake client.

import { t } from "../catalog";
import { type CoreClient, describeError, refusalOf, stoppedBeforeSent } from "../core/client";
import type { Attachment, BackendInfo, Session, SessionCreateParams, Workspace } from "../protocol/core-api.gen";
import { type SendProgress, type Sending, sendFailure } from "./follow";
import type { SessionValues, WorkspaceKind } from "./controls";

/** A host's backends as the new-session screen offers them. */
export interface Backends {
  /** None when `backend.list` failed. */
  backends: BackendInfo[];
  /** Why `backend.list` failed, in the user's terms: the screen says detection failed, not that none is available (FLOW-NEW-SESSION-R11). */
  failed?: string;
}

/**
 * Reads the backends on `hostId`, as the new-session screen does each time it is shown (FLOW-NEW-SESSION-R50). Only
 * reads: opening the screen creates nothing (FLOW-NEW-SESSION-R03).
 */
export async function readBackends(client: Pick<CoreClient, "call">, hostId: string): Promise<Backends> {
  try {
    return { backends: await client.call("backend.list", { host_id: hostId }) };
  } catch (error) {
    return { backends: [], failed: describeError(error) };
  }
}

/** Why the first message did not go through to a session that is still alive; the session stays and opens. */
export interface FirstSendFailure {
  /** Refused with why, naming the attachment refused (R10), or a message Ersa can't tell arrived (FLOW-SEND-MESSAGE-R15). */
  sending: Exclude<Sending, { state: "sending" }>;
  /** Whether to give the text back to write again: not when Core says the backend already has it. */
  giveBack: boolean;
}

export type StartOutcome =
  | { ok: true; session: Session; firstSend?: FirstSendFailure }
  | { ok: false; message: string }
  /** Stop was chosen before the message reached the agent: nothing is left, and the message stays with the user. */
  | { ok: false; stopped: true };

/**
 * Stop for a start under way (FLOW-SEND-MESSAGE-R03): `stop()` cancels the first message if it has not reached the
 * agent yet, as while the new session's backend is starting. The start then takes back what it made.
 */
export class StartStop {
  stopped = false;
  /** The session the start created, once it exists: where its first message's copy is reported from (FLOW-NEW-SESSION-R58). */
  session?: string;
  constructor(private readonly client: Pick<CoreClient, "call">) {}
  /** The session the start created, so a stop can reach it. */
  created(id: string) {
    this.session = id;
  }
  stop() {
    this.stopped = true;
    // Core cancels a message not yet handed to the backend (PROTO-CORE-API-R25); before the session exists, the
    // start sees `stopped` itself.
    if (this.session) this.client.call("session.interrupt", { id: this.session }).catch(() => {});
  }
}

/**
 * Which step a start is at, as its start row says (FLOW-NEW-SESSION-R58): making the new isolated workspace, or, once
 * that is made, or from the press for the root workspace, starting the session and sending its first message.
 */
export type StartStep = "worktree" | "session";

/**
 * What the start row says (FLOW-NEW-SESSION-R58): the step the start is at, or, while Core reports the first message's
 * attachments being copied, how far they are copied, as a share from 0 to 1.
 */
export type StartRow = { step: StartStep } | { step: "copying"; share: number };

/** The start row for `step`, with Core's report of where the first message is, if any. */
export function startRowOf(step: StartStep, progress?: SendProgress): StartRow {
  return progress?.phase === "copying" ? { step: "copying", share: progress.share } : { step };
}

/** Thrown inside `startSession` when a stop ends the start, so its cleanup runs. */
const STOPPED = Symbol("stopped");

/** The states a session that never ran ends in: its backend failed to start, or it was stopped while starting. */
const NEVER_RAN: readonly Session["state"][] = ["error", "ended"];

/**
 * Starts a session with `values` and sends `text` as its first turn (FLOW-NEW-SESSION-R04, R05). When the session
 * could not be created, or Core says it never ran, it stops and removes the session and removes the workspace it
 * created, never the root, and reports the first failure's message, which for a backend that did not start is the
 * backend's own (R08). A session that is alive is kept whatever the first message's answer was: a slow start or a
 * message the backend already has is not a failed start, and the session opens with the error.
 */
export async function startSession(
  client: Pick<CoreClient, "call">,
  values: SessionValues,
  text: string,
  stop?: StartStop,
  attachments: Attachment[] = [],
  /** Told the session's workspace before the session exists, so the rail can place its tile as it appears (FLOW-NEW-SESSION-R13). */
  onWorkspace?: (workspace: Workspace) => void,
  /** Told each step as the start reaches it, so the start row says where it is (FLOW-NEW-SESSION-R58). */
  onStep?: (step: StartStep) => void,
): Promise<StartOutcome> {
  const { backend } = values;
  if (!backend) return { ok: false, message: t("composer.cantFindAnyError") };
  // Told before the first call, so the start row says the first step from the press.
  onStep?.(values.workspace === "isolated" ? "worktree" : "session");

  let made: Workspace | undefined;
  let session: Session | undefined;
  try {
    let workspace: Workspace;
    if (values.workspace === "isolated") {
      // With no base named, Core makes it from the repository's default branch (FLOW-NEW-SESSION-R04).
      workspace = made = await client.call("workspace.create", { project_id: values.project_id });
      // The workspace is made: from here the start row says the session is starting.
      // PROOF-2 if (!stop?.stopped) onStep?.("session");
    } else {
      const root = (await client.call("workspace.list", { project_id: values.project_id })).find((w) => w.kind === "root");
      if (!root) return { ok: false, message: t("newSession.noWorkspaceError") };
      workspace = root;
    }
    // Stopped while the workspace was made: no session is created, so no backend starts, the Interface never learns
    // of the workspace, and the cleanup below removes the workspace this start made (FLOW-SEND-MESSAGE-R03).
    if (stop?.stopped) throw STOPPED;
    onWorkspace?.(workspace);
    const params: SessionCreateParams = { workspace_id: workspace.id, backend };
    // A value the backend offers no choice of is left out: the backend decides.
    if (values.model) params.model = values.model;
    if (values.effort) params.effort = values.effort;
    if (values.permission_mode) params.permission_mode = values.permission_mode;
    session = await client.call("session.create", params);
    const created = session;
    stop?.created(created.id);
    // Stopped while `session.create` was on its way, before the session existed to interrupt: nothing is sent.
    if (stop?.stopped) throw STOPPED;
    try {
      await client.call("session.send", attachments.length > 0 ? { id: created.id, text, attachments } : { id: created.id, text });
      return { ok: true, session: created };
    } catch (error) {
      // A stop canceled the message before it reached the agent: take back what was made. Any other failure, even
      // after a stop, is judged below, so a backend that failed to start says why (R08) and a session the backend
      // already ran is kept.
      if (stop?.stopped && stoppedBeforeSent(error)) throw STOPPED;
      // Core answers a message to a backend that failed to start once the session's run has ended, so its state
      // already says so. A session Core cannot be asked about is kept: removing a live one loses its work. After
      // an `internal` answer the backend already has the message, so the session ran: it is kept whatever its
      // state says now, since a backend that started and then exited reads as `error` too.
      const internal = refusalOf(error)?.kind === "internal";
      const listed = await client.call("session.list").then(
        (all) => all.find((s) => s.id === created.id),
        () => undefined,
      );
      // A message Ersa can't tell arrived may be the backend's now, as one handed over just before the backend
      // stopped: its session is kept whatever its state, and the message is said to be unknown, never failed (R15).
      const failure = sendFailure(error);
      if (internal || failure.state === "unknown" || !listed || !NEVER_RAN.includes(listed.state)) {
        return { ok: true, session: listed ?? created, firstSend: { sending: failure, giveBack: !internal } };
      }
      throw error;
    }
  } catch (error) {
    // Best effort, in order: Core refuses to remove a running session, or a workspace that still has one.
    if (session) {
      const id = session.id;
      await client.call("session.stop", { id }).catch(() => {});
      await client.call("session.remove", { id }).catch(() => {});
    }
    if (made) await client.call("workspace.remove", { id: made.id }).catch(() => {});
    if (error === STOPPED) return { ok: false, stopped: true };
    return { ok: false, message: describeError(error) };
  }
}

/** Where Core's settings keep the values each project's last session started with: `new_session.last_used`. */
const KEY = "new_session";

/** Each value's key, so the patch names every one. */
const FIELDS = ["host_id", "project_id", "workspace", "backend", "model", "effort", "permission_mode"] as const;

/**
 * The settings patch that remembers `values` as the last its project started a session with (FLOW-NEW-SESSION-R02).
 * Core merges a patch key by key (RFC 7386), so a value left out is sent as null: otherwise the previous start's
 * model or effort would stay beside a backend that offers none.
 */
export function rememberPatch(values: SessionValues): { [KEY]: { last_used: Record<string, Record<string, string | null>> } } {
  const entry = Object.fromEntries(FIELDS.map((f) => [f, values[f] ?? null]));
  return { [KEY]: { last_used: { [values.project_id]: entry } } };
}

const KINDS: readonly WorkspaceKind[] = ["isolated", "root"];
const optional = (v: unknown) => (typeof v === "string" ? v : undefined);

/**
 * The remembered values in `settings`, by project id. Settings are the user's and may hold anything, so an entry
 * that does not read as values is skipped; the screen then starts that project at the defaults.
 */
export function lastUsedFrom(settings: unknown): Record<string, SessionValues> {
  const stored = (settings as { [KEY]?: { last_used?: unknown } } | null)?.[KEY];
  const byProject = typeof stored === "object" && stored !== null ? stored.last_used : undefined;
  if (typeof byProject !== "object" || byProject === null) return {};
  const out: Record<string, SessionValues> = {};
  for (const [project_id, raw] of Object.entries(byProject)) {
    const v = raw as Record<string, unknown> | null;
    if (typeof v !== "object" || v === null || typeof v.host_id !== "string") continue;
    if (!KINDS.includes(v.workspace as WorkspaceKind)) continue;
    out[project_id] = {
      host_id: v.host_id,
      project_id,
      workspace: v.workspace as WorkspaceKind,
      backend: optional(v.backend),
      model: optional(v.model),
      effort: optional(v.effort),
      permission_mode: optional(v.permission_mode),
    };
  }
  return out;
}
