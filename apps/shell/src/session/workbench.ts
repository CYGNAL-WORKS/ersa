// The workbench's open state and width (FLOW-READ-RAW-LOG, step 1; R01, R02, R16). Core keeps both in the user's
// settings under `workbench` (PROTO-CORE-API, Settings), without checking them, so the window reads them defensively
// and sends each change as a merge patch. Kept for the window, not for each session.

import { useCallback, useRef, useState } from "react";
import { type Settings, objectOr } from "./settings";

/** What the window keeps of the workbench: whether it is open, and the width the user chose; undefined is the design's. */
interface WorkbenchState {
  open: boolean;
  width: number | undefined;
}

/** Closed and at the design's width: what a window with nothing kept starts with (R02). */
const CLOSED: WorkbenchState = { open: false, width: undefined };

/** A JSON merge patch (RFC 7386) for the workbench, as `settings.set` takes it. */
export type WorkbenchPatch = { workbench: { open: boolean } | { width: number } };

/**
 * The workbench as kept in `settings`. Settings are the user's and may hold anything: it is open only when `open` is
 * exactly true, and a width is kept only when it is a positive number.
 */
function workbenchOf(settings: unknown): WorkbenchState {
  const kept = objectOr(objectOr(settings)?.workbench);
  const width = kept?.width;
  return { open: kept?.open === true, width: typeof width === "number" && Number.isFinite(width) && width > 0 ? width : undefined };
}

/** The workbench's limits (R16): the most is `maxShare` of the width it shares with the transcript area, and the least is `min` while that allows it. */
export interface WidthLimits {
  least: number;
  most: number;
}

/** The limits in a shared width of `shared` pixels, from the design's least width and greatest share. */
export function limitsOf(shared: number, min: number, maxShare: number): WidthLimits {
  const most = Math.max(0, shared * maxShare);
  return { least: Math.min(min, most), most };
}

/** `width` kept within `limits`, rounded to whole CSS pixels. */
export function clampWidth(width: number, { least, most }: WidthLimits): number {
  return Math.round(Math.min(Math.max(width, least), most));
}

/**
 * The workbench as the window shows it, from Core's settings (`settings`) until the user first opens, closes or
 * resizes it in this window, and as the user set it from then on. Every change shows at once and is then sent to Core;
 * one Core refuses or never hears is left as the user set it, and nothing is said (R02): a later read, on
 * reconnecting, would otherwise undo what a refused write left in place.
 */
export function useWorkbench(settings: Settings) {
  const { change } = settings;
  // The workbench as Core keeps it, for the user's first change to start from.
  const kept = useRef(CLOSED);
  kept.current = workbenchOf(settings.settings);
  // As the user set it here; undefined until the first change.
  const [own, setOwn] = useState<WorkbenchState>();
  // Whether it opens and closes with motion: only once the user has opened or closed it here, so a window that starts
  // with it kept open shows it at once.
  const [eases, setEases] = useState(false);

  /** `to` shown at once, and `patch` sent to Core when there is one. */
  const set = useCallback(
    (to: Partial<WorkbenchState>, patch?: WorkbenchPatch) => {
      setOwn((s) => ({ ...(s ?? kept.current), ...to }));
      // Best effort: a refused write leaves the workbench as the user set it, in this window alone.
      if (patch) change(patch).catch(() => {});
    },
    [change],
  );

  const setOpen = useCallback(
    (open: boolean) => {
      setEases(true);
      set({ open }, { workbench: { open } });
    },
    [set],
  );

  /** A width the user chose, shown at once; `keep` sends it to Core too, as a drag ends or a key moves the edge. */
  const resize = useCallback((width: number, keep: boolean) => set({ width }, keep ? { workbench: { width } } : undefined), [set]);

  return { ...(own ?? kept.current), eases, setOpen, resize };
}
