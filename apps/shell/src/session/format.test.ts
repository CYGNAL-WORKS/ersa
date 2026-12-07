import { describe, expect, it } from "vitest";
import { pathName, size } from "./format";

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
