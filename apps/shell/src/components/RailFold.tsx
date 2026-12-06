import type { HTMLAttributes } from "react";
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
