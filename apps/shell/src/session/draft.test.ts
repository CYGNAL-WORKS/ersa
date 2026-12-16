import { describe, expect, it } from "vitest";
import type { Attached } from "./attachments";
import { answered, localDraft, movingDraft, restaged, sessionDrafts } from "./draft";

const file = (path: string): Attached => ({ path, name: path.split("/").at(-1) ?? path, kind: "file", detail: "1 KB" });

describe("a draft once its message is answered", () => {
  const a = file("D:/code/a.txt");
  const b = file("D:/code/b.txt");
  const c = file("D:/code/c.txt");

  // verifies: FLOW-SEND-MESSAGE-R02
  it("loses what was sent once Core accepts it, keeping what was written or attached meanwhile", () => {
    const sent = { text: "Fix the build", attachments: [a, b] };
    expect(answered(sent, sent, true)).toEqual({ text: "", attachments: [] });
    expect(answered({ text: "And the tests", attachments: [a, b, c] }, sent, true)).toEqual({ text: "And the tests", attachments: [c] });
  });

  // verifies: FLOW-SEND-MESSAGE-R05
  it("stays as it was when refused", () => {
    const draft = { text: "Fix the build", attachments: [a] };
    expect(answered(draft, draft, false, { state: "failed", message: "the backend could not be started" })).toBe(draft);
  });

  // verifies: FLOW-SEND-MESSAGE-R10
  it("marks the attachment Core refused by its place, with the reason", () => {
    const draft = { text: "Look", attachments: [a, b] };
    const after = answered(draft, draft, false, { state: "failed", message: "b.txt is too large", index: 1 });
    expect(after.attachments).toEqual([a, { ...b, problem: "b.txt is too large" }]);
  });
});

describe("a draft given back its first message", () => {
  const a = file("D:/code/a.txt");
  const b = file("D:/code/b.txt");

  // verifies: FLOW-NEW-SESSION-R59
  it("holds the message, then anything written meanwhile on a new line, and the message's attachments first", () => {
    const sent = { text: "Fix the build", attachments: [a] };
    expect(restaged({ text: "", attachments: [] }, sent)).toEqual(sent);
    expect(restaged({ text: "and the tests", attachments: [b] }, sent)).toEqual({ text: "Fix the build\nand the tests", attachments: [a, b] });
    // An attachment the message already holds is not held twice, whatever the letter case of its path.
    expect(restaged({ text: "", attachments: [file("d:/CODE/a.txt"), b] }, sent).attachments).toEqual([a, b]);
    // A message of attachments alone keeps what was written meanwhile as it was.
    expect(restaged({ text: "and the tests", attachments: [] }, { text: "", attachments: [a] })).toEqual({ text: "and the tests", attachments: [a] });
  });
});

describe("a session's draft", () => {
  // verifies: FLOW-SEND-MESSAGE-R25
  it("is one per session, the same each time, and tells who listens when it changes", () => {
    const draftOf = sessionDrafts();
    expect(draftOf("s1")).toBe(draftOf("s1"));
    let heard = 0;
    const stop = draftOf("s1").subscribe(() => heard++);
    draftOf("s1").set((d) => ({ ...d, text: "Half a thought" }));
    expect(draftOf("s1").get().text).toBe("Half a thought");
    expect(draftOf("s2").get().text).toBe("");
    stop();
    draftOf("s1").set((d) => ({ ...d, text: "" }));
    expect(heard).toBe(1);
    expect(localDraft({ text: "Mine", attachments: [] }).get().text).toBe("Mine");
  });
});

describe("the new-session screen's draft", () => {
  it("moves to the session its first message starts: seeded from what it held, then writing there, heard as before", () => {
    const draftOf = sessionDrafts();
    const screen = movingDraft();
    let heard = 0;
    screen.subscribe(() => heard++);
    screen.set((d) => ({ ...d, text: "Fix it, and the tests" }));
    screen.moveTo(draftOf("s1"), (held) => answered(held, { text: "Fix it", attachments: [] }, true));
    expect(draftOf("s1").get().text).toBe("Fix it, and the tests");
    // An attachment that arrives late, picked while the session started, lands in the session's draft.
    const late = { kind: "file" as const, path: "D:/code/late.txt", name: "late.txt", detail: "" };
    screen.set((d) => ({ ...d, attachments: [...d.attachments, late] }));
    expect(draftOf("s1").get().attachments).toEqual([late]);
    expect(screen.get()).toBe(draftOf("s1").get());
    expect(heard).toBe(3);
  });
});
