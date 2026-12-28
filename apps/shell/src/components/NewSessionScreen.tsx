import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../catalog";
import type { BackendInfo, Project } from "../protocol/core-api.gen";
import {
  type SessionValues,
  howFor,
  seedScreen,
  startingProject,
  valuesFor,
} from "../session/controls";
import type { ShellControl } from "../core/shell";
import type { Attached } from "../session/attachments";
import type { Draft, DraftHandle } from "../session/draft";
import type { StartRow } from "../session/start";
import { pathName } from "../session/format";
import type { Sending } from "../session/follow";
import type { AttachWhat } from "./AttachMenu";
import { BeforeCommit, type Exit, SizeEase, carry, shownTop, usePresence } from "../theme/motion";
import { SessionTitle } from "./SessionTitle";
import { SentBubble, StartRowSlot } from "./Transcript";
import { type SignIns, noteBackend, noteState, signInKey } from "../session/signIn";
import { Composer, type StatusMessage, StatusProblem, type Unavailable } from "./Composer";
import { ContextRing } from "./ContextRing";
import { BackendButton, type ControlKey, DEFAULT_EFFORT, type Host, SessionControls } from "./SessionControls";
import { SignInNote } from "./SignInNote";
import { useNoteRoom } from "./noteRoom";
import { TrustQuestion } from "./TrustQuestion";
import "./NewSessionScreen.css";

/** The trust question leaves as it came: its fade played back over motion-settle, as its room closes (TrustRoom). */
const TRUST_LEAVES: Exit = { motion: "fade", duration: "--motion-settle" };

/**
 * What came of the folder dialog: the user canceled it, picked a folder that is already a project on the host
 * (`project.find`, FLOW-NEW-SESSION-R18), picked one that is not yet, or it failed, with the reason in `adding`.
 */
/**
 * A folder the user picked, on its way to being a project: Ersa finding whether it is one already (`project.find`),
 * adding it after Trust (`project.add`), or why either failed.
 */
export type Adding = { state: "finding" } | { state: "adding" } | { state: "failed"; message: string };

export type FolderChoice = { kind: "canceled" } | { kind: "found"; project: Project } | { kind: "new"; path: string } | { kind: "failed" };

interface NewSessionScreenProps {
  hosts: readonly Host[];
  /** The host Ersa runs on: its chip reads Local, and the screen opened for no project starts at its project. */
  localHostId: string;
  /** Most recently used first (FLOW-NEW-SESSION-R14). */
  projects: readonly Project[];
  /** Each host's backends from `backend.list`, by host id; a host absent here is still being detected. */
  backends: Readonly<Record<string, readonly BackendInfo[]>>;
  /** Why a host's backends could not be listed, by host id: the screen says detection failed (FLOW-NEW-SESSION-R11). */
  backendFailures?: Readonly<Record<string, string>>;
  /** The values the user last started a session with, by project id. */
  lastUsed?: Readonly<Record<string, SessionValues>>;
  /** Whether the screen is showing, rather than held behind another page; true when absent. */
  shown?: boolean;
  /**
   * Reads a host's backends again (FLOW-NEW-SESSION-R50); the answer arrives in `backends`, and until it does the
   * listing held stays.
   */
  onReadBackends?: (hostId: string) => void;
  /** What this window knows of each backend's sign-in, by `signInKey` (FLOW-SIGN-IN). */
  signIns?: SignIns;
  /** Sign in on the sign-in note: starts the backend's sign-in on the host (FLOW-SIGN-IN-R03). */
  onSignIn?: (hostId: string, name: string) => void;
  /** Cancel on the sign-in note, and a sign-in left under way for a backend that can run (FLOW-SIGN-IN-R07, R10). */
  onCancelSignIn?: (hostId: string, name: string) => void;
  /** Clears failure words held for a backend once its sign-in note leaves this screen (FLOW-SIGN-IN-R15). */
  onForgetSignIn?: (hostId: string, name: string) => void;
  /** Reports the backend currently chosen on this screen (absent when none or unmounted), so `signIns.listed` keeps only its note's words (FLOW-SIGN-IN-R15). */
  onChosenBackend?: (chosen: { hostId: string; name: string } | undefined) => void;
  /** Hears the window shown or taking the focus; returns a way to stop. Absent without the Shell. */
  onWindowBack?: (handler: () => void) => () => void;
  /** The project the user chose New session for; else the local host's most recently used (FLOW-NEW-SESSION-R15). */
  projectId?: string;
  /** Starts the session with the first message; resolves true once it has started. */
  onStart: (text: string, values: SessionValues, attachments: readonly Attached[]) => Promise<boolean>;
  /** Opens the system's dialog for files, images or a folder and reads each path picked (FLOW-SEND-MESSAGE-R07); paths dropped on the box go to `onRead`. */
  onAttach?: (what: AttachWhat, workspace: string | undefined) => Promise<Attached[]>;
  /** Reads each path dropped on the composer's box (FLOW-SEND-MESSAGE-R08). */
  onRead?: (paths: readonly string[], workspace: string | undefined) => Promise<Attached[]>;
  /** Hears drags from the file manager over the window, for the composer's box (FLOW-SEND-MESSAGE-R08). */
  dragDrop?: ShellControl["onDragDrop"];
  /** Each project's root workspace, by project id: the workspace a session in the project folder runs in. */
  rootWorkspaces?: Readonly<Record<string, string>>;
  starting?: Sending;
  /**
   * The first message as sent, out of the box, with what its start row says, while the start is on its way: it stands
   * above the composer as the session's first message will (FLOW-NEW-SESSION-R57, R58).
   */
  first?: { message: Draft; row: StartRow };
  /**
   * The words and attachments in the box, held by App so that what is written while the session starts reaches the
   * session's composer (FLOW-NEW-SESSION-R59); absent, as in the gallery, the composer holds its own.
   */
  draft?: DraftHandle;
  /**
   * Opens the system's folder dialog on the local host and finds whether the folder picked is already a project
   * there; absent while there is no dialog to open or while something stands over the screen (the sessions page, the
   * quit or delete question), and Add project and Ctrl+O then do nothing.
   */
  onChooseFolder?: () => Promise<FolderChoice>;
  /** Adds the folder as a trusted project on the local host (FLOW-NEW-SESSION-R25); resolves to the project once Core added it. */
  onAddProject: (path: string) => Promise<Project | undefined>;
  /** Stop while the first message is on its way, as while the new session's backend starts (FLOW-SEND-MESSAGE-R03). */
  onStop?: () => void;
  /** Ersa can't reach the sessions: trying again, or no longer trying (FLOW-SEND-MESSAGE-R06). */
  away?: Extract<Unavailable, "reconnecting" | "unreachable">;
  /** Finding or adding a picked folder, or why it failed. */
  adding?: Adding;
  /**
   * The user moved past a failed add, by choosing another project or host or by sending (FLOW-NEW-SESSION-R44): App
   * drops the failure, which it keeps across New session.
   */
  onPassAddFailure?: () => void;
  /** For the gallery: focus not taken, the composer shown focused, a chip shown open or in a state. */
  autoFocus?: boolean;
  forceFocus?: boolean;
  open?: ControlKey;
  force?: { key: ControlKey; state: "hover" | "focus" | "pressed" };
  initialText?: string;
  /** For the gallery: a backend already chosen on the screen, including a signed-out one. */
  initialBackend?: string;
  /** For the gallery: the trust question already asked about this folder, with Cancel shown focused or not. */
  initialAsking?: string;
  forceCancelFocus?: boolean;
  /** For the gallery: a pointer or keyboard state on the sign-in note's button. */
  forceSignIn?: "hover" | "focus" | "pressed";
}

/**
 * The new-session screen (LAY-SHELL): the Ersa wordmark above the composer, focused, and the session controls
 * beneath it saying where and how the session will run (FLOW-NEW-SESSION-R01). The project chip's Add project…, or
 * Ctrl+O, adds a project from the folder dialog, asking first whether the user trusts a folder that is not yet one
 * (FLOW-NEW-SESSION-R17 to R20, R27); with no project, the chip and sending both open the dialog.
 */
export function NewSessionScreen(props: NewSessionScreenProps) {
  const { hosts, localHostId, backends, backendFailures = {}, lastUsed = {}, onStart, starting, onChooseFolder, onAddProject, adding } = props;
  // A project just added or found is chosen at once, before Core's list is read again with it (FLOW-NEW-SESSION-R27).
  const [added, setAdded] = useState<Project>();
  const projects = added && !props.projects.some((p) => p.id === added.id) ? [added, ...props.projects] : props.projects;
  const first = startingProject(projects, localHostId, props.projectId);
  // Where the screen starts and what the user has chosen since; it starts afresh as seedScreen says.
  const [seed, setSeed] = useState(() => {
    const initial = seedScreen(undefined, first, props.projectId, lastUsed);
    if (props.initialBackend === undefined) return initial;
    return {
      ...initial,
      touched: true,
      wanted: { ...initial.wanted, backend: props.initialBackend },
      picked: { backend: props.initialBackend },
      pickedBackend: true,
    };
  });
  const now = seedScreen(seed, first, props.projectId, lastUsed);
  if (now !== seed) setSeed(now);
  const wanted = now.wanted;
  // A choice, a word written or a message sent holds the screen where the user saw it.
  const setWanted = (next: Partial<SessionValues>) => setSeed((s) => ({ ...s, touched: true, wanted: next }));
  const hold = () => setSeed((s) => (s.touched ? s : { ...s, touched: true }));
  const project = projects.find((p) => p.id === wanted.project_id) ?? first;
  const hostId = project?.host_id ?? localHostId;
  const busy = starting?.state === "sending";

  // The first send carries the column to the foot, where it sits in a session, and a start that fails, or is stopped,
  // before the session exists carries it back beneath the wordmark (FLOW-NEW-SESSION-R57, R59; docs/design/COMPOSER.md,
  // The first send). The stylesheet puts it at either place by `data-sent`; the motion module's carry slides it from where
  // it showed just before the commit that moved it, read then, so a move cut short goes on from where the column is.
  // The wordmark fades where it stands: the row it stands in keeps the height it had, and the column takes the rest.
  const column = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const wasSent = useRef(busy);
  const before = useRef<{ shown: number; topHeight: number }>(undefined);
  const takeColumn = () => {
    if (busy !== wasSent.current && column.current && top.current) {
      before.current = { shown: shownTop(column.current), topHeight: top.current.getBoundingClientRect().height };
    }
  };
  useLayoutEffect(() => {
    if (busy === wasSent.current) return;
    wasSent.current = busy;
    const was = before.current;
    before.current = undefined;
    // Its height kept while sent, shrinking only if the window does; given back to the stylesheet once not.
    if (top.current) top.current.style.flex = busy && was ? `0 1 ${was.topHeight}px` : "";
    if (was && column.current) carry(column.current, was.shown);
  }, [busy]);

  // The first message, out of the box, stands above the column as the session's first message will, with the start
  // row beneath it, and fades out as the column goes back when the start fails or is stopped (FLOW-NEW-SESSION-R57 to
  // R59). It reaches down to where the column stands, as the session's transcript reaches its composer, measured since
  // the column's height is its contents'.
  const sent = usePresence(busy ? props.first : undefined, SENT_LEAVES);
  const [sentHeight, setSentHeight] = useState<number>();
  const sentShown = sent.shown !== undefined;
  // A message too long for the room shows its end, as the transcript keeps its reader at the end.
  const sentScroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = sentScroll.current;
    if (el) el.scrollTop = el.scrollHeight;
  });
  useLayoutEffect(() => {
    const el = column.current;
    if (!sentShown || !el) return;
    // The column's place in the screen as laid out, not as carried: the carry moves it by a transform.
    const measure = () => setSentHeight(el.offsetTop || undefined);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    if (screen.current) watch.observe(screen.current);
    return () => watch.disconnect();
  }, [sentShown]);

  // The chosen host's backends, read again each time the screen is shown, and each time the window is shown or takes
  // the focus while it is (FLOW-NEW-SESSION-R50): a person who installed a backend comes back to the window, and it
  // is offered with nothing to restart.
  const shown = props.shown ?? true;
  const readAgain = useRef(props.onReadBackends);
  readAgain.current = props.onReadBackends;
  const onWindowBack = props.onWindowBack;
  useEffect(() => {
    if (!shown) return;
    const read = () => readAgain.current?.(hostId);
    read();
    return onWindowBack?.(read);
  }, [shown, hostId, onWindowBack]);

  const hostBackends = backends[hostId];
  // Only an explicit backend pick on this screen keeps a signed-out backend chosen (FLOW-SIGN-IN-R22); picking a
  // model, effort or permission mode does not.
  const allowSignedOut = now.pickedBackend === true;
  // With no project yet, the where values are the local host's alone; the how values still show (R19).
  const values: SessionValues = project
    ? valuesFor(project, hostBackends ?? [], wanted, allowSignedOut)
    : { host_id: localHostId, project_id: "", workspace: "root", ...howFor(hostBackends ?? [], wanted, allowSignedOut) };
  const chosenBackend = hostBackends?.find((b) => b.name === values.backend);
  // The sign-in note, for a chosen signed-out backend or while no backend on the host can run and one is signed out
  // (FLOW-SIGN-IN-R21), following the host's listing and what this window knows of the sign-in.
  const noteFor = noteBackend(hostBackends, values.backend);
  // Whether the sign-in note shows: the trust question fits itself afresh when it comes or goes, since the room above
  // the box is in the column only with it (docs/design/COMPOSER.md, The sign-in note).
  const noteShown = noteFor !== undefined;
  // The folder the trust question asks about, while it is open.
  const [asking, setAsking] = useState(props.initialAsking);
  // The card is drawn while it is asked, and while it leaves, still naming the folder it asked about.
  const trust = usePresence(asking, TRUST_LEAVES);
  const drawnAsking = trust.shown;
  const addFailed = adding?.state === "failed" ? adding : undefined;
  // Finding or adding a picked folder: nothing is sent meanwhile (FLOW-NEW-SESSION-R42), and the screen says so in the
  // status line's place with the ring for work of unknown length, unless it says Ersa can't reach the sessions,
  // which comes first (docs/design/COMPOSER.md, The status line).
  const folderBusy = adding?.state === "finding" || adding?.state === "adding";
  const folderWait = folderBusy && props.away === undefined ? adding.state : undefined;
  // Why a folder couldn't be found or added ranks with the wait, after "Ersa can't reach the sessions" (FLOW-NEW-SESSION-R44).
  const folderFailure = props.away === undefined ? addFailed : undefined;
  // While the dialog is open, or a folder is being found or added, another Add project does nothing.
  const choosing = useRef(false);
  const words = useRef<HTMLTextAreaElement>(null);
  const backToWords = () => words.current?.focus({ preventScroll: true });
  // A project starts at what it last used, except the how values the user chose on this screen (FLOW-NEW-SESSION-R02).
  const chooseProject = (id: string) =>
    setSeed((s) => ({ ...s, touched: true, wanted: { ...lastUsed[id], ...s.picked, project_id: id } }));
  // A how value chosen here, with the backend it was chosen for; a backend chosen anew drops the rest.
  const pickHow = (key: "backend" | "model" | "effort" | "permission_mode", next: Partial<SessionValues>) =>
    setSeed((s) => ({
      ...s,
      touched: true,
      wanted: next,
      picked: key === "backend" ? { backend: next.backend } : { ...s.picked, backend: next.backend, [key]: next[key] },
      pickedBackend: key === "backend" ? true : s.pickedBackend,
    }));

  // The trust question opens upward over the room above the box, so the box and the session controls stay where they
  // are (docs/design/COMPOSER.md). It is capped to that room, its explanation scrolling inside; where the room cannot
  // hold even its title, folder and answers, it takes its place in the column instead and the box moves down, since
  // a question whose folder is out of sight must never be answered.
  const screen = useRef<HTMLElement>(null);
  // Fitted for as long as the card is drawn, so a tight screen stays tight until it has gone and the column closes
  // with it, rather than all at once.
  useLayoutEffect(() => {
    if (drawnAsking === undefined) return;
    const fit = () => {
      // The note's room, set up below (useNoteRoom); this runs before it eases, so it reads the fit's data-tight.
      const zone = noteRoom.room.current;
      const section = screen.current;
      const card = zone?.querySelector<HTMLElement>(".trust-question");
      const body = card?.querySelector<HTMLElement>(".trust-question-body");
      if (!zone || !section || !card || !body) return;
      // Measured over the room as it is with the question out of the column; a tight screen's scroll is kept.
      const scrolled = section.scrollTop;
      delete section.dataset.tight;
      const style = getComputedStyle(section);
      const top = parseFloat(style.paddingTop) || 0;
      const room = zone.getBoundingClientRect().top - section.getBoundingClientRect().top - top;
      // With the sign-in note, the room above the box is already in the column, the note at its top: the question
      // takes its place in the column beneath the note, capped to what the note leaves (docs/design/COMPOSER.md).
      // A note fading out is going, so the question fits as if it had gone.
      const signInNote = zone.querySelector<HTMLElement>(".composer-note:not([data-leaving])");
      const noteTaken = signInNote ? signInNote.offsetHeight + (parseFloat(getComputedStyle(zone.querySelector(".new-session-above-content") ?? zone).rowGap) || 0) : 0;
      const path = card.querySelector<HTMLElement>(".trust-question-path");
      // Uncapped, at the width the card has now. What must show over the room above the box: the title, the folder,
      // the answers and the explanation's first paragraph. In the column, where the cap is the screen's height, a long
      // folder may give up all but its first line and scroll inside itself, so the title, the folder and the answers
      // still show together.
      const measure = () => {
        card.style.maxHeight = "";
        body.style.minHeight = "";
        if (path) path.style.minHeight = "";
        const first = body.firstElementChild;
        const firstHeight = first instanceof HTMLElement ? first.offsetHeight : 0;
        const pathHeight = path?.offsetHeight ?? 0;
        const pathLine = path ? Math.min(pathHeight, parseFloat(getComputedStyle(path).lineHeight) || pathHeight) : 0;
        const rest = card.offsetHeight - body.offsetHeight - pathHeight;
        return { firstHeight, pathHeight, rest, whole: rest + pathHeight + firstHeight, least: rest + pathLine + firstHeight };
      };
      // Capped: the explanation keeps its first paragraph, and the folder keeps every line the cap leaves room for,
      // so the explanation gives up its room before the folder gives up a line.
      const cap = (to: number, sizes: ReturnType<typeof measure>) => {
        card.style.maxHeight = `${to}px`;
        body.style.minHeight = `${sizes.firstHeight}px`;
        if (path) path.style.minHeight = `${Math.max(0, Math.min(sizes.pathHeight, to - sizes.rest - sizes.firstHeight))}px`;
      };
      const loose = measure();
      if (!signInNote && room >= loose.whole) {
        cap(room, loose);
      } else {
        // In the column, capped to the screen's own height, so the title, folder and answers show together at its top.
        // Measured again there, since the scroll bar a tight screen gains narrows the card and may wrap the folder.
        section.dataset.tight = "";
        const tight = measure();
        // Measured before the scroll is restored, so from the column's top; and from the room the card stands in, not
        // the card, which its entrance still moves.
        const below = zone.getBoundingClientRect().top - section.getBoundingClientRect().top;
        cap(Math.max(tight.least, section.clientHeight - below - noteTaken - (parseFloat(style.paddingBottom) || 0)), tight);
        section.scrollTop = scrolled;
      }
    };
    fit();
    // The room changes with the window and with the box and the session controls: text that grows the box, chips
    // that wrap, a narrower window that wraps a long folder onto more lines. Fitting never sets this off again for
    // good: it always measures with the question out of the column, so its answer depends on the window alone and
    // not on the scroll bar a tight screen gains. (jsdom has no ResizeObserver; the tests there need no layout.)
    const start = screen.current?.querySelector(".new-session-start");
    const sizes = new Map<Element, string>();
    const watch =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver((entries) => {
            let changed = false;
            for (const entry of entries) {
              const size = `${entry.contentRect.width}x${entry.contentRect.height}`;
              if (sizes.get(entry.target) !== size) changed = true;
              sizes.set(entry.target, size);
            }
            if (changed) fit();
          });
    if (screen.current) watch?.observe(screen.current);
    if (start) watch?.observe(start);
    return () => {
      watch?.disconnect();
      if (screen.current) delete screen.current.dataset.tight;
    };
  }, [drawnAsking, noteShown]);

  // The folder dialog is the local host's (FLOW-NEW-SESSION-R27, R19): a remote host's folders are not this computer's.
  const canAdd = onChooseFolder !== undefined && hostId === localHostId && !busy && asking === undefined;
  const addProject = async () => {
    if (!canAdd || choosing.current) return;
    choosing.current = true;
    try {
      const choice = await onChooseFolder();
      // A folder already a project is chosen without the question (R18); a new one is asked about first (R27).
      if (choice.kind === "found") {
        // Listed at once, as an added one is, in case the list Core last gave does not have it yet.
        setAdded(choice.project);
        chooseProject(choice.project.id);
      }
      if (choice.kind === "new") setAsking(choice.path);
      else backToWords();
    } finally {
      choosing.current = false;
    }
  };
  // Trusted, the project is added and chosen (FLOW-NEW-SESSION-R27); canceled, nothing changes (R17).
  const answer = async (trust: boolean) => {
    const path = asking;
    setAsking(undefined);
    backToWords();
    if (path === undefined || !trust || choosing.current) return;
    choosing.current = true;
    try {
      const project = await onAddProject(path);
      if (project) {
        setAdded(project);
        chooseProject(project.id);
      }
    } finally {
      choosing.current = false;
    }
  };

  // Ctrl+O chooses Add project from anywhere on the screen (FLOW-NEW-SESSION-R27); App gives no `onChooseFolder`
  // while something stands over the screen, so it then does nothing. While the trust question is open, Escape cancels
  // it from anywhere on the screen, the message box included (docs/design/COMPOSER.md). The listener is added once
  // and reads the latest state through a ref.
  const keys = useRef({ addProject, cancel: () => {}, asking: false });
  keys.current = { addProject, cancel: () => void answer(false), asking: asking !== undefined };
  useEffect(() => {
    // From the screen, or from nowhere in particular: never from a question standing over it, nor while the screen is
    // out of reach behind one or behind the sessions page.
    const onScreen = (target: EventTarget | null) => {
      const section = screen.current;
      if (!section || section.closest("[inert], [hidden]")) return false;
      return target === document.body || (target instanceof Node && section.contains(target));
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && event.key.toLowerCase() === "o") {
        // The keys are Add project's on this screen, never the webview's own.
        event.preventDefault();
        void keys.current.addProject();
      } else if (event.key === "Escape" && keys.current.asking && onScreen(event.target)) {
        event.preventDefault();
        keys.current.cancel();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Attachments are judged against the project folder's root workspace when it is chosen, and against none for a new
  // workspace, which is not made yet and holds nothing (FLOW-SEND-MESSAGE-R17).
  const attachTo = project && values.workspace === "root" ? props.rootWorkspaces?.[project.id] : undefined;

  const onChoose = (key: ControlKey, id: string) => {
    // Another project or host chosen moves past a failed add: its reason no longer applies (FLOW-NEW-SESSION-R44).
    if (addFailed && (key === "host" || key === "project")) props.onPassAddFailure?.();
    if (key === "host") {
      // A host's own projects follow it; its most recently used one, at what was last used there. A backend picked on
      // the previous host does not carry over as an explicit signed-out pick on the new host.
      const next = startingProject(projects, id);
      if (next) setSeed((s) => ({ ...s, touched: true, wanted: { ...lastUsed[next.id], ...s.picked, project_id: next.id }, pickedBackend: false }));
    } else if (key === "project") {
      chooseProject(id);
    } else if (key === "backend") {
      // A model or effort chosen for one backend means nothing to another.
      pickHow(key, { ...values, backend: id, model: undefined, effort: undefined, permission_mode: undefined });
    } else if (key === "effort") {
      // The Default row chooses no level: the backend's own effort (docs/design/COMPOSER.md).
      pickHow(key, { ...values, effort: id === DEFAULT_EFFORT ? undefined : id });
    } else if (key === "model" || key === "permission_mode") {
      pickHow(key, { ...values, [key]: id });
    } else {
      // The Worktree checkbox: checked, a new isolated workspace; unchecked, the project folder.
      setWanted({ ...values, workspace: id === "isolated" ? "isolated" : "root" });
    }
  };

  // The box is unavailable while Ersa can't reach the sessions, while the host's backends are being detected
  // (FLOW-NEW-SESSION-R23), while the chosen backend is signed out (FLOW-SIGN-IN-R21), and while the host has no
  // backend to run.
  // With none to run, the line says why the host could not list them (R11), else names a backend that failed
  // detection (R07), else says nothing while one is signed out (the sign-in note says so, FLOW-SIGN-IN-R21), else says
  // Ersa can't find one, by its label when the host lists one alone (R52).
  const failed = hostBackends?.find((b) => b.status === "error");
  const signedOut = hostBackends?.some((b) => b.status === "signed_out");
  const listingFailed = backendFailures[hostId];
  const unavailable: Unavailable | undefined =
    props.away ??
    (hostBackends === undefined
      ? "detecting"
      : chosenBackend?.status === "available"
        ? undefined
        : chosenBackend?.status === "signed_out"
          ? "signed-out"
          : listingFailed !== undefined
            ? { detectionFailed: listingFailed }
            : failed
              ? { failedBackend: failed.label }
              : signedOut
                ? "signed-out"
                : { cantFind: hostBackends.length === 1 ? hostBackends[0]?.label : undefined });

  const note = noteFor && noteState(noteFor, props.signIns?.[signInKey(hostId, noteFor.name)]);
  // When the note leaves (whether because its backend can now run or because another backend was chosen), any failure
  // words it held go with it (R15); when it left because its backend can run, a sign-in still reported under way for
  // it is stopped (R10) and the words take focus (R23).
  const wasFor = useRef<{ hostId: string; name: string }>(undefined);
  const cancelSignIn = useRef(props.onCancelSignIn);
  cancelSignIn.current = props.onCancelSignIn;
  const forgetSignIn = useRef(props.onForgetSignIn);
  forgetSignIn.current = props.onForgetSignIn;
  const chosenBackendRef = useRef(props.onChosenBackend);
  chosenBackendRef.current = props.onChosenBackend;
  const chosenName = values.backend;
  useLayoutEffect(() => {
    chosenBackendRef.current?.(chosenName === undefined ? undefined : { hostId, name: chosenName });
  }, [hostId, chosenName]);
  useLayoutEffect(() => {
    const was = wasFor.current;
    if (noteFor) {
      if (!was || was.hostId !== hostId || was.name !== noteFor.name) {
        if (was) forgetSignIn.current?.(was.hostId, was.name);
        // A note opening fresh on this screen starts without stale words from any note that went before it (R15).
        forgetSignIn.current?.(hostId, noteFor.name);
      }
      wasFor.current = { hostId, name: noteFor.name };
      return;
    }
    if (!was) return;
    if (was.hostId !== hostId) {
      wasFor.current = undefined;
      forgetSignIn.current?.(was.hostId, was.name);
      return;
    }
    if (!hostBackends) return;
    const current = hostBackends.find((b) => b.name === was.name);
    wasFor.current = undefined;
    forgetSignIn.current?.(was.hostId, was.name);
    if (current?.status === "available") {
      if (current.signing_in) cancelSignIn.current?.(hostId, current.name);
      if (shown) backToWords();
    }
  }, [noteFor, hostId, hostBackends, shown]);
  // Leaving or reopening the new-session screen takes its note away, dropping any failure words it held (R15).
  useLayoutEffect(
    () => () => {
      chosenBackendRef.current?.(undefined);
      if (wasFor.current) forgetSignIn.current?.(wasFor.current.hostId, wasFor.current.name);
    },
    [],
  );

  // While the note shows, the room above the box is in the screen's top row, beneath the wordmark: the box and the
  // session controls keep their place, and the wordmark moves up to stay space-xl above the note and what stands
  // beneath it (docs/design/COMPOSER.md, The sign-in note). The room eases to each new height, clipped while it grows
  // so the note never paints over the wordmark, and the note fades out as it goes, as under a session (useNoteRoom).
  // With a question too tall for the room above (data-tight), what the room holds stands in the column too; else,
  // without the note, the room takes no height and what it holds opens upward over the wordmark.
  const noteRoom = useNoteRoom(
    noteFor && note && (
      <SignInNote
        label={noteFor.label}
        state={note}
        onSignIn={() => props.onSignIn?.(hostId, noteFor.name)}
        onCancel={() => props.onCancelSignIn?.(hostId, noteFor.name)}
        // Nothing else on the screen can be acted on, unless the trust question is open, which holds the glow.
        focal={asking === undefined}
        force={props.forceSignIn}
      />
    ),
    words,
    () => screen.current?.hasAttribute("data-tight") === true,
  );
  const noteHere = noteRoom.shown !== undefined;

  // What the screen says in the composer's status line, in place of what the composer would: the picked folder's
  // wait, else why it couldn't be added while no question is asked (docs/design/COMPOSER.md, The status line). The
  // sign-in note and the trust question stand above that line, so neither covers what it says.
  const screenMessage: StatusMessage | undefined = folderWait
    ? {
        key: `folder:${folderWait}`,
        line: (
          <p className="composer-status-line" role="status">
            <ContextRing turning />
            {folderWait === "finding" ? t("composer.findingFolderProgress") : t("composer.addingProjectProgress")}
          </p>
        ),
      }
    : asking === undefined && folderFailure
      ? { key: `folderFailure:${folderFailure.message}`, line: <StatusProblem>{folderFailure.message}</StatusProblem> }
      : undefined;

  return (
    <BeforeCommit take={takeColumn}>
      <section ref={screen} className="new-session" aria-label={t("newSession.name")} data-noted={noteRoom.noted ? "" : undefined} data-sent={busy ? "" : undefined}>
        {/* Three rows: the wordmark with the room above the box at its foot, the box and the session controls, and a
            spacer as tall as the wordmark and its gap; the free space is shared between the first and the last, so the box
            keeps its place as what stands above it grows, until the screen has no room left. */}
        <div ref={top} className="new-session-top">
          <Wordmark />
          {/* In the status line's place above the box (docs/design/COMPOSER.md, The trust question), opening upward:
              the box and the session controls stay where they are. */}
          <div ref={noteRoom.room} className="new-session-above">
            <div ref={noteRoom.content} className="new-session-above-content">
              {noteHere && <div {...noteRoom.rowProps}>{noteRoom.shown}</div>}
              {drawnAsking !== undefined && (
                // A screen that opens already asking, as the gallery's does, has the room from the start.
                <TrustRoom ref={trust.ref} open={asking !== undefined} grows={props.initialAsking === undefined}>
                  <TrustQuestion
                    name={pathName(drawnAsking)}
                    path={drawnAsking}
                    purpose="add"
                    onTrust={() => void answer(true)}
                    onDismiss={() => void answer(false)}
                    takeFocus={props.initialAsking === undefined}
                    forceCancelFocus={props.forceCancelFocus}
                    leaving={trust.leaving}
                  />
                </TrustRoom>
              )}
            </div>
          </div>
        </div>
        {/* The composer's column, as it is in a session: the room above the box, the box, and the session controls beneath
            it, space-xs apart, so it stands at the foot exactly as the session's will (docs/design/COMPOSER.md). */}
        <div ref={column} className="new-session-start">
          <Composer
            inputRef={words}
            // While the trust question is open the line says nothing, unless a picked folder is being checked, and the
            // question holds the focal glow (docs/design/COMPOSER.md, The trust question).
            statusTaken={asking !== undefined && folderWait === undefined}
            screenMessage={screenMessage}
            // Nothing is sent while a picked folder is found, asked about or added, so no session starts in the project
            // chosen before it (FLOW-NEW-SESSION-R42); the words stay the user's to edit. A failed add frees send again.
            held={asking !== undefined || folderBusy}
            quietFocus={asking !== undefined}
            autoFocus={props.autoFocus ?? true}
            force={props.forceFocus ? "focus" : undefined}
            initialText={props.initialText}
            draft={props.draft}
            unavailable={unavailable}
            sending={starting}
            onStop={props.onStop}
            onWrite={hold}
            onAttach={props.onAttach && ((what) => props.onAttach?.(what, attachTo) ?? Promise.resolve([]))}
            onRead={props.onRead && ((paths) => props.onRead?.(paths, attachTo) ?? Promise.resolve([]))}
            dragDrop={props.dragDrop}
            workspace={attachTo}
            onSend={(text, attachments) => {
              hold();
              // A send moves past a failed add, whose reason holds the status line's place where the send has its own
              // progress or failure to show (FLOW-NEW-SESSION-R44).
              if (addFailed) props.onPassAddFailure?.();
              // With no project, sending opens the folder dialog and the message stays for the user to send (R19).
              if (!project) {
                void addProject();
                return Promise.resolve(false);
              }
              return onStart(text, values, attachments);
            }}
            backend={
              <BackendButton
                backends={hostBackends}
                detectionFailed={listingFailed !== undefined}
                value={values.backend}
                onChoose={(id) => onChoose("backend", id)}
                disabled={busy || folderBusy}
                open={props.open === "backend"}
                force={props.force?.key === "backend" ? props.force.state : undefined}
              />
            }
            controls={
              <SessionControls
                hosts={hosts}
                localHostId={localHostId}
                projects={projects}
                backends={hostBackends}
                values={values}
                onChoose={onChoose}
                onAddProject={canAdd ? () => void addProject() : undefined}
                disabled={busy || folderBusy}
                open={props.open}
                force={props.force}
              />
            }
          />
        </div>
        <div className="new-session-foot" aria-hidden="true" />
      </section>
      {sent.shown && (
        <div ref={sent.ref} className="new-session-sent" style={sentHeight ? { height: sentHeight } : undefined}>
          {/* The session's header, unseen: it holds the first message where the transcript will show it. */}
          <header className="transcript-header new-session-sent-header" aria-hidden="true" inert>
            <SessionTitle title={t("rail.tile.untitledLabel")} untitled />
          </header>
          <div className="transcript-scroll new-session-sent-scroll" ref={sentScroll}>
            <div className="transcript-page">
              <SentBubble message={sent.shown.message} arrived />
              <StartRowSlot row={sent.shown.row} />
            </div>
          </div>
        </div>
      )}
    </BeforeCommit>
  );
}

/** The first message and its start row fade out over motion-settle as the column goes back (COMPOSER.md, The first send). */
const SENT_LEAVES: Exit = { motion: "fade", duration: "--motion-settle" };

function Wordmark() {
  return <h1 className="new-session-wordmark">{t("newSession.wordmark")}</h1>;
}

/**
 * The room the trust question takes above the box (docs/design/COMPOSER.md, The trust question): it grows upward from
 * nothing as the card fades in, through the module's size ease, and closes the same way as the card leaves. Turned
 * around part-way, it eases from where it has got to. `ref` is the presence's that keeps it while it leaves; with
 * `grows` false it is there at its whole height from the start.
 */
function TrustRoom({ open, grows, ref, children }: { open: boolean; grows: boolean; ref: (el: HTMLElement | null) => void; children: ReactNode }) {
  const room = useRef<HTMLDivElement | null>(null);
  const drawn = useCallback(
    (el: HTMLDivElement | null) => {
      room.current = el;
      ref(el);
    },
    [ref],
  );
  const [ease] = useState(() => new SizeEase());
  useLayoutEffect(() => {
    const el = room.current;
    if (!el) return;
    if (!open) {
      // Held closed once there, until the presence takes it away.
      ease.change(el, true, { from: el.getBoundingClientRect().height, to: 0, clipShrink: true, onClosed: () => {} });
    } else if (grows) {
      ease.change(el, true, { from: 0, clipGrowth: true });
    }
  }, [open, grows, ease]);
  return (
    <div ref={drawn} className="new-session-trust" data-grows="">
      {children}
    </div>
  );
}
