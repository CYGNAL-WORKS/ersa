// How the transcript's header names a session's lifecycle state
// (PROTO-AGENT-EVENTS, session.state). A tile has words of its own.

import { t } from "../catalog";
import type { SessionState } from "../protocol/agent-events.gen";

export function stateText(state: SessionState["state"] | undefined): string {
  switch (state) {
    case undefined:
      return "";
    case "starting":
      return t("transcript.state.startingStatus");
    case "running":
      return t("transcript.state.workingStatus");
    case "waiting_user":
      return t("transcript.state.needsYouStatus");
    case "idle":
      return t("transcript.state.idleStatus");
    case "disconnected":
      return t("transcript.state.disconnectedStatus");
    case "ended":
      return t("transcript.state.endedStatus");
    case "error":
      return t("transcript.state.errorStatus");
  }
}
