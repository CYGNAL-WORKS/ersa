import { File, Folder, Image, Plus } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { t } from "../catalog";
import { Icon, IconButton } from "./Icon";
import { useOpenSide } from "./openSide";
import { popupKeys, popupOpenerKeys, useFocusOnOpen, usePressAway } from "./popup";
import "./Chip.css";
import "./AttachMenu.css";

/** What the user adds through the system's dialog (FLOW-SEND-MESSAGE-R07). */
export type AttachWhat = "files" | "images" | "folder";

const CHOICES = [
  { what: "files", icon: File, label: "composer.attach.filesButton" },
  { what: "images", icon: Image, label: "composer.attach.imagesButton" },
  { what: "folder", icon: Folder, label: "composer.attach.folderButton" },
] as const;

interface AttachMenuProps {
  /** Opens the dialog for the choice; absent while nothing can be attached, and attach is unavailable. */
  onChoose?: (what: AttachWhat) => void;
  disabled?: boolean;
  /** For the gallery: the menu shown open, and one choice shown under the pointer or with keyboard focus. */
  initialOpen?: boolean;
  forceChoice?: { what: AttachWhat; state: "hover" | "pressed" | "focus" };
}

/**
 * Attach and its menu (docs/design/COMPOSER.md, The attach menu): a chip's list that opens upward from attach, offering
 * files, images and a folder, with a note that attachments can also be pasted or dropped. The arrows move among the
 * choices, Enter or Space chooses one, and choosing or Escape closes the menu with focus back on attach.
 */
export function AttachMenu({ onChoose, disabled, initialOpen = false, forceChoice }: AttachMenuProps) {
  const [open, setOpen] = useState(initialOpen);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const side = useOpenSide(menu, button, open);
  const id = useId();
  const anchor = `--attach-${id.replace(/[^a-zA-Z0-9]/g, "")}`;
  const focusOnOpen = useRef(false);
  const off = disabled || onChoose === undefined;

  useFocusOnOpen(open, () => {
    if (!focusOnOpen.current) return undefined;
    focusOnOpen.current = false;
    return items(menu.current)[0];
  });

  // A press anywhere outside closes the menu, leaving focus where the press put it.
  usePressAway(open, () => [root.current], () => setOpen(false));

  useEffect(() => {
    if (off) setOpen(false);
  }, [off]);

  const show = () => {
    focusOnOpen.current = true;
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  };
  const choose = (what: AttachWhat) => {
    close();
    onChoose?.(what);
  };

  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = items(menu.current);
    // The menu is attach's; Escape here is not also a request to leave the screen.
    if (popupKeys(event, all, close)) return;
    switch (event.key) {
      case "Tab":
        setOpen(false);
        return;
      case "Enter":
      case " ": {
        event.preventDefault();
        const what = all[all.indexOf(document.activeElement as HTMLElement)]?.dataset.what as AttachWhat | undefined;
        if (what) choose(what);
      }
    }
  };

  return (
    <div className="attach-root" ref={root}>
      <IconButton
        ref={button}
        icon={Plus}
        label={t("composer.attachButton")}
        className="composer-attach"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        style={{ anchorName: anchor } as CSSProperties}
        disabled={off}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(event) => popupOpenerKeys(event, open, { show, enter: () => items(menu.current)[0]?.focus({ preventScroll: true }), close: () => setOpen(false) })}
      />
      {open && (
        <div ref={menu} id={id} className="chip-list attach-menu" data-side={side} role="menu" aria-label={t("composer.attach.menuLabel")} style={{ positionAnchor: anchor } as CSSProperties} onKeyDown={onMenuKey}>
          {CHOICES.map((choice) => (
            <div
              key={choice.what}
              role="menuitem"
              tabIndex={-1}
              className="chip-option"
              data-what={choice.what}
              data-force={forceChoice?.what === choice.what ? forceChoice.state : undefined}
              onClick={() => choose(choice.what)}
            >
              <span className="chip-action-icon">
                <Icon icon={choice.icon} size="icon-sm" />
              </span>
              <span className="chip-option-label">{t(choice.label)}</span>
            </div>
          ))}
          <p className="attach-menu-note">{t("composer.attach.pasteNote")}</p>
        </div>
      )}
    </div>
  );
}

function items(menu: HTMLElement | null): HTMLElement[] {
  return menu ? Array.from(menu.querySelectorAll<HTMLElement>("[role=menuitem]")) : [];
}
