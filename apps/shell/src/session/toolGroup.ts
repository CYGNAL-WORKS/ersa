// Tool groups (FLOW-READ-TRANSCRIPT-R20 to R22; docs/design/TRANSCRIPT.md, Tool groups): the transcript's items as
// the rows it draws, where tool calls that follow one another are one run, and what a run of several says in its one
// row. Kept free of React so tests call it.

import { t } from "../catalog";
import { type ToolState, formatDuration, pathKey, toolState } from "./toolCard";
import type { Item } from "./transcript";

export type Tool = Extract<Item, { kind: "tool" }>;
export type Thinking = Extract<Item, { kind: "thinking" }>;

/** Tool calls that follow one another with only thinking between them: one is a card of its own, several a tool group. */
export interface Run {
  /** Its first call's, so a run keeps its place and its state as calls join it. */
  key: string;
  /** Its calls and the thinking between them, in order. */
  members: readonly (Tool | Thinking)[];
  /** Its calls alone, at least one. */
  calls: readonly Tool[];
  /** The thinking after its last call: it shows below the run until the next call takes it in. */
  tail: readonly Thinking[];
}

/** What the transcript draws at one place: an item as its own block, or a run of tool calls. */
export type Row = { kind: "block"; item: Exclude<Item, Tool> } | { kind: "run"; run: Run };

const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The rows `items` draw as (R20). A call in `nested` shows inside its parent's card (R10), so it is in no run and ends
 * none. One whose parent's card isn't there to hold it stands alone, as a block of the turn. A run of `before`, the rows last drawn, that holds the same items is given again as the same object, so what
 * draws it is not drawn again.
 */
export function rowsOf(items: readonly Item[], nested: ReadonlySet<string>, before: readonly Row[] = []): Row[] {
  const rows: Row[] = [];
  let open: { members: (Tool | Thinking)[]; calls: Tool[]; tail: Thinking[] } | undefined;
  const runs = new Map(before.flatMap((row) => (row.kind === "run" ? [[row.run.key, row] as const] : [])));
  const close = () => {
    if (!open) return;
    const run: Run = { key: `run:${open.calls[0]!.key}`, ...open };
    const last = runs.get(run.key);
    rows.push(last && same(last.run.members, run.members) && same(last.run.tail, run.tail) ? last : { kind: "run", run });
    open = undefined;
  };
  for (const item of items) {
    if (item.kind === "tool") {
      if (nested.has(item.key)) continue;
      const orphan = item.parent !== undefined;
      if (orphan) close();
      open ??= { members: [], calls: [], tail: [] };
      open.members.push(...open.tail, item);
      open.calls.push(item);
      open.tail = [];
      if (orphan) close();
    } else if (item.kind === "thinking" && open) {
      open.tail.push(item);
    } else {
      close();
      rows.push({ kind: "block", item });
    }
  }
  close();
  return rows;
}

/** The call a group's row shows in the summary's place (R22): of those running or waiting, the one requested last. */
export function callShown(calls: readonly Tool[], awaiting: ReadonlySet<string>): Tool | undefined {
  return calls.filter((call) => ["running", "waiting"].includes(toolState(call, awaiting.has(call.key)))).at(-1);
}

/** What a group's row says once none of its calls runs or waits (R21). */
export interface GroupSummary {
  /** What its calls did: "Read 3 files, ran 2 commands". */
  did: string;
  /** How many failed and how many stopped, when any did: "1 failed, 2 stopped". */
  outcomes?: string;
  /** Its mark's: failed when any call failed, else stopped when any did, else done. */
  state: ToolState;
  duration?: string;
}

type Kind = "edited" | "read" | "ran" | "searched" | "fetched" | "delegated" | "used";

const KIND_OF_TARGET = { path: "read", command: "ran", search: "searched", address: "fetched", task: "delegated" } as const;

const PHRASE = {
  edited: "transcript.group.editedPart",
  read: "transcript.group.readPart",
  ran: "transcript.group.ranPart",
  searched: "transcript.group.searchedPart",
  fetched: "transcript.group.fetchedPart",
  delegated: "transcript.group.delegatedPart",
  used: "transcript.group.usedPart",
} as const;

export function groupSummary(calls: readonly Tool[], workspace: string | undefined): GroupSummary {
  // What each kind of call counts, in the order the kinds first appear: files by their paths, each once, whichever way
  // a call names one inside the workspace; anything else by the call. Files edited lead whenever there are any.
  const counted = new Map<Kind, Set<string>>();
  const count = (kind: Kind, what: string) => counted.set(kind, (counted.get(kind) ?? new Set()).add(what));
  for (const call of calls) {
    if (call.edits) for (const edit of call.edits) count("edited", pathKey(edit.path, workspace));
    else if (call.targetKind === "path" && call.target !== undefined) count("read", pathKey(call.target, workspace));
    else count(call.targetKind === undefined ? "used" : KIND_OF_TARGET[call.targetKind], call.key);
  }
  const kinds = [...counted.keys()].sort((a, b) => Number(b === "edited") - Number(a === "edited"));
  const phrases = kinds.map((kind, i) => {
    const phrase = String(t(PHRASE[kind], { count: counted.get(kind)!.size }));
    // Each phrase is a sentence start in the catalog; after the first it goes on the sentence.
    return i === 0 ? phrase : phrase.charAt(0).toLowerCase() + phrase.slice(1);
  });
  const failed = calls.filter((call) => call.result?.isError).length;
  const stopped = calls.filter((call) => !call.result && call.stopped).length;
  const outcomes = [
    ...(failed > 0 ? [String(t("transcript.group.failedPart", { count: failed }))] : []),
    ...(stopped > 0 ? [String(t("transcript.group.stoppedPart", { count: stopped }))] : []),
  ];
  const ends = calls.flatMap((call) => (call.result ? [Date.parse(call.result.at)] : []));
  const duration = ends.length > 0 ? formatDuration(Math.max(...ends) - Date.parse(calls[0]!.requestedAt)) : undefined;
  return {
    did: phrases.join(", "),
    ...(outcomes.length > 0 ? { outcomes: outcomes.join(", ") } : {}),
    state: failed > 0 ? "failed" : stopped > 0 ? "stopped" : "done",
    ...(duration !== undefined ? { duration } : {}),
  };
}
