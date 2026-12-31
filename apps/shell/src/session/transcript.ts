// The transcript: what the window shows of one session, derived only from
// its projected events (PROTO-AGENT-EVENTS), applied in `seq` order. Kept
// free of React so the tests feed it the replay server's captures.

import { t } from "../catalog";
import { eventProblem, hasSeq } from "../core/checks";
import type { UsageWindow } from "./limits";
import type {
  Envelope,
  FileEdit,
  PermissionDecided,
  PermissionRequested,
  QuestionAsked,
  SessionState,
  TaskEnded,
  ToolInput,
  ToolRequested,
  ToolResult,
} from "../protocol/agent-events.gen";

/** The event schema version this Interface renders (PROTO-AGENT-EVENTS, Versioning). */
export const EVENT_VERSION: Envelope["v"] = 11;

/** What came with a user's message, as the event carries it (PROTO-AGENT-EVENTS, user.message). */
export type MessageAttachment = NonNullable<Extract<Envelope["event"], { type: "user.message" }>["attachments"]>[number];

/** An image a tool's result carries, as the event carries it (PROTO-AGENT-EVENTS-R28). */
export type ToolImage = NonNullable<ToolResult["images"]>[number];

/** One block of the transcript. `key` is stable while the block changes, so it updates in place. */
/** What kind of thing a tool call's target is (PROTO-AGENT-EVENTS-R26). */
export type TargetKind = NonNullable<ToolRequested["target_kind"]>;

export type Item =
  /**
   * A message to the agent, and what came with it in the order sent (FLOW-SEND-MESSAGE-R11); `origin` when it is
   * another session's rather than the person's own, `peer` names that session when the backend does
   * (FLOW-CO-WORK-R02), and `peerSession` is its id when it is one of Ersa's (R04).
   */
  | { kind: "user"; key: string; text: string; attachments?: MessageAttachment[]; origin?: "peer_session"; peer?: string; peerSession?: string }
  /** The agent's words. Several events share a block and grow its text until one is `final`. */
  | { kind: "assistant"; key: string; text: string; final: boolean }
  /**
   * The agent's thinking (FLOW-READ-TRANSCRIPT-R11): one row for thinking blocks that follow one another, as Claude
   * Code sends the model's withheld thinking and then a block with its summary. `final` once every block is, and
   * `summary` their summaries in order.
   */
  | { kind: "thinking"; key: string; blocks: ThinkingBlock[]; summary?: string; final: boolean }
  /** A tool call (FLOW-READ-TRANSCRIPT-R06): what it acts on, when it was asked for, and how it ended. */
  | {
      kind: "tool";
      key: string;
      name: string;
      input: ToolInput;
      /** The one thing the call acts on, when the event names it. */
      target?: string;
      /** What kind of thing the target is, as the event says (PROTO-AGENT-EVENTS-R26): only a `path` shows as one. */
      targetKind?: TargetKind;
      /** For a call that changes files, its changes in the order it makes them: it shows as a diff card (FLOW-READ-TRANSCRIPT-R09). */
      edits?: readonly FileEdit[];
      /** The key of the call that started the subagent making this one (FLOW-READ-TRANSCRIPT-R10). */
      parent?: string;
      /** Whether the call came from the live stream: only a live call has progress or a running clock. */
      live: boolean;
      /** Its `tool.requested` event's `ts`. */
      requestedAt: string;
      progress?: string;
      /** `at` is its `tool.result` event's `ts`; `durationMs` the backend's own measure, when it gives one; `images` each
       *  image the result carries, in its order (FLOW-CO-WORK-R03). */
      result?: { content: string; isError: boolean; at: string; durationMs?: number; images?: readonly ToolImage[] };
      /** Its turn or its session ended with the call unfinished: it shows as stopped (FLOW-READ-TRANSCRIPT-R16). */
      stopped?: true;
    }
  /** A permission request, answered once `decision` is set; `unanswered` once the session ended without one. */
  | { kind: "permission"; key: string; request: PermissionRequested; decision?: PermissionDecided; unanswered?: true }
  /** A question, answered once its answer arrives, `declined` when the user chose not to answer; `unanswered` once
   *  the session ended without one. */
  | { kind: "question"; key: string; requestId: string; questions: QuestionAsked["questions"]; answered: boolean; declined?: true; unanswered?: true }
  /** Something went wrong: an `error` event, or a tool the backend denied with nobody to ask. `signIn` when the error
   *  asks the person to sign in (`action: log_in`): the line then says so in Ersa's words, by the backend's label, in
   *  place of `message` (FLOW-SIGN-IN-R16). `seq` is the event's, so a window can tell what came after it (R17). */
  | { kind: "problem"; key: string; seq: number; message: string; signIn?: true }
  | { kind: "notice"; key: string; message: string }
  /** A background task ended (FLOW-READ-TRANSCRIPT-R26); `name` is what the call that started it acts on, when known. */
  | { kind: "task"; key: string; status: TaskEnded["status"]; name?: string }
  | { kind: "ended"; key: string; reason: string };

/** One `assistant.thinking` block as its latest event left it. */
export interface ThinkingBlock {
  id: string;
  summary?: string;
  final: boolean;
}

export interface Transcript {
  /** The last event applied; -1 before the first. Subscribing again starts after it. */
  lastSeq: number;
  items: Item[];
  /** The session's lifecycle state, as its latest `session.state` said. */
  state?: SessionState["state"];
  /**
   * The turn the agent is working on: from `turn.started` until the turn completes or the session ends
   * (FLOW-SEND-MESSAGE-R03). `since` is its `turn.started` event's `ts`, and `outputTokens` the output tokens the
   * backend has reported for it so far (PROTO-AGENT-EVENTS, usage.updated): its foot shows both (GLOSSARY, Working mark).
   */
  working?: { since: string; outputTokens?: number };
  /**
   * The usage windows the backend last reported for the session, in its order (PROTO-AGENT-EVENTS, usage.updated):
   * a report's list replaces the last one, and a report without one leaves it. None until the first report.
   */
  windows?: UsageWindow[];
  /** Set when an event came with a schema version this Interface does not know; nothing after it is applied. */
  refused?: string;
}

export const emptyTranscript: Transcript = { lastSeq: -1, items: [] };

/**
 * The transcript after `envelope`. Events apply only in order, each the one
 * after `lastSeq` (sequence numbers are gap-free, PROTO-AGENT-EVENTS-R01): one
 * at or before it was already applied (a subscription resumed with some
 * overlap), and one beyond it is a stray from an earlier subscription that
 * the current one will deliver again in its place. Either changes nothing.
 */
export function apply(transcript: Transcript, envelope: Envelope): Transcript {
  // What Core sent is checked before it is read: one malformed event becomes
  // a notice in its place, never a broken window.
  if (transcript.refused || !hasSeq(envelope) || envelope.seq !== transcript.lastSeq + 1) return transcript;
  if (envelope.v !== EVENT_VERSION) {
    return {
      ...transcript,
      // PROTO-AGENT-EVENTS, Versioning: re-projection cannot help a window older than Core.
      refused: t("transcript.outdatedWindowError", { session: String(envelope.v), window: String(EVENT_VERSION) }),
    };
  }
  const next = { ...transcript, lastSeq: envelope.seq };
  const problem = eventProblem(envelope);
  if (problem) {
    return add(next, { kind: "notice", key: `unreadable:${envelope.seq}`, message: t("transcript.unreadableEventNote", { problem }) });
  }
  const event = envelope.event;
  switch (event.type) {
    case "session.state":
      return { ...next, state: event.state };
    case "session.ended": {
      // Nobody can answer a request once the session has ended, and a call it left unfinished has stopped (R16).
      const items = stopUnfinished(next.items).map((i) =>
        (i.kind === "permission" && isOpen(i)) || (i.kind === "question" && isOpenQuestion(i)) ? { ...i, unanswered: true as const } : i,
      );
      return add({ ...next, items, working: undefined }, { kind: "ended", key: `ended:${envelope.seq}`, reason: t(endedReason[event.reason] ?? "transcript.ended.otherNote") });
    }
    case "session.notice":
      return add(next, { kind: "notice", key: `notice:${envelope.seq}`, message: event.message });
    case "user.message":
      // What the backend wrote into the conversation is no message of anyone's: it shows nothing
      // (FLOW-READ-TRANSCRIPT-R25).
      if (event.origin === "system") return next;
      return add(next, {
        kind: "user",
        key: `user:${envelope.seq}`,
        text: event.text,
        ...(event.attachments?.length ? { attachments: event.attachments } : {}),
        ...(event.origin === "peer_session" ? { origin: event.origin, ...(event.peer ? { peer: event.peer.name, ...(event.peer.session_id ? { peerSession: event.peer.session_id } : {}) } : {}) } : {}),
      });
    case "assistant.text":
      return put(next, { kind: "assistant", key: `text:${event.block_id}`, text: event.text, final: event.final });
    case "assistant.thinking": {
      const block: ThinkingBlock = { id: event.block_id, final: event.final, ...(event.summary ? { summary: event.summary } : {}) };
      // Its own row when seen before (the record and the live stream both carry it), else the row just above when
      // that is thinking too, else a new row.
      const last = next.items.at(-1);
      const row =
        next.items.find((i): i is Extract<Item, { kind: "thinking" }> => i.kind === "thinking" && i.blocks.some((b) => b.id === block.id)) ??
        (last?.kind === "thinking" ? last : undefined);
      if (!row) return add(next, thinkingRow(`thinking:${block.id}`, [block]));
      const blocks = row.blocks.some((b) => b.id === block.id) ? row.blocks.map((b) => (b.id === block.id ? block : b)) : [...row.blocks, block];
      return put(next, thinkingRow(row.key, blocks));
    }
    case "tool.requested": {
      // A request seen again (the record and the live stream both carry it) updates what it says, never what has
      // happened since: its progress, its result and when it was first asked for stay.
      const seen = next.items.find((i): i is Extract<Item, { kind: "tool" }> => i.kind === "tool" && i.key === `tool:${event.tool_use_id}`);
      return put(next, {
        ...seen,
        kind: "tool",
        key: `tool:${event.tool_use_id}`,
        name: event.display_name ?? event.name,
        input: event.input,
        ...(event.target !== undefined ? { target: event.target } : {}),
        ...(event.target_kind !== undefined ? { targetKind: event.target_kind } : {}),
        ...(event.edits !== undefined ? { edits: event.edits } : {}),
        ...(event.parent_tool_use_id !== undefined ? { parent: `tool:${event.parent_tool_use_id}` } : {}),
        live: seen?.live ?? envelope.source.input === "live",
        requestedAt: seen?.requestedAt ?? envelope.ts,
      });
    }
    case "tool.progress":
      return patch(next, `tool:${event.tool_use_id}`, "tool", (item) => ({ ...item, progress: event.detail }));
    case "tool.result":
      return patch(next, `tool:${event.tool_use_id}`, "tool", (item) => ({
        ...item,
        result: {
          content: contentText(event.content),
          isError: event.is_error,
          at: envelope.ts,
          ...(event.duration_ms !== undefined ? { durationMs: event.duration_ms } : {}),
          ...(event.images?.length ? { images: event.images } : {}),
        },
      }));
    case "permission.requested":
      // A request is shown once: a repeat must not change what the user is
      // about to approve under their pointer, or drop a decision.
      if (next.items.some((i) => i.key === `permission:${event.request_id}`)) return next;
      return add(next, { kind: "permission", key: `permission:${event.request_id}`, request: event });
    case "permission.decided":
      return patch(next, `permission:${event.request_id}`, "permission", (item) => ({ ...item, decision: event }));
    case "permission.denied_unanswered":
      return add(next, { kind: "problem", key: `problem:${envelope.seq}`, seq: envelope.seq, message: event.message });
    case "question.asked":
      // Shown once, like a permission request: a repeat must not reopen an answered question.
      if (next.items.some((i) => i.key === `question:${event.request_id}`)) return next;
      return put(next, { kind: "question", key: `question:${event.request_id}`, requestId: event.request_id, questions: event.questions, answered: false });
    case "question.answered":
      return patch(next, `question:${event.request_id}`, "question", (item) => ({ ...item, answered: true, ...(event.declined ? { declined: true as const } : {}) }));
    case "error":
      return add(next, { kind: "problem", key: `problem:${envelope.seq}`, seq: envelope.seq, message: event.message, ...(event.action === "log_in" ? { signIn: true as const } : {}) });
    // Shown elsewhere (the tile carries usage), or nowhere (passthrough: the developer pane lists the raw log's lines,
    // not events), or implied by the items around them.
    case "turn.completed": {
      // A call with no result when its turn ends never will have one: it has stopped (FLOW-READ-TRANSCRIPT-R16). The
      // backend sends every result of a turn before the turn's end. A record keeps an end only where a turn was
      // interrupted, with no `turn` of its own: the calls before it stopped just the same.
      const ended = { ...next, items: stopUnfinished(next.items), working: undefined };
      // A turn that ended other than by finishing says so; one that
      // succeeded needs no mark, its last words are on the page.
      return event.outcome === "success"
        ? ended
        : add(ended, { kind: "notice", key: `turn:${envelope.seq}`, message: t(turnOutcome[event.outcome] ?? "transcript.turn.endedEarlyNote") });
    }
    case "turn.started":
      // Only the live stream carries a turn's start (the record holds messages), so a turn read from history is never
      // one being worked on. A new turn drops the last one's tokens, which belonged to it (PROTO-AGENT-EVENTS, usage.updated).
      return { ...next, working: { since: envelope.ts } };
    case "usage.updated": {
      // The rest of a report is the tile's (Core carries it); the windows are read here for the session controls' ring
      // (LAY-SHELL, Context), and the turn's output tokens for its foot while it runs.
      const windows = Array.isArray(event.rate_limit?.windows) ? { windows: event.rate_limit.windows } : {};
      const tokens = event.turn_output_tokens;
      const working = next.working && typeof tokens === "number" ? { working: { ...next.working, outputTokens: tokens } } : {};
      return { ...next, ...windows, ...working };
    }
    case "task.ended": {
      // Named as its call's card is, whichever task it was: the call that started it stands in the transcript before it.
      const call = next.items.find((i) => i.kind === "tool" && i.key === `tool:${event.tool_use_id}`);
      const name = call?.kind === "tool" ? call.target : undefined;
      return add(next, { kind: "task", key: `task:${envelope.seq}`, status: event.status, ...(name ? { name } : {}) });
    }
    case "session.started":
    case "backend.passthrough":
      return next;
    // An event type this window does not know, under a version it does:
    // Core is newer in a way that kept `v`. Say so rather than drop it.
    default:
      return add(next, {
        kind: "notice",
        key: `unknown:${envelope.seq}`,
        message: t("transcript.unknownEventNote", { type: String((event as { type?: unknown }).type) }),
      });
  }
}

/** Every call still without a result, marked stopped; the rest as they were, the same objects when nothing changes. */
function stopUnfinished(items: Item[]): Item[] {
  if (!items.some((i) => i.kind === "tool" && !i.result && !i.stopped)) return items;
  return items.map((i) => (i.kind === "tool" && !i.result && !i.stopped ? { ...i, stopped: true as const } : i));
}

/** Whether the request still waits for an answer. */
export function isOpen(item: Extract<Item, { kind: "permission" }>): boolean {
  return item.decision === undefined && !item.unanswered;
}

/** Whether the question still waits for an answer. */
export function isOpenQuestion(item: Extract<Item, { kind: "question" }>): boolean {
  return !item.answered && !item.unanswered;
}

const endedReason: Partial<Record<string, "transcript.ended.stoppedNote" | "transcript.ended.agentExitedNote" | "transcript.ended.failedNote">> = {
  user_stopped: "transcript.ended.stoppedNote",
  backend_exited: "transcript.ended.agentExitedNote",
  error: "transcript.ended.failedNote",
};

const turnOutcome: Partial<Record<string, "transcript.turn.failedNote" | "transcript.turn.interruptedNote" | "transcript.turn.turnLimitNote">> = {
  error: "transcript.turn.failedNote",
  interrupted: "transcript.turn.interruptedNote",
  max_turns: "transcript.turn.turnLimitNote",
};

function thinkingRow(key: string, blocks: ThinkingBlock[]): Item {
  const summaries = blocks.flatMap((b) => (b.summary ? [b.summary] : []));
  return { kind: "thinking", key, blocks, final: blocks.every((b) => b.final), ...(summaries.length ? { summary: summaries.join("\n\n") } : {}) };
}

function add(transcript: Transcript, item: Item): Transcript {
  return { ...transcript, items: [...transcript.items, item] };
}

/** Replaces the item with the same key where it stands, or adds it at the end. */
function put(transcript: Transcript, item: Item): Transcript {
  const at = transcript.items.findIndex((i) => i.key === item.key);
  if (at < 0) return add(transcript, item);
  const items = transcript.items.slice();
  items[at] = item;
  return { ...transcript, items };
}

/** Changes the item with `key`, if there is one of `kind`; events about an unseen item change nothing. */
function patch<K extends Item["kind"]>(
  transcript: Transcript,
  key: string,
  kind: K,
  change: (item: Extract<Item, { kind: K }>) => Item,
): Transcript {
  const at = transcript.items.findIndex((i) => i.key === key);
  const item = transcript.items[at];
  if (!item || item.kind !== kind) return transcript;
  const items = transcript.items.slice();
  items[at] = change(item as Extract<Item, { kind: K }>);
  return { ...transcript, items };
}

/**
 * A tool's output as text: as it came; the text of its blocks when it is a
 * list of text blocks, as most tools' structured output is; else as JSON.
 */
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  const isText = (b: unknown): b is { type: "text"; text: string } =>
    typeof b === "object" && b !== null && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string";
  if (Array.isArray(content) && content.length > 0 && content.every(isText)) return content.map((b) => b.text).join("\n");
  return JSON.stringify(content, null, 2);
}
