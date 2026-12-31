// The session controls' values: what a new session will start with (FLOW-NEW-SESSION, LAY-SHELL): host,
// project, workspace, backend, model, effort and permission mode. The choices come from Core's `project.list`
// and `backend.list`; the starting values from what the user last chose for the project, else the brief's defaults.

import type { BackendInfo, Choice, ModelChoice, Project, Session, Workspace } from "../protocol/core-api.gen";

/** A new isolated workspace (a git worktree for a git project), or the project's own folder. */
export type WorkspaceKind = "isolated" | "root";

/** A session's values: what it starts with, as the session controls show them. The backend's choices are absent while the host has no backend to run. */
export interface SessionValues {
  host_id: string;
  project_id: string;
  workspace: WorkspaceKind;
  backend?: string;
  model?: string;
  effort?: string;
  permission_mode?: string;
}

/** The version control Ersa can make isolated workspaces for. Others run in the root workspace only. */
const WORKSPACE_ADAPTERS: readonly Project["vcs"][] = ["git"];

/** The workspaces a project offers: a new isolated one first where Ersa has an adapter, and always the root. */
export function workspaceKinds(project: Project): WorkspaceKind[] {
  return WORKSPACE_ADAPTERS.includes(project.vcs) ? ["isolated", "root"] : ["root"];
}

/**
 * A time Core sent, as a number to compare. Core may pass on a backend's time with a fraction of any length, so the
 * text alone does not order them.
 */
export const timeOf = (at: string): number => Date.parse(at) || 0;

/** The sessions newest first, by `created_at`: the rail's default order, and the project list's (FLOW-NEW-SESSION-R14). */
export function newestFirst<S extends Pick<Session, "created_at">>(sessions: readonly S[]): S[] {
  return sessions.slice().sort((a, b) => timeOf(b.created_at) - timeOf(a.created_at));
}

/**
 * The projects most recently used first (FLOW-NEW-SESSION-R14): by the creation time of each project's newest session
 * in `session.list`, a session's project read through its workspace. A project with no session it can be traced to
 * comes after the used ones, and those keep the order Core lists them in.
 */
export function recentFirst(
  projects: readonly Project[],
  sessions: readonly Pick<Session, "workspace_id" | "created_at">[],
  workspaces: Readonly<Record<string, Pick<Workspace, "project_id">>>,
): Project[] {
  // Walking the sessions newest first, a project's first session met is its newest, so the order met is the order.
  const rank = new Map<string, number>();
  for (const s of newestFirst(sessions)) {
    const project = workspaces[s.workspace_id]?.project_id;
    if (project !== undefined && !rank.has(project)) rank.set(project, rank.size);
  }
  // Array.prototype.sort is stable, so unused projects keep Core's order.
  return [...projects].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || 0);
}

/**
 * The project list's order as the window shows it (FLOW-NEW-SESSION-R14): `recentFirst` by `listed`, the sessions
 * `session.list` gave, or, while that list is reloading or Core is away (`listed` absent), by `kept`, the sessions
 * it gave last, so the order and the project the screen starts at do not jump back to Core's order meanwhile.
 * Returns the order and the sessions to keep for next time.
 */
export function projectOrder(
  projects: readonly Project[],
  listed: readonly Session[] | undefined,
  kept: readonly Session[],
  workspaces: Readonly<Record<string, Pick<Workspace, "project_id">>>,
): { projects: Project[]; kept: readonly Session[] } {
  const by = listed ?? kept;
  return { projects: recentFirst(projects, by, workspaces), kept: by };
}

/** Where the new-session screen starts, and what the user has chosen on it since. */
export interface ScreenSeed {
  /** The project New session was chosen for, if any. */
  shownFor?: string;
  /** The last-used values the screen started from. */
  seededWith?: SessionValues;
  /** The user has chosen, written or sent on the screen: nothing re-seeds it after that. */
  touched: boolean;
  /** What the user has chosen; the controls show it where the project and its host offer it. */
  wanted: Partial<SessionValues>;
  /**
   * The how values the user chose on this screen, each with the backend it was chosen for: they stay when the project
   * changes, over what that project last used, since the user saw and chose them here.
   */
  picked?: Partial<HowValues>;
  /** Whether the user explicitly chose a backend on this screen (as opposed to only picking a model/effort/mode). */
  pickedBackend?: boolean;
}

/**
 * The screen's seed as of this render: `prev` while nothing calls for a fresh start, else a fresh start at `first`
 * with what was last used there (FLOW-NEW-SESSION-R02). A fresh start comes when New session is chosen for another
 * project, and, until the user touches the screen, when last-used values arrive or the starting project itself
 * changes: the sessions and workspaces that order the projects arrive after the screen opens at launch
 * (FLOW-NEW-SESSION-R15). Returns `prev` itself when it stands, so a caller can tell nothing changed.
 */
export function seedScreen(
  prev: ScreenSeed | undefined,
  first: Project | undefined,
  projectId: string | undefined,
  lastUsed: Readonly<Record<string, SessionValues>>,
): ScreenSeed {
  const fresh: () => ScreenSeed = () => ({
    shownFor: projectId,
    seededWith: first && lastUsed[first.id],
    touched: false,
    wanted: first ? { ...lastUsed[first.id], project_id: first.id } : {},
    picked: {},
  });
  if (prev === undefined || prev.shownFor !== projectId) return fresh();
  if (!prev.touched && first && (lastUsed[first.id] !== prev.seededWith || first.id !== prev.wanted.project_id)) return fresh();
  return prev;
}

/**
 * The project the new-session screen starts at: the one New session was chosen for, else the most recently used
 * project on `hostId` (FLOW-NEW-SESSION-R15), else the most recently used of all. `ordered` is `recentFirst`'s order.
 */
export function startingProject(ordered: readonly Project[], hostId: string, projectId?: string): Project | undefined {
  return ordered.find((p) => p.id === projectId) ?? ordered.find((p) => p.host_id === hostId) ?? ordered[0];
}

/** The backends a session can start with: those detected as available. */
export function available(backends: readonly BackendInfo[]): BackendInfo[] {
  return backends.filter((b) => b.status === "available");
}

/** The choice marked default, else the first; absent when there is none. */
function defaultOf(choices: readonly Choice[]): string | undefined {
  return (choices.find((c) => c.default) ?? choices[0])?.id;
}

/** `wanted` when it is one of `choices`, else the default. */
function pick(choices: readonly Choice[], wanted: string | undefined): string | undefined {
  return choices.some((c) => c.id === wanted) ? wanted : defaultOf(choices);
}

/**
 * The efforts `model` takes, from its backend's list: the levels its `backend.list` entry names, none when it names
 * none, and every level for a model the backend does not list (PROTO-CORE-API, `backend.list`).
 */
export function effortsFor(backend: BackendInfo, model: string | undefined): Choice[] {
  const listed = backend.models.find((m) => m.id === model);
  if (!listed) return [...backend.efforts];
  const takes = listed.efforts ?? [];
  return backend.efforts.filter((e) => takes.includes(e.id));
}

/**
 * `wanted` when the model takes it, else none, the backend's marked default included: a session started with none
 * names none, so the backend runs at its own, which a project's settings may set; the effort chip reads the level the
 * backend marks (FLOW-NEW-SESSION-R47).
 */
function pickEffort(efforts: readonly Choice[], wanted: string | undefined): string | undefined {
  return efforts.some((c) => c.id === wanted) ? wanted : undefined;
}

/**
 * The values the session controls show for `project`: each value from `wanted` where the project and its host still offer
 * it, else the default. `wanted` is what the user last started a session with for the project, or what they have
 * chosen on the screen so far. The defaults: a new workspace where the project's version control has an adapter,
 * else the root; the first available backend; that backend's default model (the entry it marks, Claude Code's own
 * `default`), no effort (the chip reads the one it marks) and permission mode, which for permission mode is the one that
 * asks before every action outside the allow rules (FLOW-NEW-SESSION-R02, R06). An effort the model does not take
 * falls back to the default.
 */
export function valuesFor(project: Project, backends: readonly BackendInfo[], wanted?: Partial<SessionValues>, allowSignedOut = false): SessionValues {
  const kinds = workspaceKinds(project);
  const workspace = wanted?.workspace && kinds.includes(wanted.workspace) ? wanted.workspace : (kinds[0] ?? "root");
  return { host_id: project.host_id, project_id: project.id, workspace, ...howFor(backends, wanted, allowSignedOut) };
}

/** How a session runs, as `valuesFor` chooses it: the backend and its model, effort and permission mode. */
type HowValues = Pick<SessionValues, "backend" | "model" | "effort" | "permission_mode">;

/**
 * The how values alone, from the host's backends: what `valuesFor` gives, and what the session controls show while
 * the host has no project yet (FLOW-NEW-SESSION-R19). With `allowSignedOut`, a `signed_out` backend the user chose on
 * the screen stays chosen, without model, effort or permission mode until it can run (FLOW-SIGN-IN-R22).
 */
export function howFor(backends: readonly BackendInfo[], wanted?: Partial<SessionValues>, allowSignedOut = false): HowValues {
  const runnable = available(backends);
  const signedOut = allowSignedOut ? backends.find((b) => b.name === wanted?.backend && b.status === "signed_out") : undefined;
  if (signedOut) return { backend: signedOut.name, model: undefined, effort: undefined, permission_mode: undefined };
  const backend = runnable.find((b) => b.name === wanted?.backend) ?? runnable[0];
  // A value chosen for another backend means nothing to this one.
  const same = backend !== undefined && backend.name === wanted?.backend;
  const model = backend && pick(backend.models, same ? wanted?.model : undefined);
  return {
    backend: backend?.name,
    model,
    effort: backend && pickEffort(effortsFor(backend, model), same ? wanted?.effort : undefined),
    permission_mode: backend && pick(backend.permission_modes, same ? wanted?.permission_mode : undefined),
  };
}

/** What the session controls under a running session show: its own values, and the choices that name them. */
export interface SessionShown {
  values: SessionValues;
  /** The session's backend as `backend.list` lists it, holding every value the session reports. */
  backend: BackendInfo;
}

/** `choices`, holding `id` too when the backend no longer offers it, under its id. */
function holding(choices: readonly Choice[], id: string | undefined): Choice[] {
  return id === undefined || choices.some((c) => c.id === id) ? [...choices] : [...choices, { id, label: id, default: false }];
}

/**
 * The listed model a resolved id names (FLOW-NEW-SESSION-R33): the first choice not marked default that resolves to
 * it. The default is left out, since it resolves to some listed model's id and is not that model.
 */
export function listedModelFor(models: readonly ModelChoice[], resolved: string): ModelChoice | undefined {
  return models.find((m) => !m.default && m.resolved === resolved);
}

/**
 * The choice that names a session's model (FLOW-NEW-SESSION-R33). While the backend has reported no model, or reports
 * the id the requested choice resolves to, the requested choice names it (the backend's default with no request): an
 * alias and Default can resolve to the same id, and the request says which the user chose. Otherwise the report names
 * it: the choice with that id, else one not marked default that resolves to it, else the id itself.
 */
function modelChoiceFor(models: readonly ModelChoice[], session: Pick<Session, "model" | "model_request">): string | undefined {
  const requested = models.find((m) => m.id === (session.model_request ?? defaultOf(models)));
  if (session.model === undefined) return session.model_request ?? requested?.id;
  if (requested !== undefined && requested.resolved === session.model) return requested.id;
  const reported = session.model;
  return (models.find((m) => m.id === reported) ?? listedModelFor(models, reported))?.id ?? reported;
}

/**
 * The values a running session shows (FLOW-NEW-SESSION-R12): what `session.list` reports, never what the host offers
 * now, each under the choice that names it. A model the session was not given is the backend's own, shown as the
 * choice the backend marks as its default when the host lists it; an effort it reports none of stays absent, and the
 * effort chip reads the level the backend marks. A value the host no longer lists shows under
 * its id, and a model it no longer lists takes every effort, as Core accepts any for it (PROTO-CORE-API-R101).
 */
export function sessionShown(
  session: Pick<Session, "host_id" | "backend" | "model" | "model_request" | "effort" | "permission_mode">,
  workspace: Pick<Workspace, "project_id" | "kind">,
  hostBackends: readonly BackendInfo[],
): SessionShown {
  const listed = hostBackends.find((b) => b.name === session.backend);
  const model = modelChoiceFor(listed?.models ?? [], session);
  // None reported reads as the backend's marked level on the chip, yet stays unchosen (FLOW-NEW-SESSION-R47).
  const effort = session.effort;
  const backend: BackendInfo = {
    ...(listed ?? { name: session.backend, label: session.backend, status: "available", tested: { min: "", max: "" }, models: [], efforts: [], permission_modes: [] }),
  };
  const efforts = backend.efforts.map((e) => e.id);
  backend.models = holding(backend.models, model).map((m) => (backend.models.includes(m) ? m : { ...m, efforts }));
  backend.efforts = holding(backend.efforts, effort);
  backend.permission_modes = holding(backend.permission_modes, session.permission_mode || undefined);
  return {
    values: {
      host_id: session.host_id,
      project_id: workspace.project_id,
      workspace: workspace.kind,
      backend: session.backend,
      model,
      effort,
      permission_mode: session.permission_mode || undefined,
    },
    backend,
  };
}

/** A permission mode that starts when the running turn ends, and the one that applies until then, by their names. */
export interface ModeWaits {
  mode: string;
  turnMode: string;
}

/**
 * What the status line says while a session's running turn follows another permission mode than its chip shows
 * (FLOW-NEW-SESSION-R63); undefined while it follows that one. Both come from the session, so a change this window
 * has the answer to before the tile, or the tile before the answer, says nothing it shouldn't.
 */
export function modeWaits(session: Pick<Session, "permission_mode" | "tile">, backend: Pick<BackendInfo, "permission_modes">): ModeWaits | undefined {
  const { permission_mode: mode, tile } = session;
  const turnMode = tile.turn_permission_mode;
  if (!mode || turnMode === undefined || turnMode === mode) return undefined;
  const label = (id: string) => backend.permission_modes.find((m) => m.id === id)?.label ?? id;
  return { mode: label(mode), turnMode: label(turnMode) };
}
