// The Antigravity CLI's hub (`agy --hub`,
// https://antigravity.google/docs/cli/hub), for record-antigravity.mjs: a web
// server on this machine whose conversation service can give a conversation a
// title. Antigravity's extension for VS Code starts it the same way, with a
// token of its own. The CLI ships a description of the service for its own
// agents; the vendor's public pages name none of its calls.
//
// Only two calls are made, and only for a session the run made (guardHub):
// read one conversation, and set its title. Never a list, a creation or a
// deletion.

import { createServer } from "node:net";

// The variable the hub takes its token from, and the header a call gives it in.
export const HUB_TOKEN = "ANTIGRAVITY_SERVER_CSRF_TOKEN";
const HEADER = "x-antigravity-csrf-token";
const SERVICE = "product.v1.ConversationService";

// A port nothing listens on now.
export const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, "localhost", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

// Why the run may not make the call, or null.
export function guardHub(method, { conversationId, annotations, ...more }, run, isWhole) {
  if (!["GetConversation", "UpdateConversation"].includes(method)) return `a call of the hub's the recorder does not make (${method})`;
  if (!run.sessions.has(conversationId) || !isWhole(conversationId)) return "a hub call for a session the run did not create";
  const title = annotations?.title;
  const sets = method === "UpdateConversation";
  const fits = sets ? run.titles.includes(title) && Object.keys(annotations).length === 1 : annotations === undefined;
  return fits && !Object.keys(more).length ? null : "a hub call that is more than a title its scenario fixes";
}

// Whether the hub answers on `port` within `ms`, as the extension asks it.
export async function healthy(port, ms, ended) {
  const until = Date.now() + ms;
  while (Date.now() < until && !ended()) {
    try {
      if ((await fetch(`http://localhost:${port}/healthz`, { signal: AbortSignal.timeout(2_000) })).ok) return true;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

// One call, with its HTTP status and what it answered of the conversation: a
// conversation's metadata by its keys alone, since it can name a project of
// the person's.
export async function askHub(port, token, method, body) {
  const began = Date.now();
  const noted = { method, body };
  try {
    const response = await fetch(`http://localhost:${port}/${SERVICE}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Connect-Protocol-Version": "1", [HEADER]: token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    let answer;
    try {
      answer = JSON.parse(text);
    } catch {
      return { ...noted, ms: Date.now() - began, status: response.status, answer: "not JSON" };
    }
    const { metadata, ...said } = answer;
    return { ...noted, ms: Date.now() - began, status: response.status, answer: { ...said, ...(metadata && { metadata: Object.keys(metadata) }) } };
  } catch (error) {
    return { ...noted, ms: Date.now() - began, error: error.cause?.code ?? error.name };
  }
}
