// The Resume list's reading and choosing (FLOW-RESUME-SESSION, steps 5 and 6; R34, R35): what `session.list_outside`
// answered, which row is being brought in with `session.bring_in`, and what Core's answer means. The decisions are
// plain functions, tested without drawing anything; the hook below runs the round trips for the window.

import { useCallback, useRef, useState } from "react";
import { t } from "../catalog";
import { type CoreClient, refusalOf } from "../core/client";
import type { OutsideSession } from "../protocol/core-api.gen";

/** What the list shows of its last reading: under way, failed with why, or read, perhaps not whole. */
export type ResumeView =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; sessions: readonly OutsideSession[]; incomplete: boolean };

/** A row's identity: the backend and the backend's id name a record, wherever it ran. */
export const rowKey = (s: Pick<OutsideSession, "backend" | "backend_session_id">) => `${s.backend}\u0000${s.backend_session_id}`;

/** What a `session.bring_in` came to. */
export type BringInOutcome =
  /** The session Ersa now holds for the record: brought in, or held already, as when another window brought it in. */
  | { ok: true; id: string }
  /** Refused, with why in the person's terms. */
  | { ok: false; message: string };

/**
 * What a `session.bring_in` rejection means (PROTO-CORE-API-R171). `invalid_state` with a `detail` that is a session's
 * id says Core already holds a session for the record: that session opens (FLOW-RESUME-SESSION-R35). The only other
 * `invalid_state` with a detail is `busy`. Every other refusal is said in the catalog's words where Ersa knows them,
 * since Core's own name workspaces by id, and otherwise as any refusal is.
 */
export function bringInOutcome(error: unknown, describe: (error: unknown) => string): BringInOutcome {
  const data = refusalOf(error);
  const reason = (message: string): BringInOutcome => ({ ok: false, message });
  // Not Core's refusal: the call failed on the way, as when Ersa can't reach Core.
  if (data === undefined) return reason(describe(error));
  switch (data.kind) {
    case "invalid_state":
      if (data.reason === undefined && data.detail !== undefined && data.detail !== "busy") return { ok: true, id: data.detail };
      if (data.detail === "busy") return reason(t("resumeList.busyReason"));
      // Not ready: put away, being made or removed, or failed. A refusal with a reason of its own is said as any is.
      return reason(data.reason === undefined ? t("resumeList.notReadyReason") : describe(error));
    // The folder's listing did not answer in time, failed, or is still under way for an earlier call, such as the
    // list's own reading that ran out of time on that folder.
    case "permission":
      return reason(t("resumeList.folderUnreadReason"));
    // The workspace is gone, or its folder no longer holds the record.
    case "not_found":
      return reason(t("resumeList.goneReason"));
    default:
      return reason(describe(error));
  }
}

/**
 * The Resume list's state for the window: `read` asks Core for the list (each time the list is shown, R34), and
 * `bringIn` brings a row in. A reading answered after a newer one began is dropped, so the list shows the latest.
 * A refusal is kept for its row until another row is chosen or the list is read again (docs/design/RAIL.md).
 */
export function useResumeList(client: Pick<CoreClient, "call">, describe: (error: unknown) => string) {
  const [view, setView] = useState<ResumeView>({ state: "loading" });
  // The row being brought in, and the last refusal with its row, by `rowKey`.
  const [bringing, setBringing] = useState<string>();
  const [refused, setRefused] = useState<{ key: string; message: string }>();
  const reads = useRef(0);

  const read = useCallback(async () => {
    const mine = ++reads.current;
    setView({ state: "loading" });
    setRefused(undefined);
    try {
      const answer = await client.call("session.list_outside", {});
      if (mine === reads.current) setView({ state: "ready", sessions: answer.sessions, incomplete: answer.incomplete === true });
    } catch (error) {
      if (mine === reads.current) setView({ state: "error", message: describe(error) });
    }
  }, [client, describe]);

  const bringIn = useCallback(
    async (row: OutsideSession): Promise<BringInOutcome> => {
      const key = rowKey(row);
      setBringing(key);
      setRefused(undefined);
      try {
        const session = await client.call("session.bring_in", { backend: row.backend, backend_session_id: row.backend_session_id, workspace_id: row.workspace_id });
        return { ok: true, id: session.id };
      } catch (error) {
        const outcome = bringInOutcome(error, describe);
        if (!outcome.ok) setRefused({ key, message: outcome.message });
        return outcome;
      } finally {
        setBringing(undefined);
      }
    },
    [client, describe],
  );

  return { view, bringing, refused, read, bringIn };
}
