#!/usr/bin/env node
// The session recorder's guard, run by the Claude Code CLI as a PreToolUse
// hook before every tool call of a recorded session
// (record-claude-session.mjs, scratch-pair.mjs). It reads the hook's input on
// stdin, `{ tool_name, tool_input, tool_use_id, ... }`, and the pair a
// SendMessage may address from ERSA_GUARD_PAIR (`{ names, ids }`). It logs the
// call to ERSA_GUARD_LOG, so the recorder knows it ran and stops a run it
// refused, and refuses a call by exiting 2, which blocks the tool and shows
// the reason on stderr to the model.
//
// It fails closed: without its pair, or with input it cannot read, it refuses.

import { appendFileSync } from "node:fs";

import { guardTool } from "./scratch-pair.mjs";

let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;

let call = null;
let pair = null;
try {
  call = JSON.parse(input);
  pair = JSON.parse(process.env.ERSA_GUARD_PAIR ?? "");
} catch {
  // Read below as a refusal.
}
const reason = !call || !pair ? "the recorder's guard could not read its input or its pair" : guardTool(call.tool_name, call.tool_input, pair);
if (process.env.ERSA_GUARD_LOG) {
  appendFileSync(process.env.ERSA_GUARD_LOG, JSON.stringify({ tool_use_id: call?.tool_use_id ?? null, tool_name: call?.tool_name ?? null, refused: reason }) + "\n");
}
if (reason) {
  process.stderr.write(`Refused by the recording's guard: ${reason}.\n`);
  process.exit(2);
}
process.exit(0);
