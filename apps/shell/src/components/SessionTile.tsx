import { BackendMark } from "./BackendMark";
import { Archive, ChevronDown, ChevronRight, GitFork, LoaderCircle } from "lucide-react";
import {
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useCallback,
  useLayoutEffect,
  useRef,
} from "react";
import { t } from "../catalog";
import type { BackendInfo, Session } from "../protocol/core-api.gen";

import { type TileView, tileOf } from "../session/tile";
import { type Exit, type Presence, breatheOnce, usePresence } from "../theme/motion";
import { ContextRing } from "./ContextRing";
import { Icon } from "./Icon";
import { WantGlyph } from "./RailFold";
import { SessionRoot, type TileActions, useTileMenu } from "./TileMenu";
import "./SessionTile.css";

/** The shelf slides back the way it came, toward its tile by space-md, over motion-settle (RAIL.md, The shelf). */
const SLIDES_BACK: Exit = { motion: "arrive", from: "start", by: "--space-md", duration: "--motion-settle" };

/** The count fades out as its last tile beneath goes, as it faded in, over motion-quick: a mark (DESIGN.md, Motion). */
const COUNT_FADES: Exit = { motion: "fade", duration: "--motion-quick" };

/** Each host's backends, by host id, as `backend.list` gives them. */
export type Backends = Readonly<Record<string, readonly BackendInfo[]>>;

/** The open shelf, as the rail draws it beside its tile. `render` is given the element id the chevron controls. */
export interface OpenShelf {
  id: string;
  tone: "accent" | "caution";
  render: (domId: string) => ReactNode;
}

/** For the gallery: show a pointer or keyboard state on one tile without one, or on its count. */
export type ForcedTile = { id: string; state: "hover" | "focus" | "pressed"; part?: "count" };

/**
 * The tiles beneath a tile, as its count shows them (docs/design/RAIL.md, The count): how many, the tone of what they
 * want when any needs the user, whether they are collapsed, the element that holds them, and what choosing it does.
 */
export interface StartedCount {
  count: number;
  tone?: "accent" | "caution";
  /** The mark's accessible name, as a collapsed heading's mark has it. */
  want?: string;
  folded: boolean;
  controls: string;
  onToggle: () => void;
}

/**
 * A session's tile (docs/design/RAIL.md, A tile): two lines with no box. Line one is the backend's icon, the title
 * and the state's mark; line two the context ring, under the icon, then a phrase and the cost. `tileOf` decides
 * what each shows; this only lays it out. The mark has the trailing edge to itself, one square on line one.
 */
export function SessionTile({
  session,
  backends,
  active,
  force,
  onSelect,
  shelf,
  onChevron,
  actions,
  initialMenu,
  initialDraft,
  forking,
  started,
  forceCount,
}: {
  session: Session;
  /** What its menu can do, as the sessions page's row takes them. */
  actions: TileActions;
  backends?: Backends;
  active: boolean;
  force?: ForcedTile["state"];
  onSelect: (id: string) => void;
  /** Its shelf is open: the shelf's tone, which the chevron and the want take, and the shelf's element id. */
  shelf?: { tone: "accent" | "caution"; domId: string };
  onChevron?: (id: string) => void;
  /** For the gallery: the tile's menu shown open, "move" with Move to section's submenu open too, and the title being edited with this text. */
  initialMenu?: boolean | "move";
  initialDraft?: string;
  /** A fork of this session is on its way: it says so in place of its state. */
  forking?: boolean;
  /** The tiles beneath this one, which its count shows and collapses (FLOW-ORGANIZE-SESSIONS-R43); none, no count. */
  started?: StartedCount;
  /** For the gallery: a pointer or keyboard state on its count rather than on the tile. */
  forceCount?: ForcedTile["state"];
}) {
  const view = tileOf(session, backends, { forking, active });
  const needsYou = view.mark === "needsYou";
  const { root, editing, rootHandlers, titleField, moreAndMenu } = useTileMenu({
    session,
    title: view.title,
    actions,
    beforeChevron: needsYou,
    initialMenu,
    initialDraft,
  });
  // A session that comes to need the user: its chevron breathes once where it is, through the motion module's cue
  // (DESIGN.md, Motion: status never moves a tile). Only a change into needing the user does; a tile first drawn
  // needing the user shows it at once. The cue is the module's to play, so the rail re-sorting the tile, or the chevron
  // drawn afresh when the tile is made active, never plays it again.
  const chevronButton = useRef<HTMLButtonElement>(null);
  const markSlot = useRef<HTMLSpanElement>(null);
  const lastMark = useRef(view.mark);
  useLayoutEffect(() => {
    const changed = lastMark.current !== view.mark;
    lastMark.current = view.mark;
    if (!changed || !needsYou) return;
    const chevron = chevronButton.current?.firstElementChild ?? markSlot.current?.querySelector(".session-chevron");
    if (chevron) breatheOnce(chevron);
  });
  // The chevron is the shelf's handle on every tile but the active one, whose requests the transcript answers
  // (FLOW-APPROVE-PERMISSION-R26); there it stays a mark that names the want.
  const handle = needsYou && !active;
  const tone = shelf?.tone ?? view.tone;
  // The count stays drawn while it fades out after its last tile beneath goes (DESIGN.md, Motion: Exit), and fades in
  // when a tile first has tiles beneath it; a tile first drawn with them shows its count at once.
  const count = usePresence(started, COUNT_FADES);
  const countArrives = useRef(started === undefined);
  if (started === undefined && count.shown === undefined) countArrives.current = true;
  const counted = count.shown;
  // The count's mark shows only while the tiles beneath are collapsed and one of them needs the user.
  const countMark = counted !== undefined && counted.folded && counted.tone !== undefined;
  return (
    <>
      {/* The tile makes its session active; the chevron, laid over its trailing square, opens its shelf. */}
      <SessionRoot
        ref={root}
        editing={editing}
        className="session"
        data-force={force}
        data-needs-you={needsYou || undefined}
        // Line two leaves room for the count laid over its trailing side: its figure's digits and, when shown, its mark.
        data-started={counted !== undefined || undefined}
        data-started-mark={countMark || undefined}
        style={counted !== undefined ? ({ "--started-digits": String(counted.count).length } as CSSProperties) : undefined}
        aria-current={active || undefined}
        onClick={() => onSelect(session.id)}
        {...rootHandlers}
      >
        <span className="session-backend" role="img" aria-label={view.backend}>
          <BackendMark backend={session.backend} />
        </span>
        {editing ? (
          titleField
        ) : (
          <span className="session-title" data-muted={view.titleMuted || undefined} data-unseen={view.titleUnseen || undefined}>
            {view.title}
          </span>
        )}
        {/* Heard, not shown: an unseen session is told, as its heavier title tells the eye. */}
        {!editing && view.titleUnseen && <span className="heard-only">{t("rail.tile.unseenStatus")}</span>}
        <span ref={markSlot} className="session-mark">
          {!handle && <Mark view={view} />}
        </span>
        {/* Always there: empty, and saying so, until the backend reports (LAY-SHELL, Tiles). */}
        <span className="session-ring">
          <ContextRing used={view.ring} size="ring-sm" />
        </span>
        <span className="session-detail">
          {/* On the active tile a want is named by its chevron mark, so it isn't read twice. */}
          {view.phrase && (
            <span className="session-phrase" data-tone={needsYou ? tone : undefined} aria-hidden={(needsYou && !handle) || undefined}>
              {view.phrase}
            </span>
          )}
          {view.phrase && view.cost && " · "}
          {view.cost}
        </span>
      </SessionRoot>
      {moreAndMenu}
      {/* A fork on its way is announced from here: a control's children are not a live region, so this sits beside the
          tile's button, mounted empty so its words arriving are heard. The words stay on line two for the eye. */}
      <span className="heard-only" role="status">
        {forking && view.phrase === t("rail.tile.forkingProgress") ? view.phrase : ""}
      </span>
      {counted !== undefined && <Count started={counted} presence={count} arrives={countArrives.current} force={forceCount} />}
      {handle && (
        <button
          ref={chevronButton}
          type="button"
          className="session-chevron-button"
          data-tone={tone}
          aria-label={t("rail.shelf.nameLabel", { title: view.title })}
          aria-haspopup="dialog"
          aria-expanded={shelf !== undefined}
          aria-controls={shelf?.domId}
          onClick={() => onChevron?.(session.id)}
        >
          <Icon icon={ChevronRight} size="icon-sm" />
        </button>
      )}
    </>
  );
}

/**
 * A tile's place in the list and, while its shelf is open, the shelf beside it. The open tile names the anchor the
 * shelf is placed by, and tells the shelf where the two join, so they read as one shape (docs/design/RAIL.md, The
 * shelf: One shape).
 */
export function TileItem({
  id,
  shelf,
  onClose: close,
  children,
}: {
  id: string;
  shelf?: OpenShelf;
  onClose?: (id: string) => void;
  children: (shelfDomId: string) => ReactNode;
}) {
  const onClose = () => close?.(id);
  const item = useRef<HTMLLIElement>(null);
  const domId = useId();
  const open = shelf !== undefined;
  // The shelf and its tone while open, and the last of them while it slides back after closing, through the motion
  // module's presence (docs/design/RAIL.md, The shelf: Motion). The shelf takes its edge from this tile's tone, so the
  // tone stays until it has gone; the layer stays too, so the shelf keeps its element, and the join measured on it.
  const presence = usePresence(shelf && { node: shelf.render(domId), tone: shelf.tone }, SLIDES_BACK);
  const drawn = presence.shown;
  // Presence plays on the shelf itself, never its layer, whose movement would take the shelf off its anchor.
  const layerRef = useCallback((layer: HTMLDivElement | null) => presence.ref((layer?.firstElementChild as HTMLElement | null) ?? null), [presence.ref]);
  useLayoutEffect(() => {
    const li = item.current;
    const layer = li?.querySelector<HTMLElement>(".shelf");
    if (!li || !layer) return;
    // Measured, not designed: where the tile meets the shelf, which moves as the rail scrolls or the shelf rises.
    const place = () => {
      const tile = li.getBoundingClientRect();
      const box = layer.getBoundingClientRect();
      const top = tile.top - box.top;
      layer.style.setProperty("--shelf-join-top", `${top}px`);
      layer.style.setProperty("--shelf-join-height", `${tile.height}px`);
      layer.toggleAttribute("data-risen", top > 0.5);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(li);
    observer.observe(layer);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [open]);
  // Whether keyboard focus is in the shelf, kept as focus moves, since a shelf that goes at once takes its focus
  // with it. Focus that goes nowhere (the window loses it, or the element holding it goes) leaves this as it was.
  const focusInShelf = useRef(false);
  const inShelf = (target: EventTarget | null) => target instanceof Node && (item.current?.querySelector(".shelf-layer")?.contains(target) ?? false);
  // Opening moves focus to the shelf itself, not to an answer (FLOW-APPROVE-PERMISSION-R05). Closing with focus in it
  // puts focus on the chevron, or on the tile once nothing is pending and the chevron is gone (R06, R08).
  useLayoutEffect(() => {
    const li = item.current;
    if (!li) return;
    if (open) {
      li.querySelector<HTMLElement>(".shelf-layer > .shelf:not([inert])")?.focus();
      return;
    }
    if (!focusInShelf.current) return;
    focusInShelf.current = false;
    (li.querySelector<HTMLElement>(".session-chevron-button") ?? li.querySelector<HTMLElement>(".session"))?.focus();
  }, [open]);
  // A choice outside the shelf and its tile closes it, and leaves focus where the user put it (R07).
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || item.current?.contains(event.target)) return;
      // Focus is the user's to place, or to leave, with this press: closing gives none back (R07). A press that takes
      // no focus, such as on a scrollbar, leaves it to fall from the shelf as it goes.
      focusInShelf.current = false;
      close?.(id);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open, id, close]);
  const focusIn = (event: FocusEvent) => {
    focusInShelf.current = inShelf(event.target);
  };
  const focusOut = (event: FocusEvent) => {
    const to = event.relatedTarget;
    if (to === null) return;
    focusInShelf.current = inShelf(to);
    // Focus left the shelf and its tile for somewhere else in the window (R07).
    if (open && to instanceof Node && !item.current?.contains(to)) onClose();
  };
  // Escape in the shelf or on its chevron closes it (R06).
  const keyDown = (event: KeyboardEvent) => {
    if (!open || event.key !== "Escape") return;
    const target = event.target as Element;
    if (!inShelf(target) && !target.classList.contains("session-chevron-button")) return;
    event.preventDefault();
    onClose();
  };
  const layer = drawn?.node;
  // Each tile names its own anchor, so a shelf sliding back stays by its tile while another tile's opens.
  const anchor = `--tile-${domId.replace(/[^\w-]/g, "")}`;
  return (
    <li
      ref={item}
      className="session-item"
      data-slide={`session:${id}`}
      data-shelf={open || undefined}
      data-tone={drawn?.tone}
      style={layer !== undefined ? ({ anchorName: anchor } as CSSProperties) : undefined}
      // A slide's transform would take the shelf off its anchor, so the tile that holds one slides by its offset.
      data-slide-top={layer !== undefined || undefined}
      // The rail finds a tile by its session, to move focus when one leaves.
      data-session-id={id}
      onFocus={focusIn}
      onBlur={focusOut}
      onKeyDown={keyDown}
    >
      {children(domId)}
      {/* One layer, open or closing, so the shelf keeps its element, and its measured join, as it slides back. */}
      {layer !== undefined && (
        <div ref={layerRef} className="shelf-layer" style={{ positionAnchor: anchor } as CSSProperties}>
          {layer}
        </div>
      )}
    </li>
  );
}

/**
 * The count of the tiles beneath a tile, at line two's trailing side (docs/design/RAIL.md, The count): a control laid
 * over the tile, as More and the chevron are, since one control can't sit in another. Choosing it collapses or expands
 * them (FLOW-ORGANIZE-SESSIONS-R43). Its name says the figure it shows and what it counts, led by the want's name while
 * its mark shows, and it reports whether they are expanded.
 */
function Count({ started, presence, arrives, force }: { started: StartedCount; presence: Presence<StartedCount>; arrives: boolean; force?: ForcedTile["state"] }) {
  const id = useId();
  const mark = `${id}-mark`;
  const label = `${id}-label`;
  const shown = started.folded && started.tone !== undefined;
  return (
    <button
      ref={presence.ref}
      type="button"
      className={arrives ? "session-count motion-fade" : "session-count"}
      data-force={force}
      aria-expanded={!started.folded}
      aria-controls={started.controls}
      aria-labelledby={shown ? `${mark} ${label}` : label}
      onClick={started.onToggle}
    >
      <WantGlyph id={mark} tone={started.tone} hidden={!started.folded} label={started.want} />
      <span className="session-count-fork">
        <Icon icon={GitFork} size="icon-xs" />
      </span>
      <span className="session-count-figure">{started.count}</span>
      <span className="session-count-chevron">
        <Icon icon={ChevronDown} size="icon-sm" />
      </span>
      <span id={label} hidden>
        {t("rail.tile.startedCountLabel", { count: started.count })}
      </span>
    </button>
  );
}

/** The state's mark, named where line two doesn't already name it. */
export function Mark({ view }: { view: TileView }) {
  switch (view.mark) {
    case "starting":
      return (
        <span className="session-arc" data-tone={view.tone} aria-hidden="true">
          <Icon icon={LoaderCircle} size="icon-xs" />
        </span>
      );
    case "working":
      // It breathes for as long as the session works (DESIGN.md, Motion: a working session's glyph).
      return <span className="glyph session-glyph" data-tone={view.tone} data-breath="loop" role="img" aria-label={view.markLabel} />;
    case "needsYou":
      // The active tile's: a mark, not a control, since the transcript answers its requests.
      return (
        <span className="session-chevron" data-tone={view.tone} role="img" aria-label={view.markLabel}>
          <Icon icon={ChevronRight} size="icon-sm" />
        </span>
      );
    // Line two names these, so their marks are hidden from assistive technology.
    case "disconnected":
    case "error":
      return <span className="glyph session-glyph" data-tone={view.tone} aria-hidden="true" />;
    // Line two says the state; the archive mark is named, since nothing else says the session is archived.
    case "archived":
      return (
        <span className="session-archived" role="img" aria-label={view.markLabel}>
          <Icon icon={Archive} size="icon-xs" />
        </span>
      );
    default:
      return null;
  }
}
