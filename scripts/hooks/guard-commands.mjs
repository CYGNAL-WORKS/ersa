#!/usr/bin/env node
// Claude Code PreToolUse hook on Bash and PowerShell: refuses a command that
// opens through the Windows shell, runs a package it may download (`npx`),
// installs packages online (CLAUDE.md, Stack), or sets the variable that lets
// a live check run the owner's real backend, which only he sets
// (docs/agents/live-checks.md). Every command a session runs, runs on the
// owner's machine; a launcher given a bad argument puts a dialog on his screen.
//
// It reads the command as text: each simple command's first word, at the
// start or after `;`, `&`, `|`, a newline or a bracket, and the command inside
// a nested `cmd /c`, `powershell -Command` or `bash -c`. Quoted text and
// heredoc or here-string bodies are data, not commands, so a commit message
// that names `npx` passes. The owner's variable is looked for in the whole
// command, quotes and heredocs included, since a quoted argument or a heredoc
// can set it; a command that only names it, as a search does, passes.
//
// Exit 0 allows the tool call. Exit 2 blocks it and feeds stderr back to the agent.
// This is a guardrail against habit, not a security boundary: a script the
// command runs is not read.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LAUNCHER =
  "opens through the Windows shell, and a bad argument there puts a dialog on the owner's screen (CLAUDE.md, Stack). " +
  "Run the program directly, by its path, with no launcher and no priority.";
const NPX =
  "can download and run a package. Run a tool the repository installs with `pnpm exec <tool>` in apps/shell, or from node_modules by its path, as scripts/check.mjs does.";
const INSTALL =
  "installs packages online. Install the interface's packages with `node scripts/install-packages.mjs` from the repository root, which installs offline; installing online is the owner's call.";

// The owner's word for a run on a real backend: any name under this prefix, one per backend.
const OWNER_ONLY = "ERSA_OWNER_ALLOWS_REAL_[A-Z0-9_]+";
const realBackend = (name) =>
  `sets ${name}, which only the owner sets, for one run on the real backend (docs/agents/live-checks.md). ` +
  "Leave that run to him and say so in the pull request's Evidence. A command that only names it runs: search for the name alone, and put a commit message that shows it set in a file (`git commit -F <file>`).";

// The ways a command sets it: an assignment (`X=1`, `export X=1`, `env "X=1"`,
// `$env:X = 1`, `process.env.X = 1`, `process.env["X"] = 1`), an object key
// (`{ ...process.env, X: "1" }`), or a command that takes the name and sets it.
const N = String.raw`\b(${OWNER_ONLY})\b`;
const SETS = [
  new RegExp(String.raw`${N}['"\]}]*\s*=(?!=)`),
  new RegExp(String.raw`(?<!env:)${N}['"]?\s*:(?!:)`, "i"),
  new RegExp(String.raw`\b(?:setx|export)\b[^\n;&|]*${N}`, "i"),
  new RegExp(String.raw`\bprintf\s+-v\s+['"]?${N}`),
  new RegExp(String.raw`SetEnvironmentVariable\s*\(\s*['"]?${N}`, "i"),
  new RegExp(String.raw`\breg(?:\.exe)?\s+add\b[^\n;&|]*${N}`, "i"),
  new RegExp(String.raw`\b(?:set-item|new-item|set-content|add-content|copy-item|move-item|rename-item|si|ni|sc|ac|cpi|mi|rni)\b[^\n;|]*\benv:${N}`, "i"),
];

// What each command name means; `start` is cmd's launcher, and in PowerShell an alias of Start-Process.
const LAUNCHERS = new Set(["start", "start-process", "saps", "explorer", "invoke-item", "ii"]);
const INSTALLERS = new Set(["npm", "pnpm", "yarn"]);
const INSTALLS = new Set(["install", "i", "add", "ci", "update", "up", "upgrade"]);

// Where a nested shell's command starts: after `cmd /c`, `powershell -Command`, `bash -c`.
const NESTED = /\bcmd(?:\.exe)?\s+(?:\/\/?|-)[ck]\s+|\b(?:powershell|pwsh)(?:\.exe)?(?:\s+-(?!c\b|command\b)\w+(?:\s+(?!-)[^\s"']+)?)*\s+-(?:c|command)\s+|\b(?:ba|z)?sh(?:\.exe)?\s+-c\s+/gi;
const QUOTED = /"(?:[^"\\`]|[\\`].)*"|'[^']*'/g;

// Heredoc and here-string bodies are data: they go first.
function withoutBodies(text) {
  return text
    .replace(/<<-?\s*(['"]?)([A-Za-z_]\w*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, "")
    .replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, "");
}

// The commands a command line runs: itself, and each nested shell's command,
// found only outside quoted text (a commit message that names one is data).
// The nested command is its quoted argument, or for cmd the rest of the line.
function commandTexts(command) {
  const text = withoutBodies(command);
  const texts = [text];
  // Quoted text blanked to the same length, so a match's place is its place in `text`.
  const masked = text.replace(QUOTED, (q) => q[0] + " ".repeat(q.length - 2) + q[0]);
  for (const m of masked.matchAll(NESTED)) {
    const rest = text.slice(m.index + m[0].length);
    const arg = /^(?:"((?:[^"\\`]|[\\`].)*)"|'([^']*)')/.exec(rest);
    if (arg) texts.push(withoutBodies(arg[1] ?? arg[2]));
    else if (/^cmd/i.test(m[0])) texts.push(/^[^\n;|&]*/.exec(rest)[0]);
  }
  return texts;
}

// Quoted strings are data too.
function code(text) {
  return text.replace(QUOTED, '""');
}

// Whether an installer's subcommand is one of `wanted`. Options, some with a
// value (`-C <dir>`, `--prefix <dir>`), can stand before it, so the subcommand
// is the first argument that is either wanted or runs a script: in
// `pnpm --filter shell run install`, `install` is the script's name.
const SCRIPTS = new Set(["run", "run-script", "exec", "test", "start"]);
const DLX = new Set(["dlx"]);
const EXEC = new Set(["exec"]);
function subcommand(args, wanted) {
  return wanted.has(args.find((a) => wanted.has(a) || SCRIPTS.has(a)));
}

// A command's name as typed: no folder, no extension, lower case.
function name(word) {
  return word
    .replace(/^.*[\\/]/, "")
    .replace(/\.(exe|cmd|bat|ps1)$/i, "")
    .toLowerCase();
}

/** Why the command may not run, or null when it may. */
export function refusal(command) {
  for (const sets of SETS) {
    const found = sets.exec(String(command));
    if (found) return `Blocked: the command ${realBackend(found[1])}`;
  }
  for (const text of commandTexts(String(command))) {
    for (const segment of code(text).split(/&&|\|\||[;&|\n(){}]/)) {
      // Leading `VAR=value` assignments are not the command.
      const words = segment.trim().split(/\s+/).filter(Boolean);
      while (words.length && /^\w+=/.test(words[0])) words.shift();
      if (!words.length) continue;
      // `corepack pnpm ...` runs pnpm.
      if (name(words[0]) === "corepack" && words.length > 1) words.shift();
      const cmd = name(words[0]);
      const args = words.slice(1).map((w) => w.toLowerCase());
      const shown = `\`${segment.trim()}\``;
      if (LAUNCHERS.has(cmd)) return `Blocked: \`${words[0]}\` ${LAUNCHER}`;
      if (cmd === "npx" || (cmd === "pnpm" && subcommand(args, DLX)) || (cmd === "npm" && subcommand(args, EXEC))) return `Blocked: ${shown} ${NPX}`;
      // A bare `yarn` installs: every argument is an option or follows one, as its value.
      const bare = args.every((a, i) => a.startsWith("-") || (i > 0 && args[i - 1].startsWith("-") && !args[i - 1].includes("=")));
      const installs = INSTALLERS.has(cmd) && (subcommand(args, INSTALLS) || (cmd === "yarn" && bare));
      if (installs && !args.includes("--offline")) return `Blocked: ${shown} ${INSTALL}`;
    }
  }
  return null;
}

function main() {
  let payload;
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    process.exit(0);
  }
  const why = refusal(payload?.tool_input?.command ?? "");
  if (why) {
    process.stderr.write(`${why}\n`);
    process.exit(2);
  }
  process.exit(0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
