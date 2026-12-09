import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { t } from "../catalog";
import type { CoreView } from "../core/connection";
import { footOf } from "../core/foot";
import { Button } from "./Button";
import "./RailFoot.css";

interface RailFootProps {
  view: CoreView;
  /** Whether Retry has been pressed since the window opened: then a connect under way shows Ersa trying again. */
  retried?: boolean;
  /** Attach again, after Ersa has stopped trying. A lost connection reattaches by itself. */
  onRetry: () => void;
  /** For the gallery: the reason shown with keyboard focus on it. */
  forceReasonFocus?: boolean;
}

/** The rail's foot: nothing while all is well, else what is wrong in the user's terms (LAY-SHELL, The foot). */
export function RailFoot({ view, retried = false, onRetry, forceReasonFocus = false }: RailFootProps) {
  const foot = footOf(view, retried);
  const problem = foot.kind === "reconnecting" || foot.kind === "unreachable";

  // Whether the foot has shown a problem since Ersa last reached the sessions, and whether it has just reached
  // them again after one: then assistive technology hears so, though nothing is shown.
  const [troubled, setTroubled] = useState(false);
  const [reconnected, setReconnected] = useState(false);
  if (problem && !troubled) {
    setTroubled(true);
    setReconnected(false);
  } else if (view.phase === "connected" && troubled) {
    setTroubled(false);
    setReconnected(true);
  }

  // Retry pressed from the keyboard: when a new Retry button appears after the attempt, focus goes back to it,
  // rather than falling to the window, unless the user has put focus somewhere else meanwhile.
  const refocus = useRef(false);
  useEffect(() => {
    if (view.phase === "connected") refocus.current = false;
  }, [view.phase]);
  // Stable, so it runs only as a Retry button mounts, not on each render of the one already there.
  const retryMounted = useCallback((button: HTMLButtonElement | null) => {
    if (!button || !refocus.current) return;
    refocus.current = false;
    if (document.activeElement === null || document.activeElement === document.body) button.focus();
  }, []);
  const retry = (event: MouseEvent<HTMLButtonElement>) => {
    refocus.current = event.currentTarget.matches(":focus-visible");
    onRetry();
  };

  // The reason can be a failed launch's last ten lines: it sits beside the live regions, never in one, so it is not
  // read out again each time Ersa tries again, and it scrolls within its cap, by keyboard too, so Retry stays in view.
  const reason = (text: string) => (
    <p className="rail-foot-reason" tabIndex={0} data-force={forceReasonFocus ? "focus" : undefined}>
      {text}
    </p>
  );
  return (
    <>
      {/* One status region for as long as the rail is: mounted empty, so a problem line arriving in it is announced. */}
      {/* The frame stays as the line comes and goes, so the region it holds is the one element throughout; quiet, it takes no place. */}
      <div className={foot.kind === "reconnecting" ? "rail-foot" : "rail-foot-quiet"}>
        <div className={foot.kind === "reconnecting" ? undefined : "heard-only"} role="status">
          {foot.kind === "reconnecting" ? <p className="problem rail-foot-trying">{t("rail.foot.reconnectingError")}</p> : reconnected && t("rail.foot.reconnectedStatus")}
        </div>
        {foot.kind === "reconnecting" && foot.reason && reason(foot.reason)}
      </div>
      {foot.kind === "unreachable" && (
        <div className="rail-foot">
          <p className="problem" role="alert">
            {t("rail.foot.unreachableError")}
          </p>
          {foot.reason && reason(foot.reason)}
          <Button ref={retryMounted} onClick={retry}>
            {t("rail.foot.retryButton")}
          </Button>
        </div>
      )}
      {foot.kind === "attached" && <p className="rail-foot-attached">{t("rail.foot.attachedLabel", { label: foot.label })}</p>}
    </>
  );
}
