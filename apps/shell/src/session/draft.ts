// The words and attachments in a composer's box, held outside the composer so they outlive it: a session's are kept
// while the user is elsewhere, and what a send leaves of them is decided here alone, whether its composer shows or not
// (FLOW-SEND-MESSAGE-R25). Kept free of React so the tests drive it directly.

import { type Attached, same } from "./attachments";
import type { Sending } from "./follow";

/** The words and attachments in a composer's box. */
export interface Draft {
  text: string;
  attachments: readonly Attached[];
}

const EMPTY: Draft = { text: "", attachments: [] };

/**
 * The draft once a message sent from it is answered: once accepted, without what was sent, keeping anything written
 * or attached meanwhile (R02); refused for one attachment, with that one marked by the reason (R10); else as it was,
 * the message kept until the user sends again or changes it (R05).
 */
export function answered(draft: Draft, sent: Draft, accepted: boolean, refused?: Sending): Draft {
  if (accepted) return { text: draft.text === sent.text ? "" : draft.text, attachments: draft.attachments.filter((a) => !sent.attachments.includes(a)) };
  const which = refused?.state === "failed" && refused.index !== undefined ? sent.attachments[refused.index] : undefined;
  if (!which || refused?.state !== "failed") return draft;
  const reason = refused.message;
  return { ...draft, attachments: draft.attachments.map((a) => (same(a.path, which.path) ? { ...a, problem: reason } : a)) };
}

/** One draft, which a composer reads and writes, and hears change. */
export interface DraftHandle {
  get(): Draft;
  set(update: (draft: Draft) => Draft): void;
  subscribe(listener: () => void): () => void;
}

/** A draft of its own, for a composer that belongs to no session: the new-session screen's, or the gallery's. */
export function localDraft(initial: Draft = EMPTY): DraftHandle {
  let draft = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => draft,
    set(update) {
      draft = update(draft);
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Every session's draft for one window, in memory only: a reload keeps none. Each session's handle is the same one each time. */
export function sessionDrafts(): (id: string) => DraftHandle {
  const handles = new Map<string, DraftHandle>();
  return (id) => {
    let handle = handles.get(id);
    if (!handle) handles.set(id, (handle = localDraft()));
    return handle;
  };
}
