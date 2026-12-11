import { type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type Ref, type RefObject, useEffect, useId, useRef, useState } from "react";
import type { Sending } from "../session/follow";
import { t } from "../catalog";
import { Button } from "./Button";
import "./SessionTitle.css";

interface SessionTitleProps {
  title: string;
  /** The title is a placeholder: the backend has given none yet, so editing starts from nothing. */
  untitled?: boolean;
  /** Renames the session in its backend; resolves true once Core has. Absent: the session cannot be renamed here. */
  onRename?: (title: string) => Promise<boolean>;
  renaming?: Sending;
  /** Editing starts or ends: a refusal from an earlier attempt is no longer the user's concern. */
  onReset?: () => void;
  /** Renaming is there but cannot be used now, such as while Core is away. */
  disabled?: boolean;
  /** What follows the title in the header, such as the session's state. */
  children?: ReactNode;
  /** For the gallery: the title already being edited, with this text, and a pointer or keyboard state shown without one. */
  initialDraft?: string;
  force?: "hover" | "focus";
}

/**
 * The title to send for `draft`, or undefined when there is nothing to send: a blank title, which no backend
 * keeps, or the title the session already has (`current`, empty for one with none). Spacing is Core's to settle,
 * by one rule, and the title Core answers with is the one shown.
 */
export function titleToSave(draft: string, current: string): string | undefined {
  const title = draft.trim();
  return title === "" || title === current ? undefined : title;
}

/** What saving `draft` sends for a session showing `title`: an untitled session's placeholder is not its title. */
export function renameTo(draft: string, title: string, untitled: boolean | undefined): string | undefined {
  return titleToSave(draft, untitled ? "" : title);
}

/**
 * Editing a session's title, wherever it is renamed (the header, a tile): the draft, whether a rename is on its way
 * or was refused, and editing, saving and closing. Focus goes back to `home` once editing ends, and to `field` after a
 * refusal, so the user can try again. Renaming goes through the backend (FLOW-ORGANIZE-SESSIONS-R02).
 */
export function useTitleDraft({
  title,
  untitled,
  onRename,
  renaming,
  onReset,
  disabled,
  initialDraft,
  field,
  home,
}: {
  title: string;
  untitled?: boolean;
  onRename?: (title: string) => Promise<boolean>;
  renaming?: Sending;
  onReset?: () => void;
  /** Renaming can't be used now. */
  disabled?: boolean;
  initialDraft?: string;
  field: RefObject<HTMLInputElement | null>;
  home: RefObject<HTMLElement | null>;
}) {
  // The text being edited; undefined while the title is only shown.
  const [draft, setDraft] = useState<string | undefined>(initialDraft);
  const busy = renaming?.state === "sending";
  const refused = renaming?.state === "failed" ? renaming.message : undefined;
  // Focus goes back to where the user started once editing ends.
  const returnFocus = useRef(false);
  useEffect(() => {
    if (draft === undefined && returnFocus.current) {
      returnFocus.current = false;
      home.current?.focus({ preventScroll: true });
    }
  }, [draft, home]);
  // A refusal puts the user back in the field to try again: a Save clicked with the pointer was disabled while
  // saving, which dropped focus.
  useEffect(() => {
    if (refused !== undefined && initialDraft === undefined) field.current?.focus();
  }, [refused, initialDraft, field]);
  // The field takes focus as it opens, its text selected to type over; not a draft the gallery shows.
  const editing = draft !== undefined;
  useEffect(() => {
    if (!editing || initialDraft !== undefined) return;
    field.current?.focus();
    field.current?.select();
  }, [editing, initialDraft, field]);
  // The note saying why a title was refused, which the field names while it was.
  const errorId = useId();

  const close = () => {
    returnFocus.current = true;
    setDraft(undefined);
    onReset?.();
  };
  const save = async () => {
    // Renaming can't be used now, as when Core dropped while the field was open: nothing is sent, and the draft stays.
    if (draft === undefined || busy || disabled) return;
    const next = renameTo(draft, title, untitled);
    if (next === undefined) {
      // A blank title is not saved; an unchanged one needs no saving.
      if (draft.trim() !== "") close();
      return;
    }
    if (await onRename?.(next)) close();
  };
  // While a rename is still on its way, a second waits for its answer.
  const editable = !!onRename && !disabled && !busy;
  const edit = () => {
    if (!editable) return;
    onReset?.();
    setDraft(untitled ? "" : title);
  };
  // The field's keys, the same wherever the title is edited: Escape restores the title, but not while a rename is on
  // its way, whose answer (a refusal and its reason) would otherwise show nowhere; Enter saves where no form does.
  const onFieldKey = (event: KeyboardEvent<HTMLInputElement>, { enter = false } = {}) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!busy) close();
    } else if (enter && event.key === "Enter") {
      event.preventDefault();
      void save();
    }
  };
  // The field as a tile and a section heading draw it in place of the name, so its rules are written once: it takes no
  // typing while a rename is on its way, names the note saying why a title was refused, leaves a refusal behind as the
  // user types again, saves on Enter and restores on Escape, and restores on leaving it too, unless a rename is on its
  // way or was refused. The header's form has a Save button, so it draws its own.
  const fieldProps: TitleFieldProps = {
    ref: field,
    value: draft ?? "",
    readOnly: busy,
    "aria-invalid": refused !== undefined || undefined,
    "aria-errormessage": refused !== undefined ? errorId : undefined,
    onChange: (event) => {
      setDraft(event.target.value);
      if (refused !== undefined) onReset?.();
    },
    onKeyDown: (event) => onFieldKey(event, { enter: true }),
    onBlur: () => {
      if (!busy && refused === undefined) setDraft(undefined);
    },
  };
  return { draft, setDraft, busy, refused, errorId, editable, edit, save, close, onFieldKey, fieldProps };
}

/** What a field drawn in place of a name takes from `useTitleDraft`; its owner adds its class and its label. */
export type TitleFieldProps = InputHTMLAttributes<HTMLInputElement> & { ref: Ref<HTMLInputElement> };

/** The session's title in its header, and renaming it there: the backend keeps the title, so its own tools show it too. */
export function SessionTitle({ title, untitled, onRename, renaming, onReset, disabled, children, initialDraft, force }: SessionTitleProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const { draft, setDraft, busy, editable, edit, save, close, onFieldKey } = useTitleDraft({
    title,
    untitled,
    onRename,
    renaming,
    onReset,
    disabled,
    initialDraft,
    field,
    home: heading,
  });

  if (draft === undefined || !onRename) {
    // The title itself is the control: no button beside it. A pointer double-clicks it; the keyboard focuses it and
    // presses Enter or F2, as in a file list.
    return (
      <>
        <h1
          ref={heading}
          className="session-heading"
          data-editable={editable || undefined}
          data-force={editable ? force : undefined}
          tabIndex={editable ? 0 : undefined}
          title={editable ? t("transcript.rename.hint") : undefined}
          aria-description={editable ? t("transcript.rename.hint") : undefined}
          onDoubleClick={edit}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === "F2") {
              event.preventDefault();
              edit();
            }
          }}
        >
          {title}
        </h1>
        <span className="session-heading-state">{children}</span>
      </>
    );
  }

  return (
    <>
      <form
        className="session-heading-form"
        aria-label={t("transcript.rename.formLabel")}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <input
          ref={field}
          className="session-heading-input"
          aria-label={t("rail.tile.titleLabel")}
          value={draft}
          readOnly={busy}
          data-force={force}
          // Opened by the user, it takes focus with the old title selected to type over (useTitleDraft).
          onChange={(event) => setDraft(event.target.value)}
          // Enter submits the form.
          onKeyDown={(event) => onFieldKey(event)}
        />
        <Button type="submit" disabled={busy || disabled || draft.trim() === ""}>
          {/* Both labels share one cell, so the button keeps its width and nothing beside it moves. */}
          <span className="session-heading-label">
            <span data-shown={!busy || undefined}>{t("transcript.rename.saveButton")}</span>
            <span data-shown={busy || undefined}>{t("transcript.rename.savingProgress")}</span>
          </span>
        </Button>
        <Button disabled={busy} onClick={close}>
          {t("transcript.rename.cancelButton")}
        </Button>
        <span className="session-heading-state">{children}</span>
        {renaming?.state === "failed" && (
          <p className="problem session-heading-problem" role="alert">
            {renaming.message}
          </p>
        )}
      </form>
    </>
  );
}
