// What a session's composer leaves when another session is shown, so coming back finds it (FLOW-SEND-MESSAGE-R05).
// Kept free of React so the tests drive it directly.

import { type Attached, same } from "./attachments";
import type { Kept, Sending } from "./follow";

/** The words and attachments in a composer's box as it went. */
export interface Draft {
  text: string;
  attachments: readonly Attached[];
}

/** A message on its way: its words, its attachments, and whether Core accepted it, once it answers. */
export interface InFlight {
  text: string;
  attachments: readonly Attached[];
  accepted: Promise<boolean>;
}

/** What is kept for a session while another is shown: its follower's part, and its composer's. */
export type KeptHere = Kept & { draft?: Draft; inFlight?: InFlight };

/**
 * The draft once a message sent from it is answered, as the composer would leave it: once accepted, without what was
 * sent, keeping anything written or attached meanwhile (R02); refused for one attachment, with that one marked by the
 * reason (R10); else as it was, the message kept until the user sends again or changes it (R05).
 */
export function draftAfter(draft: Draft, text: string, attachments: readonly Attached[], accepted: boolean, message: Sending | undefined): Draft {
  if (accepted) return { text: draft.text === text ? "" : draft.text, attachments: draft.attachments.filter((a) => !attachments.includes(a)) };
  const which = message?.state === "failed" && message.index !== undefined ? attachments[message.index] : undefined;
  if (!which || message?.state !== "failed") return draft;
  const reason = message.message;
  return { ...draft, attachments: draft.attachments.map((a) => (same(a.path, which.path) ? { ...a, problem: reason } : a)) };
}
