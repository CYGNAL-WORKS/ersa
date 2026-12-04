#!/usr/bin/env node
// Claude Code PreToolUse hook on Bash and PowerShell: refuses a command that
// opens through the Windows shell, runs a package it may download (`npx`), or
// installs packages online (CLAUDE.md, Stack). Every command a session runs,
// runs on the owner's machine; a launcher given a bad argument puts a dialog
// on his screen.
//
// It reads the command as text: each simple command's first word, at the
// start or after `;`, `&`, `|`, a newline or a bracket, and the command inside
// a nested `cmd /c`, `powershell -Command` or `bash -c`. Quoted text and
// heredoc or here-string bodies are data, not commands, so a commit message
// that names `npx` passes.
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

// What each command name means; `start` is cmd's launcher, and in PowerShell an alias of Start-Process.
const LAUNCHERS = new Set(["start", "start-process", "saps", "explorer", "invoke-item", "ii"]);
const INSTALLERS = new Set(["npm", "pnpm", "yarn"]);
const INSTALLS = new Set(["install", "i", "add", "ci", "update", "up", "upgrade"]);

// A nested shell's command, quoted or (for cmd) the rest of the line.
const NESTED = [
  /\bcmd(?:\.exe)?\s+(?:\/\/?|-)[ck]\s+("([^"]*)"|'([^']*)'|[^\n;|&]+)/gi,
  /\b(?:powershell|pwsh)(?:\.exe)?(?:\s+-(?!c\b|command\b)\w+(?:\s+(?!-)[^\s"']+)?)*\s+-(?:c|command)\s+("([^"]*)"|'([^']*)')/gi,
  /\b(?:ba|z)?sh(?:\.exe)?\s+-c\s+("([^"]*)"|'([^']*)')/gi,
];

// The commands a command line runs: itself and each nested shell's command.
function commandTexts(command) {
  const texts = [command];
  for (const re of NESTED) {
    for (const m of command.matchAll(re)) texts.push(m[2] ?? m[3] ?? m[1]);
  }
  return texts;
}

// Heredoc and here-string bodies, then quoted strings, become empty: they are data.
function code(text) {
  return text
    .replace(/<<-?\s*(['"]?)([A-Za-z_]\w*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, "")
    .replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, "")
    .replace(/"(?:[^"\\`]|[\\`].)*"|'[^']*'/g, '""');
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
  for (const text of commandTexts(String(command))) {
    for (const segment of code(text).split(/&&|\|\||[;&|\n(){}]/)) {
      // Leading `VAR=value` assignments are not the command.
      const words = segment.trim().split(/\s+/).filter(Boolean);
      while (words.length && /^\w+=/.test(words[0])) words.shift();
      if (!words.length) continue;
      const cmd = name(words[0]);
      const args = words.slice(1).map((w) => w.toLowerCase());
      if (LAUNCHERS.has(cmd)) return `Blocked: \`${words[0]}\` ${LAUNCHER}`;
      if (cmd === "npx" || (cmd === "pnpm" && args[0] === "dlx") || (cmd === "npm" && args[0] === "exec")) {
        return `Blocked: \`${[words[0], ...words.slice(1, cmd === "npx" ? 1 : 2)].join(" ")}\` ${NPX}`;
      }
      const installs = INSTALLERS.has(cmd) && (INSTALLS.has(args[0]) || (cmd === "yarn" && args.length === 0));
      if (installs && !args.includes("--offline")) return `Blocked: \`${[words[0], ...words.slice(1, 2)].join(" ")}\` ${INSTALL}`;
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
