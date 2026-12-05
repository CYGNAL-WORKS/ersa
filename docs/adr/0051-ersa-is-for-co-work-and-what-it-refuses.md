# 0051: Ersa is for co-work, and what it refuses along the way

- Status: accepted; its message to the person waiting in the rail superseded by 0052
- Date: 2026-12-04
- Related briefs: PRD-ERSA, ARCH-CORE

## Context

On 2026-12-04 the owner and a side session asked how Ersa could be ten times more ambitious. Today Ersa, like the vendors' own apps, makes it easier to supervise agents. Several directions came up; the owner kept one, dropped some and refused others. The refused ones are attractive enough to be proposed again by someone who does not know they were weighed.

What the vendors' apps and the multi-vendor apps do is in PRD-ERSA's Problem, read on 2026-12-03 from the pages it names: the vendors' apps isolate sessions only in git, and no agent app found isolates one in Perforce.

## Options considered

1. **A better place to supervise agents.** Where Ersa stood: one window, one glance, the shelf. The vendors' apps already do much of it.
2. **Co-work.** The person works at their own machine, with an agent or without one, while co-workers beside them, each in its own isolated workspace, use the game's real tools through the engines' and vendors' own MCP servers and report back in Ersa like colleagues: what they found, a screenshot or clip, a question. No app offers it, and it serves the whole goal: many agents, isolated, technical and non-technical people together.
3. **One lead conversation that runs the other agents.** The owner called it better presentation of what exists; the session tools in option 2 are the part worth having.
4. **A way of working (briefs, reviewers, a review step before submit) shipped as a pack.** Closer to the owner's own method than to a game team's need.
5. **Ersa's own agent, or sending each task to the cheapest model.**
6. **A hosted team server, a web dashboard or a phone app.**
7. **Living inside an engine's editor.**
8. **"Every vendor through the Agent Client Protocol" as Ersa's headline.**
9. **An agent that watches what the person does and chimes in.**

## Decision

Option 2 (owner's decision, 2026-12-04). PRD-ERSA says what co-work is and its pieces in the agreed order; ARCH-CORE's Milestones say when each comes.

- Options 3 and 4 are dropped. M5 packs stay as they are.
- Option 5 is refused: the backend owns the agent and the choice of model (ADR 0004).
- Option 6 is refused.
- Option 7 is refused: the editors' own MCP servers reach sessions through Ersa, and Ersa never writes its own editor automation.
- Option 8 is refused as a headline: other apps already do it (PRD-ERSA's sources, read on 2026-12-03). The second-backend spike stays as planned and may still choose that protocol for a backend.
- A live view of a co-worker's screen is refused too: images and video come back through the tools, shown in the transcript and in messages to the person, with no pane of their own.
- Option 9 is parked, with nothing planned. Its risk is interruption, against Ersa's calm and the person's attention; if it returns, it speaks rarely and quietly, from the rail only.

## Consequences

- The orchestration slice grows: messages to the person and images from tool results join listing, messaging and starting sessions. M2's general-purpose panes drop below co-work, and M4 is reshaped toward Windows hosts that run an engine's editor in a desktop session.
- A session can message the person, so the person is someone a session addresses, and the rail is where those messages wait (GLOSSARY: Person, Co-work, Co-worker).
- Discarding co-workers' results follows ADR 0038: Ersa removes on its own only what holds no unsaved work.
- Revisit a refusal only with what has changed since 2026-12-04.
