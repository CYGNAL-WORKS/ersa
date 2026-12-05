// What the live harness does about the real Claude Code (#836): it runs only on the owner's word, then on the cheapest
// model, and the records its sessions leave in the person's Claude folder go when the test ends. No test here starts
// any CLI.

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error: a plain script without type declarations.
import { encodeCwd } from "../../../scripts/claude-invocation.mjs";
import { CHEAPEST_MODEL, OWNER_WORD, claudeConfigDir, notCheapest, realClaudeEnv, refusal, removeRecords } from "./real-claude";

describe("the owner's word", () => {
  it("is the variable set to 1, and nothing else", () => {
    expect(OWNER_WORD).toBe("ERSA_OWNER_ALLOWS_REAL_CLAUDE");
    expect(refusal({ ERSA_OWNER_ALLOWS_REAL_CLAUDE: "1" })).toBeUndefined();
    for (const env of [{}, { ERSA_OWNER_ALLOWS_REAL_CLAUDE: "" }, { ERSA_OWNER_ALLOWS_REAL_CLAUDE: "0" }, { ERSA_OWNER_ALLOWS_REAL_CLAUDE: "true" }]) {
      expect(refusal(env)).toMatch(/real Claude Code/);
      // The message names the variable, so whoever reads the skip knows what turns it on.
      expect(refusal(env)).toContain("ERSA_OWNER_ALLOWS_REAL_CLAUDE=1");
    }
  });
});

describe("Core's environment for a real-backend check", () => {
  it("names the cheapest model, whatever the caller's environment named", () => {
    expect(CHEAPEST_MODEL).toBe("haiku");
    const env = realClaudeEnv({ ANTHROPIC_MODEL: "opus", PATH: "x" });
    expect(env.ANTHROPIC_MODEL).toBe("haiku");
    expect(env.PATH).toBe("x");
  });

  it("runs the machine's own claude, never an ERSA_CLAUDE inherited from the caller", () => {
    expect(realClaudeEnv({ ERSA_CLAUDE: "stale.exe" })).not.toHaveProperty("ERSA_CLAUDE");
  });

  it("runs the program the check names as the real one, when it names one", () => {
    expect(realClaudeEnv({ ERSA_CLAUDE: "stale.exe" }, "stand-in.exe").ERSA_CLAUDE).toBe("stand-in.exe");
  });

  it("leaves the caller's environment as it was", () => {
    const caller = { ANTHROPIC_MODEL: "opus", ERSA_CLAUDE: "stale.exe" };
    realClaudeEnv(caller);
    expect(caller).toEqual({ ANTHROPIC_MODEL: "opus", ERSA_CLAUDE: "stale.exe" });
  });
});

describe("the person's Claude folder", () => {
  it("is CLAUDE_CONFIG_DIR when set, else .claude in the home folder", () => {
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: "C:\\elsewhere" })).toBe("C:\\elsewhere");
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: "" })).toBe(path.join(homedir(), ".claude"));
    expect(claudeConfigDir({})).toBe(path.join(homedir(), ".claude"));
  });
});

describe("removing the check's records", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const folder = (prefix: string) => {
    const dir = mkdtempSync(path.join(tmpdir(), prefix));
    made.push(dir);
    return dir;
  };
  const write = (file: string, text = "") => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };

  it("removes the record folders of the test's own folders and the registry files of its own CLIs, and nothing else", () => {
    const dir = folder("ersa-live-");
    const config = folder("claude-config-");
    const project = path.join(dir, "shelf-check");
    const worktree = path.join(dir, "data", "worktrees", "one");
    mkdirSync(project, { recursive: true });
    mkdirSync(worktree, { recursive: true });
    const outside = folder("not-the-check-");
    const records = (cwd: string) => path.join(config, "projects", encodeCwd(cwd));
    write(path.join(records(project), "a.jsonl"), "{}\n");
    write(path.join(records(worktree), "b.jsonl"), "{}\n");
    write(path.join(records(outside), "c.jsonl"), "{}\n");
    const registry = (pid: number, cwd: string) => write(path.join(config, "sessions", `${pid}.json`), JSON.stringify({ pid, cwd }));
    registry(101, project);
    // The check's CLI was ended, and Windows gave its id to someone else's session before the check looked.
    registry(102, outside);
    // Not one of the check's processes, though it ran in the check's folder: never read.
    registry(103, project);

    expect(removeRecords(dir, config, [101, 102, 104])).toEqual([]);

    expect(readdirSync(path.join(config, "projects"))).toEqual([encodeCwd(outside)]);
    expect(readdirSync(path.join(config, "sessions")).sort()).toEqual(["102.json", "103.json"]);
  });

  it("leaves a folder that has no Claude folder as it is", () => {
    const dir = folder("ersa-live-");
    const config = path.join(folder("claude-config-"), "absent");
    expect(removeRecords(dir, config, [1])).toEqual([]);
  });
});

describe("the models a check's sessions ran on", () => {
  it("passes the cheapest model, asked for or left to the default", () => {
    expect(
      notCheapest([
        { model_request: "haiku", model: "claude-haiku-5-5" },
        { model_request: "default", model: "claude-haiku-5-5" },
        {},
        { model: "claude-haiku-4-5-20251001" },
      ]),
    ).toEqual([]);
  });

  it("names each session asked to run on another model, or reported on one", () => {
    expect(notCheapest([{ model_request: "sonnet" }, { model: "claude-opus-5-5" }, { model_request: "haiku", model: "claude-haiku-5-5" }])).toEqual([
      "sonnet",
      "claude-opus-5-5",
    ]);
  });
});
