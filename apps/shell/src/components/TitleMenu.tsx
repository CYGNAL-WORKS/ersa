import { Menu as MenuIcon } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useId, useRef, useState } from "react";
import { t } from "../catalog";
import { IconButton } from "./Icon";
import { Menu, type MenuClose, type MenuEntry } from "./Menu";

/** The Menu button's class, by which the window finds it to give it focus (`menuButton`). */
const MENU_BUTTON = "title-bar-menu-button";

/**
 * The Menu button, where keyboard focus goes back from what its menu showed, such as the Resume list and the workbench.
 * The window has one, and it is never unavailable.
 */
export const menuButton = () => document.querySelector<HTMLElement>(`.${MENU_BUTTON}`);

/** Gives the Menu button keyboard focus. */
export const focusMenuButton = () => menuButton()?.focus({ preventScroll: true });

/** What the menu shows: File and View, or File or View alone, as Alt+F and Alt+V open them. */
export type TitleMenuShows = "all" | "file" | "view";

/** What the title bar's menu does: each item runs its command as it runs from its other place (CMP-TITLE-BAR-R05). */
export interface TitleMenuActions {
  onNewSession: () => void;
  onResume: () => void;
  onSettings: () => void;
  /** Whether the workbench is open, which marks Developer pane, and what choosing it does (FLOW-READ-RAW-LOG). */
  workbenchOpen: boolean;
  onDeveloperPane: () => void;
  onCloseWindow: () => void;
  onQuit: () => void;
  /** Why New session, Resume a session and Settings can't be used: Ersa can't reach the sessions (R06). */
  offline?: string;
}

interface TitleMenuProps extends TitleMenuActions {
  /** Whether Alt, Alt+F, Alt+V, Ctrl+N and Ctrl+, act: not while a dialog is open (R07). */
  keys?: boolean;
  /** For the gallery: the button under the pointer, pressed or with keyboard focus. */
  force?: "hover" | "pressed" | "focus";
  /** For the gallery: the menu open, taking no focus, and one of its submenus open by index. */
  initial?: { shows: TitleMenuShows; submenu?: number };
}

/** The menu while open: where focus went as it opened, and where focus goes back when it closes. */
interface Opened {
  focus: "item" | "menu" | "none";
  /** What held focus when a key opened it; opened from the button, the button. */
  returnTo?: Element | null;
}

/**
 * The title bar's Menu button and Ersa's menu (CMP-TITLE-BAR; docs/design/TITLE-BAR.md): a menu icon button at the
 * bar's leading edge whose menu holds File and View, opening below it, its leading edge on the button's. Alt alone opens
 * it with focus on File; Alt+F and Alt+V open File or View alone; Ctrl+N and Ctrl+, run New session and Settings
 * without it. The menu is the rail's floating layer (`Menu`), so it moves through its items as every menu does.
 */
export function TitleMenu({ keys = true, force, initial, ...actions }: TitleMenuProps) {
  const [opened, setOpened] = useState<Opened | undefined>(initial && { focus: "none" });
  // What the menu shows, kept as it was while it fades out. Each change draws the menu afresh, so a key that opens File
  // or View while the menu is open moves focus to the new menu's first item, as opening it does.
  const [shows, setShows] = useState<TitleMenuShows>(initial?.shows ?? "all");
  const button = useRef<HTMLButtonElement>(null);
  // The menu hangs from the button's slot, the bar's full height, so it opens space-xs below the bar; CSS needs the
  // name bare.
  const anchor = `--title-menu-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const inside = useCallback(() => [button.current], []);

  // Closed with no item chosen, focus goes back to what held it when the menu opened: the button, or what held focus
  // when a key opened it (R08). Choosing an item does the same first, and then its command puts focus where it puts
  // it. A press elsewhere leaves focus where the press put it, as every menu does.
  const close = (how: MenuClose) => {
    const was = opened;
    setOpened(undefined);
    if (how === "away") return;
    const to = was?.returnTo instanceof HTMLElement && was.returnTo.isConnected && was.returnTo !== document.body ? was.returnTo : button.current;
    to?.focus({ preventScroll: true });
  };

  const unavailable = actions.offline;
  const file: MenuEntry[] = [
    { kind: "item", label: t("titleBar.newSessionButton"), keyHint: t("titleBar.newSessionKey"), unavailable, onChoose: actions.onNewSession },
    { kind: "item", label: t("titleBar.resumeButton"), unavailable, onChoose: actions.onResume },
    { kind: "rule" },
    { kind: "item", label: t("titleBar.settingsButton"), keyHint: t("titleBar.settingsKey"), unavailable, onChoose: actions.onSettings },
    { kind: "rule" },
    { kind: "item", label: t("titleBar.closeWindowButton"), onChoose: actions.onCloseWindow },
    { kind: "item", label: t("titleBar.quitButton"), onChoose: actions.onQuit },
  ];
  const view: MenuEntry[] = [
    { kind: "item", label: t("workbench.developerPaneButton"), checked: actions.workbenchOpen, onChoose: actions.onDeveloperPane },
  ];
  const entries: MenuEntry[] =
    shows === "file"
      ? file
      : shows === "view"
        ? view
        : [
            { kind: "submenu", label: t("titleBar.fileButton"), entries: file, commands: true },
            { kind: "submenu", label: t("titleBar.viewButton"), entries: view, commands: true },
          ];
  const label = shows === "file" ? t("titleBar.fileButton") : shows === "view" ? t("titleBar.viewButton") : t("titleBar.menuButton");

  // The keys, heard on the whole window (R07). The latest of what they reach, so the listeners are added once.
  const latest = useRef({ actions, opened, close });
  latest.current = { actions, opened, close };
  useEffect(() => {
    if (!keys) return;
    // A lone Alt: pressed with no other key down, and released before any other key or a press of the pointer.
    let lone = false;
    const byKey = (shows: TitleMenuShows) => {
      const now = latest.current.opened;
      // Opened again by a key while open, focus still goes back where it was before the first.
      setShows(shows);
      setOpened({ focus: "item", returnTo: now ? now.returnTo : document.activeElement });
    };
    const down = (event: KeyboardEvent) => {
      if (event.key === "Alt") {
        // Held down, Alt repeats; a lone Alt stays lone until something else is pressed.
        if (!event.repeat) lone = !(event.ctrlKey || event.shiftKey || event.metaKey);
        return;
      }
      lone = false;
      const key = event.key.toLowerCase();
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (key === "f" || key === "v")) {
        event.preventDefault();
        byKey(key === "f" ? "file" : "view");
      } else if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && (key === "n" || key === ",")) {
        // Run without opening the menu, and only while the item is available.
        event.preventDefault();
        const { offline, onNewSession, onSettings } = latest.current.actions;
        if (offline === undefined) (key === "n" ? onNewSession : onSettings)();
      }
    };
    const up = (event: KeyboardEvent) => {
      if (event.key !== "Alt" || !lone) return;
      lone = false;
      event.preventDefault();
      // A lone Alt with the menu open closes it, as Windows' menus do; otherwise it opens the menu on File.
      if (latest.current.opened) latest.current.close("escape");
      else byKey("all");
    };
    const reset = () => {
      lone = false;
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("pointerdown", reset, true);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("pointerdown", reset, true);
      window.removeEventListener("blur", reset);
    };
  }, [keys]);

  return (
    <div className="title-bar-menu" style={{ anchorName: anchor } as CSSProperties}>
      <IconButton
        ref={button}
        className={MENU_BUTTON}
        icon={MenuIcon}
        size="icon-sm"
        label={t("titleBar.menuButton")}
        aria-haspopup="menu"
        aria-expanded={opened !== undefined}
        force={force}
        // A click the keyboard made (Enter or Space) has no pointer presses to count: focus goes to File, else to the menu.
        onClick={(event) => {
          if (opened) return setOpened(undefined);
          setShows("all");
          setOpened({ focus: event.detail === 0 ? "item" : "menu" });
        }}
      />
      <Menu
        key={shows}
        label={label}
        entries={entries}
        open={opened !== undefined}
        place={{ anchor, align: "start" }}
        focus={opened?.focus}
        inside={inside}
        onClose={close}
        initialSubmenu={initial?.submenu}
      />
    </div>
  );
}
