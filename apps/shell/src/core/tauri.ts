// The CoreClient the window uses: the Shell's two bridge commands
// (documented on the Shell's Rust side, in src-tauri/src/lib.rs). Beside it,
// the Shell's own controls for closing and quitting, the system's dialogs, and
// drags from the file manager, and the window's own commands for the title bar.

import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { t } from "../catalog";
import type { Attachment, CoreClient, CoreEvent } from "./client";
import type { ShellControl } from "./shell";
import type { WindowControl } from "./window";

export const tauriClient: CoreClient = {
  attach: (onEvent) => {
    // The channel exists, with its handler, before the Shell sees it, so
    // nothing Core sends during the attach is missed.
    // The Shell sends the events it read together as one message, since each message costs a script evaluation of
    // its own; each still reaches the handler alone, in order.
    const events = new Channel<CoreEvent[]>();
    events.onmessage = (batch) => {
      for (const event of batch) onEvent(event);
    };
    return invoke<Attachment>("core_attach", { events });
  },
  call: (method, params) => invoke("core_request", { method, params: params ?? null }),
};

/**
 * A listener Tauri registers asynchronously, as a function that stops it: stopping before it has registered
 * unlistens as soon as it does. One that fails to register hears nothing; it says why in the console.
 */
function listening(registered: Promise<() => void>): () => void {
  let stopped = false;
  let unlisten: (() => void) | undefined;
  registered.then(
    (stop) => {
      if (stopped) stop();
      else unlisten = stop;
    },
    (error) => console.error(error),
  );
  return () => {
    stopped = true;
    unlisten?.();
  };
}

export const tauriShell: ShellControl = {
  onWindowBack: (handler) => listening(listen("window-back", () => handler())),
  onQuitRequested: (handler) => listening(listen("quit-requested", () => handler())),
  onDragDrop: (handler) =>
    listening(
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (payload.type === "leave") return handler({ type: "leave" });
        // Tauri gives physical pixels; the page lays out in CSS pixels.
        const x = payload.position.x / window.devicePixelRatio;
        const y = payload.position.y / window.devicePixelRatio;
        if (payload.type === "drop") handler({ type: "drop", x, y, paths: payload.paths });
        else handler({ type: "over", x, y });
      }),
    ),
  quitHeard: () => invoke("shell_quit_heard"),
  show: () => invoke<boolean>("shell_show"),
  hide: () => invoke("shell_hide"),
  quit: () => invoke("shell_quit"),
  // The Shell checks the scheme again before it opens anything (FLOW-READ-TRANSCRIPT-R03).
  openLink: (url) => {
    invoke("shell_open_link", { url }).catch((error) => console.error(error));
  },
  // The Shell answers why it couldn't open the file as the rejection's reason (FLOW-READ-RAW-LOG-R13).
  openDiagnosticLog: () => invoke("shell_open_diagnostic_log"),
  // One folder, or null when the user cancels (FLOW-NEW-SESSION-R27, R17).
  pickFolder: async () => {
    const picked = await open({ directory: true, multiple: false });
    return typeof picked === "string" ? picked : null;
  },
  // Files, or images by the kinds the backend takes; none when the user cancels (FLOW-SEND-MESSAGE-R07).
  pickFiles: async (images) => {
    const picked = await open({
      directory: false,
      multiple: true,
      filters: images ? [{ name: t("composer.attach.imagesFilterLabel"), extensions: ["png", "jpg", "jpeg", "gif", "webp"] }] : undefined,
    });
    return Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
  },
};

/** The Shell's window, through Tauri's window commands, which the main window's capability allows (CMP-TITLE-BAR). */
export const tauriWindow: WindowControl = {
  minimize: () => getCurrentWindow().minimize(),
  toggleMaximize: () => getCurrentWindow().toggleMaximize(),
  // Tauri's close emits the window's close request first, as Windows' X does, and the Shell hides the window there
  // (FLOW-CLOSE-AND-QUIT-R01).
  close: () => getCurrentWindow().close(),
  startDragging: () => getCurrentWindow().startDragging(),
  isMaximized: () => getCurrentWindow().isMaximized(),
  onResized: (handler) => listening(getCurrentWindow().onResized(() => handler())),
};
