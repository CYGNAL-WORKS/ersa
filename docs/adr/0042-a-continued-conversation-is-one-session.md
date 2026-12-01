# 0042: A conversation the backend continued under a new record is one session, where the backend's own apps show it as one

- Status: proposed
- Date: 2026-11-28
- Related briefs: FLOW-RESUME-SESSION, PROTO-CLAUDE-CODE-STREAM

## Context

ADR 0041, which ADR 0045 now restates, has Ersa offer a backend's conversations as the backend's own list has them, one row for each session record. On the day it was accepted the owner saw what that means for a conversation spread over several records, which had shown as several tiles with one title, and decided: "A 'continued' conversation should not be several records... if it only shows up as one session in Claude Desktop, it should only show up as one session in Ersa" (2026-11-28). His decision has a condition, and a rule that meets it must tell such records from a fork.

What is known, as the planning pass of 2026-11-30 read the recordings made since:

- **The condition is met.** Claude Desktop shows the owner's four records as one session, by his word of 2026-11-29 (`claude-desktop/continued-session-2026-11-29.txt`).
- **His records are tied** (`claude-code/2.1.330/structure/01-owner-project.json`, structure only). His project's folder holds six records, all written from Claude Desktop by Claude Code 2.1.330. Each later record of the four that carry one title holds `derived-from` entries that name every earlier one by its session id; none names a later one; the two records with other titles hold no such entry. Each later record repeats conversation entries of the one before it, from a point on, and its repeated `assistant` entries name, as `requestSessionId`, the record that first wrote them.
- **A fork made with Ersa's command line** by the same CLI version, signed out, repeats its original's entries with the same `requestSessionId` mark, and holds no `derived-from` entry (`claude-code/2.1.330/structure/00-scratch-continued.json`). Clearing a conversation leaves no tie. CLIs up to 2.1.316 write no `requestSessionId`.
- **That is not yet a rule.** The forks recorded differ from the owner's records in four ways at once: made with Ersa's command line and not by Claude Desktop, signed out, never compacted by the version that writes the entry, and forks. In both recordings a `derived-from` entry sits only in records that hold a compaction made by 2.1.330, and the first record of the owner's conversation, which continues nothing, holds one that names only itself. Each of his earlier records also holds entries the next one lacks, which is the shape of a fork whose original went on, and one holds 18 conversation entries that no other record has. So the entry may be what the CLI writes into any copy of a compacted conversation, a fork included.
- From the vendor's documentation, as far as it was read: branching copies a conversation under a new session id and leaves the original as it was; clearing starts a new session; no field tying one session to another is documented, and the record's format is called internal; the CLI's own list gives a branch a row of its own (`claude-code/continued-sessions-2026-11-28.txt`).
- **Still not a rule, by the pass of 2026-12-01** (`claude-code/2.1.330/structure/02-scratch-signed-in.json`). Forks made signed in with Ersa's command line, of conversations 2.1.330 compacted, hold no `derived-from` entry, and neither do their compacted originals: no record Ersa's command line writes holds one, and every record that does was written from Claude Desktop and also holds `bridge-session` entries. So the forks recorded say nothing of a fork made on Claude Desktop's side, which Claude Desktop shows as a session of its own ("T (fork)", `claude-desktop/fork-2026-11-08.txt`, on 2.1.316). Two of the owner's records also start from the same point of the first, a fork's shape, yet show as one session, and Claude Desktop keeps a session list of its own, so its "One session" may come from its own store.
- **Not known:** whether a fork made from Claude Desktop's menu, or a session started from a task the agent suggests, holds a `derived-from` entry naming the session it came from, and how many sessions Claude Desktop shows for them; what wrote the owner's records; which records each of their `derived-from` entries names and what its `started` field means; what a fork made from Claude Desktop's menu writes; and what the CLI's own list shows, which needs a terminal.

## Options considered

1. **One row for each record** (ADR 0045 as it stands): what the CLI's own list is documented to do for a branch. One conversation can be several rows, which the owner found confusing.
2. **Join records by title.** Two different conversations can share a title, and a title can change. Joining them would hide one conversation behind another.
3. **Join every record that repeats another's entries**, or that names another in `requestSessionId`. A fork made on purpose leaves the same marks, so its original would vanish behind it.
4. **Record the outcome the owner wants, make the recordings that show whether and how it can be met, and write the rule from them.** The rail and the list stay as ADR 0045 has them until then.
5. **Join records by the `derived-from` entry now.** It ties the owner's four records and is absent from every fork recorded. Nothing recorded shows a fork of a compacted conversation lacks it, so it may also fold such a fork into its original: the Resume list would offer only the one used last, and a session Ersa holds for the original would move to the fork.

## Decision

Proposed: option 4.

Where the backend's own apps show a conversation continued under a new record as one session, Ersa shows it as one: one tile for a session Ersa holds, and one row where backend-only sessions are offered. What makes two records one conversation is read from the records themselves, never from a title, and a fork a person made on purpose stays a session of its own beside its original.

This record is accepted, and supersedes ADR 0045, by the planning pass that writes the rule. The fork of a compacted conversation this record waited on is made and does not decide it, since Ersa's command line writes no `derived-from` entry at all. One recording decides it, and only the owner can make it: in Claude Desktop, a fork of a compacted session made from its menu and a session started from a task the agent suggests, with his word on how many sessions Claude Desktop shows for them (FLOW-RESUME-SESSION, Waiting on a recording). If neither names its original in a `derived-from` entry, or Claude Desktop shows them as one with it, option 5's tie is the rule. Until then ADR 0045 stands as written and each record is listed on its own.

## Consequences

- Two cases need the rule, and neither is built: a session Ersa holds whose conversation moves to a new record while another tool has it, where Ersa's session must follow or it shows a history that has stopped; and records met for the first time among the backend-only sessions.
- A person can still meet several rows for one conversation, each with its own time, until the recording is made. The owner's four records stay four rows.
- If a fork Claude Desktop shows apart from its original carries the same entry naming it, the tools give such records nothing recorded to tell them from a fork, the outcome cannot be met from the records alone, and this record is rejected or rewritten with the owner. He can also choose option 5 as it stands, accepting that a fork made outside Ersa may be folded into its original.
- The rule, when written, also has to say what the pass of 2026-11-30 left open: what happens to two of Ersa's sessions that stand on records of one conversation, as an install from before ADR 0041 can hold; which record Delete deletes once a session has moved, since the newest record may be the one the backend's own app has open; and how a move is ordered against a resume, a delete and a bring-in of the same session (ADR 0037).
