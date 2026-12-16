# 0055: A project's new worktrees go in its own `.ersa` folder

- Status: accepted
- Date: 2026-12-15
- Amends: 0043, in part: its sentence that Ersa writes nothing about its sessions into a project's folder
- Related briefs: ARCH-CORE, PROTO-CORE-API, FLOW-CLEAN-UP, FLOW-RESUME-SESSION

## Context

Core makes a project's isolated workspaces under `workspaces.root`, a setting whose default has been `worktrees` in Ersa's data folder, since the scaffold put worktrees "outside the project tree" with no record of why. A worktree there loses the folder rules a session in the project's own folder gets: a `CLAUDE.md` in a folder above the project, and the gitignored files beside it, such as `CLAUDE.local.md`. The owner: worktrees outside the project "don't benefit from any folder rules (.claude folders, etc)", and "It's fine for us to write data into a local .ersa folder in the project... that folder could be excluded from git by the user (or project)" (2026-12-15). Claude Code's own worktrees nest the same way, under `.claude/worktrees/<name>/` at the repository root (https://code.claude.com/docs/en/worktrees.md, read 2026-12-15).

## Options considered

1. **Keep the data folder as the default.** Nothing changes. Worktrees keep missing the project's surroundings.
2. **A folder beside the project**, as Copilot CLI's own worktrees default to `<repo>.worktrees/` (its command reference, read 2026-12-15). Keeps the project's folder clean, but nothing above the project reaches it any more than today.
3. **`.ersa/worktrees/<workspace id>` inside the project's folder.** Folder rules above and inside the project reach the worktree, as they do Claude Code's own.

## Decision

Option 3 (owner's decision, 2026-12-15). With `workspaces.root` unset, Core makes a new isolated workspace at `.ersa/worktrees/<workspace id>` in the project's folder; set, at the project's folder under it, as before. The setting stays and only its default changes. Ersa writes nothing to keep the folder out of version control: no `.gitignore`, no `.git/info/exclude` and no setting for it. A workspace made before stays where it was made; nothing moves.

ADR 0043 stands, but for one sentence: a project's folder may now hold its worktrees in its `.ersa` folder, which already held Ersa's scratch folders. The list of sessions, the projects and the arrangement stay in Core's store in Ersa's data folder.

## Consequences

- What loads in a worktree session is the backend's. By its docs (https://code.claude.com/docs/en/memory.md, https://code.claude.com/docs/en/permissions.md, read 2026-12-15), Claude Code loads `CLAUDE.md` and `CLAUDE.local.md` from the working folder and every folder above it, so the project's own `CLAUDE.md` loads beside the worktree's committed copy; `.claude/settings.json` loads from the working folder only; and on Windows `.claude/settings.local.json` loads from the worktree, so the main checkout's does not reach it. Copilot CLI loads instructions from the working folder up to the git root (its custom instructions page, read 2026-12-15), which is the worktree itself, so nothing of the project's loads there. Ersa adds nothing to either.
- In a project that does not ignore `.ersa`, git in the project's own folder shows each worktree as untracked, and `git add -A` there stages it as an embedded repository; search tools, test runners and file watchers in that folder see every worktree's files. Claude Code asks people to add its folder to `.gitignore` for the same reason. A session in the root workspace that copies an attachment from outside writes `.ersa/.gitignore` holding `*` when there is none (PROTO-CORE-API-R111), which ignores the worktrees too, so a project can be in either state.
- The worktrees folder is Ersa's and no part of the root workspace, though it sits in the project's folder: Clean up lists and removes the folders in it that nothing names, and still changes nothing of the root workspace.
- Deleting Ersa's data folder no longer takes a new worktree with it.
- A session in an isolated workspace can no longer attach the project's folder, since that folder now holds its workspace, which an attachment never may.
- A project folder Ersa can't write to gets no isolated workspace until the user sets `workspaces.root`.
- Clean up looks for stray folders only in each project's current worktrees folder, so anything left in the old default place stays until the user removes it.
