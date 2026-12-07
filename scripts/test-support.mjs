// What the script tests share so they pass on any machine and from any shell.
//
// Git sealed from the configuration of whoever runs the tests: without it a
// test's git reads the user's global and system configuration, so their hooks,
// file-system monitor and commit signing reach test repositories, and a test
// passes on one machine and fails on another. The values are Core's
// (crates/ersa-core/tests/support/sealed.rs).
//
// And the shell Claude Code runs hook commands with, for the tests that run a
// settings command as Claude Code would.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The variables that seal git: an empty global configuration (Git for Windows reads `/dev/null` as its null
 * device too), no system configuration or attributes, git's own identity variables for a commit, and no automatic
 * maintenance (configuration from the environment, which replaces any inherited count since `sealGit` removes it
 * first). */
export const SEALED_GIT = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ATTR_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Ersa Tests",
  GIT_AUTHOR_EMAIL: "tests@ersa.invalid",
  GIT_COMMITTER_NAME: "Ersa Tests",
  GIT_COMMITTER_EMAIL: "tests@ersa.invalid",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "maintenance.auto",
  GIT_CONFIG_VALUE_0: "false",
};

/** Variables that would carry configuration in from the environment the tests run in (a git hook running the tests
 * exports them), removed. */
export const UNSEALING = ["GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT"];

/**
 * Seals `env` in place and returns it. A test file calls it on `process.env` before it runs git, so its own git and
 * the git of the script it tests are sealed. `node --test` runs each file in a process of its own, so no other file
 * is touched.
 */
export function sealGit(env = process.env) {
  for (const name of UNSEALING) delete env[name];
  return Object.assign(env, SEALED_GIT);
}

/**
 * The shell to run a hook command with, as Claude Code does: on Windows, `CLAUDE_CODE_GIT_BASH_PATH` when it is set
 * and exists, else Git for Windows' own `bash.exe`, else `bash`. A bare `bash` on Windows is often the WSL launcher,
 * whose Linux shell has no `node`. Elsewhere, `bash`.
 */
export function hookShell({ platform = process.platform, env = process.env, exists = existsSync, gitExecPath = execPath } = {}) {
  if (platform !== "win32") return "bash";
  const named = env.CLAUDE_CODE_GIT_BASH_PATH;
  if (named && exists(named)) return named;
  // `git --exec-path` is `<Git>/mingw64/libexec/git-core`; Git's bash is `<Git>/bin/bash.exe`.
  const exec = gitExecPath();
  if (exec) {
    const bash = join(exec, "..", "..", "..", "bin", "bash.exe");
    if (exists(bash)) return bash;
  }
  return "bash";
}

function execPath() {
  const r = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/**
 * The environment that points git at a hostile home under `dir`, as Core's tests build it: its global configuration
 * runs a failing `pre-commit` and `post-checkout` hook and signs every commit with a program that does not exist, and
 * a system configuration file says the same. Git that reads either fails to commit.
 */
export function hostileHome(dir) {
  const home = join(dir, "home");
  const hooks = join(home, "hooks");
  mkdirSync(hooks, { recursive: true });
  for (const hook of ["pre-commit", "post-checkout"]) {
    // Git runs a hook only when it is executable; Git for Windows runs any.
    writeFileSync(join(hooks, hook), "#!/bin/sh\necho the global hook ran >&2\nexit 1\n", { mode: 0o755 });
  }
  const config = `[core]\n\thooksPath = ${hooks.replaceAll("\\", "/")}\n[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = ersa-test-no-such-gpg\n`;
  writeFileSync(join(home, ".gitconfig"), config);
  const system = join(dir, "system-gitconfig");
  writeFileSync(system, config);
  return { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), GIT_CONFIG_SYSTEM: system };
}
