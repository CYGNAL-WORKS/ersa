// @vitest-environment jsdom
// The delete question as the user reads it (FLOW-ARCHIVE-DELETE-SESSION, step 4; docs/design/RAIL.md, The delete
// question): its words from a `workspace.changes` answer, its buttons in each phase, and where focus goes.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { motionSetting } from "../theme/motion/testing";
import type { Workspace, WorkspaceChanges } from "../protocol/core-api.gen";
import { type DeletePhase, whatGoes } from "../session/deletion";
import { DeleteQuestion } from "./DeleteQuestion";

afterEach(cleanup);

const isolated: Workspace = { id: "w1", project_id: "p1", kind: "isolated", path: "D:\\ws\\ersa-1", vcs_ref: "ersa/fix-build", state: "ready" };
const root: Workspace = { ...isolated, id: "w0", kind: "root", path: "D:\\Projects\\ersa", vcs_ref: "" };
const clean: WorkspaceChanges = { uncommitted: 0, ignored: 0, unshared: 0, stranded: 0, sessions: 1, unrecorded: false, token: "t" };

const calls: string[] = [];
function show(phase: Exclude<DeletePhase, { kind: "deleted" }>) {
  calls.length = 0;
  render(
    createElement(DeleteQuestion, {
      title: "Fix the build",
      phase,
      onConfirm: () => calls.push("confirm"),
      onTryAgain: () => calls.push("tryAgain"),
      onCancel: () => calls.push("cancel"),
    }),
  );
  return screen.getByRole("dialog");
}
// A conversation the backend never carried on: it goes whole.
const asking = (workspace: Workspace, changes?: Partial<WorkspaceChanges>, changed = false) =>
  show({ kind: "asking", goes: whatGoes(workspace, changes && { ...clean, ...changes }), changed, earlier: false });
const button = (name: string) => screen.getByRole("button", { name });

describe("what the delete question says of the conversation", () => {
  const conversation = (earlier?: boolean) =>
    show({ kind: "asking", goes: whatGoes(root, undefined), changed: false, ...(earlier === undefined ? {} : { earlier }) }).textContent;

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R17
  it("says the conversation is deleted for good when it has no earlier records", () => {
    expect(conversation(false)).toContain("The conversation is permanently deleted.");
  });

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R17
  it("says only the latest part goes when the backend carried the conversation on from earlier records", () => {
    const said = conversation(true);
    expect(said).toContain("The latest part of the conversation is permanently deleted. Its earlier parts aren't deleted.");
    expect(said).not.toContain("The conversation is permanently deleted");
  });

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R17
  it("promises nothing of earlier parts while Ersa doesn't know whether there are any", () => {
    const said = conversation();
    expect(said).toContain("This session's part of the conversation is permanently deleted. Any other parts aren't deleted.");
    expect(said).not.toContain("The conversation is permanently deleted");
  });

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R17
  it("keeps what it said while deleting and after a failure, and says nothing of the whole going while it reads", () => {
    expect(show({ kind: "deleting", goes: whatGoes(root, undefined), earlier: true }).textContent).toContain("Its earlier parts aren't deleted.");
    cleanup();
    expect(show({ kind: "reading" }).textContent).toContain("This session's part of the conversation is permanently deleted.");
    // A failed deletion goes on saying what the question said.
    cleanup();
    expect(show({ kind: "failed", reason: "The folder is in use.", earlier: false }).textContent).toContain("The conversation is permanently deleted.");
  });
});

describe("the delete question's words", () => {
  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R04
  it("names the session, says the conversation goes for good, names the branch, and counts what is lost", () => {
    const dialog = asking(isolated, { uncommitted: 3, ignored: 1, unshared: 2, stranded: 2 });
    expect(dialog.textContent).toContain("Delete Fix the build?");
    expect(dialog.textContent).toContain("The conversation is permanently deleted.");
    expect(dialog.textContent).toContain("The session's folder and branch ersa/fix-build are deleted too.");
    expect(dialog.textContent).toContain("3 uncommitted or untracked files, 1 ignored file, and 2 commits no branch holds will be lost.");
    expect(dialog.textContent).not.toContain("is kept");
    // The confirming button says it deletes them too.
    expect(button("Delete and lose them")).toBeTruthy();
  });

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R04
  it("says the branch is kept and why when it holds commits that exist nowhere else", () => {
    const dialog = asking(isolated, { unshared: 4, stranded: 0 });
    expect(dialog.textContent).toContain("The session's folder is deleted too, but its branch ersa/fix-build is kept.");
    expect(dialog.textContent).toContain("The branch holds commits that exist nowhere else.");
    expect(dialog.textContent).not.toContain("will be lost");
    expect(button("Delete")).toBeTruthy();
  });

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R04
  it("says the files stay, and where, for the project's own folder", () => {
    const dialog = asking(root);
    expect(dialog.textContent).toContain("Its files stay in D:\\Projects\\ersa.");
    expect(dialog.textContent).not.toContain("folder is deleted");
    expect(button("Delete")).toBeTruthy();
  });

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R04
  it("says the files stay for a workspace another session uses, however much they hold", () => {
    const dialog = asking(isolated, { uncommitted: 7, sessions: 2 });
    expect(dialog.textContent).toContain("Its files stay in D:\\ws\\ersa-1.");
    expect(dialog.textContent).not.toContain("will be lost");
  });

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R10
  it("says commits on a detached checkout can't be counted, in place of a count, when git lost the record", () => {
    const dialog = asking(isolated, { uncommitted: 2, unrecorded: true });
    expect(dialog.textContent).toContain(
      "2 uncommitted or untracked files will be lost. Commits made on a detached checkout can't be counted and may be lost with the folder.",
    );
    expect(dialog.textContent).not.toContain("no branch holds");
    expect(button("Delete and lose them")).toBeTruthy();
  });

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R08
  it("says what would be lost changed when it asks again", () => {
    const dialog = asking(isolated, { uncommitted: 1 }, true);
    expect(dialog.textContent).toContain("What would be lost changed since you were asked.");
    expect(document.activeElement).toBe(button("Cancel"));
  });
});

describe("the delete question's buttons", () => {
  it("starts with focus on Cancel; Cancel and Escape cancel; confirming confirms", () => {
    const dialog = asking(isolated);
    expect(document.activeElement).toBe(button("Cancel"));
    fireEvent.click(button("Delete"));
    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent.click(button("Cancel"));
    expect(calls).toEqual(["confirm", "cancel", "cancel"]);
  });

  it("keeps focus within it: Tab from the last button wraps to the first", () => {
    asking(isolated);
    button("Delete").focus();
    fireEvent.keyDown(button("Delete"), { key: "Tab" });
    expect(document.activeElement).toBe(button("Cancel"));
    fireEvent.keyDown(button("Cancel"), { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(button("Delete"));
  });

  it("makes both buttons and Escape unavailable while the deletion runs", () => {
    const dialog = show({ kind: "deleting", goes: whatGoes(isolated, clean) });
    expect((button("Cancel") as HTMLButtonElement).disabled).toBe(true);
    expect((button("Deleting…") as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(calls).toEqual([]);
  });

  // verifies: FLOW-ARCHIVE-DELETE-SESSION-R07
  it("shows a failure's reason with Try again, which takes focus", () => {
    const dialog = show({ kind: "failed", reason: "The folder is in use by another program." });
    expect(dialog.textContent).toContain("Ersa couldn't delete this session.");
    expect(dialog.textContent).toContain("The folder is in use by another program.");
    expect(document.activeElement).toBe(button("Try again"));
    fireEvent.click(button("Try again"));
    expect(calls).toEqual(["tryAgain"]);
  });

  it("keeps focus in the dialog through Try again, and on Cancel each time it asks", () => {
    const props = { title: "Fix the build", onConfirm: () => {}, onTryAgain: () => {}, onCancel: () => {} };
    const at = (phase: Exclude<DeletePhase, { kind: "deleted" }>) => createElement(DeleteQuestion, { ...props, phase });
    const { rerender } = render(at({ kind: "failed", reason: "The folder is in use." }));
    expect(document.activeElement).toBe(button("Try again"));
    rerender(at({ kind: "reading" }));
    expect(document.activeElement).toBe(button("Cancel"));
    rerender(at({ kind: "asking", changed: false, goes: whatGoes(isolated, clean) }));
    expect(document.activeElement).toBe(button("Cancel"));
    // Asked again twice in a row: focus goes back to Cancel each time.
    for (let i = 0; i < 2; i++) {
      (screen.getAllByRole("button")[1] as HTMLButtonElement).focus();
      rerender(at({ kind: "asking", changed: true, goes: whatGoes(isolated, { ...clean, uncommitted: i + 1 }) }));
      expect(document.activeElement).toBe(button("Cancel"));
    }
  });

  it("takes no focus away when the rest of the window is pressed, so Escape still reaches it", () => {
    const dialog = asking(isolated);
    // A press outside is held, so focus stays on Cancel; a press inside acts as usual.
    expect(fireEvent.mouseDown(document.body)).toBe(false);
    expect(document.activeElement).toBe(button("Cancel"));
    expect(fireEvent.mouseDown(button("Delete"))).toBe(true);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(calls).toEqual(["cancel"]);
  });

  describe("when what it says changes its height", () => {
    const props = { title: "Fix the build", onConfirm: () => {}, onTryAgain: () => {}, onCancel: () => {} };
    const asked = { kind: "asking", goes: whatGoes(isolated, clean), changed: false } as const;
    // A mistyped token reads as nothing, as it does on the page.
    const tokens: Record<string, string> = { "--motion-settle": "260ms", "--motion-ease-out": "cubic-bezier(0, 0, 0.2, 1)", "--motion-ease-in-out": "wrong" };
    let height = 171;
    // The height it would have once a running ease is cancelled.
    let natural = 171;
    let cancelled = 0;
    function growing() {
      height = 171;
      natural = 171;
      cancelled = 0;
      // Motion on: with reduced motion, or where the window can't say, nothing eases.
      motionSetting(false);
      const animate = vi.fn(
        () =>
          ({
            cancel: () => {
              cancelled += 1;
              height = natural;
            },
          }) as Animation,
      );
      HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ height }) as DOMRect);
      vi.spyOn(window, "getComputedStyle").mockImplementation(
        () => ({ getPropertyValue: (name: string) => tokens[name] ?? "" }) as CSSStyleDeclaration,
      );
      return animate;
    }
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
    });

    it("eases to the new height over motion-settle and takes no ease as it opens", () => {
      const animate = growing();
      const { rerender } = render(createElement(DeleteQuestion, { ...props, phase: { kind: "reading" } }));
      expect(animate).not.toHaveBeenCalled();
      height = 242;
      rerender(createElement(DeleteQuestion, { ...props, phase: asked }));
      expect(animate).toHaveBeenCalledWith([{ height: "171px" }, { height: "242px" }], { duration: 260, easing: "cubic-bezier(0, 0, 0.2, 1)" });
    });

    it("starts a second change from where a running ease has got to, and cancels that ease", () => {
      const animate = growing();
      const { rerender } = render(createElement(DeleteQuestion, { ...props, phase: { kind: "reading" } }));
      height = 242;
      rerender(createElement(DeleteQuestion, { ...props, phase: asked }));
      // Part way through, the failure's reason arrives.
      height = 200;
      natural = 300;
      rerender(createElement(DeleteQuestion, { ...props, phase: { kind: "failed", reason: "The folder is in use." } }));
      expect(cancelled).toBe(1);
      expect(animate).toHaveBeenLastCalledWith([{ height: "200px" }, { height: "300px" }], expect.anything());
    });

    it("holds the buttons at its foot whether it grows or shrinks: its body both grows and gives way", () => {
      const body = /\.dialog-body \{([^}]*)\}/.exec(readFileSync(join(import.meta.dirname, "Dialog.css"), "utf8"))?.[1] ?? "";
      expect(body).toContain("flex: 1 1 auto;");
      expect(body).toContain("min-height: 0;");
    });

    it("appears at once with reduced motion on", () => {
      const animate = growing();
      vi.stubGlobal("matchMedia", () => ({ matches: true }));
      const { rerender } = render(createElement(DeleteQuestion, { ...props, phase: { kind: "reading" } }));
      height = 242;
      rerender(createElement(DeleteQuestion, { ...props, phase: asked }));
      expect(animate).not.toHaveBeenCalled();
    });
  });

  it("can't be confirmed while it reads what would be lost", () => {
    const dialog = show({ kind: "reading" });
    expect(dialog.textContent).toContain("Checking what would be lost…");
    expect((button("Delete") as HTMLButtonElement).disabled).toBe(true);
  });
});
