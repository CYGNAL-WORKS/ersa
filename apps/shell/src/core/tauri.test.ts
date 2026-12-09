import { describe, expect, it, vi } from "vitest";
import type { CoreEvent } from "./client";

// The Tauri channel the client creates, faked: what the Shell would send arrives through `onmessage`.
const channels: { onmessage: (message: unknown) => void }[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: (message: unknown) => void = () => {};
    constructor() {
      channels.push(this);
    }
  },
  invoke: vi.fn(async () => ({ how: "attached", hello: {} })),
}));

const { tauriClient } = await import("./tauri");

describe("the Tauri client", () => {
  // #933: the Shell sends the events it read together as one channel message.
  it("hands each event of a message to the handler alone, in order", async () => {
    const got: CoreEvent[] = [];
    await tauriClient.attach((event) => got.push(event));
    const sent: CoreEvent[] = [
      { kind: "notification", method: "core.notice", params: { level: "info", message: "one" } },
      { kind: "notification", method: "core.notice", params: { level: "info", message: "two" } },
      { kind: "lost", reason: "The connection closed." },
    ] as CoreEvent[];
    channels.at(-1)?.onmessage(sent);
    expect(got).toEqual(sent);
  });
});
