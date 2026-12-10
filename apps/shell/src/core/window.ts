// The window itself, as the title bar's buttons and its empty part move it (CMP-TITLE-BAR): Ersa's window has no
// system title bar, so the Interface asks the Shell's window for what Windows' own bar would do. `tauriWindow`
// (core/tauri.ts) is the Shell's.

/** What the title bar asks of the window. */
export interface WindowControl {
  minimize(): Promise<void>;
  /** Maximizes the window, or restores it when it is maximized. */
  toggleMaximize(): Promise<void>;
  /**
   * Closes the window as Windows' own close button does: the Shell hears the same close request and hides the window
   * to the tray icon, with Core and the sessions still running (FLOW-CLOSE-AND-QUIT-R01).
   */
  close(): Promise<void>;
  /** Moves the window with the pointer, from a press until its release, as dragging a title bar does. */
  startDragging(): Promise<void>;
  isMaximized(): Promise<boolean>;
  /** Calls `handler` each time the window changes size, maximizing and restoring included; returns a way to stop. */
  onResized(handler: () => void): () => void;
}
