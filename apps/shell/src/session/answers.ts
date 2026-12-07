// The user's answers to permission requests and questions (FLOW-APPROVE-PERMISSION, Sending an answer). An answer belongs to its
// session, not to whichever view sent it: one sent from the shelf is still on its way on the transcript's card when
// the user makes the session active meanwhile (R18). So the window keeps one record of answers on their way or
// refused, by session, and the shelf and the transcript both read it.

import type { Envelope, QuestionAnswered } from "../protocol/agent-events.gen";
import { type CoreClient, type Params, describeError, unanswered } from "../core/client";

/** One answer's key: a session's id and a request's id, which neither contains a newline. */
const keyOf = (id: string, requestId: string) => `${id}\n${requestId}`;

/** What the user chose: Allow, Deny, or allowing with one of the request's suggestions, by its index. */
export type Decision = "allow" | "deny" | { suggestion: number };

/** What the user gave a question: an answer to every question in it (R16), or Decline (R28). */
export type Reply = { answers: QuestionAnswered["answers"] } | "decline";

/**
 * An answer on its way, not taken with why, or unknown: sent, but the call got no answer, so Ersa can't tell whether
 * Core applied it. Once its decision or answer arrives as an event, it is gone. One on its way holds a permission
 * request's decision or a question's reply, each under its own name, so neither is read as the other.
 */
export type Answer =
  | { state: "sending"; decision: Decision }
  | { state: "sending"; reply: Reply }
  | { state: "failed"; message: string }
  | { state: "unknown" };

/** Answers by session id, then by request id. */
export type Answers = Readonly<Record<string, Readonly<Record<string, Answer>>>>;

/** What Core is sent for a decision: no message or updated input (R13). */
function decideParams(id: string, requestId: string, decision: Decision): Params<"session.decide_permission"> {
  if (typeof decision === "object") return { id, request_id: requestId, behavior: "allow", apply_suggestions: [decision.suggestion] };
  return { id, request_id: requestId, behavior: decision };
}

/** What Core is sent for a question: its answers, or `declined` with none (R16, R28). */
function answerParams(id: string, requestId: string, reply: Reply): Params<"session.answer_question"> {
  if (reply === "decline") return { id, request_id: requestId, answers: [], declined: true };
  return { id, request_id: requestId, answers: reply.answers };
}

export interface Answering {
  /** Sends one answer to a request, unless one is already on its way (R18). */
  decide(id: string, requestId: string, decision: Decision): void;
  /** Answers a question, unless an answer to it is already on its way (R18). */
  answer(id: string, requestId: string, reply: Reply): void;
  /** An event Core sent: a decision or a question's answer settles the answer that was on its way. */
  receive(envelope: Envelope): void;
  /**
   * A new connection to Core: an answer Core took whose decision never arrived is no longer held on its way, so a
   * request still pending can be answered again (R32). If Core applied it, the events read on the new connection
   * bring its decision, and the request is no longer shown.
   */
  attached(): void;
}

export function answering(client: CoreClient, change: (update: (answers: Answers) => Answers) => void): Answering {
  // What is on its way, kept here as well as in the window's state, so a second choice before React renders the
  // first is still refused.
  const onItsWay = new Set<string>();
  // The answers Core took whose decision or answer has not arrived, by key, with their session and request.
  const taken = new Map<string, [string, string]>();
  // `onlyHeld`: change the answer only while one is recorded, so a refusal that comes after the decision arrived
  // leaves nothing behind.
  const set = (id: string, requestId: string, answer: Answer | undefined, onlyHeld = false) =>
    change((answers) => {
      // Nothing to settle: the same record, so nothing renders again.
      if ((!answer || onlyHeld) && !answers[id]?.[requestId]) return answers;
      const session = { ...answers[id] };
      if (answer) session[requestId] = answer;
      else delete session[requestId];
      const next = { ...answers, [id]: session };
      if (Object.keys(session).length === 0) delete next[id];
      return next;
    });

  // One answer at a time to a request, kept on its way until Core's event for it arrives.
  const send = (id: string, requestId: string, sending: Answer & { state: "sending" }, call: () => Promise<unknown>) => {
    const key = keyOf(id, requestId);
    if (onItsWay.has(key)) return;
    onItsWay.add(key);
    taken.delete(key);
    set(id, requestId, sending);
    call().then(
      // Core took it; it stays on its way until its event arrives or the connection changes (attached), so the
      // answers stay unavailable.
      () => {
        onItsWay.delete(key);
        taken.set(key, [id, requestId]);
      },
      (error) => {
        onItsWay.delete(key);
        set(id, requestId, afterRejection(error), true);
      },
    );
  };

  return {
    decide(id, requestId, decision) {
      send(id, requestId, { state: "sending", decision }, () => client.call("session.decide_permission", decideParams(id, requestId, decision)));
    },

    answer(id, requestId, reply) {
      send(id, requestId, { state: "sending", reply }, () => client.call("session.answer_question", answerParams(id, requestId, reply)));
    },

    attached() {
      // Answers Core took whose decision never came: no longer on their way, so their answers are offered again.
      for (const [key, [id, requestId]] of taken) {
        taken.delete(key);
        set(id, requestId, undefined);
      }
    },

    receive(envelope) {
      // Read defensively: the follower checks events, and this only looks for a decision's or an answer's ids.
      const { session_id: id, event } = envelope as { session_id?: unknown; event?: { type?: unknown; request_id?: unknown } };
      const settles = event?.type === "permission.decided" || event?.type === "question.answered";
      if (typeof id === "string" && settles && typeof event.request_id === "string") {
        taken.delete(keyOf(id, event.request_id));
        set(id, event.request_id, undefined);
      }
    },
  };
}

/**
 * What a rejected answer leaves: unknown when the call was sent and got no answer (it timed out, or the connection
 * closed), since Core may have applied it, so it is never said to be refused (R31); otherwise not taken, with why (R19, R33), and
 * the answers offered again: Core's refusal, or a call that never reached Core.
 */
function afterRejection(error: unknown): Answer {
  if (unanswered(error)) return { state: "unknown" };
  return { state: "failed", message: describeError(error) };
}
