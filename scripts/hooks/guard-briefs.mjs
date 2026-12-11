#!/usr/bin/env node
// Claude Code PreToolUse hook: blocks edits to planning-only paths (docs/briefs/,
// docs/adr/, docs/agents/briefs.md (the rules for briefs), docs/GLOSSARY.md, CLAUDE.md, REVIEW.md, .claude/skills/, .claude/agents/, .claude/settings.json, .claude/review.json,
// scripts/hooks/) unless the session has declared the planning role, either with ERSA_ROLE=planning
// in the environment or by running `node scripts/role.mjs planning`, which writes
// the uncommitted file .claude/role.local in the checkout (or worktree) that
// holds the file being edited. The inbox is always writable so
// implementing sessions can record findings.
//
// Exit 0 allows the tool call. Exit 2 blocks it and feeds stderr back to the agent.
// This is a guardrail against habit, not a security boundary.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..", "..");

let input = "";
try {
  input = readFileSync(0, "utf8");
} catch {
  process.exit(0);
}

let payload;
try {
  payload = JSON.parse(input);
} catch {
  process.exit(0);
}

const raw = String(payload?.tool_input?.file_path ?? payload?.tool_input?.notebook_path ?? payload?.tool_input?.path ?? "");
const target = raw.replace(/\\/g, "/").toLowerCase();

if (!target) process.exit(0);

// The checkout that holds the file being edited: the nearest folder above it
// with a .git entry (a folder in a main checkout, a file in a worktree). Its
// role file decides, not the one beside this script: Claude Code runs this
// hook from the main checkout for a session working in one of its worktrees.
function checkoutOf(file) {
  let dir = dirname(resolve(payload?.cwd ?? process.cwd(), file));
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const up = dirname(dir);
    if (up === dir) return ROOT;
    dir = up;
  }
}

// Planning-only paths: the specification and its rules, the decisions, the
// vocabulary, the agent instructions, the review rubric and config, and this guard itself.
const guarded =
  /(^|\/)docs\/(briefs|adr)\//.test(target) ||
  /(^|\/)docs\/agents\/briefs\.md$/.test(target) ||
  /(^|\/)docs\/glossary\.md$/.test(target) ||
  /(^|\/)(claude|review)\.md$/.test(target) ||
  /(^|\/)\.claude\/(skills\/|agents\/|settings\.json$|review\.json$)/.test(target) ||
  /(^|\/)scripts\/hooks\//.test(target);
// Always writable: the inbox (findings) and recorded protocol fixtures (evidence).
const inbox = /(^|\/)docs\/briefs\/inbox\.md$/.test(target) || /(^|\/)docs\/briefs\/protocol\/fixtures\//.test(target);

function role() {
  if (process.env.ERSA_ROLE) return process.env.ERSA_ROLE;
  const file = join(checkoutOf(raw), ".claude", "role.local");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  return "implementing";
}

if (guarded && !inbox && role() !== "planning") {
  process.stderr.write(
    "Blocked: briefs and docs/agents/briefs.md, ADRs, the glossary, CLAUDE.md, REVIEW.md, .claude/skills, .claude/agents, .claude/settings.json, .claude/review.json and scripts/hooks " +
      "are edited only in planning sessions. Record what should change as docs/briefs/INBOX.md says, as an inbox line or a note in the pull request, and continue.\n"
  );
  process.exit(2);
}

process.exit(0);
