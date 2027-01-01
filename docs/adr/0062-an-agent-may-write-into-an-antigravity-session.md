# 0062: An agent may write into an Antigravity session on a personal sign-in

- Status: accepted
- Date: 2026-12-31
- Extends: 0055, which covers a person's own messages
- Related briefs: PROTO-HARNESS-TOOLS, PROTO-ANTIGRAVITY-ACP, FLOW-CO-WORK

## Context

When a session starts another, an agent writes the new session's first message. On Antigravity that runs on the person's own Google sign-in, and what Google allows there is read two ways:

- **For.** Google's terms (https://antigravity.google/terms, clause 6) and its FAQ (https://antigravity.google/docs/faq), both read on 2026-12-27, allow another interface over the unmodified CLI, name the Agent Client Protocol, and allow the CLI to be called "as a tool or subagent from another harness".
- **Against.** A Google collaborator wrote in November 2026 that another agent writing the prompts of `agy acp` on a personal sign-in "is not permitted" (https://github.com/google-antigravity/antigravity-cli/issues/1493 and /1701), and has not withdrawn it. Going against the terms can suspend a person's Antigravity access.

## Options considered

1. **Allow it**, on the published terms.
2. **Not yet**: leave co-work to Claude Code until Google says more.

## Decision

Option 1. Asked "May an agent write into an Antigravity session on a personal Google sign-in: allow it, or not yet?", the owner answered on 2026-12-27: "Allow it".

This covers starting a session and sending one a message. The person is asked before each call, as Antigravity asks for any tool server's tool.

## Consequences

- `start_session` is offered to an Antigravity session, and starts another on Antigravity.
- The risk to a person's access is the person's. Revisit if Google's terms or its FAQ change, or if it acts on the collaborator's reading.
