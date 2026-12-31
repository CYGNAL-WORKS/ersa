// A run of tool calls (FLOW-READ-TRANSCRIPT-R20 to R24; docs/design/TRANSCRIPT.md, Tool groups): one call as its own
// card, several folded into a tool group, whose one row sums them up, or shows the call running now, and opens to them.

import { type ReactNode, type RefObject, memo, useLayoutEffect, useRef, useState } from "react";
import { toolState } from "../session/toolCard";
import { type Run, type Thinking, callShown, groupSummary } from "../session/toolGroup";
import { BeforeCommit, type Exit, Presence, usePresence, useSizeEase } from "../theme/motion";
import { CallBody, CallFace, CardFrame, type Forced, StateMark, ThinkingRow, ToolCard, type ToolContext, callHolds, useCall } from "./ToolCard";
import "./ToolGroup.css";

/** What the row shows changes in place (DESIGN.md, Motion: Crossfade). */
const CROSSFADE: Exit = { motion: "fade", duration: "--motion-quick" };
/** The thinking below a run fades as its room closes (DESIGN.md, Motion: Resize). */
const FOLDS_IN: Exit = { motion: "fade", duration: "--motion-settle" };

/**
 * One frame for a run whether it holds one call or several, so when a second call joins the first the row stays where
 * it is, focus on it included, and only what it shows changes. The thinking after its last call shows below it until
 * the next call takes it in.
 */
export const ToolRun = memo(function ToolRun({
  run,
  context,
  force,
  initialOpen = false,
}: {
  run: Run;
  context: ToolContext;
  /** For the gallery: a state shown without a pointer, and a group shown open. */
  force?: Forced;
  initialOpen?: boolean;
}) {
  const { calls, members, tail } = run;
  const first = calls[0]!;
  const alone = calls.length === 1;
  const running = alone ? first : callShown(calls, context.awaiting);
  const call = useCall(running ?? first, context);
  // The person's own choices: the lone card's, open at first as any card is, and the group's, closed at first (R23).
  const [cardOpen, setCardOpen] = useState(first.edits !== undefined);
  const [groupOpen, setGroupOpen] = useState(initialOpen);
  // A call waiting for the person keeps its group open, so what they are asked to allow is in view (R23).
  const held = !alone && calls.some((c) => toolState(c, context.awaiting.has(c.key)) === "waiting");
  const open = alone ? cardOpen : held || groupOpen;
  const summary = running ? undefined : groupSummary(calls, context.workspace);

  const row = useRef<HTMLButtonElement>(null);
  const below = useRef<HTMLDivElement>(null);
  const takeFocus = useFocusKept(row, below);

  return (
    <BeforeCommit take={takeFocus}>
      <CardFrame
        row={row}
        label={summary ? [summary.did, summary.outcomes, summary.duration].filter(Boolean).join(", ") : call.label}
        face={
          <Faces shows={summary ? "summary" : call.item.key}>
            {summary ? (
              <>
                <StateMark state={summary.state} />
                <span className="tool-summary">
                  {summary.did}
                  {summary.outcomes && <span className="tool-outcomes">, {summary.outcomes}</span>}
                </span>
                <span className="tool-detail">{summary.duration}</span>
              </>
            ) : (
              <CallFace call={call} context={context} />
            )}
          </Faces>
        }
        open={open}
        held={held}
        onToggle={() => (alone ? setCardOpen : setGroupOpen)((was) => !was)}
        holds={alone ? callHolds(first) : String(members.length)}
        force={force}
      >
        {alone ? (
          <CallBody call={call} context={context} />
        ) : (
          <div className="tool-group-body">
            {members.map((member) =>
              member.kind === "thinking" ? (
                <ThinkingRow key={member.key} item={member} />
              ) : (
                // The first call goes into the group as open as it stood alone.
                <ToolCard key={member.key} item={member} context={context} initialOpen={member === first ? cardOpen : undefined} />
              ),
            )}
          </div>
        )}
      </CardFrame>
      <Below tail={tail} region={below} />
    </BeforeCommit>
  );
});

/** What the row shows, in one place: a call, or the summary. One that takes another's place crossfades with it. */
function Faces({ shows, children }: { shows: string; children: ReactNode }) {
  // The first comes with the row, so only one that replaces another fades in.
  const [firstShown] = useState(shows);
  const [changed, setChanged] = useState(false);
  if (!changed && shows !== firstShown) setChanged(true);
  return (
    <span className="tool-faces">
      <Presence exit={CROSSFADE}>
        <span key={shows} className="tool-face" data-arriving={changed || undefined}>
          {children}
        </span>
      </Presence>
    </span>
  );
}

/**
 * The thinking after a run's last call, in a room of its own below the card. It opens as the thinking comes and closes
 * as the next call takes it in, or both at once for thinking already there when the run is first drawn, so what
 * follows slides rather than jumps.
 */
function Below({ tail, region }: { tail: readonly Thinking[]; region: RefObject<HTMLDivElement | null> }) {
  const there = tail.length > 0;
  const presence = usePresence(there ? tail : undefined, FOLDS_IN);
  // From nothing as it comes; as it goes, from the height it had.
  const room = useSizeEase<HTMLDivElement>(there, "height", there ? { from: 0, clipGrowth: true } : undefined);
  // Drawn with the run's first drawing, it was there already: it doesn't fade in.
  const [first] = useState(tail[0]?.key);
  if (presence.shown === undefined) return null;
  return (
    <div
      ref={(el) => {
        room.current = el;
        region.current = el;
      }}
      className="tool-below"
      data-leaving={presence.leaving || undefined}
    >
      <div ref={presence.ref} className="tool-below-rows" data-arriving={presence.shown[0]!.key !== first || undefined}>
        {presence.shown.map((item) => (
          <ThinkingRow key={item.key} item={item} />
        ))}
      </div>
    </div>
  );
}

/**
 * Keeps keyboard focus with a run as it changes by itself: a thought folding into the group, a lone card's open part
 * giving way to the group's, a group closing once nothing in it waits. Focus that was inside what went goes to the
 * run's row. Give what it returns to `BeforeCommit`, which reads where focus is while what goes is still there.
 */
function useFocusKept(row: RefObject<HTMLElement | null>, below: RefObject<HTMLElement | null>): () => void {
  const was = useRef(false);
  const within = (el: Element | null) => el !== null && (row.current?.parentElement?.contains(el) === true || below.current?.contains(el) === true);
  useLayoutEffect(() => {
    if (!was.current) return;
    was.current = false;
    const now = document.activeElement;
    // Lost with what held it, or in a part now out of reach, where the browser drops it next.
    if (now === null || now === document.body || (within(now) && now.closest("[inert]"))) row.current?.focus({ preventScroll: true });
  });
  return () => {
    was.current = within(document.activeElement);
  };
}
