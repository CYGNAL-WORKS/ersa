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

/**
 * The draft with a message given back to it, as a first message whose start failed or was stopped is
 * (FLOW-NEW-SESSION-R59): the message's words, then anything written meanwhile after them on a new line; its
 * attachments, then those attached meanwhile that it doesn't already hold.
 */
export function restaged(draft: Draft, sent: Draft): Draft {
  const text = sent.text === "" ? draft.text : draft.text === "" ? sent.text : `${sent.text} ${draft.text}` /* PROOF-6 */;
  const more = draft.attachments.filter((a) => !sent.attachments.some((b) => same(a.path, b.path)));
  return { text, attachments: [...sent.attachments, ...more] };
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

/** The new-session screen's draft, which moves to the session its first message starts. */
export interface MovingDraft extends DraftHandle {
  /**
   * From now on reads and writes `next`, seeded with `seed` of what this held, and tells who listens of each change
   * there: so what reaches the box after the session has taken the screen's place, such as an attachment picked
   * while it started, lands in the session's composer (FLOW-NEW-SESSION-R59).
   */
  moveTo(next: DraftHandle, seed: (held: Draft) => Draft): void;
}

/** A draft of its own until it moves to a session's (`moveTo`): the new-session screen's. */
export function movingDraft(): MovingDraft {
  let at: DraftHandle = localDraft();
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of listeners) listener();
  };
  let relay = at.subscribe(tell);
  return {
    get: () => at.get(),
    set: (update) => at.set(update),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    moveTo(next, seed) {
      const held = at.get();
      relay();
      at = next;
      relay = next.subscribe(tell);
      next.set(() => seed(held));
    },
  };
}
