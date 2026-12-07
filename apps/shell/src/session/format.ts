// How the Interface writes a size and names a path, wherever it shows one: an attachment's detail, Clean up's list
// and question, the raw log's detail, the transcript and the new-session screen.

import { t } from "../catalog";

/** A size as people read one: bytes, then KB, MB and GB in steps of 1024. */
export function size(bytes: number): string {
  const units = ["format.kilobytesDetail", "format.megabytesDetail", "format.gigabytesDetail"] as const;
  if (bytes < 1024) return t("format.bytesDetail", { count: bytes });
  let value = bytes / 1024;
  let unit = 0;
  // Promoted on the value as shown, so a size just under a unit reads as one of it, not 1024 of the one below.
  const shown = (v: number) => (v < 10 ? Math.round(v * 10) / 10 : Math.round(v));
  while (shown(value) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return t(units[unit] ?? units[0], { size: value < 10 ? value.toFixed(1).replace(/\.0$/, "") : String(Math.round(value)) });
}

/** A path's last part, by either slash and past any trailing one: `notes/todo.md` is `todo.md`. */
export function pathName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}
