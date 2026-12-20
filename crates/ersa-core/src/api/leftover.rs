//! Leftover workspaces (FLOW-CLEAN-UP-R23): isolated workspaces no session
//! refers to, made at least an hour ago, which a start that was cut off, a
//! fork whose cleanup failed or a crash left behind. The sweep removes each
//! one that holds nothing, with its folder, git's record and its branch, and
//! keeps for the Clean up list any that holds something, or that it could
//! not check (R08). It asks nothing and tells no client.

use std::collections::HashSet;
use std::path::Path;

use ersa_protocol::core_api::{Project, Workspace, WorkspaceState};

use super::ApiError;
use super::handlers::{self, Remover};
use crate::platform;
use crate::settings;
use crate::state::Core;
use crate::workspace::{self, WorktreeEntry, Worktrees as _};

/// How long ago a workspace must have been made to be a leftover: long
/// enough to outlast the moment between making a workspace and starting a
/// session there (FLOW-CLEAN-UP-R23).
pub(super) const LEFTOVER_AGE: time::Duration = time::Duration::hours(1);

/// Where a workspace no session refers to stands against FLOW-CLEAN-UP-R23,
/// as the sweep and the Clean up list both judge it.
pub(super) enum Standing {
    /// A leftover: what it holds decides whether the sweep removes it, and
    /// the Clean up list offers it.
    Leftover,
    /// No leftover: being made or removed, made less than an hour ago, or
    /// what a put-away that failed part way left (R24).
    NotLeftover(&'static str),
    /// Nothing says when it was made, so it has no age.
    Undated,
    /// A put-away one whose path could not be checked.
    Unchecked(ApiError),
}

/// Where `workspace`, which no session refers to, stands (FLOW-CLEAN-UP-R23):
/// made at least an hour ago and not being made or removed; a put-away one
/// only when nothing of its folder or of git's record of it is left.
/// `worktrees` is its repository's worktrees when they were read already,
/// as the Clean up list reads them; without, a put-away workspace's are
/// read now. Fails only when the store can't be read.
pub(super) async fn standing(
    core: &Core,
    workspace: &Workspace,
    worktrees: Option<&[WorktreeEntry]>,
) -> Result<Standing, ApiError> {
    if matches!(
        workspace.state,
        WorkspaceState::Creating | WorkspaceState::Removing
    ) {
        return Ok(Standing::NotLeftover("a request is making or removing it"));
    }
    let Some(made) = core.store.workspace_made_at(workspace.id.clone()).await? else {
        return Ok(Standing::Undated);
    };
    // Younger, it may be a start still under way.
    if core.sweep_now() - made < LEFTOVER_AGE {
        return Ok(Standing::NotLeftover("it was made less than an hour ago"));
    }
    if workspace.state != WorkspaceState::PutAway {
        return Ok(Standing::Leftover);
    }
    // Anything at its path, or git's record of a worktree there, is what a
    // put-away that failed part way left (R24).
    let gone = match worktrees {
        Some(listed) => workspace::worktree_gone_in(listed, &workspace.path)
            .await
            .map_err(ApiError::from),
        None => put_away_gone(core, workspace).await,
    };
    Ok(match gone {
        Ok(true) => Standing::Leftover,
        Ok(false) => {
            Standing::NotLeftover("a put-away that failed part way left something at its path")
        }
        Err(e) => Standing::Unchecked(e),
    })
}

/// Whether nothing of put-away `workspace`'s worktree is left, its
/// repository's worktrees read now.
async fn put_away_gone(core: &Core, workspace: &Workspace) -> Result<bool, ApiError> {
    let project = handlers::find_project(core, &workspace.project_id).await?;
    let transport = core
        .transport_for(&project.host_id)
        .ok_or_else(|| handlers::unreachable_host(&project.host_id))?;
    Ok(workspace::git_worktree_gone(transport.as_ref(), &project.path, &workspace.path).await?)
}

/// Why the sweep leaves a workspace no session refers to.
pub(super) enum Keep {
    /// It is no leftover: what a put-away that failed part way left
    /// (FLOW-CLEAN-UP-R23, R24), which no sweep touches, or one too young
    /// or under way.
    NoLeftover(&'static str),
    /// A leftover that holds something, or that could not be checked
    /// (FLOW-CLEAN-UP-R08).
    Holds(String),
}

impl Keep {
    pub(super) fn why(&self) -> String {
        match self {
            Keep::NoLeftover(why) => (*why).to_string(),
            Keep::Holds(why) => why.clone(),
        }
    }
}

/// Why the sweep must leave `workspace`, which no session refers to, if it
/// must: it is no leftover ([`standing`]), or it is one that holds
/// something ([`holds`]) or that could not be checked. For the removal's
/// second look, in the project's turn.
pub(super) async fn keeps(core: &Core, workspace: &Workspace) -> Option<Keep> {
    match standing(core, workspace, None).await {
        Ok(standing) => keeps_standing(core, workspace, standing).await,
        Err(e) => Some(Keep::Holds(format!("it can't be judged: {}", e.0.message))),
    }
}

/// [`keeps`], with where `workspace` stands already judged.
async fn keeps_standing(core: &Core, workspace: &Workspace, standing: Standing) -> Option<Keep> {
    match standing {
        Standing::Leftover => holds(core, workspace).await.map(Keep::Holds),
        Standing::NotLeftover(why) => Some(Keep::NoLeftover(why)),
        Standing::Undated => Some(Keep::Holds("when it was made can't be read".to_string())),
        Standing::Unchecked(e) => Some(Keep::Holds(format!(
            "whether anything is left at its path can't be told: {}",
            e.0.message
        ))),
    }
}

/// Why leftover `workspace` must stay, if it must (FLOW-CLEAN-UP-R23,
/// R08): anything `workspace.changes` counts as uncommitted, ignored or
/// unshared, or git having no record of it; a repository of its own in its
/// folder (PROTO-CORE-API-R147); or a check that failed.
async fn holds(core: &Core, workspace: &Workspace) -> Option<String> {
    let project = match handlers::find_project(core, &workspace.project_id).await {
        Ok(project) => project,
        Err(e) => return Some(format!("its project can't be read: {}", e.0.message)),
    };
    let Some(transport) = core.transport_for(&project.host_id) else {
        return Some("its host can't be reached".to_string());
    };
    let put_away = workspace.state == WorkspaceState::PutAway;
    if !put_away {
        // A folder that is missing counts nothing, which is right for one
        // deleted by hand and wrong for one on a drive that is not plugged
        // in: there, with the folder above it gone too, it can't be checked.
        match workspace::within_reach(std::path::Path::new(&workspace.path)).await {
            Ok(true) => {}
            Ok(false) => return Some("its folder can't be reached".to_string()),
            Err(e) => {
                return Some(format!(
                    "whether its folder can be reached can't be told: {e}"
                ));
            }
        }
    }
    let changes = match handlers::changes_of(core, workspace).await {
        Ok((changes, _)) => changes,
        Err(e) => return Some(format!("what it holds can't be counted: {}", e.0.message)),
    };
    // First: without git's record every file counts as uncommitted, which
    // is not why it stays.
    if changes.unrecorded {
        return Some("git has no record of it".to_string());
    }
    let counted = [
        (changes.uncommitted, "uncommitted files"),
        (changes.ignored, "ignored files"),
        (changes.unshared, "commits no other branch holds"),
    ];
    for (count, what) in counted {
        if count > 0 {
            return Some(format!("{what}: {count}"));
        }
    }
    // A put-away workspace with no folder and no record has nowhere to
    // hold a repository of its own.
    if !put_away {
        match workspace::git_holds_repository(transport.as_ref(), &project.path, &workspace.path)
            .await
        {
            Ok(false) => {}
            Ok(true) => return Some("its folder holds a repository of its own".to_string()),
            Err(e) => {
                return Some(format!(
                    "whether its folder holds a repository of its own can't be told: {e}"
                ));
            }
        }
    }
    None
}

/// Judges `workspace`, which no session refers to: removes it when it is a
/// leftover that holds nothing, and leaves it otherwise. `said` holds the
/// leftovers whose keeping this sweep has already written to the
/// diagnostic log, so each is written once (FLOW-CLEAN-UP-R08).
pub(super) async fn judge(core: &Core, workspace: &Workspace, said: &mut HashSet<String>) {
    let id = &workspace.id;
    let standing = match standing(core, workspace, None).await {
        Ok(standing) => standing,
        Err(e) => {
            tracing::warn!(workspace = %id, error = %e.0.message, "the sweep could not read the workspace");
            return;
        }
    };
    match keeps_standing(core, workspace, standing).await {
        Some(Keep::NoLeftover(why)) => {
            tracing::debug!(workspace = %id, why, "the sweep left the workspace");
            return;
        }
        Some(Keep::Holds(why)) => {
            kept(said, workspace, &why);
            return;
        }
        None => {}
    }
    // Admission refuses it if a session got there since the rows were
    // read, and the removal judges it again in the project's turn. A
    // removal that fails leaves it for the next pass to judge again
    // (FLOW-CLEAN-UP-R25); no client is told.
    match handlers::remove_workspace(core, workspace, Remover::Sweep).await {
        Ok(_) => {
            said.remove(id);
            tracing::info!(
                workspace = %id,
                project = %workspace.project_id,
                path = %workspace.path,
                branch = %workspace.vcs_ref,
                "the sweep removed a leftover workspace: its folder, git's record and its branch"
            );
        }
        Err(e) => kept(said, workspace, &e.0.message),
    }
}

/// Writes why a leftover was kept to the diagnostic log the first time
/// this sweep keeps it (FLOW-CLEAN-UP-R08); after that only for whoever
/// reads the debug log.
fn kept(said: &mut HashSet<String>, workspace: &Workspace, why: &str) {
    if said.insert(workspace.id.clone()) {
        tracing::info!(
            workspace = %workspace.id,
            project = %workspace.project_id,
            path = %workspace.path,
            why,
            "the sweep kept a leftover workspace"
        );
    } else {
        tracing::debug!(workspace = %workspace.id, why, "the sweep kept a leftover workspace");
    }
}

/// Removes the project's folder under a set `workspaces.root` when it is
/// empty, as it is once its last workspace is gone. In the turn of every
/// project whose workspaces go in that folder (projects of one name share
/// it), so no `workspace.create`, fork or put-back is adding a worktree
/// there meanwhile. With no root set the worktrees folder is the project's
/// own `.ersa/worktrees`, which stays, `.ersa` with it: both are in the
/// project's folder, and `.ersa` holds the scratch folders too
/// (FLOW-CLEAN-UP-R14).
pub(super) async fn tidy_project_folder(core: &Core, project: &Project) {
    let stored = match core.store.settings().await {
        Ok(stored) => stored,
        Err(e) => {
            tracing::warn!(error = %e, "the sweep could not read the settings");
            return;
        }
    };
    let Some(root) = settings::workspaces_root(&stored) else {
        return;
    };
    let folder = root.join(&project.name);
    // Looked at first, so a project with workspaces takes no turn.
    if !matches!(workspace::is_empty_folder(&folder).await, Ok(true)) {
        return;
    }
    let Ok(projects) = core.store.projects().await else {
        return;
    };
    // Always taken in one order, by id. No other request holds two turns at
    // once.
    let mut turns = Vec::new();
    for other in sharing_folder(&projects, Some(&root), project) {
        let asked = handlers::turns_of(core, &other.id);
        match asked.turn().await {
            Ok(turn) => turns.push(turn),
            Err(_) => return,
        }
    }
    match workspace::remove_empty_folder(&folder).await {
        Ok(true) => tracing::info!(
            project = %project.id,
            path = %folder.display(),
            "the sweep removed the project's empty folder under the workspaces root"
        ),
        Ok(false) => {}
        Err(e) => tracing::debug!(
            project = %project.id,
            path = %folder.display(),
            error = %e,
            "the sweep could not remove the project's empty folder"
        ),
    }
}

/// The projects whose workspaces go in `project`'s worktrees folder, by id.
/// Under a set `root` it is `<root>/<name>`, which projects of one name
/// share, compared as the file system compares names (without case on
/// Windows); with no root set, each project's is its own.
pub(super) fn sharing_folder<'a>(
    projects: &'a [Project],
    root: Option<&Path>,
    project: &Project,
) -> Vec<&'a Project> {
    let mut sharing: Vec<&Project> = match root {
        Some(root) => {
            let key = |name: &str| platform::path_key(&root.join(name).display().to_string());
            projects
                .iter()
                .filter(|p| key(&p.name) == key(&project.name))
                .collect()
        }
        None => projects.iter().filter(|p| p.id == project.id).collect(),
    };
    sharing.sort_by(|a, b| a.id.cmp(&b.id));
    sharing
}

#[cfg(test)]
mod tests {
    use super::*;
    use ersa_protocol::core_api::Vcs;

    fn project(id: &str, name: &str) -> Project {
        Project {
            id: id.to_string(),
            host_id: "local".to_string(),
            path: format!("/repos/{id}"),
            name: name.to_string(),
            vcs: Vcs::Git,
            trusted: false,
        }
    }

    fn ids(sharing: Vec<&Project>) -> Vec<&str> {
        sharing.into_iter().map(|p| p.id.as_str()).collect()
    }

    /// Under a set root the projects of one name share its folder, by id;
    /// another name's does not. On Windows the name is compared without
    /// case, as the file system compares it; elsewhere with case. With no
    /// root set, no project shares its worktrees folder.
    #[test]
    fn projects_of_one_folder_name_share_it_by_id() {
        let root = std::env::temp_dir().join("worktrees");
        let projects = [
            project("p3", "app"),
            project("p1", "app"),
            project("p2", "App"),
            project("p4", "other"),
        ];
        let root = Some(root.as_path());
        let sharing = ids(sharing_folder(&projects, root, &projects[0]));
        if cfg!(windows) {
            assert_eq!(sharing, ["p1", "p2", "p3"]);
        } else {
            assert_eq!(sharing, ["p1", "p3"]);
        }
        assert_eq!(ids(sharing_folder(&projects, root, &projects[3])), ["p4"]);
        assert_eq!(ids(sharing_folder(&projects, None, &projects[0])), ["p3"]);
    }
}
