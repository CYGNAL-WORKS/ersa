import { type MouseEvent, type ReactNode, useEffect, useState } from "react";
import { t } from "../catalog";
import type { WindowControl } from "../core/window";
import "./TitleBar.css";

/**
 * Windows' caption glyphs, drawn on a 12-unit grid at `size-icon-xs` with hairline strokes on half units, so each line
 * falls on a pixel: Minimize's line, Maximize's square, Restore's two squares, the second behind, and Close's cross.
 */
const GLYPH = {
  minimize: "M1 6.5H11",
  restoreBehind: "M3.5 3.5V2.5A1 1 0 0 1 4.5 1.5H9.5A1 1 0 0 1 10.5 2.5V7.5A1 1 0 0 1 9.5 8.5H8.5",
  close: "M1.5 1.5L10.5 10.5M10.5 1.5L1.5 10.5",
};

/** A window button, for the gallery's forced states. */
type WindowButton = "minimize" | "maximize" | "close";

interface TitleBarProps {
  /** The window the bar moves; the gallery has none, and its buttons then do nothing. */
  control?: WindowControl;
  /** The Menu button and its menu, at the bar's leading edge (`TitleMenu`). */
  menu?: ReactNode;
  /** For the gallery: the window maximized or not active, and one button under the pointer or pressed. */
  force?: { maximized?: boolean; inactive?: boolean; button?: WindowButton; state?: "hover" | "pressed" };
}

/**
 * The title bar across the window's top, in place of Windows' own (CMP-TITLE-BAR; docs/design/TITLE-BAR.md): no fill
 * of its own, so the regions beneath run up through it; its empty part moves the window, and a double-click on it
 * maximizes or restores the window; Minimize, Maximize or Restore, and Close at its trailing edge. Its leading edge is
 * the Menu button's.
 */
export function TitleBar({ control, menu, force }: TitleBarProps) {
  const [maximized, setMaximized] = useState(false);
  const [active, setActive] = useState(() => document.hasFocus());

  // Maximize reads Restore while the window is maximized: read as it opens, and again each time its size changes,
  // which maximizing, restoring and snapping all do. A failed read keeps what the bar last knew.
  useEffect(() => {
    if (!control) return;
    let gone = false;
    const read = () => {
      control.isMaximized().then(
        (is) => {
          if (!gone) setMaximized(is);
        },
        () => {},
      );
    };
    read();
    const stop = control.onResized(read);
    return () => {
      gone = true;
      stop();
    };
  }, [control]);

  // The page has the focus while the window is the active window: the glyphs fade with the window, as Windows' do.
  useEffect(() => {
    const focus = () => setActive(true);
    const blur = () => setActive(false);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
    };
  }, []);

  // A press on the bar's empty part moves the window; the second press of a double-click maximizes or restores it,
  // as Windows' own title bar does (Tauri's drag regions follow the same rule). A press on a button, or in the Menu
  // button's menu, which is drawn inside the bar, is theirs. The press takes nothing else: no focus leaves what had it,
  // and no text is selected.
  const onMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    if (event.target instanceof Element && event.target.closest("button, [role=menu]")) return;
    if (event.detail === 2) void control?.toggleMaximize().catch(() => {});
    else if (event.detail === 1) void control?.startDragging().catch(() => {});
  };

  const isMaximized = force?.maximized ?? maximized;
  const forced = (button: WindowButton) => (force?.button === button ? force.state : undefined);
  return (
    <div className="title-bar" data-inactive={(force?.inactive ?? !active) ? "" : undefined} onMouseDown={onMouseDown}>
      {menu}
      {/* The rest of the bar up to the window buttons: empty, it moves the window. */}
      <div className="title-bar-space" />
      <div className="title-bar-buttons">
        <WindowButtonView
          kind="minimize"
          label={t("titleBar.minimizeButton")}
          tip={t("titleBar.minimizeButton")}
          force={forced("minimize")}
          onClick={() => void control?.minimize().catch(() => {})}
        >
          <path d={GLYPH.minimize} />
        </WindowButtonView>
        <WindowButtonView
          kind="maximize"
          label={isMaximized ? t("titleBar.restoreButton") : t("titleBar.maximizeButton")}
          tip={isMaximized ? t("titleBar.restoreTipButton") : t("titleBar.maximizeButton")}
          force={forced("maximize")}
          onClick={() => void control?.toggleMaximize().catch(() => {})}
        >
          {isMaximized ? (
            <>
              <rect x="1.5" y="3.5" width="7" height="7" rx="1" />
              <path d={GLYPH.restoreBehind} />
            </>
          ) : (
            <rect x="1.5" y="1.5" width="9" height="9" rx="1" />
          )}
        </WindowButtonView>
        <WindowButtonView
          kind="close"
          label={t("titleBar.closeButton")}
          tip={t("titleBar.closeButton")}
          force={forced("close")}
          // Closing hides the window to the tray, as Windows' own close button does (FLOW-CLOSE-AND-QUIT-R01).
          onClick={() => void control?.close().catch(() => {})}
        >
          <path d={GLYPH.close} />
        </WindowButtonView>
      </div>
    </div>
  );
}

interface WindowButtonViewProps {
  kind: WindowButton;
  label: string;
  tip: string;
  force?: "hover" | "pressed";
  onClick: () => void;
  /** The glyph's strokes, on a 12-unit grid at `size-icon-xs`. */
  children: ReactNode;
}

/**
 * One of Windows' three buttons, drawn by Ersa in Windows' shape: the glyph Windows draws, and no place in the tab
 * order, as Windows' own buttons have none (CMP-TITLE-BAR, The window buttons).
 */
function WindowButtonView({ kind, label, tip, force, onClick, children }: WindowButtonViewProps) {
  return (
    <button
      type="button"
      className="title-bar-button"
      data-kind={kind}
      data-force={force}
      aria-label={label}
      title={tip}
      tabIndex={-1}
      onClick={onClick}
    >
      <svg className="title-bar-glyph" viewBox="0 0 12 12" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}
