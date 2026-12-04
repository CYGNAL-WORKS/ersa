import { describe, expect, it } from "vitest";
import type { Attached } from "./attachments";
import { draftAfter } from "./draft";

const file = (path: string): Attached => ({ path, name: path.split("/").at(-1) ?? path, kind: "file", detail: "1 KB" });

describe("a kept draft once its message is answered", () => {
  const a = file("D:/code/a.txt");
  const b = file("D:/code/b.txt");
  const c = file("D:/code/c.txt");

  // verifies: FLOW-SEND-MESSAGE-R02
  it("loses what was sent once Core accepts it, keeping what was written or attached meanwhile", () => {
    expect(draftAfter({ text: "Fix the build", attachments: [a, b] }, "Fix the build", [a, b], true, undefined)).toEqual({ text: "", attachments: [] });
    expect(draftAfter({ text: "And the tests", attachments: [a, b, c] }, "Fix the build", [a, b], true, undefined)).toEqual({ text: "And the tests", attachments: [c] });
  });

  // verifies: FLOW-SEND-MESSAGE-R05
  it("stays as it was when refused", () => {
    const draft = { text: "Fix the build", attachments: [a] };
    expect(draftAfter(draft, "Fix the build", [a], false, { state: "failed", message: "the backend could not be started" })).toBe(draft);
  });

  // verifies: FLOW-SEND-MESSAGE-R10
  it("marks the attachment Core refused by its place, with the reason", () => {
    const after = draftAfter({ text: "Look", attachments: [a, b] }, "Look", [a, b], false, { state: "failed", message: "b.txt is too large", index: 1 });
    expect(after.attachments).toEqual([a, { ...b, problem: "b.txt is too large" }]);
  });
});
