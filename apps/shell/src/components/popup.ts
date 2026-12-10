import { type KeyboardEvent, useEffect, useRef } from "react";

/**
 * The behavior every pop-up shares: a menu (docs/design/RAIL.md, Menus), a chip's list and the attach menu
 * (docs/design/COMPOSER.md, A chip's list). Where each one sits, and how it arrives and leaves, stay its own.
 */

/**
 * While open, a press anywhere but on the elements `inside` gives calls `onAway`, leaving focus where the press put
 * it. It listens in the capture phase, so a press is heard even where the element pressed keeps it to itself.
 */
export function usePressAway(open: boolean, inside: () => (Node | null | undefined)[], onAway: () => void) {
  // The latest of each, so the listener is added once per opening rather than on every render.
  const latest = useRef({ inside, onAway });
  latest.current = { inside, onAway };
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || latest.current.inside().some((el) => el?.contains(target))) return;
      latest.current.onAway();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open]);
}

/**
 * As the pop-up opens, focus moves to what `target` gives, if anything; again whenever `again` changes while it is
 * open, as when a menu opened from the pointer is opened again from the keyboard.
 */
export function useFocusOnOpen(open: boolean, target: () => HTMLElement | null | undefined, again?: unknown) {
  const latest = useRef(target);
  latest.current = target;
  useEffect(() => {
    if (open) latest.current()?.focus({ preventScroll: true });
  }, [open, again]);
}

/**
 * The keys a pop-up's items share: the arrows move among `items`, wrapping, Home and End go to the first and last,
 * and Escape calls `onEscape`. A key it takes is the pop-up's own, so it goes no further: Escape does not also close
 * what holds the pop-up, or leave the screen. Returns whether it took the key.
 */
export function popupKeys(event: KeyboardEvent, items: HTMLElement[], onEscape: () => void) {
  const at = items.indexOf(document.activeElement as HTMLElement);
  const go = (i: number) => items[(i + items.length) % items.length]?.focus({ preventScroll: true });
  switch (event.key) {
    case "ArrowDown":
      go(at + 1);
      break;
    case "ArrowUp":
      // With no item focused yet, Up starts from the last.
      go(at < 0 ? -1 : at - 1);
      break;
    case "Home":
      go(0);
      break;
    case "End":
      go(-1);
      break;
    case "Escape":
      onEscape();
      break;
    default:
      return false;
  }
  event.preventDefault();
  event.stopPropagation();
  return true;
}

/**
 * The keys on what opens a pop-up, for a chip and attach: Up or Down opens it, or goes into it when it is already
 * open, and Escape closes it, leaving focus where it is.
 */
export function popupOpenerKeys(event: KeyboardEvent, open: boolean, to: { show: () => void; enter: () => void; close: () => void }) {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (open) to.enter();
    else to.show();
  } else if (event.key === "Escape" && open) {
    event.preventDefault();
    event.stopPropagation();
    to.close();
  }
}
