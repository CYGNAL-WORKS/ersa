import { ArrowUp, Image as ImageIcon, Square, X } from "lucide-react";
import { type ClipboardEvent, type HTMLAttributes, type KeyboardEvent, type ReactElement, type ReactNode, type Ref, cloneElement, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../catalog";
import type { ShellControl } from "../core/shell";
import { type Attached, addAll, overInline, pastedImage, willCopy } from "../session/attachments";
import type { ModeWaits } from "../session/controls";
import { type Draft, type DraftHandle, answered, localDraft } from "../session/draft";
import type { Sending, Waiting } from "../session/follow";
import { type AttachWhat, AttachMenu } from "./AttachMenu";
import { AttachmentChip } from "./AttachmentChip";
import { type Exit, Presence, usePresence } from "../theme/motion";
import { ContextRing } from "./ContextRing";
import { Icon, IconButton } from "./Icon";
import { useNoteRoom } from "./noteRoom";
import "./Composer.css";

/** A removed attachment fades out as it faded in, over motion-quick (COMPOSER.md, Attachments). */
const REMOVED: Exit = { motion: "fade", duration: "--motion-quick" };

/**
 * Why the box is unavailable (docs/design/COMPOSER.md, The status line): Ersa can't reach the sessions and is trying
 * again, or has stopped trying (FLOW-SEND-MESSAGE-R06); the host's backends are being detected
 * (FLOW-NEW-SESSION-R23); the host could not list its backends, with the reason (FLOW-NEW-SESSION-R11); or the host
 * has no backend to run: by its label, one that failed detection (FLOW-NEW-SESSION-R07), else none Ersa can find
 * (FLOW-NEW-SESSION-R52); or none can run and one is signed out, which the line leaves to the backend chip and the
 * sign-in note (docs/design/COMPOSER.md, The status line).
 */
export type Unavailable =
  | "reconnecting"
  | "unreachable"
  | "detecting"
  /** Every backend on the host is missing (FLOW-NEW-SESSION-R52): the label of the host's lone backend, if it lists one. */
  | { cantFind: string | undefined }
  | "signed-out"
  | { failedBackend: string }
  | { detectionFailed: string };

interface ComposerProps {
  /** Why the user cannot send now; absent when they can. */
  unavailable?: Unavailable;
  /** The last send: on its way, or refused with the reason, which the status line shows (FLOW-SEND-MESSAGE-R05). */
  sending?: Sending;
  /** Why a change to the session's model, effort or permission mode was refused, until the user sends or opens a chip (FLOW-NEW-SESSION-R62). */
  refusedChange?: string;
  /** The session's new permission mode waits for the running turn's end (FLOW-NEW-SESSION-R63). */
  modeWaits?: ModeWaits;
  /**
   * Sends the text and attachments. With its own draft, the composer clears what was sent once this resolves true;
   * a session's draft is settled by its owner once the send is answered (session/draft.ts).
   */
  onSend: (text: string, attachments: readonly Attached[]) => Promise<unknown>;
  /** The box's words and attachments, held by its session so they outlive the composer (FLOW-SEND-MESSAGE-R25); absent, the composer holds its own. */
  draft?: DraftHandle;
  /**
   * Opens the system's dialog for files, images or a folder and reads each path picked (FLOW-SEND-MESSAGE-R07, R13);
   * rejects when the dialog fails to open; absent where nothing can be attached, and attach is then unavailable.
   */
  onAttach?: (what: AttachWhat) => Promise<Attached[]>;
  /** Reads each path dropped on the box (R08, R13); absent, the box takes no drop. */
  onRead?: (paths: readonly string[]) => Promise<Attached[]>;
  /** Hears drags from the file manager over the window, so the box takes what is dropped on it (R08). */
  dragDrop?: ShellControl["onDragDrop"];
  /** For the gallery: the box as while files are dragged over it. */
  forceDragOver?: boolean;
  /** For the gallery: the status line as after the system's dialog failed to open (R23). */
  forceDialogFailed?: boolean;
  /** The session's workspace, by id; absent while it is not made yet, so every file and folder will be copied (R17). */
  workspace?: string;
  /** Attachments already added: a message given back to send again, or the gallery's. */
  initialAttachments?: Attached[];
  /** For the gallery: the attach menu shown open, one of its choices in a pointer or keyboard state. */
  attachMenuOpen?: boolean;
  forceAttachChoice?: { what: AttachWhat; state: "hover" | "pressed" | "focus" };
  /** For the gallery: each image preview's remove shown under the pointer, pressed, or with keyboard focus. */
  forcePreviewRemove?: "hover" | "pressed" | "focus";
  /** A page stands over the composer: the user has left it, so a line about the composer itself goes (FLOW-SEND-MESSAGE-R25). */
  covered?: boolean;
  /** The user changed the text. */
  onWrite?: () => void;
  /** What a screen opens above the box in the status line's place, such as the trust question: the line says nothing meanwhile. */
  statusTaken?: boolean;
  /**
   * What the screen says in the status line, in place of what the composer would: on the new-session screen, a picked
   * folder being checked or added, or why it couldn't be (docs/design/COMPOSER.md, The status line).
   */
  screenMessage?: StatusMessage;
  /** A question the screen asks stands before sending, such as the trust question: nothing is sent while it is open. */
  held?: boolean;
  /**
   * The session controls, beneath the box in the same column, space-xs below it (docs/design/COMPOSER.md). With them,
   * the line above the box takes its height, holding `backend` at its leading edge and then the status line.
   */
  controls?: ReactNode;
  /** The backend button, at the leading edge of the line above the box (docs/design/COMPOSER.md, The status line). */
  backend?: ReactNode;
  /**
   * The sign-in note under a session (FLOW-SIGN-IN-R17): at the top of the column, above the status line, taking
   * height there, so the box and the session controls keep their place and what stands above the composer gives it up.
   */
  note?: ReactNode;
  /**
   * The agent is working on a turn: stop is offered, and Enter still sends, the message waiting in the backend
   * (FLOW-SEND-MESSAGE-R18).
   */
  working?: boolean;
  /** Stop: offered in send's place from the moment the user sends until the turn ends (FLOW-SEND-MESSAGE-R03). */
  onStop?: () => void;
  /** Stop was chosen and the turn has not ended yet: stop shows it, and takes no second choice (FLOW-SEND-MESSAGE-R20). */
  stopping?: boolean;
  /**
   * Messages waiting in the backend, from the session's tile, and the one's name when this window sent it
   * (FLOW-SEND-MESSAGE-R19).
   */
  waiting?: Waiting;
  /** For the gallery: send or stop shown under the pointer, pressed, or with keyboard focus. */
  forceSend?: "hover" | "pressed" | "focus";
  /** A permission request is open and holds the focal glow, so focus shows on the box's edge alone. */
  quietFocus?: boolean;
  /** For the gallery: text already typed, and a pointer or keyboard state shown without one. */
  initialText?: string;
  force?: "hover" | "focus";
  /** Whether the composer takes focus when it appears: when a session opens (FLOW-NEW-SESSION). Off in the gallery. */
  autoFocus?: boolean;
  /**
   * It takes the place of a focused composer, as a new session's takes the new-session screen's (FLOW-NEW-SESSION-R59):
   * its edge and focal glow are there from its first frame, not faded in, so the box does not blink as it changes hands.
   */
  takesOver?: boolean;
  /** The words, for a screen that returns focus to them, as after the folder dialog or the trust question. */
  inputRef?: Ref<HTMLTextAreaElement>;
}

/**
 * Where the user writes to the agent (docs/design/COMPOSER.md): the status line above the box, and the box holding
 * attach, the words and send. Enter sends; Shift+Enter starts a new line (FLOW-SEND-MESSAGE-R01).
 */
export function Composer({ unavailable, sending, refusedChange, modeWaits, onSend, draft, covered, onWrite, onAttach, onRead, dragDrop, forceDragOver, forceDialogFailed, workspace, initialAttachments, attachMenuOpen, forceAttachChoice, forcePreviewRemove, statusTaken, screenMessage, held: heldByScreen, controls, backend, note, forceSend, working, onStop, stopping, waiting, quietFocus, initialText = "", force, autoFocus = true, inputRef, takesOver }: ComposerProps) {
  // Its own draft, made once, unless its session holds one.
  const [own] = useState(() => localDraft({ text: initialText, attachments: initialAttachments ?? [] }));
  const store = draft ?? own;
  const { text, attachments } = useSyncExternalStore(store.subscribe, store.get, store.get);
  const setText = (value: string) => store.set((d) => ({ ...d, text: value }));
  const setAttachments = (update: (now: readonly Attached[]) => readonly Attached[]) => store.set((d): Draft => ({ ...d, attachments: update(d.attachments) }));
  const words = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(inputRef, () => words.current as HTMLTextAreaElement);
  // Taking focus as it is drawn with words already in the box, as a new session's composer does with what was written
  // while it started (FLOW-NEW-SESSION-R59), the caret goes after them, so typing goes on where it left off. Its
  // focus is taken by then: React focuses the words before their composer's layout effects run.
  useLayoutEffect(() => {
    const el = words.current;
    if (autoFocus && el && document.activeElement === el) el.setSelectionRange(el.value.length, el.value.length);
    // Once, as it is drawn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Taking over, its paint holds still until it has been drawn once (the stylesheet reads `data-taking-over`).
  const [takingOver, setTakingOver] = useState(takesOver === true);
  useEffect(() => setTakingOver(false), []);
  const busy = sending?.state === "sending";
  // Images that fit alone but not with those before them, derived so a removal clears them (R10).
  const over = overInline(attachments);
  // An attachment Ersa can't send holds the message until it is removed (FLOW-SEND-MESSAGE-R10).
  const held = over.size > 0 || attachments.some((a) => a.problem !== undefined);
  // While the agent works, Enter still sends: the message waits in the backend (FLOW-SEND-MESSAGE-R18). Only a
  // message still on its way holds the next one back (R02).
  const canSend = !unavailable && !busy && !held && !heldByScreen && (text.trim() !== "" || attachments.length > 0);

  const refused = sending?.state === "failed" ? sending : undefined;
  // The refused attachment is marked with why when the send is answered (session/draft.ts): while it is still here,
  // its reason is said beside it, not in the status line.
  const refusedHere = refused?.index !== undefined && attachments.some((a) => a.problem === refused.message);

  // Removing one moves keyboard focus to the next one's remove, else to the words (docs/design/COMPOSER.md).
  const list = useRef<HTMLUListElement>(null);
  const focusAfter = useRef<number | undefined>(undefined);
  useEffect(() => {
    const at = focusAfter.current;
    if (at === undefined) return;
    focusAfter.current = undefined;
    // A chip still fading out is out of reach (inert), so it is passed by.
    const removes = list.current?.querySelectorAll<HTMLButtonElement>(".composer-attachment:not([inert]) .composer-attachment-remove");
    (removes?.[at] ?? words.current)?.focus({ preventScroll: true });
  }, [attachments]);
  // A removed attachment leaves the message at once; its chip fades out through the motion module's presence
  // (docs/design/COMPOSER.md, Attachments).
  const remove = (gone: Attached) => {
    // Focus goes to the remove of the attachment that takes its place among those staying.
    focusAfter.current = attachments.indexOf(gone);
    setAttachments((now) => now.filter((a) => a !== gone));
  };

  // The system's dialog failed to open (FLOW-SEND-MESSAGE-R23): said in the status line in place of what was said
  // there, not taken for a cancel, until the user next chooses an attach item, attaches something or sends.
  const [dialogFailed, setDialogFailed] = useState(false);
  // A send whose outcome Ersa can't tell, a refused message or a refused change that arrives after it ends it, and it
  // does not come back when that one goes (R24). Keyed by what each says, so one that goes and returns with the same
  // words arrives again; a send's progress or its ending well changes neither key. Before paint, so the dialog's line
  // never shows over the newer one.
  const sendRefusal = sending?.state === "failed" || sending?.state === "unknown" ? JSON.stringify(sending) : undefined;
  // One effect each, so one line going while the other stays is not an arrival.
  useLayoutEffect(() => {
    if (sendRefusal !== undefined) setDialogFailed(false);
  }, [sendRefusal]);
  useLayoutEffect(() => {
    if (refusedChange !== undefined) setDialogFailed(false);
  }, [refusedChange]);
  // Nor is it kept while the user is on a page and back: it is the composer's own, not its session's (R25).
  useEffect(() => {
    if (covered) setDialogFailed(false);
  }, [covered]);
  const add = (more: readonly Attached[]) => {
    if (more.length === 0) return;
    setDialogFailed(false);
    // The same file or folder is attached once (R12).
    setAttachments((now) => addAll(now, more));
  };
  const attach = async (what: AttachWhat) => {
    if (!onAttach) return;
    setDialogFailed(false);
    let picked: Attached[];
    try {
      picked = await onAttach(what);
    } catch {
      return setDialogFailed(true);
    }
    add(picked);
  };

  // Files dragged from the file manager (FLOW-SEND-MESSAGE-R08): while over the box its edge is the accent, and what
  // is dropped on it is attached; dropped anywhere else, nothing is. Read as each event arrives, so the latest values.
  const box = useRef<HTMLFormElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const canDrop = useRef(false);
  canDrop.current = onRead !== undefined && unavailable === undefined;
  const read = async (paths: readonly string[]) => {
    if (onRead) add(await onRead(paths));
  };
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    if (!dragDrop) return;
    // On the box itself: what the window shows at that point, so a layer over the box takes nothing for it.
    const over = (x: number, y: number) => {
      const r = box.current?.getBoundingClientRect();
      if (r === undefined || x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
      const at = typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null;
      return at === null || box.current?.contains(at) === true;
    };
    return dragDrop((event) => {
      if (event.type === "leave") return setDragOver(false);
      const onBox = canDrop.current && over(event.x, event.y);
      if (event.type === "over") return setDragOver(onBox);
      setDragOver(false);
      if (onBox && event.paths.length > 0) void readRef.current(event.paths);
    });
  }, [dragDrop]);

  // An image pasted into the words is attached inline (R08), where the composer takes attachments. A clipboard that
  // holds text too, as a copied range of cells with its picture, pastes its text as well.
  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onRead) return;
    const images = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) return;
    if ((event.clipboardData?.getData("text/plain") ?? "") === "") event.preventDefault();
    void Promise.all(images.map(pastedImage)).then(add);
  };
  // From the moment of sending until the turn ends, the button is stop.
  const stop = (busy || !!working) && onStop !== undefined && !unavailable;

  // When the box becomes unavailable while the user is in it, focus goes back where it was, the words or the
  // send-or-stop button, once it is available again. Read as the box turns unavailable, before they are disabled.
  const button = useRef<HTMLButtonElement>(null);
  const wasUnavailable = useRef(unavailable !== undefined);
  const refocus = useRef<HTMLElement | null>(null);
  if (unavailable !== undefined && !wasUnavailable.current) {
    const at = typeof document === "undefined" ? null : document.activeElement;
    refocus.current = at === words.current || at === button.current ? (at as HTMLElement) : null;
  }
  wasUnavailable.current = unavailable !== undefined;
  useEffect(() => {
    if (unavailable === undefined && refocus.current) {
      const back = refocus.current;
      refocus.current = null;
      // Only if focus went nowhere meanwhile: a user who moved on, to the rail say, keeps their place.
      const at = document.activeElement;
      if (at === null || at === document.body) back.focus({ preventScroll: true });
    }
  }, [unavailable]);

  const send = async () => {
    if (!canSend) return;
    setDialogFailed(false);
    const sent = { text, attachments };
    const accepted = await onSend(text, attachments);
    if (!draft && accepted === true) own.set((d) => answered(d, sent, true));
  };

  // The sign-in note's room (docs/design/COMPOSER.md, The sign-in note, under a session): with a note, the room above
  // the box holds the note and the status line beneath it, and takes their height, so the note covers nothing the
  // status line says; without one it takes none, and the status line opens upward over what stands above, as always.
  // The room eases to each new height and the note fades out as it goes, as on the new-session screen (useNoteRoom).
  // The box never moves: the column grows upward.
  const noteRoom = useNoteRoom(note, words);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      // While a message is on its way or the agent works, Enter does nothing and the words stay.
      event.preventDefault();
      void send();
    }
  };

  // A line longer than one opens upward over what stands above it, unless the note stands above it: the box and the
  // session controls stay where they are.
  const status = (
    <div className="composer-status">
      <StatusSlot
        message={statusTaken ? undefined : (screenMessage ?? statusMessage({ unavailable, sending, refusedChange, dialogFailed: dialogFailed || !!forceDialogFailed, marked: refusedHere, modeWaits, waiting }))}
      />
    </div>
  );
  // With the session controls, the line above the box is always there, the backend button at its leading edge, so a
  // message of one line takes no more room (docs/design/COMPOSER.md, The status line). Without them, as in the
  // gallery's composer alone, the status line takes no height.
  const lined = Boolean(controls);

  return (
    <div className="composer" data-noted={noteRoom.noted || undefined} data-note-leaving={noteRoom.leaving || undefined}>
      <div ref={noteRoom.room} className="composer-room">
        <div ref={noteRoom.content} className="composer-room-content">
          {noteRoom.shown !== undefined && <div {...noteRoom.rowProps}>{noteRoom.shown}</div>}
          {!lined && status}
        </div>
      </div>
      {lined && (
        <div className="composer-line">
          {backend}
          {status}
        </div>
      )}
      <form
        ref={box}
        className="composer-box"
        data-drag-over={dragOver || forceDragOver || undefined}
        aria-label={t("composer.name")}
        data-unavailable={unavailable !== undefined || undefined}
        data-quiet-focus={quietFocus || undefined}
        data-taking-over={takingOver || undefined}
        data-force={force}
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {/* Kept on the page, empty and not drawn, once the last chip has gone, so the last one still fades out. */}
        <ul ref={list} className="composer-attachments" aria-label={t("composer.attachment.listLabel")}>
          <Presence exit={REMOVED}>
            {attachments.map((a) => (
              <Attachment
                key={a.path}
                attachment={over.has(a) ? { ...a, problem: t("composer.attachment.togetherTooLargeError") } : a}
                copied={willCopy(a, workspace)}
                onRemove={() => remove(a)}
                forceRemove={forcePreviewRemove}
              />
            ))}
          </Presence>
        </ul>
        <AttachMenu
          onChoose={onAttach && ((what) => void attach(what))}
          disabled={unavailable !== undefined}
          initialOpen={attachMenuOpen}
          forceChoice={forceAttachChoice}
        />
        <textarea
          ref={words}
          className="composer-words"
          aria-label={t("composer.messageLabel")}
          placeholder={t("composer.writePlaceholder")}
          rows={1}
          autoFocus={autoFocus}
          value={text}
          disabled={unavailable !== undefined}
          onChange={(event) => {
            setText(event.target.value);
            onWrite?.();
          }}
          onKeyDown={onKeyDown}
          onPaste={paste}
        />
        {/* One button, send or stop, so keyboard focus stays on it as it turns from one to the other. With nothing to
            send it stays focusable, so focus on stop survives the turn ending; unavailable, it is disabled. */}
        <button
          ref={button}
          type={stop ? "button" : "submit"}
          className="composer-send"
          data-stop={stop || undefined}
          data-stopping={(stop && stopping) || undefined}
          data-force={forceSend}
          aria-label={t(!stop ? "composer.sendButton" : stopping ? "composer.stoppingProgress" : "composer.stopButton")}
          aria-disabled={(stop ? stopping : !canSend) || undefined}
          disabled={unavailable !== undefined}
          // Send submits the form, which sends only what can be sent; stop, a plain button, is heard here, once.
          onClick={stop && !stopping ? onStop : undefined}
        >
          {/* Both icons in one place, the one not shown faded out, so send and stop crossfade as they trade places. */}
          <span className="composer-send-icon" data-shown={!stop || undefined}>
            <Icon icon={ArrowUp} size="icon" />
          </span>
          <span className="composer-send-icon" data-shown={stop || undefined}>
            <Icon icon={Square} size="icon-sm" />
          </span>
        </button>
      </form>
      {controls}
    </div>
  );
}

/**
 * One attachment (docs/design/COMPOSER.md, Attachments): its icon, name and detail, that it will be copied into the
 * workspace when sending copies it (FLOW-SEND-MESSAGE-R17), and remove (R09). One Ersa can't send shows the
 * danger glyph and why in place of its icon and detail (R10).
 */
function Attachment({ attachment: a, copied, onRemove, forceRemove, ref }: { attachment: Attached; copied: boolean; onRemove: () => void; forceRemove?: "hover" | "pressed" | "focus"; ref?: Ref<HTMLLIElement> }) {
  // An image whose bytes the composer holds, pasted or read by Core, shows as itself; one Ersa can't send is the chip,
  // which says why beside it (R10).
  const image = a.inline ?? a.preview;
  if (image !== undefined && a.problem === undefined) return <Preview ref={ref} attachment={a} image={image} onRemove={onRemove} forceRemove={forceRemove} />;
  return (
    <AttachmentChip ref={ref} kind={a.kind} name={a.name} problem={a.problem !== undefined} className="composer-attachment">
      {a.problem !== undefined ? (
        <span className="composer-attachment-problem" role="alert">
          {a.problem}
        </span>
      ) : (
        <>
          <span className="composer-attachment-detail">{a.detail}</span>
          {copied && <span className="composer-attachment-detail">{t("composer.attachment.copiedNote")}</span>}
        </>
      )}
      <IconButton icon={X} size="icon-xs" label={t("composer.attachment.removeLabel", { name: a.name })} className="composer-attachment-remove" onClick={onRemove} />
    </AttachmentChip>
  );
}

/**
 * An image as a preview of itself, as Claude Desktop's composer shows one (FLOW-SEND-MESSAGE-R27): a square
 * on material-tile in which the whole image fits, fading in once drawn, named by its name and size, with remove at its
 * top trailing corner. One that fails to draw keeps its place and shows the image icon, so nothing around it moves.
 */
function Preview({ attachment: a, image, onRemove, forceRemove, ref }: { attachment: Attached; image: { media_type: string; data: string }; onRemove: () => void; forceRemove?: "hover" | "pressed" | "focus"; ref?: Ref<HTMLLIElement> }) {
  const [state, setState] = useState<"drawing" | "drawn" | "failed">("drawing");
  const label = t("composer.attachment.previewLabel", { name: a.name, detail: a.detail });
  return (
    <li ref={ref} className="composer-attachment composer-attachment-preview" data-state={state}>
      {state === "failed" ? (
        <span className="composer-attachment-preview-failed" role="img" aria-label={label}>
          <Icon icon={ImageIcon} size="icon-sm" />
        </span>
      ) : (
        <img src={`data:${image.media_type};base64,${image.data}`} alt={label} onLoad={() => setState("drawn")} onError={() => setState("failed")} />
      )}
      <IconButton icon={X} size="icon-xs" label={t("composer.attachment.removeLabel", { name: a.name })} className="composer-attachment-remove" force={forceRemove} onClick={onRemove} />
    </li>
  );
}

/**
 * A problem in the status line, as a refused message says it: led by a glyph in danger, announced as an alert. The
 * new-session screen says why a folder could not be added with it too (docs/design/COMPOSER.md).
 */
export function StatusProblem({ children, ...rest }: HTMLAttributes<HTMLParagraphElement> & { ref?: Ref<HTMLParagraphElement> }) {
  return (
    <p {...rest} className="composer-status-line" role="alert">
      <span className="glyph" data-tone="danger" aria-hidden="true" />
      {children}
    </p>
  );
}

/**
 * One message at a time, first that Ersa can't reach the sessions, then, while the box is available, a system dialog
 * for attachments that failed to open, then a send whose outcome Ersa can't tell, then a
 * refused message, then a refused change to the session, then detecting backends, then a host with no backend or
 * whose backends could not be listed, then a send on its way, then a permission mode that waits for the turn's end,
 * then a message waiting in the backend
 * (docs/design/COMPOSER.md, The status line); nothing, and no height, while there is nothing to say. A message refused
 * for one of its attachments says why beside that attachment instead.
 */
export function statusMessage({ unavailable, sending, refusedChange, dialogFailed, marked, modeWaits, waiting }: StatusProps): StatusMessage | undefined {
  if (unavailable === "reconnecting" || unavailable === "unreachable") {
    // The rail's foot says the same and is the one that announces it.
    return { key: `away:${unavailable}`, line: <p className="composer-status-line">{t(unavailable === "reconnecting" ? "rail.foot.reconnectingError" : "rail.foot.unreachableError")}</p> };
  }
  // A dialog the user just tried to open answers what they did, so it shows in place of a line already there, which
  // shows again once it goes (R23); only while the box is available. A newer refusal ends it in the composer (R24).
  if (dialogFailed && unavailable === undefined) {
    return { key: "dialogFailed", line: <StatusProblem>{t("composer.attach.dialogFailedError")}</StatusProblem> };
  }
  if (sending?.state === "unknown") {
    // Never that it failed: it may have arrived (FLOW-SEND-MESSAGE-R15).
    return {
      key: "unknown",
      line: (
        <p className="composer-status-line" role="status">
          <span className="glyph" data-tone="caution" aria-hidden="true" />
          {t("composer.unknownNote")}
        </p>
      ),
    };
  }
  // A refusal naming an attachment is said beside it; when that one is gone, as removed while the send was on its way, it is said here.
  if (sending?.state === "failed" && (sending.index === undefined || !marked)) {
    return { key: `failed:${sending.message}`, line: <StatusProblem>{sending.message}</StatusProblem> };
  }
  if (refusedChange !== undefined) {
    return { key: `refusedChange:${refusedChange}`, line: <StatusProblem>{refusedChange}</StatusProblem> };
  }
  if (unavailable === "detecting") return { key: "detecting", line: <p className="composer-status-line">{t("composer.detectingProgress")}</p> };
  if (typeof unavailable === "object" && "cantFind" in unavailable) {
    const words = unavailable.cantFind === undefined ? t("composer.cantFindAnyError") : t("composer.cantFindOneError", { label: unavailable.cantFind });
    return { key: `cantFind:${words}`, line: <p className="composer-status-line">{words}</p> };
  }
  // A signed-out backend is said by the backend chip and the sign-in note, not here (docs/design/COMPOSER.md).
  if (unavailable === "signed-out") return undefined;
  if (typeof unavailable === "object" && "detectionFailed" in unavailable) {
    return {
      key: `detectionFailed:${unavailable.detectionFailed}`,
      line: (
        <p className="composer-status-line">
          {t("composer.detectionFailedError")} {unavailable.detectionFailed}
        </p>
      ),
    };
  }
  if (typeof unavailable === "object") {
    return { key: `backendFailed:${unavailable.failedBackend}`, line: <p className="composer-status-line">{t("composer.backendFailedError", { label: unavailable.failedBackend })}</p> };
  }
  const progress = sending?.state === "sending" ? sending.progress : undefined;
  if (progress?.phase === "copying") {
    return {
      key: "copying",
      line: (
        <p className="composer-status-line">
          <ContextRing used={progress.share} mark />
          {t("composer.copyingProgress", { percent: Math.round(progress.share * 100) })}
        </p>
      ),
    };
  }
  // Neither putting the folder back nor starting the backend has a share to show, so the ring turns.
  if (progress?.phase === "puttingBack" || progress?.phase === "starting") {
    return {
      key: progress.phase,
      line: (
        <p className="composer-status-line">
          <ContextRing turning />
          {progress.phase === "puttingBack" ? t("composer.puttingBackProgress") : t("composer.startingProgress")}
        </p>
      ),
    };
  }
  // Says what the running turn may still do, so it comes before a message that only waits its turn.
  if (modeWaits !== undefined) {
    return {
      key: `modeWaits:${modeWaits.turnMode}:${modeWaits.mode}`,
      line: (
        <p className="composer-status-line" role="status">
          {t("composer.modeWaitsNote", { mode: modeWaits.mode, turnMode: modeWaits.turnMode })}
        </p>
      ),
    };
  }
  // Last, a message waiting in the backend: by its name in the window that sent it, else how many wait (R19).
  if (waiting !== undefined && waiting.count > 0) {
    return {
      key: "waiting",
      line: (
        <p className="composer-status-line" data-one-line>
          {/* One line, cut with an ellipsis where the line ends: a long first line is not the whole message. */}
          <span className="composer-status-cut">
            {waiting.count === 1 && waiting.name !== undefined
              ? t("composer.waiting.namedNote", { name: waiting.name })
              : t("composer.waiting.countNote", { count: waiting.count })}
          </span>
        </p>
      ),
    };
  }
  return undefined;
}


/** What the status line says, as `statusMessage` gives it. */
export type StatusProps = { unavailable?: Unavailable; sending?: Sending; refusedChange?: string; dialogFailed: boolean; marked: boolean; modeWaits?: ModeWaits; waiting?: Waiting };

/**
 * One message of the status line: its line, and its key, which names the message, not its words, so a progress
 * changes in place while another message crossfades over it.
 */
export interface StatusMessage {
  key: string;
  line: ReactElement<HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> }>;
}

/** The status line leaves the way it came, arriving from below played back over motion-settle (COMPOSER.md). */
const STATUS_LEAVES: Exit = { motion: "arrive", from: "below", duration: "--motion-settle" };
/** A new message crossfades over the old over motion-quick (DESIGN.md, Motion: Crossfade). */
const STATUS_CROSSFADE: Exit = { motion: "fade", duration: "--motion-quick" };

/**
 * The status line, in the composer and in the new-session screen's room above it (docs/design/COMPOSER.md, The status line): it opens growing upward and fading in,
 * and closes the same way through the motion module's presence, staying where it was, out of reach and unheard, as it
 * plays its arrive back. While it shows, a new message replaces the old by a crossfade in the same place.
 */
export function StatusSlot({ message }: { message: StatusMessage | undefined }) {
  const presence = usePresence(message, STATUS_LEAVES);
  if (presence.shown === undefined) return null;
  return (
    <div ref={presence.ref} className="composer-status-frame">
      <StatusLines message={presence.shown} />
    </div>
  );
}

/** The messages in one line's place: the one shown, and the one going while it crossfades. */
function StatusLines({ message }: { message: StatusMessage }) {
  // The first message comes with the line, so only messages that replace another fade in.
  const [first] = useState(message.key);
  const [changed, setChanged] = useState(false);
  if (!changed && message.key !== first) setChanged(true);
  return <Presence exit={STATUS_CROSSFADE}>{cloneElement(message.line, { key: message.key, "data-arriving": changed || undefined } as HTMLAttributes<HTMLElement>)}</Presence>;
}
