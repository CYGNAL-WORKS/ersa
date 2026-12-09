import { describe, expect, it } from "vitest";
import { pathName, size, tokens } from "./format";

describe("a size", () => {
  it("reads sizes in steps of 1024, with one decimal under ten", () => {
    expect(size(512)).toBe("512 bytes");
    expect(size(1)).toBe("1 byte");
    expect(size(1536)).toBe("1.5 KB");
    expect(size(1024)).toBe("1 KB");
    expect(size(5 * 1024 * 1024 * 1024)).toBe("5 GB");
    expect(size(1024 * 1024 - 1)).toBe("1 MB");
  });
});

describe("a path's name", () => {
  it("is its last part, by either slash and past any trailing one", () => {
    expect(pathName("notes/todo.md")).toBe("todo.md");
    expect(pathName("C:\\Users\\me\\ersa\\")).toBe("ersa");
  });
});

// The running turn's foot shows its output tokens so.
describe("the running turn's output tokens", () => {
  it("writes a count under 1,000 as it is", () => {
    expect(tokens(1)).toBe("1 token");
    expect(tokens(348)).toBe("348 tokens");
    expect(tokens(999)).toBe("999 tokens");
  });

  it("writes thousands with one decimal below 10k and none from 10k, then millions the same way", () => {
    expect(tokens(1_000)).toBe("1.0k tokens");
    expect(tokens(1_234)).toBe("1.2k tokens");
    expect(tokens(9_949)).toBe("9.9k tokens");
    expect(tokens(48_200)).toBe("48k tokens");
    expect(tokens(1_300_000)).toBe("1.3M tokens");
    expect(tokens(12_400_000)).toBe("12M tokens");
  });

  it("takes the next band when rounding reaches it", () => {
    expect(tokens(9_960)).toBe("10k tokens");
    expect(tokens(999_600)).toBe("1.0M tokens");
  });

  it("shows nothing until there is a count of any", () => {
    expect(tokens(0)).toBeUndefined();
    expect(tokens(-3)).toBeUndefined();
    expect(tokens(Number.NaN)).toBeUndefined();
  });
});
