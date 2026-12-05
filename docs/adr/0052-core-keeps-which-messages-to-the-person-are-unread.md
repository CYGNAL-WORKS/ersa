# 0052: Core keeps which messages to the person are unread

- Status: accepted
- Date: 2026-12-04
- Related briefs: FLOW-CO-WORK, PROTO-CORE-API, ARCH-CORE
- Amends: ADR 0042 (what Core stores per session)

## Context

A session's message to the person waits in the rail until the person reads it (PRD-ERSA-R19, ADR 0051). The message itself is in the backend's record: a call of the harness tools server's `message_person` and its result, which the session record holds. Whether the person has read it is not the backend's: no backend records it. ADR 0042 lists what Core stores per session, and a read mark is not on the list. Without one, Core forgets after a restart which messages still wait, and the rail either drops them or shows every message again.

## Options considered

1. **Keep the unread messages' ids per session, beside `unseen`.** A pointer per message, no content: the words stay in the record and are read from it as the transcript is. Survives a restart.
2. **Keep them in memory only.** Nothing stored, but a restart of Core loses every message still waiting, which is when the person is most likely away.
3. **Derive them from `unseen`.** A boolean cannot say which of several messages were read, and a turn that ends later marks the session unseen again, bringing back messages already read.

## Decision

Option 1. A session's unread messages to the person are part of the person's arrangement of it, kept by Core as `unseen` is: the arrangement ADR 0042 lists (pinned, section, archived, unseen) gains "which of its messages to the person are unread". This record amends that list and supersedes nothing else in ADR 0042. Whether the person has read something is the person's, not the backend's, as `unseen` is (REVIEW.md, What the backend owns, exempts the person's arrangement). A planning session's call under `CLAUDE.md` (Decide the details), which the owner may overrule.

## Consequences

- Core adds a message to the unread ones only from the live stream, and forgets them when the session is deleted or removed (PROTO-CORE-API-R187 to R189).
- The store keeps ids, never a message's words or images, so nothing the backend owns is copied (ADR 0042: the history is the backend's).
- Revisit if a backend records read marks itself: then the backend's would win.
