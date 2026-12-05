// The owner's limits on any run of his real Claude Code, as the live harness keeps them (#836;
// docs/agents/live-checks.md): only on his word, on the cheapest model, and nothing left behind in his Claude folder.
// The harness signs in nowhere and never touches his running Ersa or its data; those it keeps by itself.
//
// No Playwright here, so the rules are tested without a window or a CLI (real-claude.test.ts).

import { existsSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
// @ts-expect-error: a plain script without type declarations.
import { encodeCwd as encodeCwdUntyped } from "../../../scripts/claude-invocation.mjs";

/** The CLI's folder name for a working directory under its `projects/`: the recorders' copy, so the two never differ. */
const encodeCwd = encodeCwdUntyped as (cwd: string) => string;

/**
 * The variable the owner sets, to `1`, for a run in which live checks may run his real Claude Code. Only he sets it,
 * and only for that run; a session never does.
 */
export const OWNER_WORD = "ERSA_OWNER_ALLOWS_REAL_CLAUDE";

/** The model every session of a real-backend check runs on: the cheapest the CLI offers, as the recorders choose. */
export const CHEAPEST_MODEL = "haiku";

/** Why a check that asks for the real Claude Code is skipped in this run, or `undefined` when the owner allowed it. */
export function refusal(env: NodeJS.ProcessEnv): string | undefined {
  if (env[OWNER_WORD] === "1") return undefined;
  return `This check runs the real Claude Code, which spends the owner's usage, so it runs only when the owner sets ${OWNER_WORD}=1 for the run (docs/agents/live-checks.md).`;
}

/**
 * Core's environment for a real-backend check: the caller's, with the cheapest model named for every session that
 * names none (the CLI reads `ANTHROPIC_MODEL` when it is given no `--model`), and the CLI to run. That is the
 * `claude` the machine finds, since Core prefers `ERSA_CLAUDE` and one inherited from the caller is not the real CLI;
 * or `program` when a check names one, as the harness's own check names the stand-in.
 */
export function realClaudeEnv(env: NodeJS.ProcessEnv, program?: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, ANTHROPIC_MODEL: CHEAPEST_MODEL };
  if (program === undefined) delete out.ERSA_CLAUDE;
  else out.ERSA_CLAUDE = program;
  return out;
}

/** The CLI's configuration folder, where it files session records: `CLAUDE_CONFIG_DIR` when set, else `~/.claude`. */
export function claudeConfigDir(env: NodeJS.ProcessEnv): string {
  return env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude");
}

/**
 * Removes what the check's own sessions left in the CLI's configuration folder `config`, as the recorders remove
 * theirs, and returns what it could not remove:
 *
 * - the record folder (`projects/<encoded folder>`) of every folder in `dir`, the test's own temporary folder, where
 *   every session of the check ran. The folder name is made from each path, never found by listing `projects/`.
 * - the registry file (`sessions/<pid>.json`) a CLI the harness ended leaves, read only for the check's own processes
 *   `pids`, and removed only when it names a folder in `dir`, since Windows may have given that id to another CLI since.
 *
 * Nothing else of `config` is read or listed.
 */
export function removeRecords(dir: string, config: string, pids: number[]): string[] {
  const failed: string[] = [];
  const remove = (target: string) => {
    try {
      rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      failed.push(target);
    }
  };
  for (const folder of foldersIn(dir)) {
    // The CLI names the folder by the path it was started in, which may be the long form of a short temp path.
    const names = new Set([folder, longForm(folder)].map((cwd) => path.join(config, "projects", encodeCwd(cwd))));
    for (const records of names) if (existsSync(records)) remove(records);
  }
  for (const pid of pids) {
    const file = path.join(config, "sessions", `${pid}.json`);
    if (!existsSync(file)) continue;
    let cwd: unknown;
    try {
      cwd = (JSON.parse(readFileSync(file, "utf8")) as { cwd?: unknown }).cwd;
    } catch {
      // Unreadable or not JSON: not known to be the check's, so left.
      continue;
    }
    if (typeof cwd === "string" && within(dir, cwd)) remove(file);
  }
  return failed;
}

/** Each session whose model is not the cheapest: asked for another model, or reported on one, by what it names. */
export function notCheapest(sessions: { model?: string | null; model_request?: string | null }[]): string[] {
  const off: string[] = [];
  for (const { model, model_request } of sessions) {
    if (model_request && model_request !== "default" && model_request !== CHEAPEST_MODEL) off.push(model_request);
    else if (model && !model.includes(CHEAPEST_MODEL)) off.push(model);
  }
  return off;
}

/** `dir` and every folder below it; links are not followed, so nothing outside it is reached. */
function foldersIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const found = [dir];
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isDirectory()) found.push(path.join(entry.parentPath, entry.name));
  }
  return found;
}

/** The path as Windows names it in full, short names expanded; the path itself when it cannot be read. */
function longForm(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch {
    return folder;
  }
}

/** Whether `cwd` is `dir` or lies in it, in either form, letter case aside as Windows ignores it. */
function within(dir: string, cwd: string): boolean {
  return [dir, longForm(dir)].some((root) => {
    const rel = path.relative(root.toLowerCase(), path.resolve(cwd).toLowerCase());
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  });
}
