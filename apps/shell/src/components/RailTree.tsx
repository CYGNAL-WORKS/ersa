import { Children, type CSSProperties, type ReactNode, type Ref, useEffect, useId, isValidElement, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Ellipsis, Pin, Plus, ShieldAlert } from "lucide-react";
import { t } from "../catalog";
import type { ProjectsView, SessionsView } from "../core/connection";
import type { Project, Section, Session, Workspace } from "../protocol/core-api.gen";
import type { Sending } from "../session/follow";
import { type ArrangeProblem, DEFAULT_ARRANGEMENT, type GroupBy, type Show, type SortBy } from "../session/arrangement";
import type { Moving, SectionsView } from "../session/sections";
import { type Collapsed, type DateKey, collapsedOf, sortValueOf, treeOf } from "../session/tree";
import { ErrorBoundary } from "./ErrorBoundary";
import { BeforeCommit, type Exit, type Place, Presence, arrive, placesOf, rearrange, usePresence, useSizeEase } from "../theme/motion";
import { Fold, WantGlyph } from "./RailFold";
import { Icon, IconButton } from "./Icon";
import { MenuButton } from "./MenuButton";
import { type Backends, type ForcedTile, type OpenShelf, SessionTile, type StartedCount, TileItem } from "./SessionTile";
import { type TileActions, type TileHandlers, tileActions } from "./TileMenu";
import { besideGone, useFocusRestore } from "./useFocusRestore";
import { type TitleFieldProps, useTitleDraft } from "./SessionTitle";
import { TrustQuestion } from "./TrustQuestion";
import "./RailTree.css";
import "./Tip.css";

/** What the window does for a section heading's More menu, and how those changes stand, by section id. */
export interface SectionHandlers {
  /** Renames a section in Core; resolves true once Core has. */
  onRename?: (id: string, name: string) => Promise<boolean>;
  renaming?: Readonly<Record<string, Sending>>;
  /** Editing a name starts or ends: its earlier refusal goes. */
  onRenameReset?: (id: string) => void;
  /** Deletes a section, asking nothing (FLOW-ORGANIZE-SESSIONS-R05). */
  onDelete?: (id: string) => void;
  removing?: Readonly<Record<string, Sending>>;
}

/**
 * A new section's heading, shown with its name field (FLOW-ORGANIZE-SESSIONS, steps 3 and 5), and what naming it does.
 */
export interface NewSectionDraft {
  /** The session that moves into the section once it is named; none when it came from the arrange menu. */
  for?: string;
  /** The section on its way to Core, or why Core refused its name. */
  creating?: Sending;
  /** Makes the section; resolves with the section Core answers with, or undefined once Core refused the name. */
  onName: (name: string) => Promise<Section | undefined>;
  /** Typing again: an earlier refusal goes. */
  onReset: () => void;
  /** Escape, Enter on a blank name, or leaving the field: nothing is made. */
  onCancel: () => void;
  /** What the menu gave focus back to as New section was chosen, which takes it again when nothing is made. */
  opener?: HTMLElement;
  /** For the gallery: the name typed, the field taking no focus. */
  initialDraft?: string;
}

interface RailTreeProps extends TileHandlers {
  projects: ProjectsView;
  sessions: SessionsView;
  /** Every known workspace, by id: a session sits under its workspace's project. */
  workspaces: Readonly<Record<string, Pick<Workspace, "project_id">>>;
  /** Why a project's workspaces could not be read, by project id. */
  workspaceErrors?: Readonly<Record<string, string>>;
  /** Some project's workspaces are still being read: a session not yet placed waits, rather than sit at the end. */
  placing?: boolean;
  /** The projects are being read again for a workspace no read had listed: a new session in one waits for the answer. */
  reading?: boolean;
  activeId?: string;
  onSelect: (id: string) => void;
  /** Opens the new-session screen for the project; nothing is created until its first message (FLOW-NEW-SESSION-R03). */
  onNewSession?: (project: Project) => void;
  /** Changes whether the user trusts the project. Trusting asks first, saying what trust lets run; withdrawing trust does not. */
  onSetTrust?: (project: Project, trusted: boolean) => void;
  /** Trust being changed, by project id, and why it could not be. */
  trusting?: Readonly<Record<string, Sending>>;
  /** The projects whose trust the user withdrew in Ersa, which Claude Code may still trust (FLOW-NEW-SESSION-R40). */
  backendTrusts?: readonly string[];
  /** The local machine's host id: a project on any other host is named with its host. */
  localHost?: string;
  /** Each host's name, by id; a host not listed is named by its id. */
  hostNames?: Readonly<Record<string, string>>;
  /** Each host's backends, to name a tile's backend by its own name; until they are read, it is named by its id. */
  backends?: Backends;
  /** The open shelf: its session, its tone, and the shelf itself, which is drawn beside that session's tile. */
  shelf?: OpenShelf;
  /** The user chose a tile's chevron (FLOW-APPROVE-PERMISSION-R01). */
  onChevron?: (id: string) => void;
  /** The user closed a session's shelf: Escape, or a choice or focus outside it and its tile (R06, R07). */
  onCloseShelf?: (id: string) => void;
  /** How the rail groups and sorts and which sessions it shows (FLOW-ORGANIZE-SESSIONS); by project, by date created, showing active ones, unless given. */
  groupBy?: GroupBy;
  sortBy?: SortBy;
  show?: Show;
  /** Now, whose local date the date groups count from. */
  now?: Date;
  /** The user's sections, as Core lists them, the groups while grouping by section; and what their headings do. */
  sections?: SectionsView;
  sectionHandlers?: SectionHandlers;
  /** A new section's heading, while it is shown. */
  newSection?: NewSectionDraft;
  /** For the gallery: a section's More menu open, and a section's name being edited. */
  initialSectionMenu?: string;
  initialSectionDraft?: { id: string; draft: string };
  /** The groups the user collapsed in the grouping in use, by key (LAY-SHELL, Collapsing); every other one is expanded. */
  collapsed?: ReadonlySet<string>;
  /** The user collapsed or expanded a group's heading, named by its key. */
  onToggle?: (key: string) => void;
  /** The sessions whose tiles have the tiles beneath them collapsed, in every grouping (FLOW-ORGANIZE-SESSIONS-R44). */
  collapsedStarted?: ReadonlySet<string>;
  /** The user chose a tile's count, collapsing or expanding the tiles beneath it (R43). */
  onToggleStarted?: (id: string) => void;
  /** The arrangement could not be read, so the rail shows the defaults, or a change to it could not be saved, so it was undone (R15). */
  arrangeProblem?: ArrangeProblem;
  /** For the gallery: a pointer or keyboard state on one tile, its count (`part: "count"`) or one heading, the menu open, the trust question asked. */
  force?: ForcedTile;
  forceHeading?: { id: string; state: "hover" | "focus" | "pressed" };
  initialMenu?: string;
  initialAsking?: string;
  /** For the gallery: the session whose tile menu is open, with Move to section's submenu open too for `initialMoveMenu`, and a tile's title being edited. */
  initialTileMenu?: string;
  initialMoveMenu?: string;
  initialTileDraft?: { id: string; draft: string };
}

/** The Pinned group's key in `collapsed` (PROTO-CORE-API, Settings); every other group's is its `Group.key`. */
export const PINNED_KEY = "pinned";

/** A heading's mark for the slide when the rail regroups: apart from the tiles' `session:` marks. */
const headingSlide = (key: string) => `heading:${key}`;

/**
 * The rail's tree (LAY-SHELL, The rail): the Pinned group, absent while nothing pinned is shown, then each project's
 * heading with its sessions beneath it, and their notes.
 */
export function RailTree(props: RailTreeProps) {
  const { projects, sessions, workspaces, placing, reading, activeId, onSelect, backends, force, shelf, onChevron, onCloseShelf } = props;
  const { archiving, moving, initialTileMenu, initialTileDraft, arrangeProblem } = props;
  const root = useRef<HTMLElement>(null);
  // The one place focus is given back as the rail redraws (useFocusRestore); New session when no tile is left.
  const focus = useFocusRestore(root, (section) => section.closest(".rail")?.querySelector<HTMLElement>(".rail-new-session"));
  // The moves on their way, as last drawn: a restore asked for earlier reads them as they are now.
  const movingNow = useRef(moving);
  movingNow.current = moving;
  // A pin or move chosen with focus in the rail: the tile is drawn afresh in its new group, so the focus its menu gave
  // back is lost. Once Core has it, focus goes to the tile in its new place or, when that group is collapsed, to the
  // group's heading (docs/design/RAIL.md, Menus). One at a time: while it is saved, Pin, Unpin and Move to section
  // are unavailable on every tile. When Core refused it nothing moved, and focus lost with a new section's field goes
  // to the tile where it is.
  const followTile = (id: string) =>
    focus.restore((el) => {
      if (movingNow.current?.[id]?.state === "sending") return "wait";
      const item = [...el.querySelectorAll<HTMLElement>("[data-session-id]")].find((tile) => tile.dataset.sessionId === id);
      return item && tileFocus(item, ".session");
    });
  // A new session's tile, a fork's included, slides in at its place while the others make room (DESIGN.md, Motion). New
  // means listed for the first time since Ersa started: the first listing draws every tile in place, and a listing
  // read again after a reconnect, an unarchived session or a pinned one bring nothing new. A new session still waiting
  // to be placed under its project slides in once it is drawn.
  const seen = useRef<Set<string>>(undefined);
  const arriving = useRef(new Set<string>());
  // The group headings drawn in the commit before: a project's heading comes with its first tile, and slides in with it
  // (LAY-SHELL, Projects; DESIGN.md: nothing pops in).
  const headingsDrawn = useRef(new Set<string>());
  useLayoutEffect(() => {
    const el = root.current;
    const drawnBefore = headingsDrawn.current;
    headingsDrawn.current = new Set([...(el?.querySelectorAll<HTMLElement>(".rail-heading[data-slide]") ?? [])].map((h) => h.dataset.slide ?? ""));
    if (sessions.state !== "ready" || !el) return;
    const ids = sessions.sessions.map((s) => s.id);
    const known = seen.current;
    seen.current = new Set([...(known ?? []), ...ids]);
    // An archived one has no tile to slide in, so it never arrives; unarchived later, it is not new.
    if (known) for (const s of sessions.sessions) if (!known.has(s.id) && !s.archived) arriving.current.add(s.id);
    // One that left the listing before it was drawn no longer arrives.
    for (const id of arriving.current) if (!ids.includes(id)) arriving.current.delete(id);
    const items = [...el.querySelectorAll<HTMLElement>("[data-session-id]")].filter((item) => arriving.current.has(item.dataset.sessionId ?? ""));
    if (items.length === 0) return;
    for (const item of items) arriving.current.delete(item.dataset.sessionId ?? "");
    const headings = new Set(
      items.flatMap((item) => item.closest(".rail-project")?.querySelector<HTMLElement>(":scope > .rail-heading[data-slide]") ?? []).filter((h) => !drawnBefore.has(h.dataset.slide ?? "")),
    );
    arrive(el, [...headings, ...items]);
  });
  // Only a choice made with focus in the rail (in the tile's menu, or a new section's field) has focus to give back.
  const inRail = () => root.current?.contains(document.activeElement) ?? false;
  const noteFocus = (id: string) => {
    if (inRail()) followTile(id);
  };
  const actionsOf = (s: Session): TileActions => {
    const { pin, move, detach, ...actions } = tileActions(s, props);
    return {
      ...actions,
      // Detach moves the tile as Pin does, and focus follows it to its own place (docs/design/RAIL.md, The count).
      detach: detach && {
        ...detach,
        onChoose: () => {
          noteFocus(s.id);
          detach.onChoose();
        },
      },
      pin: pin && {
        ...pin,
        onChoose: () => {
          noteFocus(s.id);
          pin.onChoose();
        },
      },
      move: move && {
        ...move,
        onChoose: (sectionId) => {
          noteFocus(s.id);
          move.onChoose(sectionId);
        },
      },
    };
  };
  // A new section's name: once Core has made it, focus goes from the field to the new heading or, when a session
  // moves into it, follows the session's tile (RAIL.md, Menus).
  const newSection = props.newSection && {
    ...props.newSection,
    onName: async (name: string) => {
      const draft = props.newSection;
      // Whether focus is in the rail is taken before the answer, while the field still has it; the move is noted once
      // Core has made the section, as the move starts.
      const focused = inRail();
      const section = await draft?.onName(name);
      if (section && draft?.for !== undefined) {
        if (focused) followTile(draft.for);
      } else if (section) focus.restore((el) => headingToggle(el, section.id) ?? "wait");
      return section;
    },
  };
  const { groupBy = DEFAULT_ARRANGEMENT.groupBy, sortBy = DEFAULT_ARRANGEMENT.sortBy, show = DEFAULT_ARRANGEMENT.show, now = new Date() } = props;
  // The rail rearranges when the grouping or filter changes, when the day turns while grouped by date, when Core has a
  // session's pin, or when what the sort reads of a session differs from the listing before, as it does when the
  // user chooses another sort or a turn ends while sorted by last activity (FLOW-ORGANIZE-SESSIONS, step 4;
  // DESIGN.md, Motion); a tile's state is no part of it (FLOW-ORGANIZE-SESSIONS-R31). Then each tile and heading slides from where it sat
  // just before this commit, and what the commit takes away fades out there. Only what this commit takes away: one
  // that went earlier, as a tile archived while a pin saves, is long gone and stays gone.
  // Grouped by section, a section made or deleted rearranges too: its heading fades in or out as the others slide.
  const sectionList = props.sections?.state === "ready" ? props.sections.sections : [];
  // So does a new section's heading as it is shown and as it goes.
  const arranged = `${groupBy}/${show}/${groupBy === "date" ? now.toDateString() : ""}/${groupBy === "section" ? sectionList.map((x) => x.id).join() : ""}/${newSection ? "new" : ""}`;
  const lastArranged = useRef(arranged);
  const listed = projects.state === "ready" ? projects.projects : [];
  const all = sessions.state === "ready" ? sessions.sessions : [];
  // Grouped by section with the sections not read, every session sits under no heading, as with the projects.
  const sectionsLost = groupBy === "section" && props.sections?.state === "error";
  const unread = new Set(Object.keys(props.workspaceErrors ?? {}));
  const tree = treeOf(listed, workspaces, all, { groupBy: sectionsLost ? "none" : groupBy, sortBy, show, now, sections: sectionList, unread });
  // The tile each session sits beneath, when it sits beneath one: a session that comes to sit beneath a tile, or leaves
  // one, slides there as a pinned one does. One archived or unarchived rearranges too: where Show takes its tile away,
  // the tile fades out where it sat as the tiles below slide up (DESIGN.md: nothing pops in).
  const under = new Map([...tree.beneath].flatMap(([top, list]) => list.map((s) => [s.id, top] as const)));
  const placings =
    sessions.state === "ready" ? new Map(sessions.sessions.map((s) => [s.id, `${s.pinned}/${s.archived}/${s.section_id}/${under.get(s.id) ?? ""}/${sortValueOf(s, sortBy)}`])) : undefined;
  const lastPlacings = useRef(placings);
  const werePlaced = lastPlacings.current;
  lastPlacings.current = placings;
  // Kept until the commit's layout effect uses it, so a render React throws away does not lose it.
  const rearranging = useRef(false);
  if (lastArranged.current !== arranged) {
    lastArranged.current = arranged;
    rearranging.current = true;
  } else if (werePlaced && placings && [...placings].some(([id, placing]) => werePlaced.has(id) && werePlaced.get(id) !== placing)) {
    rearranging.current = true;
  }
  // A session waiting to move into a new section moves one change at a time too: while another is on its way, the
  // field reads busy and Enter waits.
  const newSectionSaving = newSection?.for !== undefined && Object.values(moving ?? {}).some((m) => m.state === "sending");
  const draftHeading = newSection && <NewSectionHeading key="new-section" draft={newSection} saving={newSectionSaving} />;
  // A section deleted from its heading's menu: the menu gave focus back to the heading's More, which goes with the
  // heading, so once it has gone focus moves to the heading after it as drawn before, else the one before, else New
  // session (FLOW-ORGANIZE-SESSIONS-R33). Refused, the heading stays, and so does focus.
  const keys = tree.groups.map((g) => g.key);
  const removingNow = useRef(props.sectionHandlers?.removing);
  removingNow.current = props.sectionHandlers?.removing;
  const deleted = (key: string) => {
    // Only a choice made with focus in the rail or in the heading's menu has focus to give back.
    const was = document.activeElement;
    if (!was || !(root.current?.contains(was) || was.closest("[role=menu]"))) return;
    const order = keys;
    focus.restore((el) => {
      const removing = removingNow.current?.[key];
      if (removing?.state === "failed") return undefined;
      if (removing !== undefined || headingToggle(el, key)) return "wait";
      // The tiles' rule, over the headings: a heading is never folded away, so each drawn is open.
      const to = besideGone(order, key, order.filter((k) => headingToggle(el, k)));
      return to === undefined ? el.closest(".rail")?.querySelector<HTMLElement>(".rail-new-session") : headingToggle(el, to);
    });
  };
  // Grouped by project, a session waits to be placed while the projects or their workspaces are still being read,
  // so it does not sit at the end and then move. When the projects could not be read, every session sits at the
  // end. Grouped otherwise, no session waits on its project.
  const looseShown = groupBy !== "project" || projects.state === "error" || (projects.state === "ready" && !placing);
  // Nothing the filter shows (FLOW-ORGANIZE-SESSIONS, Nothing to show; LAY-SHELL, Loading, empty and failed). Showing
  // active with no sessions at all, the projects' own note says enough when there are none. None is drawn while the
  // projects load, so no note sits beneath Loading and then jumps up.
  const nothing = sessions.state === "ready" && tree.pinned.length === 0 && tree.groups.every((g) => g.sessions.length === 0) && tree.loose.length === 0;
  const blank = projects.state === "ready" && listed.length > 0 && tree.groups.length === 0;
  const noneShown =
    !nothing || projects.state === "loading"
      ? undefined
      : show === "archived"
        ? t("rail.tree.noArchivedEmpty")
        : show === "active" && (all.length > 0 || blank)
          ? t("rail.tree.noActiveEmpty")
          : show === "all"
            ? t("rail.tree.noSessionsEmpty")
            : undefined;
  // A new session whose workspace is being read waits too, so it slides in once, at its place. Tiles already drawn stay.
  const isNew = (s: Session) => seen.current !== undefined && (!seen.current.has(s.id) || arriving.current.has(s.id));
  const loose = tree.loose.filter((s) => !(reading && workspaces[s.workspace_id] === undefined && isNew(s)));
  // The Pinned group's tiles' element, which its heading's toggle says it controls.
  const pinnedTiles = useId();
  // A group's tiles, and those beneath them: what its heading holds, counts and folds away.
  const held = (tops: readonly Session[]) => tops.flatMap((s) => [s, ...(tree.beneath.get(s.id) ?? [])]);
  // Whether a group is collapsed, and how its heading turns it.
  const folded = (key: string, tops: readonly Session[]) => {
    const closed = props.collapsed?.has(key) ?? false;
    const toggle = () => {
      // A shelf whose tile is folded away closes with it.
      if (!closed && shelf && held(tops).some((s) => s.id === shelf.id)) onCloseShelf?.(shelf.id);
      props.onToggle?.(key);
    };
    return { folded: closed, toggle };
  };
  // The tiles beneath a tile: whether they are collapsed, the element they sit in, and what choosing its count does
  // (FLOW-ORGANIZE-SESSIONS-R43). Expanded unless the user collapsed them (R44).
  const startedIds = useId();
  const startedOf = (s: Session): StartedCount | undefined => {
    const list = tree.beneath.get(s.id);
    if (!list) return undefined;
    const closed = props.collapsedStarted?.has(s.id) ?? false;
    return {
      ...collapsedOf(list),
      folded: closed,
      controls: `${startedIds}-${s.id}`,
      onToggle: () => {
        // A shelf whose tile is folded away closes with it, as with a heading.
        if (!closed && shelf && list.some((x) => x.id === shelf.id)) onCloseShelf?.(shelf.id);
        props.onToggleStarted?.(s.id);
      },
    };
  };
  const tile = (s: Session) => {
    const open = shelf?.id === s.id ? shelf : undefined;
    const forced = force?.id === s.id ? force : undefined;
    return (
      <TileItem key={s.id} id={s.id} shelf={open} onClose={onCloseShelf}>
        {(shelfDomId) => (
          <>
          {/* A tile that fails to draw takes only itself down; a new listing of the session tries again. */}
          <ErrorBoundary what={t("rail.tile.boundaryName")} resetKey={JSON.stringify(s)}>
            <SessionTile
              session={s}
              backends={backends}
              active={s.id === activeId}
              force={forced?.part === undefined ? forced?.state : undefined}
              forceCount={forced?.part === "count" ? forced.state : undefined}
              started={startedOf(s)}
              onSelect={onSelect}
              shelf={open && { tone: open.tone, domId: shelfDomId }}
              onChevron={onChevron}
              actions={actionsOf(s)}
              forking={props.forking?.[s.id]?.state === "sending"}
              initialMenu={props.initialMoveMenu === s.id ? "move" : initialTileMenu === s.id}
              initialDraft={initialTileDraft?.id === s.id ? initialTileDraft.draft : undefined}
            />
          </ErrorBoundary>
          <Refusals session={s} moving={moving} marking={props.marking} archiving={archiving} forking={props.forking} />
          </>
        )}
      </TileItem>
    );
  };
  // Each tile, followed by the tiles beneath it, inset, in a frame that slides closed and open as its count collapses
  // and expands them (FLOW-ORGANIZE-SESSIONS-R40, R43); folded away, they take no focus and are not read.
  const tiles = (shown: readonly Session[]) => (
    <ul className="rail-tiles" ref={movesInPlace}>
      {shown.flatMap((s) => {
        const started = startedOf(s);
        const list = tree.beneath.get(s.id);
        if (!started || !list) return [tile(s)];
        return [
          tile(s),
          <Fold as="li" key={`started:${s.id}`} id={started.controls} className="rail-started" folded={started.folded} inert={started.folded || undefined}>
            <ul className="rail-tiles rail-started-tiles" ref={movesInPlace}>
              {list.map(tile)}
            </ul>
          </Fold>,
        ];
      })}
    </ul>
  );
  // The Pinned group leads the rail, and is absent while nothing pinned is shown (LAY-SHELL, Groups).
  const pinned = folded(PINNED_KEY, tree.pinned);
  const pinnedEmpty = tree.pinned.length === 0;
  // After the Pinned group's ease, which React runs first, so its height is still the one it had when the rail is
  // measured, and what lies below it slides only as far as the ease moves it.
  const before = useRef<Map<string, Place>>(undefined);
  const measure = rearranging.current;
  const takePlaces = () => {
    if (measure && root.current) before.current = placesOf(root.current);
  };
  useLayoutEffect(() => {
    const from = before.current;
    before.current = undefined;
    if (!rearranging.current) return;
    rearranging.current = false;
    if (from && root.current) rearrange(root.current, from);
  });
  return (
    // Where every marked element sits just before React changes the page, when this commit rearranges the rail, for
    // the layout effect above.
    <BeforeCommit take={takePlaces}>
      <section ref={root} className="rail-tree" aria-label={t("rail.tree.label")} {...focus.handlers}>
        {projects.state === "loading" && <p className="rail-note">{t("rail.tree.loadingProgress")}</p>}
        {projects.state === "error" && <Problem lead={t("rail.tree.projectsError")} reason={projects.message} />}
        {sessions.state === "error" && <Problem lead={t("rail.tree.sessionsError")} reason={sessions.message} />}
        {sectionsLost && props.sections?.state === "error" && <Problem lead={t("rail.tree.sectionsError")} reason={props.sections.message} />}
        {projects.state === "ready" && listed.length === 0 && (
          <p className="rail-note">
            {t("rail.tree.noProjectsEmpty")}
            <span className="rail-note-detail">{t("rail.tree.noProjectsHint")}</span>
          </p>
        )}
        {/* Always drawn, empty and taking no room while there is nothing to say, so the note's room eases open and
            closed: the headings and tiles below move by the ease rather than jump (DESIGN.md: nothing pops in). */}
        <EasedNotes gap="below">
          {arrangeProblem && (
            <Problem
              key={`arrange:${arrangeProblem.kind}:${arrangeProblem.message}`}
              lead={arrangeProblem.kind === "read" ? t("rail.tree.arrangeReadError") : t("rail.tree.arrangeSaveError")}
              reason={arrangeProblem.message}
            />
          )}
        </EasedNotes>
        {/* Drawn once the sessions are read even with nothing in it, so the Pinned group's frame is there to open. */}
        {(sessions.state === "ready" || tree.groups.length > 0) && (
          <ul className="rail-projects">
            {/* Always drawn, so it can open and fade in as the first session is pinned and close and fade out as the
                last is unpinned (DESIGN.md: nothing pops in). Empty, it is closed, out of reach and not read. */}
            <Fold as="li" className="rail-pinned" folded={pinnedEmpty} inert={pinnedEmpty || undefined} aria-hidden={pinnedEmpty || undefined}>
              <div className="rail-project" data-collapsed={pinned.folded || undefined}>
                <div className="rail-heading" data-slide={headingSlide(PINNED_KEY)}>
                  <GroupToggle
                    folded={pinned.folded}
                    controls={pinnedTiles}
                    summary={collapsedOf(held(tree.pinned))}
                    toggle={pinned.toggle}
                    name={t("rail.group.pinnedHeading")}
                  >
                    <span className="rail-heading-pin">
                      <Icon icon={Pin} size="icon-sm" />
                    </span>
                  </GroupToggle>
                </div>
                <GroupTiles id={pinnedTiles} folded={pinned.folded}>
                  {tiles(tree.pinned)}
                </GroupTiles>
              </div>
            </Fold>
            {withNewSection(tree.groups, draftHeading, (group) => {
              const closed = folded(group.key, group.sessions);
              const drawn = group.sessions.length > 0 && tiles(group.sessions);
              const summary = collapsedOf(held(group.sessions));
              if (group.kind === "date" || group.kind === "no_section")
                return (
                  <PlainGroup
                    key={group.key}
                    name={group.kind === "date" ? t(DATE_NAMES[group.key]) : t("rail.group.noSectionHeading")}
                    slide={headingSlide(group.key)}
                    folded={closed.folded}
                    summary={summary}
                    toggle={closed.toggle}
                  >
                    {drawn}
                  </PlainGroup>
                );
              if (group.kind === "section")
                return (
                  <SectionGroup
                    key={group.key}
                    section={group.section}
                    {...props.sectionHandlers}
                    onDelete={(id) => {
                      deleted(id);
                      props.sectionHandlers?.onDelete?.(id);
                    }}
                    offline={props.offline}
                    force={props.forceHeading?.id === group.key ? props.forceHeading.state : undefined}
                    initialMenu={props.initialSectionMenu === group.key}
                    initialDraft={props.initialSectionDraft?.id === group.key ? props.initialSectionDraft.draft : undefined}
                    folded={closed.folded}
                    summary={summary}
                    toggle={closed.toggle}
                  >
                    {drawn}
                  </SectionGroup>
                );
              return (
                <ProjectGroup key={group.key} project={group.project} {...props} folded={closed.folded} summary={summary} toggle={closed.toggle}>
                  {drawn}
                </ProjectGroup>
              );
            })}
          </ul>
        )}
        {looseShown && loose.length > 0 && tiles(loose)}
        {noneShown && (
          <p key={noneShown} className="rail-note" data-slide={`note:${noneShown}`}>
            {noneShown}
          </p>
        )}
      </section>
    </BeforeCommit>
  );
}

/**
 * For a list of tiles, as its ref: a tile React reorders is moved where it is, not taken off the page and put back,
 * since that would close its open menu, lose its focus and start its shelf's and glyph's animations over while another
 * session's turn ends. Without `moveBefore`, React inserts as it always does, and the tile still reaches its place.
 */
function movesInPlace(list: HTMLUListElement | null): void {
  if (!list || typeof list.moveBefore !== "function") return;
  list.insertBefore = <T extends Node>(node: T, before: Node | null): T => {
    if (node.parentNode === list) list.moveBefore(node, before);
    else Node.prototype.insertBefore.call(list, node, before);
    return node;
  };
  list.appendChild = <T extends Node>(node: T): T => list.insertBefore(node, null);
}

/**
 * Where focus that follows a tile drawn afresh goes: `part` of the tile (the tile itself or its More), or, while it is
 * out of reach, what folded it away: its group's heading while the group is collapsed, else the count of the tile it
 * sits beneath (docs/design/RAIL.md, Menus).
 */
function tileFocus(item: HTMLElement, part: ".session" | ".session-more"): HTMLElement | null | undefined {
  // The outermost fold holding it: a collapsed group's, else a collapsed line's.
  let folded = item.closest<HTMLElement>("[inert]");
  for (let up = folded?.parentElement?.closest<HTMLElement>("[inert]"); up; up = up.parentElement?.closest<HTMLElement>("[inert]")) folded = up;
  if (!folded) return item.querySelector<HTMLElement>(part);
  if (folded.classList.contains("rail-started")) return folded.previousElementSibling?.querySelector<HTMLElement>(".session-count");
  return folded.closest(".rail-project")?.querySelector<HTMLElement>(".rail-heading-toggle");
}

/**
 * The groups drawn, with a new section's heading where Core will put the section: after every section, before "No
 * section". All in one list, so the heading keeps its field and what is typed in it when "No section" comes or goes.
 */
function withNewSection<G extends { kind: string }>(groups: readonly G[], heading: ReactNode, draw: (group: G) => ReactNode): ReactNode[] {
  const drawn = groups.map(draw);
  if (!heading) return drawn;
  const at = groups.findIndex((g) => g.kind === "no_section");
  return at < 0 ? [...drawn, heading] : [...drawn.slice(0, at), heading, ...drawn.slice(at)];
}

/** Each date group's heading (FLOW-ORGANIZE-SESSIONS-R07). */
const DATE_NAMES = {
  today: "rail.group.todayHeading",
  yesterday: "rail.group.yesterdayHeading",
  previous_7_days: "rail.group.previous7DaysHeading",
  older: "rail.group.olderHeading",
} as const satisfies Record<DateKey, string>;

/** A date group or "No section": its heading, with no actions (docs/design/RAIL.md, A group heading), and its tiles. */
function PlainGroup({ name, slide, folded, summary, toggle, children }: { name: string; slide: string; folded: boolean; summary: Collapsed; toggle: () => void; children: ReactNode }) {
  const tilesId = useId();
  return (
    <li className="rail-project" data-collapsed={folded || undefined}>
      <div className="rail-heading" data-slide={slide}>
        <GroupToggle folded={folded} controls={tilesId} summary={summary} toggle={toggle} name={name} />
      </div>
      <GroupTiles id={tilesId} folded={folded}>
        {children}
      </GroupTiles>
    </li>
  );
}

/** A note that something could not be read or done: what, after the danger glyph, and why beneath it. */
export function Problem({ lead, reason, ref }: { lead: string; reason: string; ref?: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} className="rail-note" role="alert">
      <p className="problem">{lead}</p>
      <p className="rail-note-detail rail-note-reason">{reason}</p>
    </div>
  );
}

/**
 * Why Core refused a session's pin, move to a section, unseen mark, archive, unarchive or fork, beneath its tile or
 * row, which stays as Core has it (R15; FLOW-FORK-SESSION, Variations).
 */
export function Refusals({
  session,
  moving,
  marking,
  archiving,
  forking,
}: {
  session: Session;
  moving?: Readonly<Record<string, Moving>>;
  marking?: Readonly<Record<string, Sending>>;
  archiving?: Readonly<Record<string, Sending>>;
  forking?: Readonly<Record<string, Sending>>;
}) {
  const pin = moving?.[session.id];
  const mark = marking?.[session.id];
  const archive = archiving?.[session.id];
  const fork = forking?.[session.id];
  return (
    <EasedNotes>
      {fork?.state === "failed" && <Problem key={`fork:${fork.message}`} lead={t("rail.tile.forkError")} reason={fork.message} />}
      {archive?.state === "failed" && (
        <Problem key={`archive:${session.archived}:${archive.message}`} lead={session.archived ? t("rail.tile.unarchiveError") : t("rail.tile.archiveError")} reason={archive.message} />
      )}
      {pin?.state === "failed" && (
        <Problem
          key={`pin:${pin.change}:${session.pinned}:${pin.message}`}
          lead={
            pin.change === "section"
              ? t("rail.tile.moveError")
              : pin.change === "detach"
                ? t("rail.tile.detachError")
                : session.pinned
                  ? t("rail.tile.unpinError")
                  : t("rail.tile.pinError")
          }
          reason={pin.message}
        />
      )}
      {/* Core refused the change, so the session is as it was: unseen if Mark as read was refused. */}
      {mark?.state === "failed" && (
        <Problem key={`mark:${session.unseen}:${mark.message}`} lead={session.unseen ? t("rail.tile.markReadError") : t("rail.tile.markUnreadError")} reason={mark.message} />
      )}
    </EasedNotes>
  );
}

/** A note leaves the way it came: its fade played back over motion-settle (DESIGN.md, Motion: Exit). */
const NOTE_LEAVES: Exit = { motion: "fade", duration: "--motion-settle" };

/**
 * The box notes sit in: at the top of the tree, beneath a tile or a row, and beneath a project's heading. A note opens
 * fading in while the box's height eases to hold it (docs/design/RAIL.md, notes), pushing what is beneath it down
 * over motion-settle, and leaves the way it came: the module's presence keeps it, out of reach and unheard, fading
 * where it sat and out of the box's flow, while the box eases closed around it. Each note is keyed by what it says,
 * so new words for the same note crossfade; a refusal a field names by its id keeps one key, so its words change in
 * place and the id stays on one element. The box eases whenever the notes in it change, and is measured afresh on
 * every other render, so a reason rewrapped meanwhile is where the next ease starts from. Where it stands in a column
 * with a gap, `gap` holds the gap on that side inside it, so empty it takes no room and the gap eases with it.
 */
function EasedNotes({ children, gap }: { children: ReactNode; gap?: "above" | "below" }) {
  const said = Children.toArray(children)
    .filter(isValidElement)
    .map((note) => note.key)
    .join("|");
  const box = useSizeEase<HTMLDivElement>(said);
  return (
    <div ref={box} className="rail-notes" data-gap={gap}>
      <Presence exit={NOTE_LEAVES}>{children}</Presence>
    </div>
  );
}

/** The rail's trust question leaves the way it came: back up toward the heading it unfolded from (TrustQuestion.css). */
const QUESTION_LEAVES: Exit = { motion: "arrive", from: "above", duration: "--motion-quick" };

/** A project: its heading, what changing its trust says, why its workspaces could not be read, and its tiles. */
function ProjectGroup({
  project,
  onNewSession,
  onSetTrust,
  trusting = {},
  backendTrusts = [],
  workspaceErrors = {},
  localHost,
  hostNames,
  forceHeading,
  initialMenu,
  initialAsking,
  folded,
  summary,
  toggle,
  children,
}: RailTreeProps & {
  project: Project;
  /** Collapsed: its tiles are folded away. */
  folded: boolean;
  /** What its heading says of the sessions it holds while collapsed. */
  summary: Collapsed;
  toggle: () => void;
  children: ReactNode;
}) {
  // The tiles' element, which the heading's toggle says it controls.
  const tilesId = useId();
  const [asking, setAsking] = useState(initialAsking === project.id);
  // Drawn while asked, and while it leaves.
  const question = usePresence((asking && onSetTrust !== undefined) || undefined, QUESTION_LEAVES);
  const more = useRef<HTMLButtonElement>(null);
  const trust = trusting[project.id];
  const saving = trust?.state === "sending";
  const host = localHost !== undefined && project.host_id !== localHost ? (hostNames?.[project.host_id] ?? project.host_id) : undefined;
  const forced = forceHeading?.id === project.id ? forceHeading.state : undefined;

  // Once the trust question closes, focus goes back to More, whose menu opened it.
  const back = () => more.current?.focus({ preventScroll: true });
  const choose = () => {
    if (!onSetTrust) return;
    if (project.trusted) onSetTrust(project, false);
    // The question takes focus as it opens.
    else setAsking(true);
  };
  const closeQuestion = () => {
    setAsking(false);
    back();
  };

  const nameLabel = { project: project.name };
  return (
    <li className="rail-project" data-collapsed={folded || undefined}>
      <div className="rail-heading" data-slide={headingSlide(project.id)} data-force={forced}>
        <GroupToggle
          folded={folded}
          controls={children ? tilesId : undefined}
          summary={summary}
          toggle={toggle}
          name={project.name}
          host={host}
          notTrusted={!project.trusted}
        />
        <span className="rail-heading-actions">
          {onNewSession && <IconButton icon={Plus} size="icon-sm" label={t("rail.heading.newSessionLabel", nameLabel)} onClick={() => onNewSession(project)} />}
          {onSetTrust && (
            <MenuButton
              ref={more}
              icon={Ellipsis}
              label={t("rail.heading.moreLabel", nameLabel)}
              initialOpen={initialMenu === project.id}
              entries={[
                {
                  kind: "item",
                  label: project.trusted ? t("rail.heading.distrustButton") : t("rail.heading.trustButton"),
                  unavailable: saving ? t("rail.heading.savingProgress") : undefined,
                  onChoose: choose,
                },
              ]}
            />
          )}
        </span>
      </div>
      {question.shown && (
        <TrustQuestion
          ref={question.ref}
          leaving={question.leaving}
          name={project.name}
          path={project.path}
          purpose="change"
          takeFocus={initialAsking !== project.id}
          onTrust={() => {
            closeQuestion();
            onSetTrust?.(project, true);
          }}
          onDismiss={closeQuestion}
        />
      )}
      {/* Always there, so a screen reader announces the text when it appears; it opens to hold the text. */}
      <ProjectNote>{saving ? t("rail.heading.savingProgress") : backendTrusts.includes(project.id) ? t("rail.heading.backendTrustNote") : ""}</ProjectNote>
      <EasedNotes gap="above">
        {trust?.state === "failed" && <Problem key={`trust:${trust.message}`} lead={t("rail.heading.trustError")} reason={trust.message} />}
        {workspaceErrors[project.id] !== undefined && (
          <Problem key={`workspaces:${workspaceErrors[project.id]}`} lead={t("rail.heading.workspacesError")} reason={workspaceErrors[project.id] ?? ""} />
        )}
      </EasedNotes>
      {/* The tiles slide closed and open in this frame; folded away, they take no focus and are not read. */}
      {children && (
        <GroupTiles id={tilesId} folded={folded}>
          {children}
        </GroupTiles>
      )}
    </li>
  );
}

/**
 * A group heading's name, which collapses and expands its tiles and says which it is (LAY-SHELL, Collapsing): the
 * chevron, what leads the name (the Pinned group's pin), the name and its host, and toward the trailing edge "Not
 * trusted" and, collapsed, how many sessions it holds.
 */
function GroupToggle({
  ref,
  folded,
  controls,
  summary,
  toggle,
  name,
  host,
  notTrusted = false,
  children,
}: {
  /** The toggle itself, which an owner gives focus back to. */
  ref?: Ref<HTMLButtonElement>;
  folded: boolean;
  /** The tiles' element id, when it has tiles. */
  controls?: string;
  summary: Collapsed;
  toggle: () => void;
  name: string;
  host?: string;
  notTrusted?: boolean;
  /** Drawn after the chevron, before the name. */
  children?: ReactNode;
}) {
  // The "Not trusted" tooltip is placed by the shield, which names it as its anchor.
  const shieldAnchor = `--rail-shield-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <h3 className="rail-heading-title">
      {/* The heading's name collapses and expands its tiles, and says which it is (LAY-SHELL, Collapsing). */}
      <button ref={ref} type="button" className="rail-heading-toggle" aria-expanded={!folded} aria-controls={controls} onClick={toggle}>
        <span className="rail-heading-chevron">
          <Icon icon={ChevronDown} size="icon-sm" />
        </span>
        {children}
        <span className="rail-heading-name">{name}</span>
        {host !== undefined && <span className="rail-heading-host">{host}</span>}
        {/* Toward the trailing edge: "Not trusted" after its shield while expanded; collapsed, the shield alone,
            then how many sessions it holds. The words and the count fade as the heading turns (RailTree.css). */}
        {/* Each of these stays in the page and hides by the motion module's motion-hides. Expanded and trusted, the
            whole place goes; otherwise whichever of the words and the count the heading doesn't show. */}
        <span className="rail-heading-status motion-hides" data-hidden={(!folded && !notTrusted) || undefined}>
          {notTrusted && (
            <span
              className="rail-heading-shield"
              style={{ anchorName: shieldAnchor } as CSSProperties}
              // Collapsed, the shield stands for the words, so it carries them to assistive technology.
              role={folded ? "img" : undefined}
              aria-label={folded ? t("trust.notTrustedStatus") : undefined}
            >
              <Icon icon={ShieldAlert} size="icon-sm" />
            </span>
          )}
          <span className="rail-heading-swap">
            {notTrusted && (
              <span className="rail-heading-trust motion-hides" data-hidden={folded || undefined}>
                {t("trust.notTrustedStatus")}
              </span>
            )}
            <span className="rail-heading-count motion-hides" data-hidden={(!folded && notTrusted) || undefined}>
              {/* Led by a mark in the tone of what they want, when any of them needs the user. */}
              {summary.tone && <WantGlyph tone={summary.tone} label={summary.want} />}
              {t("rail.heading.sessionCountStatus", { count: summary.count })}
            </span>
          </span>
          {notTrusted && folded && (
            <span className="tip rail-heading-tip" aria-hidden="true" style={{ positionAnchor: shieldAnchor } as CSSProperties}>
              {t("trust.notTrustedStatus")}
            </span>
          )}
        </span>
      </button>
    </h3>
  );
}

/**
 * What changing trust says beneath a project's heading (docs/design/RAIL.md, A project heading): it opens, growing and
 * fading in, while it has something to say, and takes no room while it has nothing.
 */
function ProjectNote({ children }: { children: string }) {
  // The words last said stay drawn while the note folds away, so they fade with it rather than vanish in one frame;
  // new words crossfade over the old in one cell (DESIGN.md, Motion: Crossfade).
  const [said, setSaid] = useState(children);
  // Only words that replace others fade in; the first come with the note as it opens.
  const [replaced, setReplaced] = useState(false);
  if (children && children !== said) {
    setSaid(children);
    setReplaced(said !== "");
  }
  // Its height eases to hold the words, or to nothing (DESIGN.md, Motion: Resize). What is heard is apart from what
  // is drawn, and always there, so a screen reader announces words as they arrive and hears none once they go.
  return (
    <Fold className="rail-project-note" folded={!children} shown={children}>
      <p className="rail-project-note-text" aria-hidden="true">
        <Presence exit={WORDS_CROSSFADE}>
          <span key={said} className="rail-project-note-line" data-arriving={replaced || undefined}>
            {said}
          </span>
        </Presence>
      </p>
      <span className="heard-only" role="status">
        {children}
      </span>
    </Fold>
  );
}

/** Words going fade out over motion-quick as the ones coming fade in (DESIGN.md, Motion: Crossfade). */
const WORDS_CROSSFADE: Exit = { motion: "fade", duration: "--motion-quick" };

/**
 * A group's tiles, which slide closed and open in this frame as its height eases (DESIGN.md, Motion: Resize); folded
 * away, they take no focus and are not read.
 */
function GroupTiles({ id, folded, children }: { id: string; folded: boolean; children: ReactNode }) {
  return (
    <Fold id={id} className="rail-group-tiles" folded={folded} inert={folded || undefined}>
      <div className="rail-group-tiles-inner">{children}</div>
    </Fold>
  );
}

/**
 * A section: its heading, whose More holds Rename, in place, and Delete (LAY-SHELL, Sections and dates; RAIL.md, A
 * group heading), why a change to it was refused, and its tiles.
 */
function SectionGroup({
  section,
  onRename,
  renaming,
  onRenameReset,
  onDelete,
  removing,
  offline,
  force,
  initialMenu,
  initialDraft,
  folded,
  summary,
  toggle,
  children,
}: SectionHandlers & {
  section: Section;
  /** Ersa can't reach Core: Rename and Delete are unavailable, saying why. */
  offline?: boolean;
  force?: "hover" | "focus" | "pressed";
  initialMenu?: boolean;
  initialDraft?: string;
  folded: boolean;
  summary: Collapsed;
  toggle: () => void;
  children: ReactNode;
}) {
  const tilesId = useId();
  const home = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const id = section.id;
  const deleting = removing?.[id];
  const unavailable = offline ? t("rail.tile.offlineReason") : deleting?.state === "sending" ? t("rail.heading.savingProgress") : undefined;
  // Editing the name in place, as a tile's title is edited (useTitleDraft): Enter saves, Escape restores, and a
  // refusal keeps the field and the name typed, with Core's reason beneath (FLOW-ORGANIZE-SESSIONS, Variations).
  const { draft, refused, errorId, edit, fieldProps } = useTitleDraft({
    title: section.name,
    onRename: onRename && ((name: string) => onRename(id, name)),
    renaming: renaming?.[id],
    onReset: () => onRenameReset?.(id),
    disabled: unavailable !== undefined,
    initialDraft,
    field,
    home,
  });
  const editing = draft !== undefined;
  const label = t("rail.section.moreLabel", { section: section.name });
  return (
    <li className="rail-project" data-collapsed={folded || undefined}>
      <div className="rail-heading" data-slide={headingSlide(id)} data-force={force} data-editing={editing || undefined}>
        {editing ? (
          <SectionNameField {...fieldProps} />
        ) : (
          <GroupToggle ref={home} folded={folded} controls={children ? tilesId : undefined} summary={summary} toggle={toggle} name={section.name} />
        )}
        {!editing && (
          <span className="rail-heading-actions">
            <MenuButton
              icon={Ellipsis}
              label={label}
              initialOpen={initialMenu}
              entries={[
                { kind: "item", label: t("rail.section.renameButton"), unavailable, onChoose: edit },
                // Delete stands apart in its own group, its label in danger (RAIL.md, Menus); it asks nothing.
                { kind: "rule" },
                { kind: "item", label: t("rail.section.deleteButton"), danger: true, unavailable, onChoose: () => onDelete?.(id) },
              ]}
            />
          </span>
        )}
      </div>
      <EasedNotes>
        {editing && refused !== undefined && (
          <p key="name" id={errorId} className="problem rail-heading-problem" role="alert">
            {refused}
          </p>
        )}
        {deleting?.state === "failed" && <Problem key={`delete:${deleting.message}`} lead={t("rail.section.deleteError")} reason={deleting.message} />}
      </EasedNotes>
      {children && (
        <GroupTiles id={tilesId} folded={folded}>
          {children}
        </GroupTiles>
      )}
    </li>
  );
}

/** A group heading's toggle, found by the group's key: what takes focus at a heading. */
function headingToggle(root: Element, key: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-slide="${CSS.escape(headingSlide(key))}"] .rail-heading-toggle`);
}

/**
 * A new section's heading (FLOW-ORGANIZE-SESSIONS, steps 3 and 5): a section heading whose name is an empty field, as
 * when renaming one (docs/design/RAIL.md, A group heading). Enter makes the section; Escape, Enter on a blank name, or
 * leaving the field makes nothing. A name Core refuses keeps the field and the name typed, with Core's reason beneath
 * (R23, R27).
 */
function NewSectionHeading({ draft, saving }: { draft: NewSectionDraft; saving: boolean }) {
  const field = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [name, setName] = useState(draft.initialDraft ?? "");
  const busy = saving || draft.creating?.state === "sending";
  const refused = draft.creating?.state === "failed" ? draft.creating.message : undefined;
  // The field takes focus as it is shown, and again when Core refuses the name, to try again.
  useEffect(() => {
    if (draft.initialDraft === undefined) field.current?.focus({ preventScroll: true });
  }, [refused, draft.initialDraft]);
  // However the heading goes without a section made (Escape, a blank name, or the grouping switched back when Core
  // refused it), focus it held goes back to what opened it: More, the tile or the row, or the arrange button
  // (docs/design/RAIL.md, Menus). Once the field has gone, so the focus it lost is seen; focus the user put elsewhere
  // stays. A tile the rail drew afresh, as when choosing New section regrouped it by section (R36), is found again by
  // its session: its More, or the tile itself when the menu opened at it.
  const made = useRef(false);
  const opener = useRef(draft.opener);
  const forSession = useRef(draft.for);
  const rail = useRef<Element | null>(null);
  useEffect(() => {
    rail.current = field.current?.closest(".rail") ?? null;
    return () => {
      if (made.current) return;
      queueMicrotask(() => {
        const now = document.activeElement;
        if (now !== null && now !== document.body) return;
        const was = opener.current;
        const tile = [...(rail.current?.querySelectorAll<HTMLElement>("[data-session-id]") ?? [])].find((el) => el.dataset.sessionId === forSession.current);
        const again = tile && tileFocus(tile, was?.classList.contains("session-more") ? ".session-more" : ".session");
        (was?.isConnected ? was : again)?.focus({ preventScroll: true });
      });
    };
  }, []);
  const make = async (value: string) => {
    if (await draft.onName(value)) made.current = true;
  };
  return (
    <li className="rail-project">
      <div className="rail-heading" data-slide={headingSlide("new-section")} data-editing>
        <SectionNameField
          ref={field}
          value={name}
          readOnly={busy}
          aria-invalid={refused !== undefined || undefined}
          aria-errormessage={refused !== undefined ? errorId : undefined}
          onChange={(event) => {
            setName(event.target.value);
            // Typing again leaves an earlier refusal behind.
            if (refused !== undefined) draft.onReset();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              // Not while the name is on its way: its answer would otherwise show nowhere.
              if (!busy) draft.onCancel();
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (busy) return;
              // A blank name is nothing but spacing, as for a rename (useTitleDraft).
              if (name.trim() === "") draft.onCancel();
              else void make(name);
            }
          }}
          // Leaving the field without Enter makes nothing, unless the name is on its way or was refused.
          onBlur={() => {
            if (!busy && refused === undefined) draft.onCancel();
          }}
        />
      </div>
      <EasedNotes>
        {refused !== undefined && (
          <p key="name" id={errorId} className="problem rail-heading-problem" role="alert">
            {refused}
          </p>
        )}
      </EasedNotes>
    </li>
  );
}

/**
 * A section heading's name as a field, renaming one or naming a new one (docs/design/RAIL.md, A group heading): in
 * place of the name, after the chevron, so the heading keeps its height. Renaming, it takes the field's rules from
 * `useTitleDraft`, as a tile's title field does; a new section's heading gives its own, since it makes nothing rather
 * than restoring a name.
 */
function SectionNameField(field: TitleFieldProps) {
  return (
    <h3 className="rail-heading-title rail-heading-rename">
      <span className="rail-heading-chevron">
        <Icon icon={ChevronDown} size="icon-sm" />
      </span>
      <input className="rail-heading-field" aria-label={t("rail.section.nameLabel")} {...field} />
    </h3>
  );
}
