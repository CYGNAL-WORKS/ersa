// Following one session: subscribe to its events, apply them to its
// transcript, subscribe again from where it left off whenever the window
// attaches anew, and send the user's messages (answers are the window's, not
// one follower's: answers.ts). What the window shows of the session comes
// only from the events Core projects; a message or an answer appears once
// Core records it, never before.

import type { Envelope } from "../protocol/agent-events.gen";
import type { Attachment, SessionSendProgressNotification } from "../protocol/core-api.gen";
import { t } from "../catalog";
import { hasSeq } from "../core/checks";
import { type CoreClient, describeError, refusalOf, stoppedBeforeSent, unanswered } from "../core/client";
import { type Transcript, apply, emptyTranscript } from "./transcript";

/** The key that starts the notice saying Core no longer holds a session's earliest events. */
export const EARLIER = "earlier:";

/**
 * How far a message on its way has got (FLOW-SEND-MESSAGE-R29): its session's folder being put back (FLOW-CLEAN-UP-R05),
 * its attachments' copy, as a share, or the backend starting.
 */
export type SendProgress = { phase: "puttingBack" } | { phase: "copying"; share: number } | { phase: "starting" };

/**
 * The state of something the user sent: on its way, refused with a reason, or a message Ersa can't tell reached the
 * agent (FLOW-SEND-MESSAGE-R15). A message refused for one of its attachments names it by its place (R10).
 */
export type Sending =
  | { state: "sending"; progress?: SendProgress }
  | { state: "failed"; message: string; index?: number }
  | { state: "unknown" };

/** What `session.send_progress` says to show; nothing for checking or handing over, which are quick. */
export function progressOf(notification: SessionSendProgressNotification): SendProgress | undefined {
  if (notification.phase === "putting_back") return { phase: "puttingBack" };
  if (notification.phase === "starting") return { phase: "starting" };
  if (notification.phase !== "copying") return undefined;
  const { copied_bytes: copied = 0, total_bytes: total = 0 } = notification;
  return { phase: "copying", share: total > 0 ? Math.min(Math.max(copied / total, 0), 1) : 0 };
}

/** A message on its way once Core says where it is (FLOW-SEND-MESSAGE-R29); any other message as it was. */
export function progressed(message: Sending | undefined, notification: SessionSendProgressNotification): Sending | undefined {
  return message?.state === "sending" ? { state: "sending", progress: progressOf(notification) } : message;
}

/**
 * What a failed `session.send` means for the message: Core handed it over and can't tell (`delivery_unknown`), or
 * the send reached Core and then lost its connection or got no answer, so Ersa can't tell either
 * (FLOW-SEND-MESSAGE-R15); else not sent, with why, naming the attachment refused (R10). A send that never reached
 * Core, as one too large to write, was not sent.
 */
export function sendFailure(error: unknown): Exclude<Sending, { state: "sending" }> {
  if (unanswered(error)) return { state: "unknown" };
  const data = refusalOf(error);
  if (data?.kind === "delivery_unknown") return { state: "unknown" };
  const index = data?.kind === "attachment_refused" && Number.isInteger(data.index) ? data.index : undefined;
  return index === undefined ? { state: "failed", message: describeError(error) } : { state: "failed", message: describeError(error), index };
}

/**
 * A message this window sent that the backend holds behind the running turn, by the name the status line gives it
 * (FLOW-SEND-MESSAGE-R19), with the last event shown when it was sent: the `user.message` that takes it in comes after.
 */
export interface WaitingHere {
  name: string;
  after: number;
}

/**
 * What a session's follower leaves behind when another session is shown, so the next one to follow it starts from it:
 * what this window sent that waits in the backend (FLOW-SEND-MESSAGE-R19), the composer's last message, on its way
 * or refused with why (R05), and the transcript last shown with the view its events came from
 * (FLOW-READ-TRANSCRIPT-R18).
 */
export interface Kept {
  waitingHere?: readonly WaitingHere[];
  message?: Sending;
  transcript?: Transcript;
  view?: string;
}

/**
 * How a `session.send` ended: Core's answer, with the name the message waits by and the last event shown when it was
 * sent; or the error it failed with.
 */
export type SendOutcome = { answer: unknown; name?: string; after: number } | { error: unknown };

/**
 * What an accepted send adds to the messages this window sent that wait: with no turn in Core's answer, Core has not
 * projected the message, as for one the backend holds behind the running turn (PROTO-CORE-API, Turns and attachments).
 * It waits here by name until a user.message after it shows.
 */
function waitsAfter(waiting: readonly WaitingHere[] | undefined, outcome: { answer: unknown; name?: string; after: number }): readonly WaitingHere[] | undefined {
  const turn = (outcome.answer as { turn?: unknown } | null | undefined)?.turn;
  if (outcome.name === undefined || typeof turn === "number") return waiting;
  return [...(waiting ?? []), { name: outcome.name, after: outcome.after }];
}

/**
 * What is kept for a session that no follower follows when a send to it settles: nothing of the message once Core
 * accepted it, else why it failed (FLOW-SEND-MESSAGE-R05). No stop can have been chosen for it meanwhile, since stop
 * is offered only where the session shows.
 */
export function keptAfter(kept: Kept, outcome: SendOutcome): Kept {
  if ("error" in outcome) return { ...kept, message: sendFailure(outcome.error) };
  // The transcript and its view stay kept: only the message and what waits change.
  const { message: _message, waitingHere: _waiting, ...shown } = kept;
  const waitingHere = waitsAfter(kept.waitingHere, outcome);
  return waitingHere?.length ? { ...shown, waitingHere } : shown;
}

/** How many messages wait in the backend, and, when one waits and this window sent it, its name (FLOW-SEND-MESSAGE-R19). */
export type Waiting = { count: number; name?: string };

export interface SessionView {
  id: string;
  transcript: Transcript;
  /** The view (Core's projection of the session) the transcript's events came from; unknown until Core names one. */
  viewId?: string;
  /**
   * The window is taking the session's events afresh and does not yet hold every one Core had when it answered: the
   * transcript is what it showed before, or empty, and the rest shows in one change once all are in
   * (FLOW-READ-TRANSCRIPT-R19).
   */
  catchingUp?: true;
  /**
   * Whether the events are flowing: subscribing, live, offline (the window
   * has no connection to Core; answers wait until it attaches again), or why
   * subscribing failed.
   */
  stream:
    | { state: "subscribing" }
    | { state: "live" }
    | { state: "offline" }
    /** `gap`: an event never arrived; the stream is live again if it still does. */
    | { state: "failed"; message: string; gap?: true };
  /**
   * The last event Core held when it last answered a subscribe: events up to it were missed while the stream was not
   * live (a catch-up, a reconnect, a gap), not watched arriving, so they appear at once (DESIGN.md, Motion).
   */
  liveFrom?: number;
  /** The composer's message, while it is on its way or after it was refused. */
  message?: Sending;
  /**
   * Core accepted the message, and its turn has not shown on the subscription yet: Core can answer the send before
   * the turn's events reach the window, and stop stays offered meanwhile (FLOW-SEND-MESSAGE-R03).
   */
  turnPending?: boolean;
  /** The messages this window sent that wait in the backend, oldest first (FLOW-SEND-MESSAGE-R19). */
  waitingHere?: readonly WaitingHere[];
  /**
   * Stop was chosen, and the turn it stops has not ended: a second stop sends nothing (FLOW-SEND-MESSAGE-R20). The
   * number is the stop's own, so a stop whose call fails undoes only itself.
   */
  stopChosen?: number;
  /** Stop was chosen while the latest message was on its way, to cancel it (FLOW-SEND-MESSAGE-R03), by its number. */
  canceling?: number;
  /**
   * Stop takes no choice now, as it shows: the message on its way is being canceled, or, with none on its way, the
   * running turn is being stopped. Worked out from the two above on every change, so the window and `interrupt` agree.
   */
  stopTaken?: true;
}

export interface Follower {
  /** An event Core sent for this session. */
  receive(envelope: Envelope): void;
  /** The window has a new connection to Core: subscribe on it. */
  attached(): void;
  /** The window lost its connection to Core. */
  detached(): void;
  /**
   * Sends the user's message, by `name` on the status line while it waits in the backend (FLOW-SEND-MESSAGE-R19).
   * Resolves true once Core accepted it; false when it was refused, stopped, or may not have arrived.
   */
  send(text: string, attachments?: Attachment[], name?: string): Promise<boolean>;
  /** Where Core says this session's send is (FLOW-SEND-MESSAGE-R29). */
  progress(notification: SessionSendProgressNotification): void;
  /**
   * Stop (FLOW-SEND-MESSAGE-R03): cancels a message not yet handed to the agent, which stays with the user and is not
   * refused, or else interrupts the turn the agent is working on. Once per turn: a second stop before that turn ends
   * would stop the next one, which a waiting message runs (R20).
   */
  interrupt(): Promise<void>;
  /**
   * Applies how a send ended that an earlier follower of this session began and was stopped before it settled: the
   * user left the session and came back meanwhile (FLOW-SEND-MESSAGE-R05).
   */
  settle(outcome: SendOutcome): void;
  /** Stops following; `update` is never called again, and a send that settles after hands its outcome to `late`. */
  stop(): void;
}

/**
 * `kept`: what following the session before left, which this follower starts from. `late`: hears how a send ended
 * that settles after this follower stopped, so it can be kept or shown by the next follower.
 */
export function follow(client: CoreClient, id: string, update: (view: SessionView) => void, kept?: Kept, late?: (outcome: SendOutcome) => void): Follower {
  // A session chosen again starts from the transcript the window last showed of it, and subscribes from after its last
  // event (FLOW-READ-TRANSCRIPT-R18); the view it came from tells whether Core still serves those events.
  let view: SessionView = {
    id,
    transcript: kept?.transcript ?? emptyTranscript,
    ...(kept?.transcript && kept.view !== undefined ? { viewId: kept.view } : {}),
    stream: { state: "subscribing" },
    ...(kept?.waitingHere?.length ? { waitingHere: kept.waitingHere } : {}),
    ...(kept?.message ? { message: kept.message } : {}),
  };
  let stopped = false;
  // Each subscribe gets a number; only the latest one's answer counts.
  let generation = 0;
  // The last event before a gap this follower already resubscribed for, so
  // one gap costs one resubscribe, not one per event behind it.
  let resumedAt: number | undefined;
  // A turn showed on the subscription since the latest send began, so its answer needs no pending turn.
  let turnSeen = false;
  // Each stop gets a number, kept as what it chose: a stop whose call fails undoes what still holds its number.
  let stops = 0;

  // While the window takes the session's events afresh (FLOW-READ-TRANSCRIPT-R19): the transcript it shows meanwhile,
  // which it showed before, with the view that came from; and, once Core has answered, the last event Core held then.
  // Events still apply to `view` one by one, so what waits, a pending turn and a held stop end as they would have.
  let catchUp: { shown: Transcript; viewId?: string; target?: number } | undefined;
  // The last view the window was given, so a change it would not show is not sent while catching up.
  let sent: SessionView | undefined;

  /** Gives the window what it shows: while catching up, everything but the transcript and its view. */
  const emit = () => {
    if (!catchUp) {
      sent = view;
      update(view);
      return;
    }
    const { viewId: _hidden, ...rest } = view;
    const shown: SessionView = { ...rest, transcript: catchUp.shown, ...(catchUp.viewId !== undefined ? { viewId: catchUp.viewId } : {}), catchingUp: true };
    if (sent && sameFields(sent, shown)) return;
    sent = shown;
    update(shown);
  };

  const set = (change: (view: SessionView) => SessionView) => {
    if (stopped) return;
    const next = change(view);
    const taken = (next.message?.state === "sending" ? next.canceling : next.stopChosen) !== undefined || undefined;
    view = taken === next.stopTaken ? next : { ...next, stopTaken: taken };
    emit();
  };

  /** Takes the events afresh from here on, showing what shows now until caught up. */
  const afresh = () => {
    catchUp ??= { shown: view.transcript, ...(view.viewId !== undefined ? { viewId: view.viewId } : {}) };
  };

  /**
   * Once the window holds every event Core had when it answered, shows them all in one change; so does a transcript
   * that refused an event's version, which takes no more.
   */
  const caughtUp = () => {
    if (catchUp?.target === undefined || (view.transcript.lastSeq < catchUp.target && !view.transcript.refused)) return;
    catchUp = undefined;
    emit();
  };

  // Until Core's first answer says which view its events come from, they show with nothing: a session not kept is
  // taken afresh, and one kept shows what was kept, with what came since added in one change once Core has answered
  // with the same view (R18), or the new view's events in one change (R19).
  afresh();
  emit();

  // The view (one projection of the session, as Core names it) the events
  // shown came from; unknown until the first subscribe answers, unless kept.
  let shownView: string | undefined = view.viewId;

  /** Drops what is shown, to apply events again from `first` on. */
  const startOver = (first: number) => {
    afresh();
    const transcript = { ...emptyTranscript, lastSeq: first - 1 };
    const items =
      first > 0
        ? [{ kind: "notice" as const, key: `${EARLIER}${first}`, message: t("transcript.earlierGoneNote") }]
        : [];
    set((v) => ({ ...v, transcript: { ...transcript, items } }));
    resumedAt = undefined;
  };

  /** Subscribes on the current connection from after the last event applied. */
  const attached = () => {
    if (stopped) return;
    const mine = ++generation;
    set((v) => ({ ...v, stream: { state: "subscribing" } }));
    // Every event after the last one applied; events Core sends again
    // (the subscription overlaps a notification already received) are
    // ignored by seq.
    const from = view.transcript.lastSeq + 1;
    client.call("session.subscribe", { id, from_seq: from }).then(
      (result) => {
        if (stopped || mine !== generation) return;
        // Core's history is shorter than what is shown (a replay restarted
        // on the same endpoint, a reprojected session): what is shown is not
        // this session's any more. Start again from the beginning.
        // `last_seq` absent means the session has no events; an answer that
        // cannot be read (not an object, or a `last_seq` that is no
        // sequence number) is taken to mean nothing was lost.
        const readable = typeof result === "object" && result !== null;
        const fields = readable ? (result as { last_seq?: unknown; view?: unknown; first_seq?: unknown }) : {};
        const raw = fields.last_seq;
        const last = !readable
          ? from - 1
          : raw === undefined
            ? -1
            : typeof raw === "number" && Number.isInteger(raw) && raw >= 0
              ? raw
              : from - 1;
        const isSeq = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;
        const first = isSeq(fields.first_seq) ? fields.first_seq : 0;
        const answered = typeof fields.view === "string" && fields.view !== "" ? fields.view : undefined;
        // Another view (the session was opened afresh, or Core restarted):
        // what is shown came from a different projection and does not line
        // up with this one's numbers. Start over from what this view holds.
        if (answered !== undefined && shownView !== undefined && answered !== shownView && from > 0) {
          shownView = answered;
          // What shows until caught up keeps the view it came from, so a window left meanwhile keeps the two together.
          startOver(first);
          set((v) => ({ ...v, viewId: answered }));
          attached();
          return;
        }
        if (answered !== undefined && answered !== shownView) {
          shownView = answered;
          set((v) => ({ ...v, viewId: answered }));
        }
        if (last < from - 1) {
          afresh();
          set((v) => ({ ...v, transcript: emptyTranscript }));
          resumedAt = undefined;
          attached();
          return;
        }
        // The view no longer holds what came between: what is shown is
        // complete only up to a gap, so it starts again where the view does.
        if (first > from) startOver(first);
        // Taking the events afresh: caught up once the window holds every event up to the last Core had, which may
        // all have arrived before this answer.
        if (catchUp) catchUp.target = last;
        if (catchUp && (view.transcript.lastSeq >= last || view.transcript.refused)) catchUp = undefined;
        set((v) => ({ ...v, stream: { state: "live" }, liveFrom: last }));
      },
      (error) => {
        if (mine === generation) set((v) => ({ ...v, stream: { state: "failed", message: describeError(error) } }));
      },
    );
  };

  /** Applies how a send ended to what is shown. */
  const settle = (outcome: SendOutcome) => {
    if ("error" in outcome) {
      // Only Core's cancel is the stop's doing; any other failure, even after a stop, is still shown. A cancel
      // leaves any stop held for a turn as it was.
      const canceled = view.canceling !== undefined && stoppedBeforeSent(outcome.error);
      set((v) => ({ ...v, message: canceled ? undefined : sendFailure(outcome.error), canceling: undefined }));
      return;
    }
    const pending = !turnSeen;
    set((v) => {
      const waiting = waitsAfter(v.waitingHere, outcome);
      return {
        ...v,
        message: undefined,
        turnPending: pending || undefined,
        // A stop chosen to cancel it came too late: Core handed the message over, and the stop meets the running
        // turn. Unless a stop already holds for that turn, this stop, by its number, is the turn's.
        ...(v.canceling !== undefined ? { stopChosen: v.stopChosen ?? v.canceling, canceling: undefined } : {}),
        ...(waiting?.length ? { waitingHere: waiting } : {}),
      };
    });
  };

  return {
    receive(envelope) {
      if (!hasSeq(envelope) || (envelope as { session_id?: unknown }).session_id !== id) return;
      const { lastSeq } = view.transcript;
      // An event beyond the next on a live subscription means one was lost on
      // the way (Core's sequence is gap-free): subscribe again from the gap.
      // While subscribing, a stray from an earlier subscription is expected
      // and the backlog fills in behind it.
      if (envelope.seq > lastSeq + 1 && view.stream.state === "live") {
        if (resumedAt !== lastSeq) {
          resumedAt = lastSeq;
          attached();
        } else {
          // Subscribing again did not fill the gap: say so, so Retry shows,
          // rather than read "live" while events are dropped.
          set((v) => ({ ...v, stream: { state: "failed", message: `event ${lastSeq + 1} never arrived`, gap: true } }));
        }
        return;
      }
      set((v) => {
        const transcript = apply(v.transcript, envelope);
        if (transcript === v.transcript) return v;
        // The missing event arrived after all: the stream is live again.
        const stream = v.stream.state === "failed" && v.stream.gap ? { state: "live" as const } : v.stream;
        // The turn the send started has shown: the transcript says whether it still works.
        const type = envelope.event?.type;
        // One with no `turn` is read from the session's record, where a turn before this window's was interrupted: no
        // turn a send started or a stop was chosen for ends with it.
        const turnEnded = envelope.event?.type === "turn.completed" && envelope.event.turn !== undefined;
        const turned = type === "turn.started" || turnEnded || type === "session.ended";
        if (turned) turnSeen = true;
        // The backend took in what waited (one user.message may carry several), or the session ended: every message
        // sent before this event no longer waits. Events replayed from before a send keep it.
        const ended = turnEnded || type === "session.ended";
        const taken = type === "user.message" || type === "session.ended";
        const waiting = taken ? v.waitingHere?.filter((w) => w.after >= envelope.seq) : v.waitingHere;
        return {
          ...v,
          transcript,
          stream,
          turnPending: turned ? undefined : v.turnPending,
          // The turn a stop was chosen for has ended, or the session has: the next turn takes a stop afresh. Its own
          // turn.started, which can arrive after the stop, does not.
          stopChosen: ended ? undefined : v.stopChosen,
          waitingHere: waiting?.length ? waiting : undefined,
        };
      });
      caughtUp();
    },

    attached,

    detached() {
      ++generation; // an answer from the lost connection's subscribe no longer counts
      set((v) => ({ ...v, stream: { state: "offline" } }));
    },

    async send(text, attachments, name) {
      turnSeen = false;
      const after = view.transcript.lastSeq;
      // A stop chosen for a turn still winding down holds until that turn ends, else a second one could stop the
      // turn this message runs (R20). With no turn running, nothing is being stopped, and this send can be (R03).
      const running = view.transcript.working !== undefined || view.turnPending === true;
      set((v) => ({ ...v, message: { state: "sending" }, stopChosen: running ? v.stopChosen : undefined, canceling: undefined }));
      let outcome: SendOutcome;
      try {
        const answer = await client.call("session.send", attachments?.length ? { id, text, attachments } : { id, text });
        outcome = { answer, name, after };
      } catch (error) {
        outcome = { error };
      }
      // The user left the session before the send settled: whatever shows it next takes the outcome.
      if (stopped) late?.(outcome);
      else settle(outcome);
      return !("error" in outcome);
    },

    settle,

    progress(notification) {
      if (notification.session_id !== id || view.message?.state !== "sending") return;
      set((v) => ({ ...v, message: progressed(v.message, notification) }));
    },

    async interrupt() {
      // While a message is on its way, stop cancels it (R03), once, even with a stop already chosen for a turn still
      // winding down: Core cancels a message not yet handed to the backend rather than stopping a turn, and one handed
      // over meanwhile meets the turn already being stopped. Otherwise stop is once per turn (R20).
      if (view.stopTaken) return;
      const mine = ++stops;
      set((v) => (v.message?.state === "sending" ? { ...v, canceling: mine } : { ...v, stopChosen: mine }));
      // Best effort: a turn that ended meanwhile, or a lost connection, leaves nothing to stop. A stop that never
      // reached Core stopped nothing, so a failure of the send after it is still a refusal to show, and stop is
      // offered again. Only what still holds this stop's number is undone: a cancel, a cancel that became the turn's
      // stop, or the turn's stop; once its turn has ended, what holds now is another stop's.
      await client.call("session.interrupt", { id }).catch(() => {
        set((v) => ({
          ...v,
          ...(v.canceling === mine ? { canceling: undefined } : {}),
          ...(v.stopChosen === mine ? { stopChosen: undefined } : {}),
        }));
      });
    },

    stop() {
      if (stopped) return;
      stopped = true;
      // Best effort: the connection may already be gone, which ends the
      // subscription anyway.
      client.call("session.unsubscribe", { id }).catch(() => {});
    },
  };
}

/** Whether two views give the window the same thing to show: each field the same value. */
function sameFields(a: SessionView, b: SessionView): boolean {
  const x = a as unknown as Record<string, unknown>;
  const y = b as unknown as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((key) => x[key] === y[key]);
}

/**
 * What the status line says waits (FLOW-SEND-MESSAGE-R19): how many, from the session's tile, so it survives a reload;
 * and, when one waits and it is the one this window sent, its name. Nothing while nothing waits.
 */
export function waitingOf(count: number | undefined, here: readonly WaitingHere[] | undefined): Waiting | undefined {
  if (count === undefined || count < 1) return undefined;
  const only = count === 1 && here?.length === 1 ? here[0] : undefined;
  return only ? { count, name: only.name } : { count };
}
