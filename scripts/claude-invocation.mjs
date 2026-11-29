// Ersa's command line and environment for a Claude Code session
// (PROTO-CLAUDE-CODE-STREAM, Invocation), for the recorders that start the
// CLI as Ersa does. One copy, so a recording never runs a stale command line.

export const ERSA_ARGS = [
  "--input-format", "stream-json",
  "--output-format", "stream-json",
  "--verbose",
  "--include-partial-messages",
  "--permission-mode", "default",
  "--setting-sources", "user,project,local",
  "--permission-prompt-tool", "stdio",
  "--await-initialize",
  "--replay-user-messages",
];
// Ersa's environment changes: its own entrypoint, and nothing inherited from
// whatever started it.
export const ENV_SET = { CLAUDE_CODE_ENTRYPOINT: "ersa" };
// R13 and R19: what a parent Claude Code session would otherwise hand down
// (its session, messaging socket, IDE link).
export const ENV_REMOVED = [
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_ENTRYPOINT",
  "NODE_OPTIONS",
  "TRACEPARENT",
  "TRACESTATE",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SSE_PORT",
  "ENABLE_IDE_INTEGRATION",
  "CLAUDE_AGENT_SDK_VERSION",
];

// The CLI's directory name for a working directory, under its configuration
// folder's `projects/` (PROTO-CLAUDE-CODE-STREAM, Session record; long names
// verified on 2.1.316).
export function encodeCwd(path) {
  const encoded = path.replace(/[^a-zA-Z0-9]/g, "-");
  if (encoded.length <= 200) return encoded;
  let h = 0;
  for (let i = 0; i < path.length; i++) h = ((h << 5) - h + path.charCodeAt(i)) | 0;
  return `${encoded.slice(0, 200)}-${Math.abs(h).toString(36)}`;
}

// The program to start for `claude`, and the arguments it needs first: a
// script (the tests' `.mjs` stand-in, or a package's `.js` bin) runs under
// this Node; the real CLI runs as itself.
export const commandFor = (claude) => (/\.[cm]?js$/.test(claude) ? [process.execPath, [claude]] : [claude, []]);
