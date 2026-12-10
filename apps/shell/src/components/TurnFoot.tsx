// The foot of the turn the agent works on (GLOSSARY, Working mark): a placeholder working mark, the accent glyph
// breathing its tone on the motion module's breath, until the family of activity marks replaces it (DESIGN.md, Motion); then the time
// since the turn started and the output tokens it has written so far, from the events alone.

import type { Ref } from "react";
import { t } from "../catalog";
import type { Transcript } from "../session/transcript";
import { tokens as formatTokens } from "../session/format";
import { formatDuration } from "../session/toolCard";
import { type Exit, Presence, useSizeEase } from "../theme/motion";
import { useNow } from "./ToolCard";

type Running = NonNullable<Transcript["working"]>;

/** The foot leaves as a mark does: its fade played back over motion-quick (DESIGN.md, Motion: Exit). */
const FOOT_LEAVES: Exit = { motion: "fade", duration: "--motion-quick" };

/**
 * The room the foot sits in, at the end of the page: while the turn runs it eases open to hold the foot, which fades in;
 * once the turn completes the foot fades out where it sat, out of the room's flow, while the room eases closed around
 * it, so the page never jumps by a line. Empty, it takes no room: it holds the page's gap above it inside itself.
 */
export function TurnFoot({ running, now }: { running?: Running; now?: number }) {
  const room = useSizeEase<HTMLDivElement>(running !== undefined);
  return (
    <div ref={room} className="transcript-foot-room">
      <Presence exit={FOOT_LEAVES}>{running && <Foot key="foot" running={running} now={now} />}</Presence>
    </div>
  );
}

/**
 * The mark, then the elapsed time once it reaches a second, a middle dot, and the tokens once any are known. It places
 * the ref `Presence` hands it, which is how its exit finds the line to fade.
 */
function Foot({ running, now: fixed, ref }: { running: Running; now?: number; ref?: Ref<HTMLParagraphElement> }) {
  // The clock moves each second: a timer, not a motion, so it counts with reduced motion on too.
  const now = useNow(true, fixed);
  // From the turn's start as Core's clock gave it, by this one: nothing under a second, nor before it started.
  const elapsed = formatDuration(now - Date.parse(running.since));
  const tokens = running.outputTokens === undefined ? undefined : formatTokens(running.outputTokens);
  const readouts = elapsed && tokens ? t("transcript.foot.readoutsLabel", { elapsed, tokens }) : (elapsed ?? tokens);
  return (
    <p ref={ref} className="transcript-foot">
      <span className="glyph motion-breath" data-tone="accent" role="img" aria-label={t("transcript.foot.workingLabel")} />
      {readouts}
    </p>
  );
}
