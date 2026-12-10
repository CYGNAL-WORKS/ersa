// How the Interface writes a size or a count of tokens and names a path, wherever it shows one: an attachment's detail, Clean up's list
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

/**
 * A count of tokens as CONTENT.md writes one: under 1,000 as it is; then in thousands with one decimal below 10k and
 * none from 10k, then in millions the same way ("1.2k tokens", "48k tokens", "1.3M tokens"), promoted on the value as
 * shown, as a size is (9,960 is "10k", 999,600 is "1.0M"). Nothing for a count of none, or one it can't read.
 */
export function tokens(count: number): string | undefined {
  if (!Number.isFinite(count) || count < 1) return undefined;
  if (count < 1000) return t("format.tokensDetail", { count: Math.round(count) });
  const shown = (v: number) => (v < 10 ? Math.round(v * 10) / 10 : Math.round(v));
  const millions = shown(count / 1000) >= 1000;
  const value = millions ? count / 1_000_000 : count / 1000;
  const amount = value < 10 && shown(value) < 10 ? value.toFixed(1) : String(shown(value));
  return t(millions ? "format.millionsTokensDetail" : "format.thousandsTokensDetail", { amount });
}

/** A path's last part, by either slash and past any trailing one: `notes/todo.md` is `todo.md`. */
export function pathName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}
