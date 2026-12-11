import { useCallback, useEffect, useRef } from "react";
import { t } from "../catalog";
import type { Exit } from "../theme/motion";
import { Button } from "./Button";
import "./QuitQuestion.css";

interface QuitQuestionProps {
  /** How many sessions are working or waiting on the user, and would stop; `undefined` when they could not be counted. */
  busy: number | undefined;
  /** The user chose Quit. */
  onQuit: () => void;
  /** Closes the question and leaves everything running: Cancel, or Escape. */
  onCancel: () => void;
  /** Quit was chosen and Ersa is stopping; the answer cannot change any more. */
  quitting?: boolean;
  /** Why the last Quit did not happen; the question stays open to try again or cancel. */
  failed?: string;
  /** Whether the question takes focus as it opens; false for the gallery, which shows several at once. */
  takeFocus?: boolean;
  /** For the gallery: Cancel shown focused, as the keyboard leaves it when the question opens. */
  forceCancelFocus?: boolean;
  /** Closed, and still drawn while it plays its exit: focus has already gone back. */
  leaving?: boolean;
  /** The question's element, for the presence that draws it while it leaves. */
  ref?: (el: HTMLElement | null) => void;
}

/** It leaves the way it came: sinking back toward the rail's foot as it fades (QuitQuestion.css). */
export const QUIT_QUESTION_LEAVES: Exit = { motion: "arrive", from: "below", duration: "--motion-quick" };

/** Asks before Quit stops sessions that are busy (FLOW-CLOSE-AND-QUIT-R04), naming how many. */
export function QuitQuestion({ busy, onQuit, onCancel, quitting = false, failed, takeFocus = true, forceCancelFocus, leaving = false, ref }: QuitQuestionProps) {
  // Focus starts on Cancel, so an Enter pressed out of habit keeps the sessions running.
  const cancel = useRef<HTMLButtonElement>(null);
  // Only as it opens, so the first value of `takeFocus` is the one that counts.
  const focusOnOpen = useRef(takeFocus);
  // Each time it opens, the first time or back while leaving.
  useEffect(() => {
    if (leaving || !focusOnOpen.current) return;
    // Focus goes back where it was as soon as the question closes, rather than to the page, so the next keystroke
    // lands there while it leaves.
    const opener = document.activeElement;
    cancel.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [leaving]);
  // The buttons are disabled while Ersa stops, so focus moves to the question itself rather than the page.
  const section = useRef<HTMLElement>(null);
  const drawn = useCallback(
    (el: HTMLElement | null) => {
      section.current = el;
      ref?.(el);
    },
    [ref],
  );
  useEffect(() => {
    if (quitting) section.current?.focus({ preventScroll: true });
    // A quit that failed gives the buttons back; focus returns to Cancel, where it can be seen.
    else if (failed !== undefined && document.activeElement === section.current) cancel.current?.focus({ preventScroll: true });
  }, [quitting, failed]);
  return (
    <section
      ref={drawn}
      tabIndex={-1}
      className="quit-question"
      aria-label={t("quit.title")}
      aria-describedby="quit-question-detail"
      aria-busy={quitting}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !quitting) onCancel();
      }}
    >
      <p className="quit-question-title">{t("quit.title")}</p>
      <p className="quit-question-detail" id="quit-question-detail">
        {busy === undefined
          ? t("quit.uncountedError")
          : t("quit.busyDetail", { count: busy, number: <span className="quit-question-count">{busy}</span> })}
      </p>
      {failed !== undefined && (
        <p className="problem" role="alert">
          {failed}
        </p>
      )}
      <div className="quit-question-actions">
        <Button onClick={onQuit} disabled={quitting}>
          {t(quitting ? "quit.quittingProgress" : "quit.quitButton")}
        </Button>
        <Button ref={cancel} onClick={onCancel} disabled={quitting} force={forceCancelFocus ? "focus" : undefined}>
          {t("quit.cancelButton")}
        </Button>
      </div>
    </section>
  );
}
