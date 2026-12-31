// Checks on what Core sends, at the boundary. The generated types say what
// Core should send; a newer, older or broken Core may send something else,
// and one malformed event must not take the window down (and, replayed from
// the start on every launch, keep it down). Events that fail are shown as a
// notice in the transcript; tiles and sessions are repaired to safe values.

import type { RawLogEntry, Session, Tile } from "../protocol/core-api.gen";

type Fields = Record<string, unknown>;

const isObject = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const optional = (check: (v: unknown) => boolean) => (v: unknown) => v === undefined || check(v);

/** The fields each event type's rendering reads, and what they must be. Types not listed are rendered from no fields. */
const eventFields: Record<string, Record<string, (v: unknown) => boolean>> = {
  "session.state": { state: isString },
  "session.ended": { reason: isString },
  "session.notice": { message: isString },
  "turn.completed": { outcome: isString },
  "task.ended": { status: isString, tool_use_id: optional(isString) },
  "user.message": { text: isString },
  "assistant.text": { block_id: isString, text: isString, final: (v) => typeof v === "boolean" },
  "assistant.thinking": { block_id: isString, final: (v) => typeof v === "boolean", summary: optional(isString) },
  "tool.requested": { tool_use_id: isString, name: isString, display_name: optional(isString), input: isObject },
  "tool.progress": { tool_use_id: isString, detail: optional(isString) },
  "tool.result": { tool_use_id: isString, is_error: (v) => typeof v === "boolean", content: (v) => v !== undefined },
  "permission.requested": {
    request_id: isString,
    tool_use_id: isString,
    tool_name: isString,
    display_name: optional(isString),
    description: optional(isString),
    blocked_path: optional(isString),
    input: isObject,
    // What the shelf reads to draw the answers and the reason.
    suggestions: (v) => Array.isArray(v) && v.every((s) => isObject(s) && isString(s.label)),
    flags: (v) => isObject(v) && typeof v.default_to_no === "boolean" && typeof v.suppress_always_allow === "boolean",
    reason: optional((v) => isObject(v) && isString(v.text)),
  },
  "permission.decided": { request_id: isString, behavior: (v) => v === "allow" || v === "deny", decided_by: isString },
  "permission.denied_unanswered": { message: isString },
  "question.asked": {
    request_id: isString,
    questions: (v) => Array.isArray(v) && v.every((q) => isObject(q) && isString(q.id) && isString(q.text)),
  },
  "question.answered": { request_id: isString },
  error: { message: isString },
};

/** Whether `value` is an envelope this window can order: an object with a whole-number `seq`. */
export function hasSeq(value: unknown): value is { seq: number } {
  return isObject(value) && Number.isInteger(value.seq);
}

/**
 * Why `envelope` cannot be rendered, or `undefined` when it can. Only the
 * fields the window reads are checked; the rest pass through untouched.
 */
export function eventProblem(envelope: unknown): string | undefined {
  if (!isObject(envelope) || !isObject(envelope.event)) return "it has no event";
  const event = envelope.event;
  if (!isString(event.type)) return "its event has no type";
  const fields = eventFields[event.type];
  if (!fields) return undefined;
  const bad = Object.entries(fields).find(([key, check]) => !check(event[key]));
  return bad ? `${event.type} has an unreadable ${bad[0]}` : undefined;
}

/** Whether Core's handshake has what the window reads from it: its version and the host's id and name. */
export function helloReadable(value: unknown): boolean {
  return (
    isObject(value) &&
    isString(value.core_version) &&
    isNumber(value.api_version) &&
    isObject(value.host) &&
    isString(value.host.id) &&
    isString(value.host.name)
  );
}

/** A tile as the rail can show it: fields of the wrong kind are dropped, as if Core had not sent them. */
export function checkTile(value: unknown): Tile {
  const tile = isObject(value) ? value : {};
  const pending = Array.isArray(tile.pending)
    ? tile.pending.filter((p): p is Tile["pending"][number] => isObject(p) && isString(p.kind) && isString(p.request_id))
    : [];
  return {
    // An unreadable state reads as an error: the tile then says something is wrong.
    state: isString(tile.state) ? (tile.state as Tile["state"]) : "error",
    pending,
    ...(isNumber(tile.context_tokens) ? { context_tokens: tile.context_tokens } : {}),
    ...(isNumber(tile.context_window) ? { context_window: tile.context_window } : {}),
    ...(isNumber(tile.cost_usd_total) ? { cost_usd_total: tile.cost_usd_total } : {}),
    // How many messages wait in the backend, for the composer's status line (FLOW-SEND-MESSAGE-R19).
    ...(isNumber(tile.waiting) && Number.isInteger(tile.waiting) && tile.waiting > 0 ? { waiting: tile.waiting } : {}),
    // The permission mode the running turn still follows, for the composer's status line (FLOW-NEW-SESSION-R63).
    ...(isString(tile.turn_permission_mode) ? { turn_permission_mode: tile.turn_permission_mode } : {}),
  };
}

/** The sessions of a `session.list` answer the rail can show; entries without an id are left out. */
export function checkSessions(value: unknown): Session[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((s): Session[] => {
    if (!isObject(s) || !isString(s.id)) return [];
    return [
      {
        ...(s as unknown as Session),
        title: isString(s.title) ? s.title : undefined,
        created_at: isString(s.created_at) ? s.created_at : "",
        tile: checkTile(s.tile),
      },
    ];
  });
}

/** Whether `value` is one raw-log entry as the protocol gives it: whole, or cut to its head and size. */
function isRawLogEntry(value: unknown): value is RawLogEntry {
  if (!isObject(value) || !isCount(value.index) || !isString(value.ts)) return false;
  if (value.dir !== "backend" && value.dir !== "host") return false;
  return isString(value.line) || (isString(value.head) && isCount(value.size));
}

/**
 * The entries of a `session.raw_log` answer to a read from `from`, or undefined when it can't be read: Core sends them
 * oldest first, each index above the last and none before `from` (PROTO-CORE-API-R136). A Core that breaks that is a
 * failed read, not a reason to lose the lines held.
 */
export function rawLogEntries(answer: unknown, from: number): RawLogEntry[] | undefined {
  if (!Array.isArray(answer) || !answer.every(isRawLogEntry)) return undefined;
  let last = from - 1;
  for (const entry of answer) {
    if (entry.index <= last) return undefined;
    last = entry.index;
  }
  return answer;
}
