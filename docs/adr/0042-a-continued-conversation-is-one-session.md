# 0042: A conversation the backend continued under a new record is one session, where the backend's own apps show it as one

- Status: proposed
- Date: 2026-11-28
- Related briefs: FLOW-RESUME-SESSION, PROTO-CLAUDE-CODE-STREAM

## Context

ADR 0041, which ADR 0044 has since restated, has Ersa offer a backend's conversations as the backend's own list has them, one row for each session record. On the day it was accepted the owner saw what that means for a conversation spread over several records, which had shown as several tiles with one title, and decided: "A 'continued' conversation should not be several records... if it only shows up as one session in Claude Desktop, it should only show up as one session in Ersa" (2026-11-28). His decision has a condition, and nothing yet shows whether it is met.

What is known about such records, and what is not:

- Recorded from the CLI: when it copies a conversation into a new record, the copy repeats every `user` and `assistant` entry of the original under the same message id and time, and files them under its own session id. In the entries the recordings kept whole, nothing names the original; the recordings cut every other entry to its kind (fixtures `2.1.316/record/13-fork-original` and `14-fork-session`, `20-fork-of-worktree-original` and `21-fork-into-worktree-renamed`). A copy of a titled session holds a title its host never gave it (`19-fork-of-titled`).
- From the vendor's documentation, as far as it was read: branching copies a conversation under a new session id and leaves the original as it was; clearing starts a new session, and nothing says it copies anything; no field tying one session to another is documented, and the record's format is called internal; the CLI's own list gives a branch a row of its own; nothing read says one entry in Claude Desktop's list can stand for several of the CLI's sessions (`claude-code/continued-sessions-2026-11-28.txt`).
- Not known: what wrote the records the owner saw, how they are tied to each other, and whether Claude Desktop or the CLI shows them as one. The one tie that is recorded cannot tell a conversation a tool continued from a fork a person made on purpose: a new fork repeats its original whole, and Ersa keeps a fork and its original as two sessions.

## Options considered

1. **One row for each record** (ADR 0044 as it stands): what the CLI's own list is documented to do for a branch. One conversation can be several rows, which the owner found confusing.
2. **Join records by title.** Two different conversations can share a title, and a title can change. Joining them would hide one conversation behind another.
3. **Join every record that repeats another's entries.** Built on the one tie that is recorded. It would also swallow the original of a fork made on purpose, and nothing recorded says the owner's records are tied this way, or what a copy of a compacted conversation repeats.
4. **Record the outcome the owner wants, make the recordings that show whether and how it can be met, and write the rule from them.** The rail and the list stay as ADR 0044 has them until then.

## Decision

Proposed: option 4.

Where the backend's own apps show a conversation continued under a new record as one session, Ersa shows it as one: one tile for a session Ersa holds, and one row where backend-only sessions are offered. What makes two records one conversation is read from the records themselves, never from a title, and a fork a person made on purpose stays a session of its own beside its original.

This record is accepted, and supersedes ADR 0044, by the planning pass that writes the rule. That pass waits on three recordings, which FLOW-RESUME-SESSION names with who can make each. Until then ADR 0044 stands as written and each record is listed on its own.

## Consequences

- Two cases need the rule, and neither is built: a session Ersa holds whose conversation moves to a new record while another tool has it, where Ersa's session must follow or it shows a history that has stopped; and records met for the first time among the backend-only sessions.
- A person can still meet several rows for one conversation, each with its own time, until the recordings are made.
- One of the recordings reads the structure of the owner's own records, with no text and no titles; only the owner can allow it. One is of the CLI's own list, which an implementing session can make. One is a look at Claude Desktop's list, which only the owner can take.
- If Claude Desktop shows such records as several sessions, the condition in the owner's decision is not met, and this record is rejected or rewritten with him. If the recordings show that the tools give such records nothing to tell them from a fork, the outcome cannot be met from the records alone, and the same follows.
