import { ChevronDown, type LucideIcon, ShieldAlert } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { type Exit, Presence } from "../theme/motion";
import { ContextRing } from "./ContextRing";
import { Icon } from "./Icon";
import { type OpenSide, useOpenSide } from "./openSide";
import { popupKeys, popupOpenerKeys, useFocusOnOpen, usePressAway } from "./popup";
import "./Chip.css";

export interface ChipOption {
  id: string;
  label: string;
  /** A status shown beside the label, such as a backend that is missing. */
  status?: string;
  /** The status is a failure, so it takes the danger glyph; a plain status, such as not installed, takes none. */
  failed?: boolean;
  /** Shown with its status but not choosable: a backend that is missing or failed detection. */
  unavailable?: boolean;
  /** A second line under the label, such as a project's folder, cut at its start so its end stays in view. */
  detail?: string;
  /** A warning before the status, behind a shield in the caution tone: "Not trusted". */
  caution?: string;
  /**
   * A sentence beneath the label saying what the option does, as a permission mode has (FLOW-NEW-SESSION-R45); cut
   * at its end. Assistive technology hears it after the option's name, which stays the label.
   */
  description?: string;
}

/** The action that ends a chip's list, below a hairline: Add project…. */
export interface ChipAction {
  label: string;
  icon: LucideIcon;
  /** The keys that do the same from anywhere on the screen, shown at the trailing edge while the action can be taken. */
  shortcut?: string;
  /** Absent while the action is shown but cannot be taken. */
  onChoose?: () => void;
}

interface ChipProps {
  /** What the chip sets, for the accessible name: "Model". */
  name: string;
  /** A where chip's icon, leading it (docs/design/COMPOSER.md, The session controls): a folder for the project. */
  icon?: LucideIcon;
  /** The chosen option's id; absent when nothing can be chosen. */
  value?: string;
  /**
   * While `value` is absent, the option the chip reads and marks as the one in use, such as the backend's default effort;
   * unlike the chosen option, choosing it passes it on (FLOW-NEW-SESSION-R47).
   */
  marked?: string;
  /** What the chip reads in place of the chosen option's label: "New workspace from main". */
  reads?: string;
  /** Shown in place of a value when `value` is absent: "No backend". */
  placeholder?: string;
  /** The value reads as a problem: the danger glyph before it. */
  problem?: boolean;
  /** The value is still being found out: the context ring's track with a turning arc before it, as backends are detected. */
  pending?: boolean;
  /** The placeholder is an invitation to act, such as Choose a folder, so it reads ink rather than ink-muted. */
  invites?: boolean;
  /** Shows a value that cannot change, as under a session: the same pill, without its chevron, that does not open. */
  readOnly?: boolean;
  /**
   * Keeps the chevron's width while read-only, the chevron faded out: a session's model, effort and permission mode
   * chips, which open while it runs, so nothing shifts as it starts and stops (docs/design/COMPOSER.md).
   */
  keepsChevron?: boolean;
  /** A change is on its way: the chip keeps its look, value and keyboard focus, and does not open (FLOW-NEW-SESSION-R30). */
  waiting?: boolean;
  /** Called each time the list opens. */
  onOpen?: () => void;
  options: ChipOption[];
  onChoose: (id: string) => void;
  /** Ends the list. */
  action?: ChipAction;
  /** The list is `size-menu` wide, for options with a second line. */
  wide?: boolean;
  disabled?: boolean;
  /** For the gallery: the choices shown open, and a pointer or keyboard state shown without one. */
  initialOpen?: boolean;
  force?: "hover" | "focus" | "pressed";
  /** For the gallery: one option of an open list shown hovered, pressed or with keyboard focus. */
  forceOption?: { id: string; state: "hover" | "pressed" | "focus" };
  /**
   * Drawn as a quiet icon button holding this mark alone, its list opening upward, as the backend button is
   * (docs/design/COMPOSER.md, The session controls): the value is said by its accessible name and its tooltip, and
   * a `problem` shows its glyph in the mark's place.
   */
  mark?: ReactNode;
}

/** A list leaves the way it came: sliding back toward its chip as it fades (docs/design/COMPOSER.md, A chip's list). */
const listLeaves = (side: OpenSide | undefined): Exit => ({ motion: "arrive", from: side === "above" ? "below" : "above", duration: "--motion-quick" });

/**
 * One of the session controls: a pill naming a value, which opens its choices beneath it. The keyboard opens it
 * with Enter, Space or the arrows, moves with the arrows, chooses with Enter or Space, and Escape closes it with
 * focus back on the chip.
 */
export function Chip({ name, icon, value, marked, reads, placeholder, problem, pending, readOnly, keepsChevron, waiting, onOpen, options, onChoose, action, wide, disabled, initialOpen = false, force, forceOption, invites, mark }: ChipProps) {
  const [open, setOpen] = useState(initialOpen);
  const chip = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const side = useOpenSide(list, chip, open);
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();
  // The list is anchored to its chip by this name: beneath it where the window has room, else above (Chip.css).
  const anchor = `--chip-${listId.replace(/[^a-zA-Z0-9]/g, "")}`;
  // The option shown as in use: the chosen one, else the one marked in its place.
  const inUse = value ?? marked;
  const chosen = options.find((o) => o.id === inUse);
  const shown = reads ?? chosen?.label ?? placeholder ?? "";

  // Focus the chosen option as the list opens from the keyboard or a click, so the arrows start from it.
  // The gallery's open chip does not take focus.
  const focusOnOpen = useRef(false);
  const chosenOrFirst = () => {
    const items = optionsIn(list.current);
    return items.find((el) => el.dataset.id === inUse) ?? items[0];
  };
  useFocusOnOpen(open, () => {
    if (!focusOnOpen.current) return undefined;
    focusOnOpen.current = false;
    return chosenOrFirst();
  });

  // A press anywhere outside closes the list, leaving focus where the press put it.
  usePressAway(open, () => [root.current], () => setOpen(false));

  // Disabled while open, as when the first message is sent: the list goes too, so nothing changes after.
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const show = () => {
    // Not the native disabled state, which would drop keyboard focus from the chip while Core answers.
    if (waiting) return;
    onOpen?.();
    focusOnOpen.current = true;
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    chip.current?.focus({ preventScroll: true });
  };
  const choose = (option: ChipOption) => {
    if (option.unavailable || disabled) return;
    if (option.id !== value) onChoose(option.id);
    close();
  };
  const take = () => {
    if (!action?.onChoose || disabled) return;
    close();
    action.onChoose();
  };

  const onListKey = (event: KeyboardEvent<HTMLUListElement>) => {
    const items = optionsIn(list.current);
    // The list is the chip's; Escape here is not also a request to leave the screen.
    if (popupKeys(event, items, close)) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    switch (event.key) {
      case "Tab":
        // Tab moves on from the chip, as if the list had not been open.
        setOpen(false);
        return;
      case "Enter":
      case " ": {
        event.preventDefault();
        if (items[at]?.dataset.action !== undefined) return take();
        const option = options.find((o) => o.id === items[at]?.dataset.id);
        if (option) choose(option);
      }
    }
  };

  return (
    <div className="chip-root" ref={root}>
      <button
        ref={chip}
        type="button"
        className={mark === undefined ? "chip" : "icon-button chip-mark"}
        aria-label={`${name}: ${shown}`}
        // A mark alone says its value under the pointer; a pill shows it.
        title={mark === undefined ? undefined : shown}
        // A read-only chip shows a value and opens nothing, so it names no list.
        aria-haspopup={readOnly ? undefined : "listbox"}
        aria-expanded={readOnly ? undefined : open}
        aria-controls={open ? listId : undefined}
        aria-busy={waiting || undefined}
        data-force={force}
        data-open={open || undefined}
        data-read-only={readOnly || undefined}
        // Unavailable, it reads ink-faint like any chip.
        data-invites={(invites && chosen === undefined && !disabled && !readOnly) || undefined}
        style={{ anchorName: anchor } as CSSProperties}
        disabled={disabled || readOnly}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(event) => popupOpenerKeys(event, open, { show, enter: () => chosenOrFirst()?.focus({ preventScroll: true }), close: () => setOpen(false) })}
      >
        {mark !== undefined ? (
          // The mark alone, or the problem's glyph in its place.
          problem ? <span className="glyph" data-tone="danger" aria-hidden="true" /> : mark
        ) : (
          <ChipFace icon={icon} problem={problem} pending={pending} shown={shown} chevron={(!readOnly && !pending) || keepsChevron} chevronHidden={readOnly} />
        )}
      </button>
      {/* Closed, it stays as it was, out of reach, while it plays its exit. */}
      <Presence exit={listLeaves(side)}>
      {open && (
        <ul key="list" ref={list} id={listId} className="chip-list" data-side={side} data-wide={wide || undefined} data-above={mark !== undefined || undefined} style={{ positionAnchor: anchor } as CSSProperties} role="listbox" aria-label={name} onKeyDown={onListKey}>
          {options.map((option, n) => {
            // An option with a description is named by its label alone and described by the sentence beneath it.
            const described = option.description !== undefined;
            const labelId = `${listId}-label-${n}`;
            const descriptionId = `${listId}-description-${n}`;
            return (
            <li
              key={option.id}
              role="option"
              tabIndex={-1}
              className="chip-option"
              data-id={option.id}
              data-two-line={option.detail !== undefined || undefined}
              data-described={described || undefined}
              aria-labelledby={described ? labelId : undefined}
              aria-describedby={described ? descriptionId : undefined}
              data-force={forceOption?.id === option.id ? forceOption.state : undefined}
              aria-selected={option.id === inUse}
              aria-disabled={option.unavailable || undefined}
              onClick={() => choose(option)}
            >
              {/* The chosen option carries a mark in a slot every option keeps, so the labels align. */}
              <span className="chip-option-mark" aria-hidden="true" />
              {described ? (
                // The label and the sentence beneath it, in one column, so the description starts where the label
                // starts and a list mixing options with and without one keeps its labels aligned.
                <span className="chip-option-text">
                  <span className="chip-option-label" id={labelId}>
                    {option.label}
                  </span>
                  <span className="chip-option-description" id={descriptionId}>
                    {option.description}
                  </span>
                </span>
              ) : (
                <span className="chip-option-label">{option.label}</span>
              )}
              {option.caution && (
                <span className="chip-option-caution">
                  <span className="chip-option-shield">
                    <Icon icon={ShieldAlert} size="icon-sm" />
                  </span>
                  {option.caution}
                </span>
              )}
              {option.status && (
                <span className="chip-option-status">
                  {option.failed && <span className="glyph" data-tone="danger" aria-hidden="true" />}
                  {option.status}
                </span>
              )}
              {option.detail !== undefined && (
                // Laid out right to left so the ellipsis cuts the path's start; the path itself reads left to right.
                <span className="chip-option-detail">
                  <bdi dir="ltr">{option.detail}</bdi>
                </span>
              )}
            </li>
            );
          })}
          {action && (
            <>
              {/* The hairline parts the action from options above it; alone in the list, it needs none. */}
              {options.length > 0 && <li className="chip-list-rule" role="presentation" />}
              <li
                role="option"
                tabIndex={-1}
                className="chip-option chip-action"
                data-action=""
                aria-selected={false}
                aria-disabled={action.onChoose === undefined || undefined}
                onClick={take}
              >
                <span className="chip-action-icon">
                  <Icon icon={action.icon} size="icon-sm" />
                </span>
                <span className="chip-option-label">{action.label}</span>
                {action.shortcut && action.onChoose && <kbd className="chip-action-shortcut">{action.shortcut}</kbd>}
              </li>
            </>
          )}
        </ul>
      )}
      </Presence>
    </div>
  );
}

/** What a pill shows: its glyph or turning ring, its icon, its value, then its chevron. */
function ChipFace({ icon, problem, pending, shown, chevron, chevronHidden }: { icon?: LucideIcon; problem?: boolean; pending?: boolean; shown: string; chevron?: boolean; chevronHidden?: boolean }) {
  return (
    <>
      {problem && <span className="glyph" data-tone="danger" aria-hidden="true" />}
      {pending && <ContextRing turning />}
      {icon && (
        <span className="chip-icon">
          <Icon icon={icon} size="icon-xs" />
        </span>
      )}
      <span className="chip-value">{shown}</span>
      {/* A chip that opens a list ends with a chevron; one that cannot change, or is waiting, does not, unless it
          keeps the chevron's place for when its session runs. */}
      {chevron && (
        <span className="chip-chevron" data-hidden={chevronHidden || undefined}>
          <Icon icon={ChevronDown} size="icon-xs" />
        </span>
      )}
    </>
  );
}

/** The list's options in order. An unavailable option is still reached, so its status can be read. */
function optionsIn(list: HTMLUListElement | null): HTMLElement[] {
  return list ? [...list.querySelectorAll<HTMLElement>("[role=option]")] : [];
}
