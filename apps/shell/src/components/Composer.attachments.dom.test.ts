// @vitest-environment jsdom
// The composer's attachments in a DOM (docs/design/COMPOSER.md, Attachments and The attach menu; FLOW-SEND-MESSAGE):
// the attach menu, what each attachment shows, removing one, a refused one, and the status line while a message with
// attachments is on its way or Ersa can't tell where it went.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dropAnimations, ended, fakeAnimations, motionSetting } from "../theme/motion/testing";
import type { DragDrop } from "../core/shell";
import { type Attached, sendable } from "../session/attachments";
import type { Sending } from "../session/follow";
import type { AttachWhat } from "./AttachMenu";
import { Composer } from "./Composer";
import { localDraft } from "../session/draft";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (document as unknown as Record<string, unknown>).elementFromPoint;
});

const notes: Attached = { path: "D:\\work\\repo\\notes.md", name: "notes.md", kind: "file", detail: "212 lines", copied: { workspace: "w-1", copied: false } };
const shot: Attached = { path: "C:\\pics\\shot.png", name: "shot.png", kind: "image", detail: "84 KB" };
const src: Attached = { path: "D:\\work\\repo\\src", name: "src", kind: "folder", detail: "Folder", copied: { workspace: "w-1", copied: false } };
// Inside the folder by its path, but Core resolved it elsewhere, as through a junction.
const vendored: Attached = { path: "D:\\work\\repo\\vendor\\key.txt", name: "key.txt", kind: "file", detail: "1 line", copied: { workspace: "w-1", copied: true } };

type Props = {
  sending?: Sending;
  workspace?: string;
  initialAttachments?: Attached[];
  initialText?: string;
  onAttach?: (what: AttachWhat) => Promise<Attached[]>;
  onRead?: (paths: readonly string[]) => Promise<Attached[]>;
  onSend?: (text: string, attachments: readonly Attached[]) => Promise<boolean>;
};
const draw = (props: Props = {}) =>
  createElement(Composer, { autoFocus: false, onSend: async () => true, workspace: "w-1", ...props });
const words = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
const attachButton = () => screen.getByRole("button", { name: "Attach" });
const send = () => screen.getByRole("button", { name: "Send" });
// A chip by its text; a pasted image's preview by its name to assistive technology.
const shown = () =>
  Array.from(document.querySelectorAll(".composer-attachment")).map((li) =>
    li.classList.contains("composer-attachment-preview") ? `preview:${li.querySelector("img")?.alt ?? li.querySelector("[role=img]")?.getAttribute("aria-label")}` : li.textContent,
  );
const statusLine = () => document.querySelector(".composer-status-line");

describe("the attach menu", () => {
  // verifies: FLOW-SEND-MESSAGE-R07
  it("offers files, images and a folder, each through its dialog, and says attachments can be pasted or dropped", async () => {
    const onAttach = vi.fn(async () => [] as Attached[]);
    render(draw({ onAttach }));
    fireEvent.click(attachButton());
    const menu = screen.getByRole("menu", { name: "Attach" });
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Add files…", "Add images…", "Add a folder…"]);
    expect(menu.textContent).toContain("You can also paste attachments, or drop them on the box.");
    // Opening moves focus to the first choice; the arrows move among them.
    expect(document.activeElement?.textContent).toBe("Add files…");
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowDown" });
    await act(async () => {
      fireEvent.keyDown(document.activeElement as Element, { key: "Enter" });
    });
    expect(onAttach).toHaveBeenCalledWith("images");
    // Choosing closes the menu with focus back on attach.
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(attachButton());
    fireEvent.click(attachButton());
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Add a folder…" }));
    });
    expect(onAttach).toHaveBeenLastCalledWith("folder");
  });

  // verifies: FLOW-SEND-MESSAGE-R07
  it("closes with Escape, focus back on attach, and is unavailable where nothing can be attached", () => {
    render(draw({ onAttach: async () => [] }));
    fireEvent.click(attachButton());
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(attachButton());
    cleanup();
    render(draw());
    expect((attachButton() as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("attachments", () => {
  // verifies: FLOW-SEND-MESSAGE-R09
  it("each show their name and detail above the words", () => {
    render(draw({ initialAttachments: [notes, src] }));
    const list = screen.getByRole("list", { name: "Attachments" });
    expect(list.compareDocumentPosition(words()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(shown()).toEqual(["notes.md212 lines", "srcFolder"]);
  });

  // verifies: FLOW-SEND-MESSAGE-R09
  it("can each be removed, focus moving to the next one's remove, else to the words", () => {
    render(draw({ initialAttachments: [notes, shot, src] }));
    fireEvent.click(screen.getByRole("button", { name: "Remove shot.png" }));
    expect(shown()).toEqual(["notes.md212 lines", "srcFolder"]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove src" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove src" }));
    expect(document.activeElement).toBe(words());
    fireEvent.click(screen.getByRole("button", { name: "Remove notes.md" }));
    // Kept on the page empty, and not drawn, once the last has gone.
    expect(screen.getByRole("list", { name: "Attachments" }).children).toHaveLength(0);
  });

  // verifies: FLOW-SEND-MESSAGE-R12
  it("holds the same file or folder once, however often it is added", async () => {
    render(draw({ initialAttachments: [notes], onAttach: async () => [{ ...notes, path: "d:/work/repo/NOTES.md" }, src, src] }));
    fireEvent.click(attachButton());
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Add files…" }));
    });
    expect(shown()).toEqual(["notes.md212 lines", "srcFolder"]);
  });

  // verifies: FLOW-SEND-MESSAGE-R13
  it("go with the message, alone if there are no words, and clear once it is accepted", async () => {
    const onSend = vi.fn(async (_text: string, _attachments: readonly Attached[]) => true);
    render(draw({ initialAttachments: [notes, shot], onSend }));
    expect(send().getAttribute("aria-disabled")).toBeNull();
    await act(async () => {
      fireEvent.click(send());
    });
    expect(onSend).toHaveBeenCalledWith("", [notes, shot]);
    expect(shown()).toEqual([]);
  });

  // verifies: FLOW-SEND-MESSAGE-R17
  it("say they will be copied into its .ersa folder when Core says sending copies them, and an image never", () => {
    render(draw({ initialAttachments: [notes, vendored, shot] }));
    expect(shown()).toEqual(["notes.md212 lines", "key.txt1 lineWill be copied into the workspace's .ersa folder", "shot.png84 KB"]);
    cleanup();
    // A workspace not made yet holds nothing: every file and folder is copied.
    render(draw({ initialAttachments: [notes, shot], workspace: undefined }));
    expect(shown()).toEqual(["notes.md212 linesWill be copied into the workspace's .ersa folder", "shot.png84 KB"]);
  });
});

describe("an attachment Ersa can't send", () => {
  // verifies: FLOW-SEND-MESSAGE-R10
  it("is marked itself with why, and nothing is sent until it is removed", async () => {
    // What the send left in the box, as the draft's owner settles it (session/draft.ts): the refused one marked.
    const onSend = vi.fn(async () => false);
    const why = "This image is too large.";
    render(draw({ initialAttachments: [notes, { ...shot, problem: why }], initialText: "Look", onSend, sending: { state: "failed", message: why, index: 1 } }));
    await act(async () => {});
    const marked = document.querySelector(".composer-attachment[data-problem]");
    expect(marked?.textContent).toBe("shot.pngThis image is too large.");
    // The danger glyph in place of its icon.
    expect(marked?.querySelector('.glyph[data-tone="danger"]')).not.toBeNull();
    expect(screen.getByRole("alert").textContent).toBe("This image is too large.");
    // Said beside the attachment, not in the status line.
    expect(statusLine()).toBeNull();
    expect(send().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(send());
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove shot.png" }));
    expect(send().getAttribute("aria-disabled")).toBeNull();
  });

  // verifies: FLOW-SEND-MESSAGE-R10
  it("says why in the status line when the attachment refused is no longer there to mark", () => {
    render(draw({ initialText: "Look", sending: { state: "failed", message: "This image is too large.", index: 3 } }));
    expect(statusLine()?.textContent).toBe("This image is too large.");
  });

  // verifies: FLOW-SEND-MESSAGE-R10
  it("holds the message when it is attached marked, as a path Ersa couldn't read", () => {
    render(draw({ initialAttachments: [{ ...notes, detail: "", problem: "This file no longer exists." }], initialText: "Look" }));
    expect(send().getAttribute("aria-disabled")).toBe("true");
  });
});

describe("the status line for a message with attachments", () => {
  // verifies: FLOW-SEND-MESSAGE-R15
  it("says Ersa can't tell whether it arrived, with the caution glyph, and keeps the message", () => {
    render(draw({ initialAttachments: [notes], initialText: "Look", sending: { state: "unknown" } }));
    expect(statusLine()?.textContent).toBe("Ersa can't tell whether your message reached the agent. If it did, the transcript shows it.");
    expect(statusLine()?.querySelector('.glyph[data-tone="caution"]')).not.toBeNull();
    expect(statusLine()?.textContent).not.toMatch(/fail/i);
    expect(words().value).toBe("Look");
    expect(shown()).toEqual(["notes.md212 lines"]);
  });

  // verifies: FLOW-SEND-MESSAGE-R16
  it("shows how far its attachments are copied, or that the backend is starting", () => {
    const { rerender } = render(draw({ sending: { state: "sending", progress: { phase: "copying", share: 0.254 } } }));
    expect(statusLine()?.textContent).toBe("Copying attachments, 25 percent done…");
    expect(statusLine()?.querySelector(".context-ring-used")?.getAttribute("stroke-dasharray")).toBe("25 100");
    rerender(draw({ sending: { state: "sending", progress: { phase: "starting" } } }));
    expect(statusLine()?.textContent).toBe("Starting the backend…");
    rerender(draw({ sending: { state: "sending" } }));
    expect(statusLine()).toBeNull();
  });
});

describe("pasting and dropping attachments", () => {
  // verifies: FLOW-SEND-MESSAGE-R08
  it("attaches an image pasted into the words inline, by its bytes, and pastes text as text", async () => {
    const onSend = vi.fn(async (_text: string, _attachments: readonly Attached[]) => true);
    render(draw({ onSend, onRead: async () => [] }));
    const png = new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], "image.png", { type: "image/png" });
    const pasted = fireEvent.paste(words(), { clipboardData: { files: [png], getData: () => "" } });
    // The image is the composer's, not the words'.
    expect(pasted).toBe(false);
    await act(async () => {});
    expect(shown()).toEqual(["preview:Pasted image, 7 bytes"]);
    await act(async () => {
      fireEvent.click(send());
    });
    const [, sent] = onSend.mock.calls[0] ?? [];
    expect(sendable(sent ?? [])).toEqual([{ kind: "image", media_type: "image/png", data: btoa(String.fromCharCode(137, 80, 78, 71, 1, 2, 3)) }]);
    // Text alone pastes as it would.
    expect(fireEvent.paste(words(), { clipboardData: { files: [], getData: () => "Words" } })).toBe(true);
  });

  // verifies: FLOW-SEND-MESSAGE-R10
  it("marks a pasted image that fits alone but not with the one before it, holds the message, and clears on removal", async () => {
    const onSend = vi.fn(async () => true);
    render(draw({ onSend, onRead: async () => [] }));
    // Six MB each, ten MB together at most: blobs whose size is known without reading them is enough.
    const six = new File([new Uint8Array(6 * 1024 * 1024)], "image.png", { type: "image/png" });
    fireEvent.paste(words(), { clipboardData: { files: [six], getData: () => "" } });
    await act(async () => {});
    fireEvent.paste(words(), { clipboardData: { files: [six], getData: () => "" } });
    await act(async () => {});
    expect(shown()).toEqual(["preview:Pasted image, 6 MB", "Pasted imageWith the images before it, this is more than 10 MB, the most Ersa sends in one message."]);
    fireEvent.change(words(), { target: { value: "Look" } });
    await act(async () => {
      fireEvent.keyDown(words(), { key: "Enter" });
    });
    expect(onSend).not.toHaveBeenCalled();
    // Removing the first leaves the second within the limit.
    const removes = screen.getAllByRole("button", { name: "Remove Pasted image" });
    await act(async () => {
      fireEvent.click(removes[0] as HTMLElement);
    });
    expect(shown()).toEqual(["preview:Pasted image, 6 MB"]);
  });

  // The preview awaits its requirement (docs/briefs/INBOX.md, 2026-12-15, FLOW-SEND-MESSAGE-R09).
  it("shows an image as itself with remove at hand, one Ersa can't send as the chip with why, and keeps the place of one that fails to draw", () => {
    const pasted: Attached = { path: "pasted:1", name: "Pasted image", kind: "image", detail: "84 KB", inline: { media_type: "image/png", data: "iVBORw0KGgo=" } };
    const tooLarge: Attached = { path: "pasted:2", name: "Pasted image", kind: "image", detail: "12 MB", problem: "This image is larger than 10 MB, the most Ersa sends in one message." };
    // Picked, with its bytes as Core read them; and one Core gave no bytes for, which stays a chip.
    const picked: Attached = { ...shot, path: "C:/pics/mockup.png", name: "mockup.png", preview: { media_type: "image/png", data: "iVBORw0KGgo=" } };
    render(draw({ initialAttachments: [pasted, tooLarge, picked, shot] }));
    expect(shown()).toEqual(["preview:Pasted image, 84 KB", "Pasted imageThis image is larger than 10 MB, the most Ersa sends in one message.", "preview:mockup.png, 84 KB", "shot.png84 KB"]);
    expect(screen.getByRole("img", { name: "mockup.png, 84 KB" }).getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    const img = screen.getByRole("img", { name: "Pasted image, 84 KB" }) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    // Until drawn its place is the tile's; drawn, the image shows.
    const preview = img.closest("li") as HTMLElement;
    expect(preview.dataset.state).toBe("drawing");
    fireEvent.load(img);
    expect(preview.dataset.state).toBe("drawn");
    // Failing to draw, it keeps its place and its name.
    fireEvent.error(img);
    expect(preview.dataset.state).toBe("failed");
    expect(screen.getByRole("img", { name: "Pasted image, 84 KB" }).closest("li")).toBe(preview);
    // Remove is its own; removing it moves focus to the next one's remove.
    const removes = screen.getAllByRole("button", { name: "Remove Pasted image" });
    expect(preview.contains(removes[0] as HTMLElement)).toBe(true);
    fireEvent.click(removes[0] as HTMLElement);
    expect(shown()).toEqual(["Pasted imageThis image is larger than 10 MB, the most Ersa sends in one message.", "preview:mockup.png, 84 KB", "shot.png84 KB"]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove Pasted image" }));
  });

  // verifies: FLOW-SEND-MESSAGE-R22
  it("attaches the image of a clipboard that holds text too, and pastes the text as well", async () => {
    render(draw({ onRead: async () => [] }));
    const png = new File([new Uint8Array([1, 2, 3])], "image.png", { type: "image/png" });
    // Copied cells: their text and a picture of them.
    expect(fireEvent.paste(words(), { clipboardData: { files: [png], getData: () => "A1	B1" } })).toBe(true);
    await act(async () => {});
    expect(shown()).toEqual(["preview:Pasted image, 3 bytes"]);
  });

  // verifies: FLOW-SEND-MESSAGE-R08
  it("edges the box in the accent while files are dragged over it, and attaches what is dropped on it alone", async () => {
    let emit: (event: DragDrop) => void = () => {};
    const dragDrop = vi.fn((handler: (event: DragDrop) => void) => ((emit = handler), () => {}));
    const onRead = vi.fn(async (_paths: readonly string[]) => [notes]);
    // Where the box lies: jsdom lays nothing out.
    vi.spyOn(HTMLFormElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 100, right: 400, bottom: 200 } as DOMRect);
    render(createElement(Composer, { autoFocus: false, onSend: async () => true, workspace: "w-1", onRead, dragDrop }));
    const box = () => screen.getByRole("form", { name: "Composer" });
    act(() => emit({ type: "over", x: 50, y: 150 }));
    expect(box().hasAttribute("data-drag-over")).toBe(true);
    act(() => emit({ type: "over", x: 50, y: 20 }));
    expect(box().hasAttribute("data-drag-over")).toBe(false);
    // Dropped off the box: nothing is attached.
    await act(async () => emit({ type: "drop", x: 50, y: 20, paths: ["D:/work/repo/notes.md"] }));
    expect(onRead).not.toHaveBeenCalled();
    act(() => emit({ type: "over", x: 50, y: 150 }));
    act(() => emit({ type: "leave" }));
    expect(box().hasAttribute("data-drag-over")).toBe(false);
    // Dropped on it: each path is read and attached.
    act(() => emit({ type: "over", x: 50, y: 150 }));
    await act(async () => emit({ type: "drop", x: 50, y: 150, paths: ["D:/work/repo/notes.md"] }));
    expect(onRead).toHaveBeenCalledWith(["D:/work/repo/notes.md"]);
    expect(box().hasAttribute("data-drag-over")).toBe(false);
    expect(shown()).toEqual(["notes.md212 lines"]);
  });

  // verifies: FLOW-SEND-MESSAGE-R08
  it("takes no drop while it is unavailable", async () => {
    let emit: (event: DragDrop) => void = () => {};
    const dragDrop = (handler: (event: DragDrop) => void) => ((emit = handler), () => {});
    const onRead = vi.fn(async () => [notes]);
    vi.spyOn(HTMLFormElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 100, right: 400, bottom: 200 } as DOMRect);
    render(createElement(Composer, { autoFocus: false, onSend: async () => true, onRead, dragDrop, unavailable: "reconnecting" }));
    act(() => emit({ type: "over", x: 50, y: 150 }));
    expect(screen.getByRole("form", { name: "Composer" }).hasAttribute("data-drag-over")).toBe(false);
    await act(async () => emit({ type: "drop", x: 50, y: 150, paths: ["D:/a.md"] }));
    expect(onRead).not.toHaveBeenCalled();
  });
});

describe("a drop over a layer above the box", () => {
  // verifies: FLOW-SEND-MESSAGE-R08
  it("is not the box's: what the window shows there takes it", async () => {
    let emit: (event: DragDrop) => void = () => {};
    const dragDrop = (handler: (event: DragDrop) => void) => ((emit = handler), () => {});
    const onRead = vi.fn(async () => [notes]);
    vi.spyOn(HTMLFormElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 100, right: 400, bottom: 200 } as DOMRect);
    const layer = document.createElement("div");
    document.body.append(layer);
    const at = vi.fn(() => layer as Element | null);
    Object.defineProperty(document, "elementFromPoint", { value: at, configurable: true });
    render(createElement(Composer, { autoFocus: false, onSend: async () => true, onRead, dragDrop }));
    act(() => emit({ type: "over", x: 50, y: 150 }));
    expect(screen.getByRole("form", { name: "Composer" }).hasAttribute("data-drag-over")).toBe(false);
    await act(async () => emit({ type: "drop", x: 50, y: 150, paths: ["D:/a.md"] }));
    expect(onRead).not.toHaveBeenCalled();
    // Where the box itself shows, it takes the drop.
    at.mockImplementation(() => screen.getByRole("textbox", { name: "Message" }));
    await act(async () => emit({ type: "drop", x: 50, y: 150, paths: ["D:/a.md"] }));
    expect(onRead).toHaveBeenCalledWith(["D:/a.md"]);
    layer.remove();
  });
});

describe("a system dialog that fails to open", () => {
  const failed = "Ersa couldn't open the dialog to add attachments. Try again.";
  // Rejects the first time it is asked, then gives `then` each time after.
  const failingOnce = (then: Attached[]) => vi.fn<(what: AttachWhat) => Promise<Attached[]>>().mockRejectedValueOnce(new Error("no dialog")).mockResolvedValue(then);
  const chooseFiles = async () => {
    fireEvent.click(attachButton());
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Add files…" }));
    });
  };

  // verifies: FLOW-SEND-MESSAGE-R23
  it("is said before an older line, which shows again once the next attach choice clears it", async () => {
    const refusedChange = "Ersa can't change the model. The session has ended.";
    render(createElement(Composer, { autoFocus: false, onSend: async () => true, workspace: "w-1", refusedChange, onAttach: failingOnce([]) }));
    expect(statusLine()?.textContent).toBe(refusedChange);
    await chooseFiles();
    expect(statusLine()?.textContent).toBe(failed);
    expect(statusLine()?.getAttribute("role")).toBe("alert");
    expect(shown()).toEqual([]);
    await chooseFiles();
    expect(statusLine()?.textContent).toBe(refusedChange);
  });

  // verifies: FLOW-SEND-MESSAGE-R23
  it("is said before a refused message, which shows again once the next attach choice clears it", async () => {
    const sending: Sending = { state: "failed", message: "The session has ended." };
    render(draw({ sending, initialText: "Look", onAttach: failingOnce([]) }));
    await chooseFiles();
    expect(statusLine()?.textContent).toBe(failed);
    await chooseFiles();
    expect(statusLine()?.textContent).toBe("The session has ended.");
  });

  // verifies: FLOW-SEND-MESSAGE-R23
  it("stops being said once a pick attaches something", async () => {
    const onAttach = failingOnce([notes]);
    render(draw({ onAttach }));
    await chooseFiles();
    expect(statusLine()?.textContent).toBe(failed);
    await chooseFiles();
    expect(shown()).toEqual(["notes.md212 lines"]);
    expect(statusLine()).toBeNull();
  });

  // verifies: FLOW-SEND-MESSAGE-R23
  it("stops being said once an image is pasted or a file is dropped", async () => {
    let emit: (event: DragDrop) => void = () => {};
    const dragDrop = (handler: (event: DragDrop) => void) => ((emit = handler), () => {});
    vi.spyOn(HTMLFormElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 100, right: 400, bottom: 200 } as DOMRect);
    render(createElement(Composer, { autoFocus: false, onSend: async () => true, workspace: "w-1", onAttach: vi.fn().mockRejectedValue(new Error("no dialog")), onRead: async () => [notes], dragDrop }));
    await chooseFiles();
    expect(statusLine()?.textContent).toBe(failed);
    const png = new File([new Uint8Array([1, 2, 3])], "image.png", { type: "image/png" });
    fireEvent.paste(words(), { clipboardData: { files: [png], getData: () => "" } });
    await act(async () => {});
    expect(statusLine()).toBeNull();
    await chooseFiles();
    expect(statusLine()?.textContent).toBe(failed);
    act(() => emit({ type: "over", x: 50, y: 150 }));
    await act(async () => emit({ type: "drop", x: 50, y: 150, paths: ["D:/work/repo/notes.md"] }));
    expect(shown()).toEqual(["preview:Pasted image, 3 bytes", "notes.md212 lines"]);
    expect(statusLine()).toBeNull();
  });

  // verifies: FLOW-SEND-MESSAGE-R23
  it("stops being said once a message is sent", async () => {
    const onSend = vi.fn(async () => true);
    render(draw({ onSend, initialText: "Look", onAttach: vi.fn().mockRejectedValue(new Error("no dialog")) }));
    await chooseFiles();
    expect(statusLine()?.textContent).toBe(failed);
    await act(async () => {
      fireEvent.click(send());
    });
    expect(onSend).toHaveBeenCalled();
    expect(statusLine()).toBeNull();
  });
});

describe("a system dialog that fails to open, then a newer line", () => {
  const failed = "Ersa couldn't open the dialog to add attachments. Try again.";
  const chooseFiles = async () => {
    fireEvent.click(attachButton());
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Add files…" }));
    });
  };
  const props = (more: object) =>
    createElement(Composer, { autoFocus: false, onSend: async () => true, workspace: "w-1", onAttach: vi.fn().mockRejectedValue(new Error("no dialog")), ...more });

  const refusedChange = "Ersa can't change the model. The session has ended.";
  const unknown = "Ersa can't tell whether your message reached the agent. If it did, the transcript shows it.";

  // verifies: FLOW-SEND-MESSAGE-R24
  it("ends when a refused change, a refused message or a send Ersa can't tell arrives after it, and does not come back", async () => {
    const arrivals: [object, string][] = [
      [{ refusedChange }, refusedChange],
      [{ sending: { state: "failed", message: "The session has ended." } }, "The session has ended."],
      [{ sending: { state: "unknown" } }, unknown],
    ];
    for (const [arrives, says] of arrivals) {
      const { rerender, unmount } = render(props({}));
      await chooseFiles();
      expect(statusLine()?.textContent).toBe(failed);
      rerender(props(arrives));
      expect(statusLine()?.textContent).toBe(says);
      // Once it goes, nothing is said: the dialog's line is over.
      rerender(props({}));
      expect(statusLine()).toBeNull();
      unmount();
    }
  });

  // verifies: FLOW-SEND-MESSAGE-R24
  it("ends for a newer refused change behind an older refused message, which the status line's order then shows", async () => {
    const older = { sending: { state: "failed", message: "The session has ended." } };
    const { rerender } = render(props(older));
    await chooseFiles();
    expect(statusLine()?.textContent).toBe(failed);
    rerender(props({ ...older, refusedChange }));
    expect(statusLine()?.textContent).toBe("The session has ended.");
  });

  // verifies: FLOW-SEND-MESSAGE-R24
  it("ends for a message refused for an attachment still there, said beside it, leaving the status line empty", async () => {
    const problem = "This image is larger than this session's backend takes.";
    const shotRefused: Attached = { ...shot, problem };
    const { rerender } = render(props({ initialAttachments: [shotRefused] }));
    await chooseFiles();
    expect(statusLine()?.textContent).toBe(failed);
    rerender(props({ initialAttachments: [shotRefused], sending: { state: "failed", message: problem, index: 0 } }));
    expect(statusLine()).toBeNull();
    expect(shown()).toEqual([`shot.png${problem}`]);
  });

  // verifies: FLOW-SEND-MESSAGE-R24
  it("ends for a refusal that goes and comes back with the same words, as after retrying the same change", async () => {
    const { rerender } = render(props({ refusedChange }));
    await chooseFiles();
    expect(statusLine()?.textContent).toBe(failed);
    // The older refusal going leaves the dialog's line.
    rerender(props({}));
    expect(statusLine()?.textContent).toBe(failed);
    rerender(props({ refusedChange }));
    expect(statusLine()?.textContent).toBe(refusedChange);
  });

  // verifies: FLOW-SEND-MESSAGE-R23
  it("stays when one of two older lines goes, the other still there", async () => {
    const message = { sending: { state: "failed", message: "The session has ended." } };
    for (const [both, left] of [
      [{ ...message, refusedChange }, message],
      [{ ...message, refusedChange }, { refusedChange }],
    ] as const) {
      const { rerender, unmount } = render(props(both));
      await chooseFiles();
      expect(statusLine()?.textContent).toBe(failed);
      rerender(props(left));
      expect(statusLine()?.textContent).toBe(failed);
      unmount();
    }
  });

  // verifies: FLOW-SEND-MESSAGE-R23
  it("stays through a send's progress and its end, none of which clears it", async () => {
    const { rerender } = render(props({ sending: { state: "sending", progress: { phase: "copying", share: 0.25 } } }));
    await chooseFiles();
    expect(statusLine()?.textContent).toBe(failed);
    rerender(props({ sending: { state: "sending", progress: { phase: "copying", share: 0.5 } } }));
    expect(statusLine()?.textContent).toBe(failed);
    rerender(props({}));
    expect(statusLine()?.textContent).toBe(failed);
  });

  // verifies: FLOW-SEND-MESSAGE-R23
  it("is said only while the box is available", async () => {
    const { rerender } = render(props({}));
    await chooseFiles();
    expect(statusLine()?.textContent).toBe(failed);
    rerender(props({ unavailable: "detecting" }));
    expect(statusLine()?.textContent).toBe("Detecting the backends on this host…");
  });
});

describe("a session's draft held outside the composer", () => {
  // verifies: FLOW-SEND-MESSAGE-R25
  it("keeps what is in the box when the composer goes, but not an attachment still fading out after its removal", () => {
    // Motion on, so a removed attachment fades before it goes; the stand-in never ends the fade.
    document.documentElement.style.setProperty("--motion-quick", "120ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    motionSetting(false);
    fakeAnimations();
    const draft = localDraft({ text: "Look", attachments: [notes, shot] });
    const { unmount } = render(createElement(Composer, { autoFocus: false, onSend: async () => true, workspace: "w-1", draft }));
    fireEvent.click(screen.getByRole("button", { name: "Remove notes.md" }));
    expect(document.querySelector(".composer-attachment[inert]")?.textContent).toContain("notes.md");
    unmount();
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
    expect(draft.get()).toEqual({ text: "Look", attachments: [shot] });
  });
});

// COMPOSER.md, Attachments; DESIGN.md, Motion: Exit. A removed attachment leaves the message at once, and its chip
// leaves through the motion module's presence: it keeps its place, out of reach, fading out over motion-quick, then
// goes; attached again part-way it turns around; reduced motion, even turned on part-way, takes it at once.
describe("an attachment's chip as it is removed", () => {
  const chips = () => [...document.querySelectorAll<HTMLElement>(".composer-attachment")].map((li) => [li.querySelector(".attachment-name")?.textContent, li.hasAttribute("inert")]);
  const mount = (reduce = false) => {
    document.documentElement.style.setProperty("--motion-quick", "120ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    const setting = motionSetting(reduce);
    const runs = fakeAnimations();
    const draft = localDraft({ text: "", attachments: [notes, shot, src] });
    render(createElement(Composer, { autoFocus: false, onSend: async () => true, workspace: "w-1", draft }));
    fireEvent.click(screen.getByRole("button", { name: "Remove shot.png" }));
    return { setting, runs, draft };
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });

  it("keeps its place, out of reach, fading out over motion-quick, then goes", async () => {
    const { runs, draft } = mount();
    expect(draft.get().attachments).toEqual([notes, src]);
    expect(chips()).toEqual([
      ["notes.md", false],
      ["shot.png", true],
      ["src", false],
    ]);
    expect(runs.map((r) => [r.keyframes, r.options])).toEqual([[[{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "ease-out", direction: "reverse", fill: "forwards" }]]);
    // Focus passes the chip fading out, to the remove of the one that takes its place.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove src" }));
    await act(async () => {
      runs[0]!.animation.finish();
      await ended();
    });
    expect(chips()).toEqual([
      ["notes.md", false],
      ["src", false],
    ]);
  });

  it("turns around, in reach again, when attached again part-way", () => {
    const { runs, draft } = mount();
    act(() => draft.set((d) => ({ ...d, attachments: [notes, shot, src] })));
    expect(runs[0]!.playbackRate).toBe(-1);
    expect(chips().map(([, inert]) => inert)).toEqual([false, false, false]);
  });

  it("goes at once with reduced motion, and when reduced motion is turned on part-way", async () => {
    mount(true);
    expect(chips().map(([name]) => name)).toEqual(["notes.md", "src"]);
    cleanup();
    const { setting } = mount();
    await act(async () => {
      setting.turn(true);
      await ended();
    });
    expect(chips().map(([name]) => name)).toEqual(["notes.md", "src"]);
  });
});
