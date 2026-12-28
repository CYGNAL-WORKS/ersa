import { Folder, Monitor, Plus, Square, SquareCheck } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { t } from "../catalog";
import type { BackendInfo, Choice, CoreHelloResult, ModelChoice, PermissionModeChoice, Project } from "../protocol/core-api.gen";
import {
  type SessionValues,
  effortsFor,
  listedModelFor,
  workspaceKinds,
} from "../session/controls";
import { isChangeable } from "../session/change";
import { makeRoomAcross } from "../theme/motion";
import { BackendMark } from "./BackendMark";
import { Chip, type ChipOption } from "./Chip";
import { Icon } from "./Icon";
import { ContextRing } from "./ContextRing";
import { type UsageWindow, readings } from "../session/limits";
import "./SessionControls.css";

export type Host = CoreHelloResult["host"];

/** The chips, by the value each sets. */
export type ControlKey = "host" | "project" | "workspace" | "backend" | "model" | "effort" | "permission_mode";

/** What every chip takes from the session controls. */
interface ChipHandlers {
  onChoose: (id: string) => void;
  onOpen?: () => void;
  disabled?: boolean;
  readOnly?: boolean;
  keepsChevron?: boolean;
  waiting?: boolean;
  initialOpen: boolean;
  force?: "hover" | "focus" | "pressed";
}



interface SessionControlsProps {
  hosts: readonly Host[];
  /** The host Ersa runs on, whose chip reads Local. */
  localHostId: string;
  /** Most recently used first: the project chip lists them in this order (FLOW-NEW-SESSION-R14). */
  projects: readonly Project[];
  /** The backends on the values' host, from `backend.list`; absent while Core is still detecting them. */
  backends?: readonly BackendInfo[];
  values: SessionValues;
  onChoose: (key: ControlKey, id: string) => void;
  /** Add project…, which ends the project chip's list; absent while it cannot be taken, as on a remote host (FLOW-NEW-SESSION-R27). */
  onAddProject?: () => void;
  /** While the first message is on its way, nothing changes. */
  disabled?: boolean;
  /** Under a session: its values, as pills that do not open (docs/design/COMPOSER.md, The session controls). */
  readOnly?: boolean;
  /** Under a session that is running: its model, effort and permission mode chips open (FLOW-NEW-SESSION-R30). */
  changeable?: boolean;
  /** The chips whose change is on its way to Core: each reads its old value and does not open. */
  waiting?: readonly ControlKey[];
  /** A chip's list opened. */
  onOpen?: () => void;
  /** The context ring's share used; absent while none is reported, and then, with no window either, there is no ring. */
  used?: number;
  /**
   * The usage windows the session's backend last reported, which the ring reads with the context (LAY-SHELL,
   * Context); none on the new-session screen and before a session's first report.
   */
  windows?: readonly UsageWindow[];
  /** For the gallery: one chip shown open, or in a pointer or keyboard state. */
  open?: ControlKey;
  force?: { key: ControlKey; state: "hover" | "focus" | "pressed" };
}

/**
 * A backend in the backend button's list: its version while it can run, else why it can't. A missing or failed one is
 * shown and not choosable (FLOW-NEW-SESSION-R07); a signed-out one reads Signed out and is choosable so the person can
 * select it and sign in (FLOW-SIGN-IN-R22).
 */
const backendOption = (b: BackendInfo): ChipOption => ({
  id: b.name,
  label: b.label,
  // A missing backend is one Ersa didn't find where it looked, never one said to be uninstalled (FLOW-NEW-SESSION-R52).
  status:
    b.status === "missing"
      ? t("sessionControls.notFoundStatus")
      : b.status === "error"
        ? t("sessionControls.detectionFailedStatus")
        : b.status === "signed_out"
          ? t("sessionControls.signedOutStatus")
          : b.version,
  failed: b.status === "error",
  unavailable: b.status !== "available" && b.status !== "signed_out",
});

/**
 * A project as the project chip lists it (FLOW-NEW-SESSION-R14): its name, its folder's path beneath, its kind, and
 * whether it is trusted. Git is the kind Ersa makes workspaces for; any other folder is a folder.
 */
const projectOption = (p: Project): ChipOption => ({
  id: p.id,
  label: p.name,
  detail: p.path,
  status: p.vcs === "git" ? t("sessionControls.project.withGitKindLabel") : t("sessionControls.project.withoutGitKindLabel"),
  caution: p.trusted ? undefined : t("trust.notTrustedStatus"),
});

const choiceOptions = (choices: readonly Choice[]): ChipOption[] => choices.map(({ id, label }) => ({ id, label }));

/** Each permission mode with the sentence its backend gives beneath it, and its label alone where there is none (FLOW-NEW-SESSION-R45). */
const modeOptions = (modes: readonly PermissionModeChoice[]): ChipOption[] =>
  modes.map(({ id, label, description }) => (description === undefined ? { id, label } : { id, label, description }));

/**
 * The model chip's value and options (FLOW-NEW-SESSION-R46). Where a listed model not marked default resolves to the
 * same model as the backend's default, the default has no row of its own: while the default is the value, the chip reads
 * and marks the first such model, so choosing that row changes nothing (the chip passes on only a different row) and a
 * session started so still starts with the default. A default the backend says nothing more of, or one no listed model
 * stands for, keeps its row and the backend's own label: Ersa never renames what it cannot explain.
 */
export function modelChip(models: readonly ModelChoice[], model: string | undefined): { value: string | undefined; options: ChipOption[] } {
  const fallback = models.find((m) => m.default);
  const standIn = fallback?.resolved !== undefined ? listedModelFor(models, fallback.resolved) : undefined;
  const options = models.filter((m) => !standIn || m !== fallback).map(({ id, label }) => ({ id, label }));
  return { value: standIn && model === fallback?.id ? standIn.id : model, options };
}

/** The effort chip's Default row, which chooses no level: its id, which the screen turns back into none. */
export const DEFAULT_EFFORT = "";

/**
 * The effort chip's value and options (FLOW-NEW-SESSION-R47), from the levels the model takes. With none chosen it reads
 * and marks the level the backend marks as its default, in a list of the levels alone, and `value` stays absent so that
 * choosing that level names it: a session started so names none, and the backend runs at its own, which a project's
 * settings may set. Where none of the levels is marked it reads Default, and before a session starts Default is the
 * list's first row, which chooses no level; a running session's list holds only the levels.
 */
export function effortChip(levels: readonly Choice[], effort: string | undefined, running: boolean): { value?: string; marked?: string; reads?: string; options: ChipOption[] } {
  const options = choiceOptions(levels);
  const marked = levels.find((c) => c.default);
  if (marked) return { value: effort, marked: marked.id, options };
  const defaultRow: ChipOption = { id: DEFAULT_EFFORT, label: t("sessionControls.effort.defaultLabel") };
  return {
    value: effort ?? DEFAULT_EFFORT,
    reads: effort === undefined ? t("sessionControls.effort.defaultLabel") : undefined,
    options: running ? options : [defaultRow, ...options],
  };
}

/**
 * The effort chip (docs/design/COMPOSER.md, The session controls): the level alone on the chip as Claude Desktop shows
 * it, while its accessible name still says it is the effort, its value and list as `effortChip` gives them. A model that
 * takes no effort leaves the chip in its place, unavailable, reading None.
 */
function EffortChip({ backend, values, readOnly, chip }: { backend: BackendInfo; values: SessionValues; readOnly?: boolean; chip: ChipHandlers }) {
  const levels = effortsFor(backend, values.model);
  if (levels.length === 0) {
    return <Chip name={t("sessionControls.effortLabel")} reads={t("sessionControls.effort.noneLabel")} options={[]} {...chip} disabled />;
  }
  return <Chip name={t("sessionControls.effortLabel")} {...effortChip(levels, values.effort, readOnly ?? false)} {...chip} />;
}

/**
 * The Worktree checkbox (issue 412), in the row as Claude Desktop's: checked, the session runs in a new isolated workspace
 * made from the repository's default branch; unchecked, in the project's own folder. A native checkbox inside its
 * label, so Space toggles it and assistive technology hears a checkbox; the box is drawn with Lucide's square, as the
 * agent's task lists are, and the label is itself a chip.
 */
function WorktreeCheckbox({ checked, onChange, disabled, force }: { checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; force?: "hover" | "focus" | "pressed" }) {
  const description = t("sessionControls.worktree.description");
  return (
    <label className="chip worktree" title={description} data-force={force} data-disabled={disabled || undefined}>
      <input
        className="worktree-input"
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-description={description}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="worktree-box" data-checked={checked || undefined} aria-hidden="true">
        <Icon icon={checked ? SquareCheck : Square} size="icon-xs" />
      </span>
      {t("sessionControls.worktree.label")}
    </label>
  );
}

/**
 * The backend button (docs/design/COMPOSER.md, The session controls): the backend's icon alone, as a rail tile shows
 * it, at the leading edge of the line above the composer's box, apart from the session controls' row. It shows
 * whenever the host's backends are listed, with one backend as with several, named by the backend's label
 * (FLOW-NEW-SESSION-R57), and lists a missing backend with its status (FLOW-NEW-SESSION-R07). With none chosen it
 * shows the danger glyph, named No backend, or Detection failed when the host could not list them (R11). While they
 * are detected its place is kept empty, so the status line beside it does not shift when the listing comes. Under a
 * session it is there from the start, showing the session's backend by the label it is given, which is its id until a
 * listing names it (R49), and opens nothing.
 */
export function BackendButton({ backends, detectionFailed, value, onChoose, onOpen, disabled, readOnly, open, force }: {
  /** The backends on the host, from `backend.list`; absent while Core is still detecting them. */
  backends?: readonly BackendInfo[];
  /** The host could not list its backends (FLOW-NEW-SESSION-R11). */
  detectionFailed?: boolean;
  value?: string;
  onChoose: (id: string) => void;
  onOpen?: () => void;
  disabled?: boolean;
  readOnly?: boolean;
  /** For the gallery: the list shown open, or the button in a pointer or keyboard state. */
  open?: boolean;
  force?: "hover" | "focus" | "pressed";
}) {
  if (backends === undefined) return <span className="backend-place" aria-hidden="true" />;
  return (
    <Chip
      name={t("sessionControls.backendLabel")}
      // With none chosen, none can run, and the danger glyph takes the mark's place.
      mark={<BackendMark backend={value ?? ""} />}
      value={value}
      // A listing that failed is not a host without backends (FLOW-NEW-SESSION-R11).
      placeholder={t(detectionFailed ? "sessionControls.detectionFailedStatus" : "sessionControls.noBackendStatus")}
      // Under a session the button shows the session's backend, whatever the listing says of it; on the new-session
      // screen it shows the danger glyph only while no backend is chosen.
      problem={!readOnly && value === undefined}
      options={backends.map(backendOption)}
      onChoose={onChoose}
      onOpen={onOpen}
      readOnly={readOnly}
      initialOpen={open ?? false}
      force={force}
      // A host with no backend at all has nothing to list; the button says so itself.
      disabled={disabled || backends.length === 0}
    />
  );
}

/**
 * The session controls (GLOSSARY): a chip for each of host and project, the Worktree checkbox for a project Ersa
 * can make worktrees for, and a chip for each of model, effort and permission mode, with the context ring at the row's
 * end once there is a reading (LAY-SHELL). The backend is not here: it is the backend button above the box.
 */
export function SessionControls({ hosts, localHostId, projects, backends, values, onChoose, onAddProject, disabled, readOnly, changeable, waiting, onOpen, used, windows, open, force }: SessionControlsProps) {
  const project = projects.find((p) => p.id === values.project_id);
  const listedBackend = backends?.find((b) => b.name === values.backend);
  // Under a session its controls stay whatever the listing says; on the new-session screen a signed-out backend shows
  // no model, effort or permission mode chips until it can run (FLOW-SIGN-IN-R22).
  const backend = listedBackend && (readOnly || listedBackend.status === "available") ? listedBackend : undefined;
  const chip = (key: ControlKey): ChipHandlers => ({
    onChoose: (id: string) => onChoose(key, id),
    onOpen,
    disabled,
    // Under a session, only a running one's model, effort and permission mode open; those keep the chevron's place.
    readOnly: readOnly && !(changeable && isChangeable(key)),
    keepsChevron: readOnly && isChangeable(key),
    waiting: waiting?.includes(key),
    initialOpen: open === key,
    force: force?.key === key ? force.state : undefined,
  });

  // The ring shows only with a reading, which a backend gives only on a session (docs/design/COMPOSER.md, The context
  // ring): a share of the context, none used included, or a usage window. No room is kept for it before then; at its
  // first reading it fades in as the chips before it slide aside to make room, and on a session opened with a reading
  // it is simply there.
  // A window counts as the ring lists it: one Core passed on ill formed is no reading.
  const reading = used !== undefined || readings(undefined, windows).length > 1;
  const how = useRef<HTMLDivElement>(null);
  const hadReading = useRef(reading);
  useLayoutEffect(() => {
    if (reading === hadReading.current) return;
    hadReading.current = reading;
    const group = how.current;
    const ring = group?.querySelector<HTMLElement>(":scope > .context-ring");
    if (!reading || !group || !ring) return;
    // The trailing group keeps to the trailing edge, so everything before the ring moved by its width and the gap.
    const before: HTMLElement[] = [];
    // A chip whose list is open stays where its list is anchored, rather than slide off it (DESIGN.md, Motion: Move).
    for (let el = ring.previousElementSibling; el instanceof HTMLElement; el = el.previousElementSibling) if (!el.querySelector("[data-open]")) before.push(el);
    makeRoomAcross(ring, before, ring.offsetWidth + (parseFloat(getComputedStyle(group).columnGap) || 0));
  }, [reading]);

  return (
    <div className="session-controls" role="group" aria-label={t("sessionControls.name")}>
      {/* Where the session runs leads the row; how it runs, and the context ring, trail it. */}
      <div className="session-controls-where">
        <Chip
          name={t("sessionControls.hostLabel")}
          icon={Monitor}
          value={values.host_id}
          // A session runs in a project, so a host with none has nothing to start yet.
          options={hosts.map((h) => {
            const label = h.id === localHostId ? t("sessionControls.localHostLabel") : h.name;
            return projects.some((p) => p.host_id === h.id) ? { id: h.id, label } : { id: h.id, label, status: t("sessionControls.noProjectsStatus"), unavailable: true };
          })}
          {...chip("host")}
        />
        <Chip
          name={t("sessionControls.projectLabel")}
          icon={Folder}
          value={values.project_id}
          options={projects.filter((p) => p.host_id === values.host_id).map(projectOption)}
          // With no project on the host, the chip offers to choose a folder (FLOW-NEW-SESSION-R19).
          placeholder={t("sessionControls.project.chooseFolderButton")}
          invites
          wide
          // The only way to add a project (FLOW-NEW-SESSION-R27, R20); its shortcut shows while it can be taken.
          action={{
            label: t("sessionControls.project.addProjectButton"),
            icon: Plus,
            shortcut: t("sessionControls.project.addProjectShortcutLabel"),
            onChoose: onAddProject,
          }}
          {...chip("project")}
        />
        {/* Only where Ersa can make an isolated workspace for the project (FLOW-NEW-SESSION-R06). */}
        {project && workspaceKinds(project).includes("isolated") && (
          <WorktreeCheckbox
            checked={values.workspace === "isolated"}
            onChange={(checked) => onChoose("workspace", checked ? "isolated" : "root")}
            // Under a session it shows where the session runs, and does not change.
            disabled={disabled || readOnly}
            force={force?.key === "workspace" ? force.state : undefined}
          />
        )}
      </div>
      <div ref={how} className="session-controls-how">
        {backends === undefined ? (
          <Chip name={t("sessionControls.backendLabel")} placeholder={t("sessionControls.detectingBackendsProgress")} pending options={[]} onChoose={() => {}} disabled />
        ) : (
          <>
            {/* A backend that offers no choice of one has no chip for it: the backend decides. */}
            {backend && backend.models.length > 0 && (
              <Chip name={t("sessionControls.modelLabel")} {...modelChip(backend.models, values.model)} {...chip("model")} />
            )}
            {backend && backend.efforts.length > 0 && <EffortChip backend={backend} values={values} readOnly={readOnly} chip={chip("effort")} />}
            {backend && backend.permission_modes.length > 0 && (
              <Chip
                name={t("sessionControls.permissionModeLabel")}
                value={values.permission_mode}
                options={modeOptions(backend.permission_modes)}
                {...chip("permission_mode")}
              />
            )}
          </>
        )}
        {reading && <ContextRing used={used} windows={windows ?? []} />}
      </div>
    </div>
  );
}
