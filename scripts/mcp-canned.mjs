// A small MCP server of canned tools, so a recording shows a tool server's
// traffic and nothing of a real tool. Two recorders reach it:
//   - the Claude Code session recorder's --mcp runs (record-claude-session.mjs),
//     in process: the CLI sends `mcp_message` requests over its control
//     channel, the way it will reach Ersa's harness tools server
//     (PROTO-HARNESS-TOOLS, ADR 0014);
//   - the Antigravity recorder (record-antigravity.mjs): over the Agent Client
//     Protocol's own connection (`mcp/message`), or as a process the CLI
//     starts, `node scripts/mcp-canned.mjs`, speaking MCP over stdio.
//
// `answerMcp(message, context)` takes one JSON-RPC message the client sent
// and returns the JSON-RPC answer, or a promise of it for the slow tool.

import { appendFileSync, constants, existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PICTURE } from "./claude-invocation.mjs";

// The server's name, as the run declares it in `initialize.sdkMcpServers`.
export const MCP_SERVER = "ersa";

// The canned tools, as `tools/list` shows them. Each takes no input that
// matters: what a call returns is fixed, so the recording shows the CLI's
// handling of it and not a model's choice of arguments.
export const MCP_TOOLS = [
  { name: "echo", description: "Returns the text it is given, or a fixed line.", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
  { name: "picture", description: "Returns a small PNG picture.", inputSchema: { type: "object", properties: {} } },
  { name: "fail", description: "Always fails, with a short reason.", inputSchema: { type: "object", properties: {} } },
  { name: "slow", description: "Answers after a delay the recording sets.", inputSchema: { type: "object", properties: {} } },
];

const ok = (id, result) => ({ jsonrpc: "2.0", id, result });

// `context`: `picture`, the PNG bytes; `delayFor()`, the next slow call's
// delay in ms; `wait(ms)`, a promise that resolves after that long (the
// recorder's, so it can drop a call the CLI cancels); `alwaysLoad`, when the
// Antigravity recorder starts it, so each listed tool asks agy to load it at
// once rather than on demand.
export function answerMcp(message, context) {
  // A notification has no id; the Agent SDK answers one with an empty
  // result, and the CLI's own schema says the same ("a response with an empty
  // result"). Its id is 0, as the SDK's.
  if (message?.id === undefined || message?.id === null) return ok(0, {});
  const { id, method, params } = message;
  if (method === "initialize") {
    // Speak whatever version the CLI asks for, so the handshake never fails on it.
    return ok(id, { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: MCP_SERVER, version: "0.0.0" } });
  }
  if (method === "ping") return ok(id, {});
  if (method === "tools/list") return ok(id, { tools: context.alwaysLoad ? MCP_TOOLS.map((tool) => ({ ...tool, _meta: { "antigravity/alwaysLoad": true } })) : MCP_TOOLS });
  if (method === "tools/call") {
    const text = (t) => [{ type: "text", text: t }];
    switch (params?.name) {
      case "echo":
        return ok(id, { content: text(typeof params.arguments?.text === "string" ? params.arguments.text : "echo from the recording's server") });
      case "picture":
        // MCP image content: base64 data and its media type.
        return ok(id, { content: [{ type: "image", data: context.picture.toString("base64"), mimeType: "image/png" }] });
      case "fail":
        // A tool's own failure, as MCP reports one: a result with isError.
        return ok(id, { content: text("The recording's fail tool always fails."), isError: true });
      case "slow": {
        const ms = context.delayFor();
        return context.wait(ms).then(() => ok(id, { content: text(`slow answered after ${ms} ms`) }));
      }
      default:
        return ok(id, { content: text(`no tool named ${params?.name}`), isError: true });
    }
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } };
}

// Run as a script: the same tools over stdio, newline-delimited JSON-RPC (MCP's
// stdio transport), with the recordings' small picture. `--always-load` sets
// `alwaysLoad`; `--slow-ms <n>` is the slow tool's delay (none without it).
// `--notes <file>` appends what the server saw to that file, a JSON object a
// line, each with its time and process: its start, with the names of the
// variables it was given and the value of GIVEN alone; each message's method
// and id, and the request a cancel names; each answer's id; and its end, when
// its input closes. A server that was killed notes no end. It answers a
// canceled call all the same, so a recording shows what a late answer does.
// Once the file is gone the server ends, whoever still holds its input: so a
// recorder that removes it leaves none running, with no process to look for by
// an id the system may have given to another since.
export const MCP_CANNED = fileURLToPath(import.meta.url);
// The one variable whose value the notes hold: the recording's own.
export const GIVEN = "ERSA_RECORDER_GAVE";
if (process.argv[1] && resolve(process.argv[1]) === MCP_CANNED) {
  const option = (flag) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : undefined);
  const notes = option("--notes");
  const note = (entry, flag = constants.O_WRONLY | constants.O_APPEND) => {
    if (!notes) return;
    try {
      appendFileSync(notes, JSON.stringify({ at: Date.now(), pid: process.pid, ...entry }) + "\n", { flag });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      process.exit(0);
    }
  };
  const context = { picture: PICTURE, alwaysLoad: process.argv.includes("--always-load"), delayFor: () => Number(option("--slow-ms") ?? 0), wait: (ms) => new Promise((r) => setTimeout(r, ms)) };
  note({ started: { variables: Object.keys(process.env).sort(), given: process.env[GIVEN] ?? null } }, "a");
  if (notes) setInterval(() => existsSync(notes) || process.exit(0), 250).unref();
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (text) => {
    buffer += text;
    let i;
    while ((i = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const { id, method, params } = message ?? {};
      note({ method, id, ...(params?.requestId !== undefined && { request: params.requestId }) });
      // A notification gets no answer over stdio.
      if (id === undefined || id === null) continue;
      Promise.resolve(answerMcp(message, context)).then((answer) => {
        process.stdout.write(JSON.stringify(answer) + "\n");
        note({ answered: id });
      });
    }
  });
  process.stdin.on("end", () => {
    note({ ended: "its input closed" });
    process.exit(0);
  });
}
