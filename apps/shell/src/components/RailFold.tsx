import type { HTMLAttributes } from "react";
import { t } from "../catalog";
import { useSizeEase } from "../theme/motion";

/**
 * The rail's collapsing frame: a region that closes to nothing and opens to hold what it holds, sliding and fading as
 * it does (docs/design/RAIL.md, A project heading; DESIGN.md, Motion: Resize). A group's tiles, the Pinned group and a
 * project's note each sit in one. Folded, the stylesheet (`.rail-fold[data-folded]` in RailTree.css) gives it no
 * height and no opacity; the motion module's size ease moves its height between the two, and the fade is its own paint.
 *
 * `shown` is what decides its size, when that is more than whether it is folded, such as the words a note holds: a
 * change eases to the new size. An owner that folds it away from the keyboard and assistive technology says so with
 * `inert` and `aria-hidden`, passed through with its class and id.
 */
export function Fold({
  as: Frame = "div",
  folded,
  shown = folded,
  ...rest
}: HTMLAttributes<HTMLElement> & { as?: "div" | "li"; folded: boolean; shown?: unknown; inert?: boolean }) {
  const ref = useSizeEase<HTMLDivElement & HTMLLIElement>(shown);
  const className = rest.className ? `rail-fold ${rest.className}` : "rail-fold";
  return <Frame ref={ref} {...rest} className={className} data-folded={folded || undefined} />;
}

/**
 * The mark that leads a collapsed count when any of what it folds away needs the user: a glyph in the tone of what they
 * want (docs/design/RAIL.md, A project heading; The count). A collapsed heading's count and a tile's count of the tiles
 * beneath it both carry it, named for the wait it stands for (`label`). `hidden` keeps it in the page, faded out by the motion module's motion-hides, so it fades in
 * and out as the count collapses and expands.
 */
export function WantGlyph({ tone, hidden, id, label }: { tone?: "accent" | "caution"; hidden?: boolean; id?: string; label?: string }) {
  return (
    <span
      id={id}
      className="glyph want-glyph motion-hides"
      data-tone={tone}
      data-hidden={hidden || tone === undefined || undefined}
      role="img"
      aria-label={label ?? t("rail.tile.needsYouWant")}
    />
  );
}
