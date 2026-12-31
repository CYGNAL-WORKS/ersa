import { MessagesSquare } from "lucide-react";
import { type ReactNode, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Exit, Presence, usePresence } from "../theme/motion";
import { t } from "../catalog";
import type { PermissionRequested } from "../protocol/agent-events.gen";
import type { Answer, Decision, Reply } from "../session/answers";
import type { Attached } from "../session/attachments";
import type { Draft as Box } from "../session/draft";
import type { StartRow } from "../session/start";
import type { SessionView, Sending } from "../session/follow";
import { pathName } from "../session/format";
import { stateText } from "../session/states";
import { type Row, type Tool, rowsOf } from "../session/toolGroup";
import { type Item, type MessageAttachment, isOpen, isOpenQuestion } from "../session/transcript";
import { Button } from "./Button";
import { AgentText, type OpenLink } from "./AgentText";
import { AttachedImage } from "./AttachedImage";
import { AttachmentChip } from "./AttachmentChip";
import { Icon } from "./Icon";
import { PermissionAnswers } from "./PermissionAnswers";
import type { Draft } from "../session/questionForm";
import { QuestionForm } from "./QuestionForm";
import { Revealed } from "./Revealed";
import { InputFields, StateMark, ThinkingRow, type ToolContext } from "./ToolCard";
import { SessionTitle } from "./SessionTitle";
import { ToolRun } from "./ToolGroup";
import { TurnFoot } from "./TurnFoot";
import "./Transcript.css";

type Decide = (requestId: string, decision: Decision) => void;
type AnswerQuestion = (requestId: string, reply: Reply) => void;

interface TranscriptProps {
  title: string;
  /** The title is a placeholder; see SessionTitle. */
  untitled?: boolean;
  view: SessionView;
  /** The session's answers on their way or refused, by request id (answers.ts). */
  answers?: Readonly<Record<string, Answer>>;
  /** Kept stable across renders, so streaming text does not re-render every block. */
  onDecide: Decide;
  /** Answers a question or declines it; kept stable, as `onDecide` is. */
  onAnswer: AnswerQuestion;
  /** Subscribes again after subscribing failed. */
  onRetry?: () => void;
  /** Renames the session; see SessionTitle. */
  onRename?: (title: string) => Promise<boolean>;
  renaming?: Sending;
  onRenameReset?: () => void;
  renameDisabled?: boolean;
  /** Opens a link in the agent's words through the Shell (FLOW-READ-TRANSCRIPT-R03); kept stable, as `onDecide` is. */
  onOpenLink?: OpenLink;
  /** The session's workspace folder, against which a tool card's path shows relative (FLOW-READ-TRANSCRIPT-R08). */
  workspace?: string;
  /** Now, for the gallery's running cards; the window reads the clock. */
  now?: number;
  /**
   * The session's backend by its label, which the line for a message that failed as not signed in names
   * (FLOW-SIGN-IN-R16). Absent where no session's backend is known, as in the gallery: that line then shows the
   * backend's own message.
   */
  backend?: string;
  /** The sessions the window can open, by id: a message from one of them links to it (FLOW-CO-WORK-R04). */
  sessions?: ReadonlySet<string>;
  /** Opens a session. Kept stable across renders, as onDecide is. */
  onOpenSession?: (id: string) => void;
  /**
   * The session this window has just started from the new-session screen (FLOW-NEW-SESSION-R59): its header fades in,
   * and what its first catch-up brings, the agent's words, fades in as watched, not as history (docs/design/COMPOSER.md,
   * The first send).
   */
  fresh?: boolean;
  /**
   * That session's first message as it was sent, with its start row, while the transcript has nothing to show yet: drawn
   * where the first message stands, as it stood on the new-session screen (R57, R58). The window stops giving it once
   * the transcript shows something.
   */
  first?: { message: Box; row: StartRow };
}

/** The active session as a document: the user's and the agent's words, tool cards, and permission requests to answer. */
export function Transcript({
  title,
  untitled,
  view,
  answers = {},
  onDecide,
  onAnswer,
  onRetry,
  onRename,
  renaming,
  onRenameReset,
  renameDisabled,
  onOpenLink,
  workspace,
  now,
  backend,
  sessions,
  onOpenSession,
  fresh,
  first,
}: TranscriptProps) {
  const { transcript, stream } = view;
  const scroller = useRef<HTMLDivElement>(null);
  // Whether the reader is at the end; new content keeps them there, and
  // leaves them alone when they have scrolled back to read.
  const atEnd = useRef(true);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  });

  // The area itself changes height too, as when the sign-in note takes room at the top of the composer's column
  // (docs/design/COMPOSER.md, The sign-in note): a reader at the end stays there, through each frame of its ease.
  // (jsdom has no ResizeObserver; the tests there need no layout.)
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      if (atEnd.current) el.scrollTop = el.scrollHeight;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const onScroll = () => {
    const el = scroller.current;
    if (el) atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < el.clientHeight / 8;
  };

  const tools = useToolContext(transcript.items, workspace, now);
  const rows = useRows(transcript.items, tools.nested);
  // The screen's one focal glow: the oldest open permission request, the one to answer first (DESIGN.md, Elevation &
  // Depth); once it is answered, the next takes it.
  const focal = transcript.items.find((i) => i.kind === "permission" && isOpen(i))?.key;
  // Watching: the stream is live, and past what the last subscribe brought of what was missed, which a catch-up
  // (R19) shows whole once it holds. A session just started from the new-session screen was watched from its first
  // send, so what its first subscribe brings fades in too; one after it, as on a reconnect, is history again.
  const firstLiveFrom = useRef<number>(undefined);
  if (fresh && firstLiveFrom.current === undefined && view.liveFrom !== undefined) firstLiveFrom.current = view.liveFrom;
  const pastMissed = view.liveFrom === undefined || transcript.lastSeq > view.liveFrom || (fresh === true && view.liveFrom === firstLiveFrom.current);
  // The first message as sent stands where it was until the transcript has something to show (FLOW-NEW-SESSION-R59):
  // it was drawn already, so the transcript's own first message, which takes its place, does not fade in again.
  const holding = first !== undefined;
  const heldFirst = useRef(false);
  if (holding) heldFirst.current = true;
  // The start row says where the start is while the first message is held, and fades out once the transcript shows.
  const startRow = first?.row;
  const arrivals = useArrivals(transcript.items, stream.state === "live" && pastMissed, fresh === true, heldFirst.current);
  // Answers go to Core whenever the window is connected, whether or not the
  // event subscription is up: a failed subscribe must not strand a request.
  const live = stream.state !== "offline";

  return (
    <section className="transcript" aria-label={t("transcript.name")} data-fresh={fresh || undefined}>
      <header className="transcript-header">
        <SessionTitle title={title} untitled={untitled} onRename={onRename} renaming={renaming} onReset={onRenameReset} disabled={renameDisabled}>
          <span className="transcript-state" data-needs-you={transcript.state === "waiting_user" || undefined}>
            {stateText(transcript.state)}
          </span>
        </SessionTitle>
      </header>
      <div className="transcript-scroll" ref={scroller} onScroll={onScroll}>
        <div className="transcript-page">
          {stream.state === "failed" && (
            <div className="transcript-actions">
              <p className="problem" role="alert">
                {t("transcript.streamFailedLabel", { message: stream.message })}
              </p>
              {onRetry && <Button onClick={onRetry}>{t("transcript.retryButton")}</Button>}
            </div>
          )}
          {stream.state === "offline" && <p className="transcript-note">{t("transcript.reconnectingProgress")}</p>}
          {!holding && transcript.items.length === 0 && (stream.state === "subscribing" || stream.state === "live") && (
            // Loading while the events are read, or taken afresh and not yet all in (FLOW-READ-TRANSCRIPT-R19).
            <p className="transcript-note">{stream.state === "subscribing" || view.catchingUp ? t("transcript.loadingProgress") : t("transcript.nothingYetEmpty")}</p>
          )}
          {withStartRow(
            holding ? [<SentBubble key="first-sent" message={first.message} />] : [],
            rows.map((row) =>
              row.kind === "run" ? (
                <ToolRun key={row.run.key} run={row.run} context={tools} />
              ) : (
                <Block
                  key={row.item.key}
                  item={row.item}
                  answer={answerTo(row.item, answers)}
                  arrived={arrivals.arrived.has(row.item.key) || undefined}
                  arriving={arrivals.arriving.has(row.item.key) || undefined}
                  glows={row.item.key === focal || undefined}
                  live={live}
                  onDecide={onDecide}
                  onAnswer={onAnswer}
                  onOpenLink={onOpenLink}
                  onOpenSender={row.item.kind === "user" && row.item.peerSession !== undefined && sessions?.has(row.item.peerSession) ? onOpenSession : undefined}
                  backend={backend}
                />
              ),
            ),
            // Beneath the first message, held or the transcript's own, while there is one (heldFirst: none is otherwise).
            heldFirst.current ? transcript.items.find((i) => i.kind === "user")?.key : undefined,
            <StartRowSlot key="start-row" row={startRow} />,
          )}
          {/* The foot of the running turn, which is always the last (GLOSSARY, Working mark). While the turn waits on
              the user (a request or a question open) the agent is not working, so the foot steps aside for it. */}
          <TurnFoot running={waitsOnUser(transcript.items) ? undefined : transcript.working} now={now} />
          {transcript.refused && (
            <p className="problem" role="alert">
              {transcript.refused}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

/** What fades in whole when it arrives: a message to the agent, and a note (DESIGN.md, Motion: Enter). */
const ENTERS: ReadonlySet<Item["kind"]> = new Set(["user", "notice", "task", "ended"]);

/** What arrived while the person watches (useArrivals). */
interface Arrivals {
  /** The messages to the agent and the notes that arrived live, for as long as the transcript is drawn: each fades in once. */
  arrived: ReadonlySet<string>;
  /** The items new or changed in this change, which arrived live. */
  arriving: ReadonlySet<string>;
}

/**
 * Which items arrived live, while the person watches (DESIGN.md, Motion: a sent message, streaming prose): those new
 * or changed in a change drawn while the stream is live and past what the last subscribe brought of what was
 * missed. What the transcript shows as it is first drawn (a session chosen again, R18), the change that ends a
 * catch-up (R19), and what a subscribe again after a gap or a reconnect brings is not watched arriving, so it appears
 * at once. Each change looks at every item once, by identity: an item keeps its identity until its own event
 * changes it. A `fresh` session's, just started from the new-session screen, was watched from the start.
 */
function useArrivals(items: readonly Item[], live: boolean, fresh: boolean, heldFirst: boolean): Arrivals {
  const state = useRef<{ seen: Map<string, Item>; arrived: Set<string>; items?: readonly Item[]; arriving: ReadonlySet<string>; tookHeld?: true }>(undefined);
  // What the transcript shows as it is first drawn was there already, whatever the stream says, unless the session is
  // the one just started here.
  const watching = (state.current !== undefined || fresh) && live;
  state.current ??= { seen: new Map(), arrived: new Set(), arriving: new Set() };
  const s = state.current;
  // Drawn again with the same items (React's strict mode, or a change elsewhere): nothing arrived since.
  if (s.items === items) return s;
  const arriving = new Set<string>();
  for (const item of items) {
    const before = s.seen.get(item.key);
    if (before === item) continue;
    s.seen.set(item.key, item);
    if (!watching) continue;
    arriving.add(item.key);
    if (before !== undefined || !ENTERS.has(item.kind)) continue;
    // The first message, held where it was sent until now, takes that place as it stands: it doesn't fade in again
    // (FLOW-NEW-SESSION-R59).
    if (item.kind === "user" && heldFirst && !s.tookHeld) {
      s.tookHeld = true;
      continue;
    }
    s.arrived.add(item.key);
  }
  s.items = items;
  s.arriving = arriving;
  return s;
}

/** What tool cards share, and which calls sit inside another's card rather than in the turn. */
interface Tools extends ToolContext {
  nested: ReadonlySet<string>;
}

/**
 * The tool cards' shared context, rebuilt only when a tool call or an open permission request changes: streamed text
 * leaves it as it was, so it doesn't re-render every card it reaches (ToolRun is memoised on it).
 */
function useToolContext(items: readonly Item[], workspace: string | undefined, now: number | undefined): Tools {
  const tools = items.filter((i): i is Extract<Item, { kind: "tool" }> => i.kind === "tool");
  // Calls whose request waits for the user: their cards say so rather than running.
  const awaiting = items.flatMap((i) => (i.kind === "permission" && isOpen(i) ? [`tool:${i.request.tool_use_id}`] : []));
  const last = useRef<{ tools: readonly Item[]; awaiting: string; workspace?: string; now?: number; context: Tools }>(undefined);
  const key = awaiting.join(" ");
  const prev = last.current;
  if (prev && prev.awaiting === key && prev.workspace === workspace && prev.now === now && same(prev.tools, tools)) return prev.context;
  const parentOf = new Map(tools.map((tool) => [tool.key, tool.parent]));
  // Whether following a call's parents ends at a call shown as a block of the turn. A loop never does: calls that
  // name each other as parents would otherwise all hide inside cards no block leads to.
  const reachesTurn = (key: string) => {
    const seen = new Set<string>();
    for (let at: string | undefined = key; at !== undefined && parentOf.has(at); at = parentOf.get(at)) {
      if (seen.has(at)) return false;
      seen.add(at);
    }
    return true;
  };
  const calls = new Map<string, Extract<Item, { kind: "tool" }>[]>();
  const nested = new Set<string>();
  for (const tool of tools) {
    // A call whose parent isn't in the transcript, or whose parents loop, stays a block of the turn rather than
    // being lost.
    if (tool.parent === undefined || !parentOf.has(tool.parent) || !reachesTurn(tool.key)) continue;
    nested.add(tool.key);
    calls.set(tool.parent, [...(calls.get(tool.parent) ?? []), tool]);
  }
  const context: Tools = { awaiting: new Set(awaiting), calls, nested, workspace, now };
  last.current = { tools, awaiting: key, workspace, now, context };
  return context;
}

/** The transcript's rows, its tool calls gathered into runs (FLOW-READ-TRANSCRIPT-R20); a run nothing changed keeps its identity. */
function useRows(items: readonly Item[], nested: ReadonlySet<string>): readonly Row[] {
  const last = useRef<readonly Row[]>([]);
  const rows = useMemo(() => rowsOf(items, nested, last.current), [items, nested]);
  last.current = rows;
  return rows;
}

const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => x === b[i]);

interface BlockProps {
  item: Exclude<Item, Tool>;
  answer?: Answer;
  /** A message to the agent, or a note, that arrived live: it fades in. */
  arrived?: true;
  /** The item arrived or changed live in this change: the agent's words it gained fade in. */
  arriving?: true;
  /** The permission request holds the screen's one focal glow. */
  glows?: true;
  /** Whether answers can reach Core now. */
  live: boolean;
  onDecide: Decide;
  onAnswer: AnswerQuestion;
  onOpenLink?: OpenLink;
  /** Opens the session that sent this message, when the window can. */
  onOpenSender?: (id: string) => void;
  /** The session's backend by its label (TranscriptProps). */
  backend?: string;
}

/** The answer on its way or refused for a request still open, if any. */
function answerTo(item: Item, answers: Readonly<Record<string, Answer>>): Answer | undefined {
  if (item.kind === "permission" && isOpen(item)) return answers[item.request.request_id];
  if (item.kind === "question" && isOpenQuestion(item)) return answers[item.requestId];
  return undefined;
}


/**
 * What came with a user's message, above its words (FLOW-SEND-MESSAGE-R11; DESIGN.md, Layout): an image as the image;
 * a file or folder by its name, focusable, its path the agent was given as its name and tooltip.
 */
function MessageAttachments({ attachments }: { attachments: readonly MessageAttachment[] }) {
  return (
    <ul className="transcript-attachments" aria-label={t("transcript.attachment.listLabel")}>
      {attachments.map((a, i) =>
        a.kind === "image" ? (
          <AttachedImage key={i} image={a} />
        ) : (
          <AttachmentChip key={i} kind={a.kind} name={pathName(a.path)} path={a.path} />
        ),
      )}
    </ul>
  );
}

/**
 * `items` with `row` placed after the element keyed `after`, or after the first of `held` when there are any: so the
 * start row is one child of the page whether it stands beneath the first message as sent or the transcript's own, and
 * plays its exit where it was (FLOW-NEW-SESSION-R59). Placed nowhere when there is neither.
 */
function withStartRow(held: ReactNode[], items: ReactNode[], after: string | undefined, row: ReactNode): ReactNode[] {
  if (held.length > 0) return [...held, row, ...items];
  const at = after === undefined ? -1 : items.findIndex((child) => (child as { key?: unknown } | null)?.key === after);
  return at < 0 ? items : [...items.slice(0, at + 1), row, ...items.slice(at + 1)];
}

/**
 * A new session's first message as it was sent, standing where the transcript will show it while the session starts
 * (FLOW-NEW-SESSION-R57): its bubble as a sent message's, its attachments above its words as the transcript shows them.
 * An image pasted shows as itself; one picked from disk, whose bytes the window doesn't hold, by its name until the
 * transcript shows it. Nothing in it takes focus. `arrived`: it fades in as a sent message does, as at the press.
 */
export function SentBubble({ message, arrived }: { message: Box; arrived?: boolean }) {
  return (
    <div className="transcript-user" role="group" aria-label={t("transcript.userLabel")} data-arrived={arrived || undefined}>
      {message.attachments.length > 0 && (
        <ul className="transcript-attachments" aria-label={t("transcript.attachment.listLabel")}>
          {message.attachments.map((a: Attached, i) =>
            // By name alone: what stands here for the moment takes no focus (the transcript's own chips do).
            a.kind === "image" && a.inline ? <AttachedImage key={i} image={a.inline} /> : <AttachmentChip key={i} kind={a.kind} name={a.name} />,
          )}
        </ul>
      )}
      {message.text !== "" && <p className="transcript-text">{message.text}</p>}
    </div>
  );
}

/** The start row fades out over motion-settle once the transcript shows (docs/design/COMPOSER.md, The first send). */
const START_ROW_LEAVES: Exit = { motion: "fade", duration: "--motion-settle" };
/** A change of its words is a crossfade, in place (DESIGN.md, Motion: Crossfade). */
const START_ROW_CROSSFADE: Exit = { motion: "fade", duration: "--motion-quick" };

/**
 * The start row's place beneath the first message (FLOW-NEW-SESSION-R58), drawn while `row` says where the start is,
 * and while it fades out after: leaving, it takes no room, so the agent's words take its place as they fade in (R59).
 */
export function StartRowSlot({ row }: { row: StartRow | undefined }) {
  const presence = usePresence(row, START_ROW_LEAVES);
  if (presence.shown === undefined) return null;
  return (
    <div ref={presence.ref} className="transcript-start-room" data-leaving={presence.leaving || undefined}>
      {/* The thinking row's anatomy (docs/design/TRANSCRIPT.md, Thinking): the ring turning, then the words. */}
      <div className="thinking-row transcript-start-row" role="status">
        <StateMark state="running" />
        <StartWords row={presence.shown} />
      </div>
    </div>
  );
}

/** What the start row says, each change crossfading in place; the copy's share changes in place, as the status line's. */
function StartWords({ row }: { row: StartRow }) {
  const key = row.step;
  // The first words come with the row, so only words that replace others fade in.
  const [firstKey] = useState(key);
  const [changed, setChanged] = useState(false);
  if (!changed && key !== firstKey) setChanged(true);
  const words =
    row.step === "copying"
      ? t("composer.copyingProgress", { percent: Math.round(row.share * 100) })
      : row.step === "worktree"
        ? t("transcript.start.creatingWorktreeProgress")
        : t("transcript.start.startingSessionProgress");
  return (
    <span className="transcript-start-words">
      <Presence exit={START_ROW_CROSSFADE}>
        <span key={key} data-arriving={changed || undefined}>
          {words}
        </span>
      </Presence>
    </span>
  );
}

/** A user's message (DESIGN.md, Layout): its attachments above its words. */
function UserBubble({ item, arrived }: { item: Extract<Item, { kind: "user" }>; arrived?: true }) {
  return (
    // A bubble with no label: its place says who wrote it, and assistive technology hears "You" (DESIGN.md, Layout).
    <div className="transcript-user" role="group" aria-label={t("transcript.userLabel")} data-arrived={arrived}>
      {item.attachments && <MessageAttachments attachments={item.attachments} />}
      {item.text !== "" && <p className="transcript-text">{item.text}</p>}
    </div>
  );
}

/**
 * A message another session sent this one (FLOW-CO-WORK-R02): where the person's own sits, since it is a message to
 * the agent as theirs is, but its own bubble, headed by the session that sent it, so it is never read as theirs. The
 * header opens that session when the window can (R04); while Ersa can't reach Core it stays, unavailable.
 */
function PeerBubble({ item, arrived, live, onOpen }: { item: Extract<Item, { kind: "user" }>; arrived?: true; live: boolean; onOpen?: (id: string) => void }) {
  const label = item.peer === undefined ? t("transcript.peerUnnamedLabel") : t("transcript.peerLabel", { name: item.peer });
  const from = item.peer === undefined ? t("transcript.peerUnnamedFrom") : t("transcript.peerFrom", { name: item.peer });
  const sender = item.peerSession;
  const open = String(item.peer === undefined ? "" : t("transcript.peerOpenLabel", { name: item.peer }));
  const words = (
    <>
      <Icon icon={MessagesSquare} size="icon-xs" />
      <span className="transcript-peer-name">{from}</span>
    </>
  );
  return (
    <div className="transcript-user transcript-peer" role="group" aria-label={label} data-arrived={arrived}>
      {onOpen && sender !== undefined ? (
        <button type="button" className="transcript-peer-from" aria-label={open} title={open} aria-disabled={!live || undefined} onClick={() => live && onOpen(sender)}>
          {words}
        </button>
      ) : (
        <p className="transcript-peer-from" aria-hidden="true">
          {words}
        </p>
      )}
      {item.text !== "" && <p className="transcript-text">{item.text}</p>}
    </div>
  );
}

/**
 * One block. Memoised: items keep their identity until their own event
 * changes them, so a streamed delta re-renders one block, not the page.
 */
const Block = memo(function Block({ item, answer, arrived, arriving, glows, live, onDecide, onAnswer, onOpenLink, onOpenSender, backend }: BlockProps) {
  switch (item.kind) {
    case "user":
      return item.origin === "peer_session" ? <PeerBubble item={item} arrived={arrived} live={live} onOpen={onOpenSender} /> : <UserBubble item={item} arrived={arrived} />;
    case "assistant":
      // Formatted text, never HTML (FLOW-READ-TRANSCRIPT-R01).
      return <AgentText text={item.text} onOpenLink={onOpenLink} item={item} arriving={arriving} />;
    case "thinking":
      return <ThinkingRow item={item} />;
    case "permission":
      return <PermissionCard item={item} answer={answer} live={live} glows={glows} onDecide={onDecide} />;
    case "question":
      return <QuestionCard item={item} answer={answer} live={live} onAnswer={onAnswer} />;
    case "problem":
      return (
        <p className="problem" role="alert">
          {/* A failure to sign in, in Ersa's words: the backend's own names a command nobody using Ersa can run (FLOW-SIGN-IN-R16). */}
          {item.signIn && backend !== undefined ? t("transcript.notSignedInError", { backend }) : item.message}
        </p>
      );
    case "notice":
      return (
        <p className="transcript-note" data-arrived={arrived}>
          {item.message}
        </p>
      );
    case "task": {
      // A way of ending this window doesn't know, from a newer Core, is said without it, as a turn's is.
      const words = taskEnded[item.status] ?? taskEndedOther;
      return (
        <p className="transcript-note transcript-task" data-arrived={arrived}>
          {item.name === undefined ? t(words.unnamed) : t(words.named, { name: <Revealed text={item.name} /> })}
        </p>
      );
    }
    case "ended":
      return (
        <p className="transcript-ended" data-arrived={arrived}>
          {item.reason}
        </p>
      );
  }
});

/** What a background task's note says, by how the task ended (FLOW-READ-TRANSCRIPT-R26). */
const taskEnded = {
  completed: { named: "transcript.task.completedNote", unnamed: "transcript.task.unnamedCompletedNote" },
  failed: { named: "transcript.task.failedNote", unnamed: "transcript.task.unnamedFailedNote" },
  stopped: { named: "transcript.task.stoppedNote", unnamed: "transcript.task.unnamedStoppedNote" },
} as const;
const taskEndedOther = { named: "transcript.task.endedNote", unnamed: "transcript.task.unnamedEndedNote" } as const;

/** A card's state: the shared glyph and a word. */
function Status({ tone, children }: { tone?: "positive"; children: ReactNode }) {
  return (
    <span className="transcript-card-status transcript-status">
      <span className="glyph" data-tone={tone} aria-hidden="true" />
      {children}
    </span>
  );
}

function PermissionCard({
  item,
  answer,
  live,
  glows,
  onDecide,
}: {
  item: Extract<Item, { kind: "permission" }>;
  answer?: Answer;
  live: boolean;
  glows?: true;
  onDecide: Decide;
}) {
  const { request, decision } = item;
  const name = request.display_name ?? request.tool_name;
  const open = isOpen(item);
  return (
    // Focusable outside the tab order, so focus moves to the card as an answer makes its answers unavailable.
    <section tabIndex={-1} className="transcript-card transcript-permission" data-open={open || undefined} data-glow={glows} aria-label={t("transcript.permission.nameLabel", { tool: name })}>
      <div className="transcript-card-head">
        <span className="transcript-card-title">
          {open ? t("transcript.permission.openTitle", { tool: <Revealed text={name} /> }) : <Revealed text={name} />}
          {/* The tool's own name, when the backend shows another, so the user knows what they approve. */}
          {name !== request.tool_name && (
            <span className="transcript-card-status mono">
              {" "}
              <Revealed text={request.tool_name} />
            </span>
          )}
        </span>
        {decision && (
          <Status tone={decision.behavior === "allow" ? "positive" : undefined}>{decisionText(decision.behavior, decision.decided_by)}</Status>
        )}
        {item.unanswered && <Status>{t("transcript.permission.unansweredStatus")}</Status>}
      </div>
      {request.description && (
        <p className="transcript-card-detail">
          <Revealed text={request.description} />
        </p>
      )}
      {/* Every field of the input, whole while the request is open: the user approves exactly what will run. */}
      <PermissionInput request={request} />
      <BlockedPath request={request} className="transcript-card-detail" />
      {/* The answers the shelf would offer, with the same primary (FLOW-APPROVE-PERMISSION-R27). None is focused by
          default, and Enter never approves. The transcript says it is reconnecting above, once. */}
      {open && (
        <PermissionAnswers
          request={request}
          answer={answer}
          live={live}
          reconnectingNote={false}
          onDecide={(decision) => onDecide(request.request_id, decision)}
        />
      )}
    </section>
  );
}

/**
 * A question: while nobody has answered it, the same answers the shelf would offer (FLOW-APPROVE-PERMISSION-R17,
 * R28); once answered, or once the session ended without an answer, its questions and what became of it.
 */
function QuestionCard({ item, answer, live, onAnswer }: { item: Extract<Item, { kind: "question" }>; answer?: Answer; live: boolean; onAnswer: AnswerQuestion }) {
  const open = isOpenQuestion(item);
  // The QuestionForm's choices so far: kept here, so they last as long as the card does.
  const [draft, setDraft] = useState<Draft>({});
  const title = item.declined ? "declinedTitle" : item.answered ? "answeredTitle" : "name";
  return (
    // Focusable outside the tab order, so focus moves to the card as an answer makes its answers unavailable.
    <section tabIndex={-1} className="transcript-card transcript-question" data-open={open || undefined} aria-label={t("transcript.question.name")}>
      <div className="transcript-card-head">
        <span className="transcript-card-title">{t(`transcript.question.${title}`)}</span>
        {item.unanswered && <Status>{t("transcript.question.unansweredStatus")}</Status>}
      </div>
      {open ? (
        // None is focused by default, and Enter never answers. The transcript says it is reconnecting above, once.
        <QuestionForm
          questions={item.questions}
          draft={draft}
          onDraft={setDraft}
          answer={answer}
          live={live}
          reconnectingNote={false}
          onAnswer={(reply) => onAnswer(item.requestId, reply)}
        />
      ) : (
        item.questions.map((q) => (
          <p key={q.id} className="transcript-card-detail">
            <Revealed text={q.text} />
          </p>
        ))
      )}
    </section>
  );
}

/** The path a permission request is blocked on, when it gives one: the card and the shelf say it alike (R11). */
export function BlockedPath({ request, className }: { request: PermissionRequested; className: string }) {
  if (!request.blocked_path) return null;
  return (
    <p className={className}>
      {t("transcript.permission.pathLabel")}{" "}
      <span className="mono">
        <Revealed text={request.blocked_path} />
      </span>
    </p>
  );
}

/**
 * A permission request's input, field by field, with every hidden character marked: the transcript's permission
 * card and the shelf both show it so (FLOW-APPROVE-PERMISSION-R11). The description is shown once, as the request's
 * own detail, not again as a field.
 */
export function PermissionInput({ request }: { request: PermissionRequested }) {
  return (
    <InputFields
      input={request.input}
      omit={(key, value) => key === "description" && value === request.description}
      className="transcript-fields"
      fieldClassName="transcript-field"
    />
  );
}

function decisionText(behavior: "allow" | "deny", by: "user" | "rule" | "backend" | "timeout"): string {
  const decision = behavior === "allow" ? t("transcript.permission.allowedStatus") : t("transcript.permission.deniedStatus");
  if (by === "user") return decision;
  const how = by === "rule" ? "byRuleLabel" : by === "backend" ? "byBackendLabel" : "timedOutLabel";
  return t(`transcript.permission.${how}`, { decision });
}

/** Whether an open permission request or question waits on the user's answer. */
function waitsOnUser(items: Item[]): boolean {
  return items.some((i) => (i.kind === "permission" && isOpen(i)) || (i.kind === "question" && isOpenQuestion(i)));
}
