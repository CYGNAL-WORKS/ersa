// The room the sign-in note takes above the composer's box, on the new-session screen and under a session
// (docs/design/COMPOSER.md, The sign-in note). One hook for both, so the two never drift apart.

import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Exit, SizeEase, usePresence } from "../theme/motion";

/** The note leaves as it arrived, from below over motion-settle (COMPOSER.md: as the status line does). */
const LEAVES: Exit = { motion: "arrive", from: "below", duration: "--motion-settle" };

/**
 * The note's room: while there is a note, the room takes the height of what it holds; without one it takes none,
 * unless `inColumn` says what it holds stands in the column all the same (the new-session screen's tight trust
 * question). The room eases to each new height over motion-settle; with reduced motion it takes it at once. The note
 * leaves the way it came, through the motion module's presence: it stays, out of reach, while it plays its arrive back
 * and the room closes, then goes; with reduced motion it goes at once. When it leaves with keyboard focus in it, focus
 * goes to `words`, the composer's words.
 */
export function useNoteRoom(note: ReactNode | undefined, words: RefObject<HTMLElement | null>, inColumn: () => boolean = () => false) {
  const noted = note !== undefined;
  // The note while it shows, and the last one while it leaves.
  const presence = usePresence(note, LEAVES);
  const shown = presence.shown;
  const [wasNoted, setWasNoted] = useState(noted);
  const row = useRef<HTMLDivElement | null>(null);
  const rowRef = useCallback(
    (el: HTMLDivElement | null) => {
      row.current = el;
      presence.ref(el);
    },
    [presence.ref],
  );
  // Whether the note went with keyboard focus in it: read as it goes, while its row is still on the page.
  const focusWords = useRef(false);
  if (wasNoted !== noted) {
    setWasNoted(noted);
    focusWords.current = !noted && row.current?.contains(document.activeElement) === true;
  }

  const room = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const ease = useRef(new SizeEase()).current;
  // Whether the room held the note when it last eased: the change that takes the note away eases too.
  const easedNoted = useRef(noted);
  const easeRoom = useRef(() => {});
  easeRoom.current = () => {
    const zone = room.current;
    const held = content.current;
    if (!zone || !held) return;
    // A part easing its own height, as the trust question's room does, is followed as it goes, not eased after.
    const eases = (noted || easedNoted.current) && !held.querySelector("[data-grows][data-easing]");
    easedNoted.current = noted;
    // Closing as the note leaves, the room clips it too, so the note, still drawn as it plays its exit, never paints
    // over what lies above the room.
    ease.change(zone, eases, { to: noted || inColumn() ? held.offsetHeight : 0, clipGrowth: true, clipShrink: !noted });
  };
  // Every render, before paint: whatever changed the room's height, it eases from where it was.
  useLayoutEffect(() => easeRoom.current());
  useEffect(() => {
    const held = content.current;
    // jsdom has no ResizeObserver; the tests there need no layout.
    if (!held || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => easeRoom.current());
    watch.observe(held);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (noted || !focusWords.current) return;
    focusWords.current = false;
    words.current?.focus({ preventScroll: true });
  }, [noted, words]);

  /** The props of the row that holds the note; marked while it leaves, so what measures the room can pass it by. */
  const rowProps = { ref: rowRef, className: "composer-note", "data-leaving": presence.leaving || undefined };
  return { noted, shown, leaving: presence.leaving, room, content, rowProps };
}
