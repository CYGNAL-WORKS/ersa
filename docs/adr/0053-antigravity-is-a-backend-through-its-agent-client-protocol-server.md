# 0053: Antigravity is the second backend, driven through its Agent Client Protocol server

- Status: accepted
- Date: 2026-12-15
- Related briefs: PROTO-ANTIGRAVITY-ACP, ARCH-CORE, PRD-ERSA

## Context

The owner, 2026-12-15: "Let's create a new backend at parity with claude code, specifically for antigravity CLI", and, asked whether it comes before Copilot: "Yes, Antigravity will take CoPIlot's place."

Antigravity CLI (`agy`) offers two machine-readable interfaces. The owner asked whether Ersa could drive it as it drives Claude Code, by its streaming JSON mode, having found another vendor's Agent Client Protocol server out of date beside its CLI. Both were run on the real CLI, 1.5.31, on 2026-12-15 (`docs/reference/lessons/antigravity.md`):

- **Headless print mode**, streaming JSON in and out. It is shaped like Claude Code's but runs one way: the host is never asked about a tool call, a message sent during a turn waits for the turn to end, and nothing on the input stream stops a turn. The vendor's page (https://antigravity.google/docs/cli/headless.md, read on 2026-12-15) says "There is no interactive prompt in headless mode".
- **The Agent Client Protocol server**, `agy acp`, in the same binary and reporting the same version. A permission request paused the turn until it was answered; a message during a turn steered it; a cancel stopped it; the model and mode changed on a running session; the server reported its own models, modes and reasoning levels, the context used and the window's size, the session's title, and the CLI's current slash commands; and a second process replayed a session's history with the ids the live stream had used.

Google's terms (https://antigravity.google/terms, Additional Terms clause 6, undated, read on 2026-12-15) permit "running the unmodified Antigravity harness through its supported interfaces", giving as examples "wrapping it with a third-party user interface (e.g., via agent client protocol)" and "using the Antigravity CLI in headless mode". They bar using its credentials "within third-party software, tools, or services outside the official Antigravity runtime", changing or bypassing the runtime, using the harness as a model proxy for another agent loop, and sharing one person's entitlement among several. A breach "may result in suspension of your Antigravity access". The owner's reading, 2026-12-15: "Yes, we are allowed to use Antigravity in this way".

ADR 0051 refused the protocol only as Ersa's headline and left a backend free to use it. ARCH-CORE planned a spike of a second backend through this protocol, Copilot first.

## Options considered

1. **Headless print mode.** Closest in shape to the Claude Code adapter. With no permission request, no interrupt and no steering it cannot fill the shelf or the session controls. Not parity.
2. **The Agent Client Protocol server.** Carried everything the runs tried, and is the interface the terms name for a third-party interface. The adapter speaks JSON-RPC both ways, which no adapter does yet.
3. **Both: headless for the stream, the server for the rest.** Two processes on one conversation and two projections, for nothing the server lacks.

## Decision

Option 2. Antigravity is Ersa's second backend, in the place Copilot held. Its adapter starts the person's own unmodified `agy acp`, one process per session, signed in as that person, and speaks the Agent Client Protocol to it. It is one more backend under ADR 0047: Ersa never touches Antigravity's credentials and offers no sign-in of its own. Of the server's sign-in methods Ersa starts only the vendor's own account sign-in, never one that takes a key (PRD-ERSA-R01).

PROTO-ANTIGRAVITY-ACP documents the protocol from recordings of the real CLI, as PROTO-CLAUDE-CODE-STREAM does for Claude Code. The owner allowed recording runs on his account on 2026-12-15 ("Yes, record some runs for research - this is fine"); the recorder's refusals and redaction are built and tested against a stand-in before it records a fixture.

## Consequences

- This work takes the place of the second-backend spike: it finds where Core and the adapter interface assume Claude Code. Known already: an adapter states its own lists of models, efforts and permission modes, where this backend reports them for each session; reading and listing a session record here means asking a started server; and the harness tools server reaches Claude Code over its control channel, where this server takes tool servers over HTTP or as a process.
- A second backend brings work outside the adapter that the briefs already promise for one: Ersa's own tools for listing and messaging sessions across backends, and interface copy that names Claude Code where it means the backend.
- Copilot comes later. ADR 0009 still says how; if this protocol's client proves general, a record superseding ADR 0009 says Copilot uses it. The client stays inside the Antigravity adapter until a second backend needs it.
- The server may trail the CLI's own interface in some feature, as the owner saw with another vendor. A feature a person misses is checked against the server before it is specified.
- Showing Google's mark rests on the owner's judgment as ADR 0036 does; that record read only Anthropic's and GitHub's brand terms.
- Revisit if Google's terms change what they permit by name, or if recordings show the server lacks what parity needs.
