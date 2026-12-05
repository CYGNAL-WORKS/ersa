// The room the sign-in note takes above the composer's box, on the new-session screen and under a session
// (docs/design/COMPOSER.md, The sign-in note). One hook for both, so the two never drift apart.

import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { SizeEase, reducedMotion } from "../theme/motion";

/**
 * The note's room: while there is a note, the room takes the height of what it holds; without one it takes none,
 * unless `inColumn` says what it holds stands in the column all the same (the new-session screen's tight trust
 * question). The room eases to each new height over motion-settle; with reduced motion it takes it at once. The note
 * leaves the way it came: it stays, out of reach, while it fades out (`.composer-note[data-leaving]`) and the room
 * closes, then goes; with reduced motion it goes at once. When it leaves with keyboard focus in it, focus goes to
 * `words`, the composer's words.
 */
export function useNoteRoom(note: ReactNode | undefined, words: RefObject<HTMLElement | null>, inColumn: () => boolean = () => false) {
  const noted = note !== undefined;
  // The note as it last showed, for its row while it fades out.
  const lastNote = useRef(note);
  if (noted) lastNote.current = note;
  const [leaving, setLeaving] = useState(false);
  const [wasNoted, setWasNoted] = useState(noted);
  const row = useRef<HTMLDivElement>(null);
  // Whether the note went with keyboard focus in it: read as it goes, while its row is still on the page.
  const focusWords = useRef(false);
  if (wasNoted !== noted) {
    setWasNoted(noted);
    setLeaving(!noted && !reducedMotion());
    focusWords.current = !noted && row.current?.contains(document.activeElement) === true;
  }
  const shown = noted ? note : leaving ? lastNote.current : undefined;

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
    const eases = noted || easedNoted.current;
    easedNoted.current = noted;
    ease.change(zone, eases, { to: noted || inColumn() ? held.offsetHeight : 0, clipGrowth: true });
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

  /** The props of the row that holds the note: out of reach while it leaves, and gone once it has faded out. */
  const rowProps = {
    ref: row,
    className: "composer-note",
    "data-leaving": !noted || undefined,
    inert: !noted,
    onAnimationEnd: (event: { target: EventTarget; currentTarget: EventTarget }) => {
      if (!noted && event.target === event.currentTarget) setLeaving(false);
    },
  };
  return { noted, shown, leaving: !noted && shown !== undefined, room, content, rowProps };
}
