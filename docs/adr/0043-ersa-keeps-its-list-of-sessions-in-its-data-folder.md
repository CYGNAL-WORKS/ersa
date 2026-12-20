# 0043: Ersa keeps its list of sessions in its own data folder, outside every project

- Status: accepted; its sentence that Ersa writes nothing about its sessions into a project's folder amended by 0056
- Date: 2026-11-28
- Related briefs: ARCH-CORE, FLOW-RESUME-SESSION

## Context

Since ADR 0041 Ersa lists only its own sessions, so where that list is kept decides what a person sees when it is new or gone, as on a build with its own data: an empty rail. The owner met one on the daily build, which has its own data folder (ADR 0035), and thought aloud about where the list should live: "The session list should probably live in the project itself? ... (just a thought)", then "Or maybe that's wrong... maybe session records live in ~\.ersa" (2026-11-28). Neither was a decision.

Today Core keeps one database for a person on a host, in Ersa's data folder: the platform's place for an application's own data, `%LOCALAPPDATA%\Ersa` on Windows, with the daily build's in a folder of its own inside it. The database holds the projects, the workspaces, a pointer for each session and the user's arrangement (ADR 0041). It holds no conversation: a session's history is the backend's record, which the backend keeps in the person's own profile, filed by folder, and never in the project.

## Options considered

1. **A file in each project's folder that lists its sessions.** The list would travel with the folder and survive Ersa's data being wiped. It would also be something Ersa writes into the person's repository, to be ignored or committed by mistake. It would name sessions whose records exist only on this machine. A project's isolated workspaces are separate checkouts, so each would hold its own copy or none. And the arrangement spans projects: sections and pins could not live there, so there would be two stores.
2. **A folder named for Ersa in the person's home folder**, as the backends' command-line tools have. The same store under another name: a person would feel no difference, an installed Ersa would have to move what it has, and it leaves the place each platform gives applications for their data.
3. **Keep the list in Core's store in Ersa's data folder**, and say how a lost list comes back.

## Decision

Option 3. Ersa's list of sessions, with the projects, the workspaces and the arrangement, stays in Core's one store in Ersa's data folder for the person on that host, outside every project. Ersa writes nothing about its sessions into a project's folder. The data folder stays where the platform puts an application's data and is not renamed.

A lost or new store loses no conversation, because none was ever in it. The person adds the project again, and the outside sessions of its own folder, the ones Ersa started there among them, are offered to bring in (ADR 0041).

## Consequences

- Claude Code does the same with its records: it keeps them in the person's profile, filed by folder, and never in the project. By the vendor's documentation Claude Desktop keeps its own list of sessions apart from the CLI's (`claude-desktop/resume-cli-session-2026-11-28.txt`); where it keeps it is not recorded.
- What a lost store does lose: pins, sections, and the archived and unseen marks; the list of projects and whether each is trusted; settings; and the workspaces Ersa made.
- That last loss leaves a gap. A conversation that ran in an isolated workspace is offered only while its folder is a workspace of the project. A workspace belongs to the store that made it, so in a new store its folder is no workspace of the project; and when the data folder was deleted, the workspace's folder went with it unless the user had chosen another place for workspaces. The conversation stays in the backend's record, which the backend's own tools still find, and the branch stays in the repository with every commit until the user removes it. Whether Ersa should offer such conversations again, and make a workspace for one from its branch, is an open question in FLOW-RESUME-SESSION and is not built by this record.
- Installing a daily build over an earlier one keeps its data folder (ADR 0035), and its uninstall removes only what it installed (FLOW-CLOSE-AND-QUIT), so neither an update nor installing again empties the rail. Builds that keep their own data folder, as the daily build and a development build do, each start with an empty rail and their own workspaces, by ADR 0035's design.
- Ersa offers no export or backup of its store. Revisit if people lose an arrangement they care about, or once Ersa runs on more than one machine for one person, when a list that travels would be worth what option 1 costs.
