# 0052: A session's updates stay in the session, with no channel of their own to the person

- Status: accepted
- Date: 2026-12-05
- Supersedes: 0051, in part: its message to the person waiting in the rail
- Related briefs: PRD-ERSA, ARCH-CORE, FLOW-CO-WORK, PROTO-HARNESS-TOOLS

## Context

ADR 0051 grew the orchestration slice with messages to the person: a session could message the person whether or not they had a session open, and the message would wait in the rail. Planning that slice, Claude Code's tool for it turned out to be off on the owner's login: started with `--brief`, 2.1.330 offered no such tool (PROTO-CLAUDE-CODE-STREAM, Invocation, fixtures recorded 2026-12-04). The planning pass then proposed a tool of Ersa's own for it, and asked the owner.

## Options considered

1. **Ersa's own tool for messaging the person, waiting in the rail and the shelf.** Works on every login, but adds a channel beside the session, and for a login whose CLI has its own tool, beside the backend's.
2. **The CLI's own tool, turned on with `--brief`, where a login has it.** Off on the owner's login.
3. **No separate channel.** A session's updates and questions are posted in that session; the rail's attention and unseen marks say when a session wants the person.

## Decision

Option 3 (owner's decision, 2026-12-05). His words, on reading what the CLI's flag does: "This sounds more like a notification feature? Rather than a messaging feature. It's not like it's sending me a message in Slack (though that would be cool). The genearl flow is that users start sessions, they work with that session and udpates are posted in the session. I don't know why I'd want a message in a separate channel... I don't understand the use case".

- A session's updates and questions are posted in the session, as they are today, and a session another session started is a session in the rail like any other.
- Ersa does not pass `--brief` and offers no tool of its own for messaging the person.
- Notifying a person who is away, by an operating-system notice or a chat service, is parked as its own idea, in no milestone.

## Consequences

- ADR 0051's other decisions stand: co-work, its refusals, and images and video coming back through the tools, now shown in the transcript only.
- PRD-ERSA-R19 is retired, and R20 is retired for R21, which shows a tool's image or video in the transcript only; ARCH-CORE's Orchestration milestone drops the message to the person from what it builds and from its done-when.
- Revisit if people working with co-workers find the rail's marks are not enough to know a session wants them.
