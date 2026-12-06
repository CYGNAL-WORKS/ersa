#!/usr/bin/env node
// Records a Claude Code streaming-JSON session as a protocol fixture.
//
//   node scripts/record-claude.mjs <name> "<prompt>" [extra claude flags...]
//
// Runs the CLI in print mode with stream-json output, every behaviour-affecting
// flag passed explicitly, in an empty scratch directory, and writes:
//   docs/briefs/protocol/fixtures/claude-code/<version>/<NN>-<name>.jsonl   raw stdout, redacted
//   docs/briefs/protocol/fixtures/claude-code/<version>/<NN>-<name>.meta.json  command line, exit code, stderr, timings
//
// The CLI runs through the recorders' driver (scripts/claude-invocation.mjs),
// under its guard, which stops a run that reaches another session, the CLI's
// own data or an MCP server the run did not declare; a stopped run writes
// nothing. Both files pass through the shared redaction and its checks
// (scripts/redact.mjs, writeRecording) before they are written: account
// email, organization, home-directory and repository paths become
// placeholders. An --mcp-config file among the extra flags names the
// repository by that placeholder; the CLI gets an expanded copy.
//
// ERSA_CLAUDE names a `.mjs` stand-in to run in place of the CLI; the
// installed CLI (ERSA_CLAUDE naming it, or `claude` on PATH) starts only on
// the owner's word (claude-invocation.mjs, The owner's word).
// Fixtures are the evidence behind PROTO-CLAUDE-CODE-STREAM; never hand-edit them.

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { claudeOrRefuse, cliVersion, recordingRun, scratchFolder } from "./claude-invocation.mjs";
import { expandMcpConfig, nextFixtureNumber, writeRecording } from "./redact.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const CLAUDE = claudeOrRefuse();
const [name, prompt, ...extra] = process.argv.slice(2);

if (!name || !prompt) {
  console.error('usage: node scripts/record-claude.mjs <name> "<prompt>" [extra claude flags...]');
  process.exit(1);
}

const version = cliVersion(CLAUDE);
if (!version) {
  console.error(`could not run ${CLAUDE} --version`);
  process.exit(1);
}

const dir = join(ROOT, "docs", "briefs", "protocol", "fixtures", "claude-code", version);
mkdirSync(dir, { recursive: true });
const stem = `${nextFixtureNumber(dir)}-${name}`;
if (existsSync(join(dir, stem + ".jsonl"))) {
  console.error(`fixture ${stem} already exists`);
  process.exit(1);
}

// Explicit flags: nothing here relies on a CLI default (ADR 0012).
const args = [
  "-p",
  "--output-format", "stream-json",
  "--verbose",
  "--permission-mode", "default",
  "--setting-sources", "",
  "--strict-mcp-config",
  ...extra,
  prompt,
];

// Stdin closes at once, as print mode takes no input; three minutes to finish.
const run = recordingRun({ claude: CLAUDE });
const cli = run.start(expandMcpConfig(args), { cwd: scratchFolder("ersa-rec-") });
const exit = await cli.end(180_000);
const elapsed_ms = Date.now() - run.started;
if (run.finish()) {
  console.error(`stopped: ${run.refused}. Nothing was written.`);
  process.exit(2);
}

const lines = cli.stdout.map((l) => l.line);
const meta = {
  recorded_at: new Date(run.started).toISOString(),
  claude_code_version: version,
  executable: CLAUDE,
  // As given, then the guard's settings; the CLI got an expanded --mcp-config.
  args: [...args, ...cli.args.slice(args.length)],
  cwd_was_empty_tempdir: true,
  exit_code: exit.code,
  signal: exit.signal,
  elapsed_ms,
  stderr: cli.stderr,
  stdout_lines: lines.length,
};
const { refused, findings } = writeRecording({
  streams: [{ path: join(dir, stem + ".jsonl"), lines }],
  others: [{ path: join(dir, stem + ".meta.json"), text: JSON.stringify(meta, null, 2) + "\n" }],
});
if (refused) {
  console.error(`stopped: ${refused}${findings.length ? `:\n  ${findings.join("\n  ")}` : ""}`);
  process.exit(2);
}

console.log(`recorded ${stem} (${version}): exit ${exit.code ?? exit.signal}, ${lines.length} lines, ${elapsed_ms} ms`);
if (cli.stderr) console.log("stderr:", cli.stderr.trim().slice(0, 400));
