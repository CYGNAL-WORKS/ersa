//! Workspace and VCS: creates and destroys isolated workspaces for a project
//! behind a VCS interface. Git worktrees first, Perforce second. Executes through
//! the transport so remote hosts work the same way as the local one
//! (ARCH-CORE-R05).
//!
//! Only git exists so far, as plain functions. A `Vcs` trait arrives with the
//! second implementation (Perforce, milestone M4), when its shape is known.
//!
//! Decisions here read git's machine-readable output (`--porcelain`), never
//! its messages, which change between versions and languages. Messages are
//! only passed on to the user.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Duration;

use ersa_adapter::{CallOff, CallOffOnDrop, ProcessSpec, Removal, Transport, remove_tree};

use crate::lock;
use crate::platform;
use crate::state::{Holds, Point};
use crate::transport::{self, Output, RunError};

/// How long one git command may take. Creating a worktree checks out the
/// whole tree, which takes a while for a large repository.
pub const GIT_TIMEOUT: Duration = Duration::from_secs(300);

/// How long a quick question to git may take: listing branches, resolving a
/// base. The Interface waits on these while the user picks, so a repository
/// that hangs (a network drive, a stuck lock) is reported rather than waited
/// on.
pub const GIT_QUERY_TIMEOUT: Duration = Duration::from_secs(10);

/// How many times removal is tried, and the default for
/// [`crate::CoreConfig::removal_first_wait`], the wait before the first retry
/// (doubled each time). On Windows, a process that has just exited (an editor,
/// an indexer, a session's backend) can hold files in the worktree for a
/// moment, which makes the first removal fail.
const REMOVE_ATTEMPTS: u32 = 4;
pub const REMOVAL_FIRST_WAIT: Duration = Duration::from_millis(250);

/// How long `session.delete` goes on trying a workspace's folder: no try
/// begins later than this after the first (PROTO-CORE-API-R113). A process
/// that has just exited, or one reading the session's files, can hold them
/// for several seconds after the session stops.
pub const FOLDER_TRY_WINDOW: Duration = Duration::from_secs(30);

/// The longest wait between two of those tries; the waits start at
/// [`REMOVAL_FIRST_WAIT`] and double up to this.
const FOLDER_TRY_LONGEST_WAIT: Duration = Duration::from_secs(2);

/// How long a request waits for its turn to change a repository's
/// worktrees while another change to them is under way ([`Worktrees`]),
/// counted from when it began to wait: as long as one git command may take
/// (PROTO-CORE-API-R119).
pub const WORKTREE_TURN_WAIT: Duration = GIT_TIMEOUT;

/// A repository's turns to have its worktrees changed. git cannot add,
/// remove or prune two worktrees of one repository at once: each lists the
/// repository's worktrees and dies on the record of one another git is
/// still writing ("failed to read .git/worktrees/<name>/commondir"). So
/// every change to them waits for its turn.
#[ersa_adapter::async_trait]
pub trait Worktrees: Send + Sync {
    /// Waits for the turn, at most [`WORKTREE_TURN_WAIT`] (or the test's
    /// limit), and answers
    /// [`VcsError::WorktreesBusy`] past it. Keep what it returns while git
    /// changes the repository's worktrees, and let go of it after.
    async fn turn(&self) -> Result<Box<dyn Send>, VcsError>;
}

/// Why a VCS operation failed.
#[derive(Debug, thiserror::Error)]
pub enum VcsError {
    /// git could not be started.
    #[error("could not run git: {0}")]
    Spawn(std::io::Error),
    /// git started but did not finish in time, or its output could not be
    /// read; what it was doing may be half done.
    #[error("git did not complete: {0}")]
    Incomplete(std::io::Error),
    /// git ran and failed; `stderr` says why.
    #[error("{message}")]
    Failed { message: String, stderr: String },
    /// The worktree is locked (`git worktree lock`), which protects it from
    /// removal until someone unlocks it.
    #[error("the worktree is locked{}", .reason.as_deref().map(|r| format!(": {r}")).unwrap_or_default())]
    Locked { reason: Option<String> },
    /// The worktree has local changes and removal was not forced.
    #[error("the worktree has uncommitted changes or untracked files")]
    Dirty,
    /// A folder is at the workspace's path, but git does not list it as one
    /// of the repository's worktrees, so removing it is not git's to do.
    #[error("{path} exists but git does not list it as a worktree; remove the folder by hand")]
    NotListed { path: String },
    /// Too many earlier requests' file system reads have not answered yet.
    #[error("too many workspace folders asked about are not answering; try again once they do")]
    Busy,
    /// Another change to the repository's worktrees did not finish within
    /// [`WORKTREE_TURN_WAIT`]; this one began no git work.
    #[error("another change to this project's workspaces did not finish in time; try again")]
    WorktreesBusy,
    /// The folder holds a repository of its own (PROTO-CORE-API-R147), which
    /// putting it away would lose; nothing was changed.
    #[error("the workspace's folder holds a repository of its own, so it stays")]
    HoldsRepository,
}

impl VcsError {
    /// Whether the worktree was left exactly as it was: git refused before
    /// touching it, or a removal that never had its turn ran no git.
    pub fn is_refusal(&self) -> bool {
        matches!(
            self,
            VcsError::Locked { .. }
                | VcsError::Dirty
                | VcsError::NotListed { .. }
                | VcsError::WorktreesBusy
                | VcsError::HoldsRepository
        )
    }
}

impl From<RunError> for VcsError {
    fn from(e: RunError) -> Self {
        match e {
            RunError::Spawn(io) => VcsError::Spawn(io),
            RunError::Incomplete(io) => VcsError::Incomplete(io),
        }
    }
}

/// Creates a git worktree at `path` on a new branch `branch`, starting from
/// the commit `base`.
pub async fn git_worktree_add(
    transport: &dyn Transport,
    repo: &str,
    path: &str,
    branch: &str,
    base: &str,
) -> Result<(), VcsError> {
    // `--` ends option parsing, so a path or base can never be read as a flag.
    let args = ["worktree", "add", "-b", branch, "--", path, base];
    let output = git(transport, repo, &args).await?;
    check(output, "git worktree add failed")
}

/// What a workspace made without a base starts from in the repository at
/// `repo`: the revision naming its default branch ([`default_branch`]), or
/// `HEAD` on a detached checkout with none, and the commit that revision
/// names, `None` when it names none (a repository with no commit yet). All
/// of it, three git calls at most, is given `limit` together:
/// [`GIT_QUERY_TIMEOUT`], except in tests that give a loaded machine more.
pub async fn git_default_commit(
    transport: &dyn Transport,
    repo: &str,
    limit: Duration,
) -> Result<(String, Option<String>), VcsError> {
    let deadline = Deadline::after(limit);
    let revision = match default_branch(transport, repo, deadline).await? {
        Some(name) => format!("refs/heads/{name}"),
        None => "HEAD".to_string(),
    };
    let commit = resolve_commit(transport, repo, &revision, deadline).await?;
    Ok((revision, commit))
}

/// The default branch of the repository at `repo`: the local branch
/// `origin/HEAD` points at, else `main`, else `master`, else the
/// checked-out branch. None on a detached checkout with none of those.
/// One git call, which must answer by `deadline`.
async fn default_branch(
    transport: &dyn Transport,
    repo: &str,
    deadline: Deadline,
) -> Result<Option<String>, VcsError> {
    // Each line is `<ref>:<* if checked out>:<target if a symbolic ref>`.
    // A ref name can never contain `:`, so the split is unambiguous. The
    // second pattern names `origin/HEAD` exactly, to read where it points.
    let format = "--format=%(refname):%(HEAD):%(symref)";
    let args = [
        "for-each-ref",
        format,
        "refs/heads",
        "refs/remotes/origin/HEAD",
    ];
    let output = query(transport, repo, &args, deadline).await?;
    let output = checked(output, "git could not list the branches")?;
    Ok(pick_default_branch(&output.stdout))
}

/// Picks the default branch from `git_default_branch`'s `for-each-ref`
/// output.
fn pick_default_branch(lines: &[String]) -> Option<String> {
    let mut names = Vec::new();
    let mut checked_out = None;
    let mut origin_head = None;
    for line in lines {
        let mut fields = line.splitn(3, ':');
        let (Some(refname), Some(head), Some(symref)) =
            (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        if refname == "refs/remotes/origin/HEAD" {
            origin_head = symref
                .strip_prefix("refs/remotes/origin/")
                .map(str::to_string);
        } else if let Some(name) = refname.strip_prefix("refs/heads/") {
            if head == "*" {
                checked_out = Some(name.to_string());
            }
            names.push(name.to_string());
        }
    }
    // `origin/HEAD` counts only when the branch it names exists locally:
    // a workspace starts from a local branch.
    let local = |name: &str| names.iter().any(|n| n == name);
    origin_head
        .filter(|name| local(name))
        .or_else(|| {
            ["main", "master"]
                .into_iter()
                .find(|n| local(n))
                .map(str::to_string)
        })
        .or(checked_out)
}

/// The commit `revision` names in the repository at `repo`, or `None`
/// when git cannot resolve it to a commit. All of it, two git calls at
/// most, is given `limit`: [`GIT_QUERY_TIMEOUT`], except in tests that give
/// a loaded machine more.
///
/// The caller refuses a revision that starts with `-`, so git reads it as a
/// revision, never as an option.
pub async fn git_resolve_commit(
    transport: &dyn Transport,
    repo: &str,
    revision: &str,
    limit: Duration,
) -> Result<Option<String>, VcsError> {
    resolve_commit(transport, repo, revision, Deadline::after(limit)).await
}

/// [`git_resolve_commit`], answering by `deadline`.
async fn resolve_commit(
    transport: &dyn Transport,
    repo: &str,
    revision: &str,
    deadline: Deadline,
) -> Result<Option<String>, VcsError> {
    // `^{commit}` peels a tag to the commit it tags and refuses anything
    // that is not a commit (a tree, a blob).
    let peeled = format!("{revision}^{{commit}}");
    let args = ["rev-parse", "--verify", "--quiet", &peeled];
    let output = query(transport, repo, &args, deadline).await?;
    let failed = || VcsError::Failed {
        message: "git could not resolve the base".into(),
        stderr: output.stderr_text(),
    };
    match output.exit.code {
        Some(0) => return Ok(output.stdout.first().map(|line| line.trim().to_string())),
        // `--verify --quiet` usually exits 1 for what it cannot resolve, but
        // some revisions it cannot resolve exit 128 (a reflog entry past the
        // reflog's end), the same code as a broken repository; checked below.
        Some(1 | 128) => {}
        // Killed, or failing in a way that says nothing about the revision.
        _ => return Err(failed()),
    }
    // The exit code cannot tell an unresolvable revision from a broken
    // repository: ask git whether the repository itself is usable. If it
    // is, the revision was the problem.
    let repository = query(transport, repo, &["rev-parse", "--git-dir"], deadline).await?;
    if repository.exit.success() {
        return Ok(None);
    }
    Err(failed())
}

/// What a worktree's folder has checked out: a branch, or a commit when it
/// is on none. Stored when the workspace is put away, so the folder comes
/// back as it was (FLOW-CLEAN-UP-R02).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Checkout {
    /// A local branch, by its name (`main`, not `refs/heads/main`).
    Branch(String),
    /// A commit id: the folder was on no branch.
    Commit(String),
}

/// What the worktree at `path` has checked out, read with
/// [`GIT_QUERY_TIMEOUT`]: its branch, else the commit it is on. Fails for
/// a folder that is not a worktree, and for one whose branch has no commit
/// yet, since nothing could put that back.
pub async fn git_checkout(transport: &dyn Transport, path: &str) -> Result<Checkout, VcsError> {
    let deadline = deadline();
    // `-q` exits 1, saying nothing, when HEAD is detached.
    let symbolic = ["symbolic-ref", "-q", "HEAD"];
    let output = query(transport, path, &symbolic, deadline).await?;
    let branch = match output.exit.code {
        Some(0) => output
            .stdout
            .first()
            .and_then(|line| line.trim().strip_prefix("refs/heads/"))
            .map(str::to_string),
        Some(1) => None,
        _ => {
            return Err(VcsError::Failed {
                message: "git could not read what the workspace has checked out".into(),
                stderr: output.stderr_text(),
            });
        }
    };
    let head = ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"];
    let output = query(transport, path, &head, deadline).await?;
    let output = checked(output, "the workspace has no commit checked out")?;
    match (branch, output.stdout.first()) {
        (Some(branch), Some(_)) => Ok(Checkout::Branch(branch)),
        (None, Some(commit)) => Ok(Checkout::Commit(commit.trim().to_string())),
        (_, None) => Err(VcsError::Failed {
            message: "the workspace has no commit checked out".into(),
            stderr: String::new(),
        }),
    }
}

/// Whether `checkout` still names a commit in the repository at `repo`:
/// the branch still exists, or the commit is still there. Read with
/// [`GIT_QUERY_TIMEOUT`]. A put-away workspace is put back only from one
/// that does (FLOW-CLEAN-UP-R04).
pub async fn git_checkout_exists(
    transport: &dyn Transport,
    repo: &str,
    checkout: &Checkout,
) -> Result<bool, VcsError> {
    // A full ref, so a branch is never read as a tag or a commit id; a
    // commit id is hex, never read as an option.
    let revision = match checkout {
        Checkout::Branch(branch) => format!("refs/heads/{branch}"),
        Checkout::Commit(commit) => commit.clone(),
    };
    Ok(
        git_resolve_commit(transport, repo, &revision, GIT_QUERY_TIMEOUT)
            .await?
            .is_some(),
    )
}

/// Whether a worktree of the repository at `repo` other than the one at
/// `path` has `branch` checked out: git then refuses to check it out again
/// (FLOW-CLEAN-UP-R04). A record git keeps at `path` itself, left by a
/// put-away that stopped part way, is the workspace's own and is removed
/// before the folder is made again.
pub async fn git_branch_checked_out_elsewhere(
    transport: &dyn Transport,
    repo: &str,
    branch: &str,
    path: &str,
) -> Result<bool, VcsError> {
    let reference = format!("refs/heads/{branch}");
    let listed = git_worktree_list(transport, repo).await?;
    let own = find(&listed, path).await.map(|entry| entry.path);
    Ok(listed.iter().any(|entry| {
        entry.branch.as_deref() == Some(reference.as_str()) && Some(&entry.path) != own.as_ref()
    }))
}

/// Makes the worktree at `path` of the repository at `repo` again, as
/// `workspace.create` makes one, with `checkout` checked out: a branch at
/// its tip, or a commit on no branch (FLOW-CLEAN-UP-R03).
pub async fn git_worktree_checkout(
    transport: &dyn Transport,
    repo: &str,
    path: &str,
    checkout: &Checkout,
) -> Result<(), VcsError> {
    // The branch by its short name, which git checks out as the branch;
    // a full ref would be read as a commit and checked out on no branch.
    // `--` ends option parsing, so a path is never read as a flag.
    let args = match checkout {
        Checkout::Branch(branch) => ["worktree", "add", "--", path, branch.as_str()].to_vec(),
        Checkout::Commit(commit) => {
            ["worktree", "add", "--detach", "--", path, commit.as_str()].to_vec()
        }
    };
    let output = git(transport, repo, &args).await?;
    check(output, "git worktree add failed")
}

/// A repository's turns of which the first is one already held: a removal
/// asks for a turn as it begins, and gets the one its caller took before it
/// read what it needed (a put-away's checkout, a put-back's branch).
pub struct HeldFirst<W> {
    pub held: std::sync::Mutex<Option<Box<dyn Send>>>,
    pub then: W,
}

impl<W> HeldFirst<W> {
    pub fn new(held: Box<dyn Send>, then: W) -> HeldFirst<W> {
        HeldFirst {
            held: std::sync::Mutex::new(Some(held)),
            then,
        }
    }
}

#[ersa_adapter::async_trait]
impl<W: Worktrees> Worktrees for HeldFirst<W> {
    async fn turn(&self) -> Result<Box<dyn Send>, VcsError> {
        let held = self.held.lock().expect("not poisoned").take();
        match held {
            Some(turn) => Ok(turn),
            None => self.then.turn().await,
        }
    }
}

/// Project `project`'s turn to change its repository's worktrees, asked of
/// admission, waiting at most `wait` while another change is under way and
/// answering [`VcsError::WorktreesBusy`] past it (PROTO-CORE-API-R118,
/// R119). Keep what it returns while git changes them.
pub async fn project_turn(
    admission: &Arc<crate::admission::Admission>,
    project: &str,
    wait: Duration,
) -> Result<Box<dyn Send>, VcsError> {
    use crate::admission::Refusal;
    match admission.worktrees(project, wait).await {
        Ok(under_way) => Ok(Box::new(under_way)),
        Err(Refusal::GaveUp) => Err(VcsError::WorktreesBusy),
        // Only a project that is gone; nothing that changes worktrees runs
        // then, since a project with workspaces is not removed.
        Err(refusal) => Err(VcsError::Failed {
            message: format!("the project's worktrees cannot be changed: {refusal:?}"),
            stderr: String::new(),
        }),
    }
}

/// A project's turns at its repository's worktrees ([`project_turn`]),
/// each waited for at most `wait`.
pub struct ProjectTurns {
    pub admission: Arc<crate::admission::Admission>,
    pub project: String,
    pub wait: Duration,
}

#[ersa_adapter::async_trait]
impl Worktrees for ProjectTurns {
    async fn turn(&self) -> Result<Box<dyn Send>, VcsError> {
        project_turn(&self.admission, &self.project, self.wait).await
    }
}

/// What deleting a put-away workspace would lose (PROTO-CORE-API-R123):
/// its folder is gone, so no uncommitted, ignored or stranded file or
/// commit is left, and as unshared the commits that `branches` (the stored
/// branch and the workspace's own) hold and no other local or
/// remote-tracking branch does. A branch already gone holds nothing.
pub async fn git_put_away_changes(
    transport: &dyn Transport,
    repo: &str,
    branches: &[&str],
) -> Result<WorktreeChanges, VcsError> {
    let deadline = Deadline::after(CHANGES_TIMEOUT);
    let own: Vec<&str> = branches.iter().copied().filter(|b| !b.is_empty()).collect();
    let tips: Vec<String> = own.iter().map(|b| format!("refs/heads/{b}")).collect();
    let unshared = if tips.is_empty() {
        BTreeSet::new()
    } else {
        unshared_from(transport, repo, &tips, &own, deadline).await?
    };
    let mut changes = WorktreeChanges {
        unshared: unshared.len() as u64,
        ..WorktreeChanges::default()
    };
    changes.evidence.push("put away".to_string());
    changes
        .evidence
        .extend(unshared.iter().map(|c| format!("unshared {c}")));
    Ok(changes)
}

/// When the git queries for one answer must all have finished, and the
/// limit that was set from, to name in the error. `Copy`, so each query
/// takes it by value.
#[derive(Debug, Clone, Copy)]
struct Deadline {
    at: tokio::time::Instant,
    limit: Duration,
}

impl Deadline {
    /// A deadline `limit` from now.
    fn after(limit: Duration) -> Deadline {
        Deadline {
            at: tokio::time::Instant::now() + limit,
            limit,
        }
    }

    /// The error for running out of time, naming the limit. It carries no
    /// detail: git wrote nothing, and the time-out itself could only say
    /// how much of the limit was left for the last query.
    fn expired(&self) -> VcsError {
        VcsError::Failed {
            message: format!("git did not answer within {} seconds", self.limit.as_secs()),
            stderr: String::new(),
        }
    }
}

/// The deadline for a quick query, [`GIT_QUERY_TIMEOUT`] from now.
fn deadline() -> Deadline {
    Deadline::after(GIT_QUERY_TIMEOUT)
}

/// Runs a git query that must answer by `deadline`, which several queries
/// for one answer share, so together they stay within its limit. Running
/// out of time is git's failure, reported as such: a query changes nothing,
/// so there is nothing half done to clean up.
async fn query(
    transport: &dyn Transport,
    dir: &str,
    args: &[&str],
    deadline: Deadline,
) -> Result<Output, VcsError> {
    query_env(transport, dir, args, &[], deadline).await
}

/// [`query`], with `env` added to git's environment.
async fn query_env(
    transport: &dyn Transport,
    dir: &str,
    args: &[&str],
    env: &[(&str, &str)],
    deadline: Deadline,
) -> Result<Output, VcsError> {
    let left = deadline
        .at
        .saturating_duration_since(tokio::time::Instant::now());
    match git_within(transport, dir, args, env, left).await {
        Err(VcsError::Incomplete(e)) if e.kind() == std::io::ErrorKind::TimedOut => {
            Err(deadline.expired())
        }
        other => other,
    }
}

// -- What deleting a workspace would lose ---------------------------------

/// How long counting a workspace's changes may take, all its git calls and
/// file reads together. Longer than a quick query: it lists every untracked
/// and ignored file and reads every uncommitted one.
const CHANGES_TIMEOUT: Duration = Duration::from_secs(60);

/// How many commit ids one `git rev-list` is given on its command line.
/// Windows caps a command line at 32,767 characters; 200 ids of 40
/// characters stay well inside it.
const REVISIONS_PER_CALL: usize = 200;

/// What deleting an isolated workspace would lose: its folder's files, and
/// commits nothing but the workspace holds (PROTO-CORE-API-R48, and R46 when git has lost its record).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WorktreeChanges {
    /// Files with changes not committed, untracked files included.
    pub uncommitted: u64,
    /// Ignored entries, a wholly ignored folder as one.
    pub ignored: u64,
    /// Commits reachable from the checkout, the branch or the checkout's
    /// reflog that no other local or remote-tracking branch holds.
    pub unshared: u64,
    /// Those of them the branch does not hold.
    pub stranded: u64,
    /// git has no record of the worktree: its checkout and reflog are gone,
    /// so commits only they held can't be counted.
    pub unrecorded: bool,
    /// One line per thing that went into the counts, and the content of
    /// each uncommitted file: what the token is a digest of, so the token
    /// changes when any of them does.
    pub evidence: Vec<String>,
}

/// What deleting the git worktree at `path`, on branch `branch`, of the
/// repository at `repo` would lose. All of it is given [`CHANGES_TIMEOUT`].
///
/// git's own records of a worktree (its checkout, index and reflog, kept
/// in the repository) outlive its folder, so this answers for a worktree
/// whose removal has begun: with the folder partly gone, the files left are
/// counted; with it wholly gone, only commits. A removal that failed on
/// Windows can leave files git could not delete after git deleted its
/// record: those are counted as described at [`count_files`].
pub async fn git_worktree_changes(
    transport: &dyn Transport,
    repo: &str,
    path: &str,
    branch: &str,
) -> Result<WorktreeChanges, VcsError> {
    let deadline = Deadline::after(CHANGES_TIMEOUT);
    let mut changes = WorktreeChanges::default();
    let records = git_records(transport, repo, path, deadline).await?;
    changes.unrecorded = records.worktree.is_none();
    if changes.unrecorded {
        changes.evidence.push("unrecorded".to_string());
    }
    let folder = path.to_string();
    // `try_exists`, not `exists`: a folder Core may not look into is an
    // error, never a folder that is gone, whose files would go uncounted.
    let folder_exists = blocking(deadline, "looking for the workspace's folder", move |_| {
        Ok(std::path::Path::new(&folder).try_exists()?)
    })
    .await?;
    if folder_exists {
        count_files(transport, repo, &records, path, deadline, &mut changes).await?;
    }
    count_commits(
        transport,
        repo,
        records.worktree.as_deref(),
        branch,
        deadline,
        &mut changes,
    )
    .await?;
    Ok(changes)
}

/// Where git keeps a repository's records.
struct GitRecords {
    /// The repository's own git folder, shared by all its worktrees.
    common: String,
    /// The folder of git's records of one worktree
    /// (`<common>/worktrees/<name>`), or `None` when git has none.
    worktree: Option<String>,
}

/// The repository's git folder, and git's records of the worktree at
/// `path`.
///
/// The worktree's records are found by reading each record's `gitdir` file,
/// which names the worktree's folder and outlives it. Like [`find`], this
/// reads the local file system: worktrees are on the local host until
/// remote hosts (M4).
async fn git_records(
    transport: &dyn Transport,
    repo: &str,
    path: &str,
    deadline: Deadline,
) -> Result<GitRecords, VcsError> {
    let common = common_dir(transport, repo, deadline).await?;
    let records = common.join("worktrees");
    let path = path.to_string();
    let worktree = blocking(
        deadline,
        "finding git's records of the worktree",
        move |stop| {
            let key = location_key(&path);
            // Anything but a missing file is an error, never "no record": a
            // record missed would leave its checkout's commits uncounted.
            let entries = match std::fs::read_dir(&records) {
                // No `worktrees` folder: git has no record of any worktree.
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                other => other?,
            };
            for entry in entries {
                // The walk stops itself at the deadline, as the file reads do.
                if std::time::Instant::now() >= stop {
                    return Err(Halt::Expired);
                }
                let admin = entry?.path();
                // `gitdir` holds `<worktree folder>/.git`, relative to the
                // record's own folder when git writes relative paths
                // (`worktree.useRelativePaths`); joining an absolute one
                // replaces the record's folder.
                let gitdir = match std::fs::read_to_string(admin.join("gitdir")) {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                    other => other?,
                };
                let gitdir = without_dots(&admin.join(gitdir.trim()));
                let matches = gitdir
                    .parent()
                    .is_some_and(|folder| location_key(&folder.display().to_string()) == key);
                if matches {
                    return Ok(Some(admin.display().to_string()));
                }
            }
            Ok(None)
        },
    )
    .await?;
    Ok(GitRecords {
        common: common.display().to_string(),
        worktree,
    })
}

/// How git reads a worktree's folder: git's records and the folder named
/// outright, rather than run in the folder, which works when the folder's
/// `.git` file is gone and never finds some other repository above a
/// half-deleted folder. The delete question's count and both of
/// PROTO-CORE-API-R147's checks read the folder this one way.
struct FolderRead {
    /// `--git-dir=`: git's record of the worktree, or the repository's own
    /// folder when git has none.
    git_dir: String,
    /// `--work-tree=`: the folder.
    work_tree: String,
    /// Without git's record there is no index: git then judges each file
    /// against this one, which does not exist, so reads as empty, and is
    /// never written. A path nobody else uses.
    empty_index: Option<String>,
}

impl FolderRead {
    /// The folder at `path`, read with `records`.
    fn of(records: &GitRecords, path: &str) -> FolderRead {
        let empty_index = records.worktree.is_none().then(|| {
            std::env::temp_dir()
                .join(format!("ersa-empty-index-{}", uuid::Uuid::new_v4()))
                .display()
                .to_string()
        });
        FolderRead {
            git_dir: format!(
                "--git-dir={}",
                records.worktree.as_deref().unwrap_or(&records.common)
            ),
            work_tree: format!("--work-tree={path}"),
            empty_index,
        }
    }

    /// `git status` of the folder, with `untracked` (`--untracked-files=…`)
    /// and, when `ignored`, the ignored entries too. `--no-optional-locks`:
    /// otherwise `status` may refresh the index, writing to the workspace
    /// while a session works in it. `-z` ends each entry with NUL and never
    /// quotes a path.
    async fn status(
        &self,
        transport: &dyn Transport,
        repo: &str,
        untracked: &str,
        ignored: bool,
        deadline: Deadline,
    ) -> Result<Vec<StatusEntry>, VcsError> {
        let mut args = vec![
            "--no-optional-locks",
            self.git_dir.as_str(),
            self.work_tree.as_str(),
            "status",
            "--porcelain=v2",
            "-z",
            untracked,
        ];
        if ignored {
            args.push("--ignored");
        }
        let env: Vec<(&str, &str)> = match &self.empty_index {
            Some(index) => vec![("GIT_INDEX_FILE", index.as_str())],
            None => Vec::new(),
        };
        let output = query_env(transport, repo, &args, &env, deadline).await?;
        Ok(parse_status(&checked(output, "git status failed")?.stdout))
    }

    /// The submodules: the index's entries of mode 160000. A clean one is
    /// not in `status`. Without git's record there is no index, and none:
    /// a checked-out submodule's folder is then listed by `status` as a
    /// nested repository.
    async fn submodules(
        &self,
        transport: &dyn Transport,
        repo: &str,
        deadline: Deadline,
    ) -> Result<BTreeSet<String>, VcsError> {
        if self.empty_index.is_some() {
            return Ok(BTreeSet::new());
        }
        let args = [
            self.git_dir.as_str(),
            self.work_tree.as_str(),
            "ls-files",
            "--stage",
            "-z",
        ];
        let output = query(transport, repo, &args, deadline).await?;
        Ok(submodule_paths(
            &checked(output, "git ls-files failed")?.stdout,
        ))
    }

    /// Whether `status` lists a nested repository the ignore rules do not
    /// ignore: an ignored one goes with the folder as any ignored file does.
    async fn holds_nested_repository(
        &self,
        transport: &dyn Transport,
        repo: &str,
        deadline: Deadline,
    ) -> Result<bool, VcsError> {
        let entries = self
            .status(transport, repo, "--untracked-files=all", false, deadline)
            .await?;
        Ok(entries.iter().any(|e| e.nested_repository().is_some()))
    }
}

/// The repository's own git folder, shared by all its worktrees, by
/// `deadline`.
async fn common_dir(
    transport: &dyn Transport,
    repo: &str,
    deadline: Deadline,
) -> Result<std::path::PathBuf, VcsError> {
    let args = ["rev-parse", "--git-common-dir"];
    let output = query(transport, repo, &args, deadline).await?;
    let common = match output.stdout.first() {
        Some(line) if output.exit.success() => line.trim().to_string(),
        _ => {
            return Err(VcsError::Failed {
                message: "git could not find the repository's folder".into(),
                stderr: output.stderr_text(),
            });
        }
    };
    // git prints the folder relative to `repo` when it is inside it (`.git`);
    // joining an absolute path replaces `repo`.
    Ok(std::path::Path::new(repo).join(common))
}

/// Why blocking file system work stopped early.
enum Halt {
    /// Its deadline passed; it stopped itself.
    Expired,
    /// The file system refused.
    Io(std::io::Error),
}

impl From<std::io::Error> for Halt {
    fn from(e: std::io::Error) -> Self {
        Halt::Io(e)
    }
}

/// The most blocking file system jobs `workspace.changes` and a delete's
/// folder removal may have running at once, Core-wide, as
/// `attachment.inspect` caps its reads. A job
/// answered at its deadline keeps its place until its thread returns, so a
/// folder that hangs, asked about again and again, takes this many threads,
/// never all of Core's.
static FILE_SYSTEM: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(8);

tokio::task_local! {
    /// What each [`FILE_SYSTEM`] job started inside [`carrying`] keeps on
    /// its thread until it has let its place go.
    static CARRIED: Arc<dyn std::any::Any + Send + Sync>;
}

/// Runs `work` with `held` kept by every blocking file system job it
/// starts, in this task, until that job's thread has let its place under
/// [`FILE_SYSTEM`]'s cap go. A job answered at its deadline can keep its
/// place long after; so whoever must hold at most one place at a time, the
/// sweep (FLOW-CLEAN-UP-R06), learns from `held` going when its jobs have
/// all let theirs go, rather than start another beside one still stuck.
pub async fn carrying<F: std::future::Future>(
    held: Arc<dyn std::any::Any + Send + Sync>,
    work: F,
) -> F::Output {
    CARRIED.scope(held, work).await
}

tokio::task_local! {
    /// The one place under [`FILE_SYSTEM`]'s cap that [`in_one_place`]
    /// holds for all of its work.
    static PLACE: Arc<tokio::sync::SemaphorePermit<'static>>;
}

/// A place under [`FILE_SYSTEM`]'s cap, kept by a job until its thread
/// returns: its own, or the one [`in_one_place`] holds. Each is kept only
/// for its drop.
#[allow(dead_code)]
enum Place {
    Own(tokio::sync::SemaphorePermit<'static>),
    Shared(Arc<tokio::sync::SemaphorePermit<'static>>),
}

/// Runs `work` holding one place under [`FILE_SYSTEM`]'s cap from its
/// start to its end, as `cleanup.inspect` does (PROTO-CORE-API, Clean up):
/// every blocking file system job it starts uses that place rather than
/// take another. With none free, answers [`VcsError::Busy`] at once,
/// before any of `work` runs.
pub async fn in_one_place<F: std::future::Future>(work: F) -> Result<F::Output, VcsError> {
    let place = FILE_SYSTEM.try_acquire().map_err(|_| VcsError::Busy)?;
    Ok(PLACE.scope(Arc::new(place), work).await)
}

/// The key of each of `paths` ([`location_key`]), as two spellings of one
/// folder compare equal. Shares `workspace.changes`'s cap on blocking reads.
pub async fn location_keys(paths: Vec<String>) -> Result<Vec<String>, VcsError> {
    blocking(deadline(), "reading the workspaces' folders", move |_| {
        Ok(paths.iter().map(|path| location_key(path)).collect())
    })
    .await
}

/// A project's worktrees folder, `within` below `base`, as `workspace.create`
/// makes workspaces in it: `base` canonicalised, then each part of
/// `within` walked as [`real_folders_below`] walks it, making none. `None`
/// when `base` does not exist or a part is not a real folder, so nothing
/// Ersa made is in it. Shares `workspace.changes`'s cap on blocking reads.
pub async fn worktrees_folder_at(
    base: std::path::PathBuf,
    within: std::path::PathBuf,
) -> Result<Option<std::path::PathBuf>, VcsError> {
    blocking(deadline(), "reading the worktrees folder", move |_| {
        let Ok(base) = platform::canonicalize(&base) else {
            return Ok(None);
        };
        Ok(real_folders_below(&base, &within, false)?)
    })
    .await
}

/// `within` below `base`, walked one folder at a time and never through a
/// link: each part that is there must be a real folder, not a link, a
/// junction or a file, or the answer is `None`, since the path would lead
/// somewhere else than it reads (a repository can ship `.ersa` as a link,
/// FLOW-CLEAN-UP-R14). With `make`, a part that is missing is made; without,
/// the walk ends there, nothing being in it.
pub fn real_folders_below(
    base: &std::path::Path,
    within: &std::path::Path,
    make: bool,
) -> std::io::Result<Option<std::path::PathBuf>> {
    let mut path = base.to_path_buf();
    for part in within.components() {
        path.push(part);
        loop {
            match std::fs::symlink_metadata(&path) {
                // `symlink_metadata` reads the link itself, a junction on
                // Windows included, never what it points at.
                Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => break,
                Ok(_) => return Ok(None),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound && make => {
                    match std::fs::create_dir(&path) {
                        Ok(()) => break,
                        // Made meanwhile: look at what is there now.
                        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                        Err(e) => return Err(e),
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    return Ok(Some(base.join(within)));
                }
                Err(e) => return Err(e),
            }
        }
    }
    Ok(Some(path))
}

/// Runs `work` on a blocking thread, answering by `deadline`; `what` names
/// it in errors. `work` gets the deadline as a clock time, to stop itself
/// between reads.
async fn blocking<T: Send + 'static>(
    deadline: Deadline,
    what: &'static str,
    work: impl FnOnce(std::time::Instant) -> Result<T, Halt> + Send + 'static,
) -> Result<T, VcsError> {
    let carried = CARRIED.try_with(Arc::clone).ok();
    // Inside [`in_one_place`] the job uses the place already held, and
    // keeps it on its thread too, so a job left stuck still counts.
    let place = match PLACE.try_with(Arc::clone) {
        Ok(held) => Place::Shared(held),
        Err(_) => Place::Own(FILE_SYSTEM.try_acquire().map_err(|_| VcsError::Busy)?),
    };
    let stop = deadline.at.into_std();
    let job = tokio::task::spawn_blocking(move || {
        // Let go in the reverse order: the place first, then what is
        // carried, so whoever waits on it finds the place free.
        let _carried = carried;
        let _place = place;
        work(stop)
    });
    let failed = |detail: String| VcsError::Failed {
        message: format!("{what} failed"),
        stderr: detail,
    };
    match tokio::time::timeout_at(deadline.at, job).await {
        Err(_) | Ok(Ok(Err(Halt::Expired))) => Err(VcsError::Failed {
            message: format!(
                "{what} did not finish within {} seconds",
                deadline.limit.as_secs()
            ),
            stderr: String::new(),
        }),
        Ok(Ok(Err(Halt::Io(e)))) => Err(failed(e.to_string())),
        Ok(Err(panicked)) => Err(failed(panicked.to_string())),
        Ok(Ok(Ok(value))) => Ok(value),
    }
}

/// `path` with its `.` and `..` resolved by their text alone, so it compares
/// equal to the folder it names when that folder no longer exists to be
/// canonicalised.
fn without_dots(path: &std::path::Path) -> std::path::PathBuf {
    use std::path::Component;
    let mut out = std::path::PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// Counts the uncommitted files and the ignored entries in the worktree's
/// folder, and records them, and each uncommitted file's content, as
/// evidence.
///
/// Without git's records of the worktree, git cannot say which files left
/// in the folder were committed: each is judged against an empty index, so
/// every file left counts as uncommitted, and the ignore rules still apply.
async fn count_files(
    transport: &dyn Transport,
    repo: &str,
    records: &GitRecords,
    path: &str,
    deadline: Deadline,
    changes: &mut WorktreeChanges,
) -> Result<(), VcsError> {
    let read = FolderRead::of(records, path);

    // Every untracked file, each its own entry.
    let entries = read
        .status(transport, repo, "--untracked-files=all", false, deadline)
        .await?;

    // A clean submodule is not in `status`, yet commits made in it may be
    // held nowhere else.
    let submodules = read.submodules(transport, repo, deadline).await?;

    let mut to_read = Vec::new();
    let mut repositories = submodules.clone();
    let mut counted = BTreeSet::new();
    for entry in entries {
        // Without git's records, the staged deletions are the repository's
        // own checkout measured against an empty index: they say nothing
        // about the folder, so they stay out of the token too.
        if records.worktree.is_some() || entry.kind == '?' {
            changes.evidence.push(format!("status {}", entry.raw));
        }
        if entry.gone_from_folder() {
            continue;
        }
        // Judged as a repository, below, like a submodule.
        if let Some(nested) = entry.nested_repository() {
            repositories.insert(nested.to_string());
            continue;
        }
        if submodules.contains(&entry.path) {
            // A submodule `status` lists has changed against the commit,
            // which counts it; it is also looked into, below, for the token.
            changes.uncommitted += 1;
            counted.insert(entry.path);
            continue;
        }
        changes.uncommitted += 1;
        if entry.folder_differs() {
            to_read.push(entry.path);
        }
    }

    // Each submodule and nested repository: its HEAD and status go into the
    // token, and one with work of its own counts once.
    for relative in &repositories {
        let dir = std::path::Path::new(path).join(relative);
        let Some(nested) = inspect_repository(transport, &dir, deadline).await? else {
            continue;
        };
        changes
            .evidence
            .push(format!("repository {relative} {}", nested.evidence));
        if nested.has_work && !counted.contains(relative) {
            changes.uncommitted += 1;
        }
    }

    // The ignored entries, with a wholly ignored folder as one: `--ignored`
    // collapses one only while untracked folders are collapsed too, hence a
    // second call.
    let entries = read
        .status(transport, repo, "--untracked-files=normal", true, deadline)
        .await?;
    for entry in entries {
        if entry.kind == '!' {
            changes.ignored += 1;
            changes.evidence.push(format!("ignored {}", entry.path));
        }
    }

    // The content of each uncommitted file, so editing one changes the
    // token. Read here, not by git: git cannot hash a link to a folder, and
    // fails outright on a file deleted since it listed it. The reading
    // stops itself at the deadline, so a huge file is not read on after
    // the answer has gone; only a read the file system never returns from
    // keeps its thread.
    let folder = std::path::PathBuf::from(path);
    let contents = blocking(deadline, "reading the uncommitted files", move |stop| {
        let mut contents = Vec::with_capacity(to_read.len());
        for relative in to_read {
            let digest = content_digest(&folder.join(&relative), stop).ok_or(Halt::Expired)?;
            contents.push(format!("content {digest} {relative}"));
        }
        Ok(contents)
    })
    .await?;
    changes.evidence.extend(contents);
    Ok(())
}

/// Whether the git worktree at `path` of the repository at `repo` holds a
/// repository of its own (PROTO-CORE-API-R147), which git removes only when
/// forced and a put-back cannot bring back:
///
/// - a submodule's repository git keeps with its record of the worktree
///   (`<record>/modules`), there once a submodule was checked out and still
///   there after `git submodule deinit`. git refuses to remove the worktree
///   while that folder exists, empty or not, so it counts either way;
/// - a submodule checked out: an index entry of mode 160000 whose folder
///   holds a `.git` of its own;
/// - a nested repository the ignore rules do not ignore, which
///   `git status --untracked-files=all` lists as a folder, never its files.
///
/// Without git's record of the worktree none of this can be read, which is
/// an error, never "none": whoever asks keeps the folder. Its git calls and
/// file reads share [`CHANGES_TIMEOUT`], as `workspace.changes`'s do.
pub async fn git_holds_repository(
    transport: &dyn Transport,
    repo: &str,
    path: &str,
) -> Result<bool, VcsError> {
    holds_repository(transport, repo, path, false).await
}

/// [`git_holds_repository`] for a worktree git has lost its record of, as
/// `workspace.changes` counts one (PROTO-CORE-API-R46). The submodule
/// repositories git keeps went with the record, and with no index a
/// checked-out submodule is listed, as a nested repository is, as an
/// untracked folder. So a repository of its own is an untracked folder in
/// `git status` against an empty index, the ignore rules applied; a folder
/// that is gone holds none.
pub async fn git_holds_repository_unrecorded(
    transport: &dyn Transport,
    repo: &str,
    path: &str,
) -> Result<bool, VcsError> {
    holds_repository(transport, repo, path, true).await
}

/// [`git_holds_repository`], and with `unrecorded` also for a worktree git
/// has no record of, as [`git_holds_repository_unrecorded`] says. The folder
/// is read as `workspace.changes` reads it ([`FolderRead`]).
async fn holds_repository(
    transport: &dyn Transport,
    repo: &str,
    path: &str,
    unrecorded: bool,
) -> Result<bool, VcsError> {
    let deadline = Deadline::after(CHANGES_TIMEOUT);
    let records = git_records(transport, repo, path, deadline).await?;
    match &records.worktree {
        Some(record) => {
            let modules = std::path::Path::new(record).join("modules");
            let kept = blocking(
                deadline,
                "looking for a submodule's repository",
                move |_| Ok(modules.try_exists()?),
            )
            .await?;
            if kept {
                return Ok(true);
            }
        }
        None if unrecorded => {}
        None => {
            return Err(VcsError::Failed {
                message:
                    "git has no record of the workspace's worktree, so what it holds can't be checked"
                        .into(),
                stderr: String::new(),
            });
        }
    }
    // A folder that is gone, its record left or not, holds nothing checked
    // out and no nested repository, and git can't read a work tree that is
    // not there.
    let folder = path.to_string();
    let there = blocking(deadline, "looking for the workspace's folder", move |_| {
        Ok(std::path::Path::new(&folder).try_exists()?)
    })
    .await?;
    if !there {
        return Ok(false);
    }

    let read = FolderRead::of(&records, path);
    let markers: Vec<std::path::PathBuf> = read
        .submodules(transport, repo, deadline)
        .await?
        .iter()
        .map(|relative| std::path::Path::new(path).join(relative).join(".git"))
        .collect();
    // With no submodule, no look that would take one of the places R116
    // counts.
    if !markers.is_empty() {
        let checked_out = blocking(deadline, "looking for checked-out submodules", move |_| {
            for marker in markers {
                if marker.try_exists()? {
                    return Ok(true);
                }
            }
            Ok(false)
        })
        .await?;
        if checked_out {
            return Ok(true);
        }
    }
    read.holds_nested_repository(transport, repo, deadline)
        .await
}

/// The paths of the submodules in `git ls-files --stage -z` output: the
/// entries of mode 160000, each `<mode> <object> <stage>` and a tab before the path.
fn submodule_paths(lines: &[String]) -> BTreeSet<String> {
    lines
        .join("\n")
        .split('\0')
        .filter_map(|entry| entry.split_once('\t'))
        .filter(|(stage, _)| stage.starts_with("160000 "))
        .map(|(_, path)| path.to_string())
        .collect()
}

/// What deleting a submodule's or nested repository's folder would lose.
struct Repository {
    /// Uncommitted changes, or commits none of its branches' remotes hold.
    has_work: bool,
    /// Its HEAD, a digest of its status, and whether it has such commits.
    evidence: String,
}

/// Looks into the submodule or nested repository at `dir`; `None` when it
/// has no `.git` of its own (a submodule never checked out), which holds
/// nothing, and where git would find the workspace's repository instead.
async fn inspect_repository(
    transport: &dyn Transport,
    dir: &std::path::Path,
    deadline: Deadline,
) -> Result<Option<Repository>, VcsError> {
    let marker = dir.join(".git");
    let found = blocking(deadline, "looking into a nested repository", move |_| {
        Ok(marker.try_exists()?)
    })
    .await?;
    if !found {
        return Ok(None);
    }
    let dir = dir.display().to_string();

    let head = ["rev-parse", "--verify", "--quiet", "HEAD"];
    let output = query(transport, &dir, &head, deadline).await?;
    // Exit 1: no commit yet.
    let head = if output.exit.code == Some(1) {
        None
    } else {
        let output = checked(output, "git could not read a nested repository's checkout")?;
        commit_ids(&output.stdout).next()
    };

    let status = [
        "--no-optional-locks",
        "status",
        "--porcelain=v2",
        "-z",
        "--untracked-files=all",
    ];
    let output = query(transport, &dir, &status, deadline).await?;
    let output = checked(output, "git status failed in a nested repository")?;
    let entries = parse_status(&output.stdout);
    let dirty = entries.iter().any(|entry| entry.kind != '!');
    let mut digest = Digest::default();
    for entry in &entries {
        digest.add(&entry.raw);
    }

    // Its checkout and branches, less what its remote-tracking branches
    // hold: one commit is enough to know.
    let mut args = vec!["rev-list", "--max-count=1"];
    args.extend(head.as_deref());
    args.extend(["--branches", "--not", "--remotes"]);
    let output = query(transport, &dir, &args, deadline).await?;
    let output = checked(output, "git could not list a nested repository's commits")?;
    let unshared = commit_ids(&output.stdout).next().is_some();

    Ok(Some(Repository {
        has_work: dirty || unshared,
        evidence: format!(
            "{} {} {unshared}",
            head.as_deref().unwrap_or("none"),
            digest.finish()
        ),
    }))
}

/// One entry of `git status --porcelain=v2 -z`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct StatusEntry {
    /// `1` changed, `2` renamed or copied, `u` unmerged, `?` untracked,
    /// `!` ignored.
    kind: char,
    /// The index's and the folder's state against the commit, such as `.M`
    /// or `A.`; `..` for untracked and ignored entries.
    xy: String,
    /// Relative to the worktree's root, with `/` separators.
    path: String,
    /// The whole entry, a renamed file's original path included.
    raw: String,
}

impl StatusEntry {
    /// Whether deleting the folder loses nothing of the file: it is gone
    /// from the folder, and the index holds nothing the commit does not
    /// (deleted from the folder alone, or the deletion staged). A file
    /// staged and then deleted from the folder still counts: the index is
    /// deleted with the workspace.
    fn gone_from_folder(&self) -> bool {
        matches!(self.kind, '1' | '2') && matches!(self.xy.as_str(), ".D" | "D.")
    }

    /// The nested repository this entry names, if it names one: with
    /// `--untracked-files=all` git lists every untracked file on its own,
    /// so an untracked folder is one it would not look into, a repository
    /// of its own (or, against an empty index, a checked-out submodule).
    fn nested_repository(&self) -> Option<&str> {
        let folder = self.path.strip_suffix('/')?;
        (self.kind == '?').then_some(folder)
    }

    /// Whether the folder's copy may differ from the index's, which git's
    /// entry does not identify by content.
    fn folder_differs(&self) -> bool {
        match self.kind {
            '1' | '2' => !self.xy.ends_with('.'),
            _ => true,
        }
    }
}

/// Parses `git status --porcelain=v2 -z`. Each entry ends in NUL, and a
/// renamed entry is followed by its original path; fields are separated by
/// spaces, with the path last, so a path may hold spaces.
fn parse_status(lines: &[String]) -> Vec<StatusEntry> {
    // The transport splits output into lines; with `-z` the only newlines
    // are inside paths, so joining the lines restores the output.
    let text = lines.join("\n");
    let mut fields = text.split('\0');
    let mut entries = Vec::new();
    while let Some(field) = fields.next() {
        let Some(kind) = field.chars().next() else {
            continue;
        };
        // The number of fields before the path.
        let before_path = match kind {
            '1' => 8,
            '2' => 9,
            'u' => 10,
            '?' | '!' => 1,
            _ => continue,
        };
        let Some(path) = field.splitn(before_path + 1, ' ').nth(before_path) else {
            continue;
        };
        let mut raw = field.to_string();
        if kind == '2' {
            raw.push('\0');
            raw.push_str(fields.next().unwrap_or_default());
        }
        let xy = match kind {
            '1' | '2' | 'u' => field.get(2..4).unwrap_or_default().to_string(),
            _ => "..".to_string(),
        };
        entries.push(StatusEntry {
            kind,
            xy,
            path: path.to_string(),
            raw,
        });
    }
    entries
}

/// The SHA-256 of a file's content or a link's target, or what is known of
/// what is there instead; `None` once `stop` passes. Blocking.
fn content_digest(file: &std::path::Path, stop: std::time::Instant) -> Option<String> {
    use std::io::Read as _;

    use sha2::Digest as _;
    let metadata = match std::fs::symlink_metadata(file) {
        Ok(metadata) => metadata,
        Err(e) => return Some(format!("unreadable:{:?}", e.kind())),
    };
    // What a file that cannot be read is known by: its size and the time it
    // was last written, which change when its content does.
    let unreadable = |e: std::io::Error| {
        let written = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        format!("unreadable:{:?}:{}:{written}", e.kind(), metadata.len())
    };
    if metadata.file_type().is_symlink() {
        return Some(match std::fs::read_link(file) {
            Ok(target) => format!(
                "link:{}",
                hex(&sha2::Sha256::digest(target.display().to_string()))
            ),
            Err(e) => unreadable(e),
        });
    }
    if metadata.is_dir() {
        // A nested repository: git lists it, not the files in it.
        return Some("folder".to_string());
    }
    let mut file = match std::fs::File::open(file) {
        Ok(file) => file,
        Err(e) => return Some(unreadable(e)),
    };
    let mut hasher = sha2::Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        if std::time::Instant::now() >= stop {
            return None;
        }
        match file.read(&mut buffer) {
            Ok(0) => return Some(hex(&hasher.finalize())),
            Ok(n) => hasher.update(&buffer[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Some(unreadable(e)),
        }
    }
}

/// Counts the commits only the workspace holds, and records them as
/// evidence. `admin` is git's record of the worktree, when it has one,
/// for its checkout and reflog.
async fn count_commits(
    transport: &dyn Transport,
    repo: &str,
    admin: Option<&str>,
    branch: &str,
    deadline: Deadline,
    changes: &mut WorktreeChanges,
) -> Result<(), VcsError> {
    // The checkout and every commit its reflog names: a detached checkout's
    // commits, and those a reset left behind, are held by nothing else.
    let mut tips = BTreeSet::new();
    if let Some(admin) = admin {
        let git_dir = format!("--git-dir={admin}");
        let head = [git_dir.as_str(), "rev-parse", "--verify", "--quiet", "HEAD"];
        let output = query(transport, repo, &head, deadline).await?;
        // `--verify --quiet` exits 1 for a HEAD with no commit yet, which
        // has no reflog either; any other failure is git's.
        if output.exit.code != Some(1) {
            let output = checked(output, "git could not read the workspace's checkout")?;
            tips.extend(commit_ids(&output.stdout));
            let reflog = [git_dir.as_str(), "reflog", "show", "--format=%H", "HEAD"];
            let output = query(transport, repo, &reflog, deadline).await?;
            let output = checked(output, "git could not read the reflog")?;
            tips.extend(commit_ids(&output.stdout));
        }
    }

    // What the branch holds that no other branch does; a branch already
    // deleted holds nothing.
    let on_branch = if branch.is_empty() {
        BTreeSet::new()
    } else {
        let tip = [format!("refs/heads/{branch}")];
        unshared_from(transport, repo, &tip, &[branch], deadline).await?
    };
    let tips: Vec<String> = tips.into_iter().collect();
    let mut stranded = BTreeSet::new();
    for batch in tips.chunks(REVISIONS_PER_CALL) {
        stranded.extend(unshared_from(transport, repo, batch, &[branch], deadline).await?);
    }
    stranded.retain(|commit| !on_branch.contains(commit));

    changes.unshared = (on_branch.len() + stranded.len()) as u64;
    changes.stranded = stranded.len() as u64;
    let on_branch = on_branch.iter().map(|c| format!("unshared {c}"));
    let off_branch = stranded.iter().map(|c| format!("stranded {c}"));
    changes.evidence.extend(on_branch.chain(off_branch));
    Ok(())
}

/// The commits reachable from `tips` that no local branch but those in
/// `own`, and no remote-tracking branch, holds.
async fn unshared_from(
    transport: &dyn Transport,
    repo: &str,
    tips: &[String],
    own: &[&str],
    deadline: Deadline,
) -> Result<BTreeSet<String>, VcsError> {
    // `--ignore-missing` skips a tip that no longer exists: a branch
    // deleted, or a reflog entry whose commit git has since collected.
    let mut args = vec!["rev-list", "--ignore-missing"];
    args.extend(tips.iter().map(String::as_str));
    // Everything after `--not` is subtracted. `--exclude` leaves the
    // workspace's own branches out of the `--branches` that follows it; a
    // branch name can hold no glob character, so it matches only itself.
    args.push("--not");
    let excludes: Vec<String> = own
        .iter()
        .filter(|branch| !branch.is_empty())
        .map(|branch| format!("--exclude={branch}"))
        .collect();
    args.extend(excludes.iter().map(String::as_str));
    args.extend(["--branches", "--remotes"]);
    let output = query(transport, repo, &args, deadline).await?;
    let output = checked(output, "git could not list the workspace's commits")?;
    Ok(commit_ids(&output.stdout).collect())
}

/// The commit ids in git's output, one per line.
fn commit_ids(lines: &[String]) -> impl Iterator<Item = String> + '_ {
    lines
        .iter()
        .map(|line| line.trim())
        .filter(|line| !line.is_empty())
        .map(str::to_string)
}

/// `output` when git succeeded, else its failure with `message`.
fn checked(output: Output, message: &str) -> Result<Output, VcsError> {
    if output.exit.success() {
        Ok(output)
    } else {
        Err(VcsError::Failed {
            message: message.into(),
            stderr: output.stderr_text(),
        })
    }
}

/// A SHA-256 digest of a sequence of strings, for an opaque token. Each is
/// added with its length first, so no two sequences give the same input.
#[derive(Default)]
pub struct Digest(sha2::Sha256);

impl Digest {
    pub fn add(&mut self, item: &str) {
        use sha2::Digest as _;
        self.0.update((item.len() as u64).to_le_bytes());
        self.0.update(item.as_bytes());
    }

    /// The digest, in lowercase hexadecimal.
    pub fn finish(self) -> String {
        use sha2::Digest as _;
        hex(&self.0.finalize())
    }
}

/// `bytes` in lowercase hexadecimal.
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The lock reason `git worktree add` writes while it works and removes
/// when it finishes. Still present afterwards means the add was killed.
const INITIALIZING: &str = "initializing";

/// Removes the git worktree at `path`, as far as possible, after an add that
/// did not complete: forced removal, then `prune` for git's own records.
/// Errors are returned so the caller can tell whether anything may be left.
pub async fn git_worktree_discard(
    transport: &dyn Transport,
    repo: &str,
    path: &str,
) -> Result<(), VcsError> {
    // A killed add leaves its `initializing` lock behind. One `--force`
    // ignores local changes; the second also overrides a lock.
    let removed = git(
        transport,
        repo,
        &["worktree", "remove", "--force", "--force", "--", path],
    )
    .await?;
    let pruned = git(transport, repo, &["worktree", "prune"]).await?;
    // The removal fails harmlessly when git never registered the worktree;
    // what matters is that git no longer lists it afterwards.
    let listed = git_worktree_list(transport, repo).await?;
    if find(&listed, path).await.is_some() {
        check(removed, "git worktree remove failed")?;
        check(pruned, "git worktree prune failed")?;
    }
    Ok(())
}

/// Removes the git worktree at `path`.
///
/// - Not a worktree git lists: if the folder is gone too, git's record is
///   pruned and this succeeds; if the folder is still there, it is refused
///   with [`VcsError::NotListed`] rather than reported removed.
/// - Locked: refused with [`VcsError::Locked`], even with `force`. The one
///   exception is a lock left by an add that was killed (reason
///   `initializing`) when `after_failed_add` says the workspace never
///   finished: that worktree holds nothing of the user's and is discarded.
/// - Local changes and no `force`: refused with [`VcsError::Dirty`].
/// - Otherwise removed, retried while files are busy.
///
/// git's part of [`git_worktree_delete`], which every removal goes through
/// (PROTO-CORE-API-R122): this keeps the branch, and leaves a folder git no
/// longer lists to the caller.
async fn git_worktree_remove(
    transport: &dyn Transport,
    repo: &str,
    path: &str,
    checks: RemovalChecks,
    first_wait: Duration,
) -> Result<(), VcsError> {
    let RemovalChecks {
        force,
        after_failed_add,
        discard_branch: _,
    } = checks;
    let listed = git_worktree_list(transport, repo).await?;
    let Some(entry) = find(&listed, path).await else {
        if exists(path).await {
            return Err(VcsError::NotListed {
                path: path.to_string(),
            });
        }
        let pruned = git(transport, repo, &["worktree", "prune"]).await?;
        return check(pruned, "git worktree prune failed");
    };
    if entry.locked {
        let interrupted = entry.lock_reason.as_deref() == Some(INITIALIZING);
        if interrupted && after_failed_add {
            return git_worktree_discard(transport, repo, path).await;
        }
        return Err(VcsError::Locked {
            reason: entry.lock_reason.clone(),
        });
    }
    if entry.prunable {
        // The folder is gone; only git's record remains.
        let pruned = git(transport, repo, &["worktree", "prune"]).await?;
        return check(pruned, "git worktree prune failed");
    }
    if !force && is_dirty(transport, path).await? {
        return Err(VcsError::Dirty);
    }

    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.extend(["--", path]);
    let args = &args;
    retried(
        first_wait,
        || async move {
            let output = git(transport, repo, args).await?;
            Ok(if output.exit.success() {
                Ok(())
            } else {
                Err(output.stderr_text())
            })
        },
        |stderr| VcsError::Failed {
            message: "git worktree remove failed".into(),
            stderr,
        },
    )
    .await
}

/// Runs `once` up to [`REMOVE_ATTEMPTS`] times, waiting
/// `first_wait` ([`REMOVAL_FIRST_WAIT`]), doubled each time, between tries. `once`
/// answers `Ok(Ok(()))` when the removal is done, `Ok(Err(why))` for a try
/// worth repeating, and `Err` to end at once; the last try's `why` becomes
/// the error `failed` makes.
async fn retried<Try>(
    first_wait: Duration,
    mut once: impl FnMut() -> Try,
    failed: impl FnOnce(String) -> VcsError,
) -> Result<(), VcsError>
where
    Try: std::future::Future<Output = Result<Result<(), String>, VcsError>>,
{
    let mut backoff = first_wait;
    let mut attempt = 1;
    loop {
        let why = match once().await? {
            Ok(()) => return Ok(()),
            Err(why) => why,
        };
        if attempt == REMOVE_ATTEMPTS {
            return Err(failed(why));
        }
        tracing::debug!(attempt, %why, "removal failed; retrying");
        tokio::time::sleep(backoff).await;
        backoff *= 2;
        attempt += 1;
    }
}

/// As [`retried`], but tries go on until `window` after the first try
/// began, rather than a fixed number of times (PROTO-CORE-API-R113). The
/// waits start at `first_wait` ([`REMOVAL_FIRST_WAIT`]) and double up to
/// [`FOLDER_TRY_LONGEST_WAIT`]; a wait that would end past the window is cut
/// short, so the last try begins at the window's end, never after it.
async fn retried_within<Try>(
    window: Duration,
    first_wait: Duration,
    mut once: impl FnMut() -> Try,
    failed: impl FnOnce(String) -> VcsError,
) -> Result<(), VcsError>
where
    Try: std::future::Future<Output = Result<Result<(), String>, VcsError>>,
{
    let last_start = tokio::time::Instant::now() + window;
    let mut backoff = first_wait;
    let mut attempt = 1;
    loop {
        // `Err` (a try that reached its time limit among them) ends at once.
        let why = match once().await? {
            Ok(()) => return Ok(()),
            Err(why) => why,
        };
        let now = tokio::time::Instant::now();
        if now >= last_start {
            return Err(failed(why));
        }
        tracing::debug!(attempt, %why, "removal failed; retrying");
        tokio::time::sleep_until((now + backoff).min(last_start)).await;
        backoff = (backoff * 2).min(FOLDER_TRY_LONGEST_WAIT);
        attempt += 1;
    }
}

/// What a removal refuses before it touches anything, as `workspace.remove`'s
/// `force` says. A delete and a failed fork's cleanup are [`Self::FORCED`]:
/// the user was shown what the workspace held, or nothing of theirs is in it.
#[derive(Clone, Copy, Debug)]
pub struct RemovalChecks {
    /// Removes a worktree with local changes, and a folder git does not
    /// list, whose changes git cannot read. Without it both are refused
    /// ([`VcsError::Dirty`], [`VcsError::NotListed`]).
    pub force: bool,
    /// The workspace never finished being made (`error`): a lock its killed
    /// add left behind is discarded rather than refused.
    pub after_failed_add: bool,
    /// Deletes the branch even when it holds commits no other branch holds:
    /// the user approved losing them (`cleanup.remove` with `discard`,
    /// PROTO-CORE-API-R122). Without it such a branch is kept.
    pub discard_branch: bool,
}

impl RemovalChecks {
    pub const FORCED: RemovalChecks = RemovalChecks {
        force: true,
        after_failed_add: false,
        discard_branch: false,
    };
}

/// Removes an isolated workspace's files, the one way Core does for every
/// caller (PROTO-CORE-API-R122): `session.delete`'s step 5, the cleanup of a
/// fork that failed to start, and `workspace.remove`. The git worktree at
/// `path` of the repository at `repo` goes, as `checks` allow, and then its
/// branch `branch` unless another worktree has it checked out or, unless
/// `checks.discard_branch`, it holds commits no other local or
/// remote-tracking branch holds. Returns whether the branch was kept.
///
/// A folder git no longer lists (on Windows a failed removal can delete
/// git's record and leave files behind) is deleted as a folder when
/// `checks.force` allows; a locked worktree is refused. Safe to run again
/// after it failed part way: a folder already gone is pruned, and a branch
/// already gone is not kept.
///
/// `tries` says how each try at a folder git no longer lists runs
/// ([`remove_folder`]): for [`TrySettings::window`] (PROTO-CORE-API-R113). A
/// git removal that fails after git dropped its record of the worktree goes
/// on to delete the folder in this same call (PROTO-CORE-API-R112). Every
/// failure of git's removal is logged as a warning (PROTO-CORE-API-R114);
/// the caller's span names the session.
///
/// git's part runs in the repository's turns (`worktrees`): its removal in
/// one, its prune and the branch in another. The tries at the folder, which
/// can last [`FOLDER_TRY_WINDOW`] and touch only the folder, run between
/// them, holding up no other change to the repository's worktrees.
pub async fn git_worktree_delete(
    transport: &dyn Transport,
    repo: &str,
    path: &str,
    branch: &str,
    checks: RemovalChecks,
    tries: FolderTries,
    worktrees: &dyn Worktrees,
) -> Result<bool, VcsError> {
    // Kept, not read: holding it is the turn.
    let mut _turn = worktrees.turn().await?;
    let as_folder = match git_worktree_remove(
        transport,
        repo,
        path,
        checks,
        tries.settings.first_wait,
    )
    .await
    {
        // Done as far as git is concerned, which after discarding a killed
        // add means only that git no longer lists it: files it left go as a
        // folder, with the same tries.
        Ok(()) => exists(path).await,
        Err(VcsError::NotListed { .. }) if checks.force => true,
        Err(e) => {
            tracing::warn!(path, reason = %describe(&e), "git's removal of the worktree failed");
            // On Windows git can fail on a file in use after deleting its
            // record of the worktree, leaving the files: its own tries then
            // fail on a worktree it no longer lists. Only a removal that ran
            // and failed counts; one that timed out was called off (R91),
            // and a refusal touched nothing.
            let gone_from_git = matches!(e, VcsError::Failed { .. })
                && matches!(
                    git_worktree_list(transport, repo).await,
                    Ok(listed) if find(&listed, path).await.is_none()
                );
            if !gone_from_git {
                return Err(e);
            }
            true
        }
    };
    if as_folder {
        drop(_turn);
        remove_folder(path, &tries).await?;
        // The folder is gone now, so a turn not had in time is no longer a
        // refusal that left the worktree as it was: the caller must not put
        // the workspace back as if nothing happened.
        _turn = worktrees.turn().await.map_err(|e| match e {
            VcsError::WorktreesBusy => VcsError::Failed {
                message: format!("the workspace's folder was deleted, but {e}"),
                stderr: String::new(),
            },
            e => e,
        })?;
        let pruned = git(transport, repo, &["worktree", "prune"]).await?;
        check(pruned, "git worktree prune failed")?;
    }
    if branch.is_empty() {
        return Ok(false);
    }
    let deadline = deadline();
    let reference = format!("refs/heads/{branch}");
    // Gone already: deleted by an earlier try, or by the user.
    if !git_branch_exists(transport, repo, branch).await? {
        return Ok(false);
    }
    // Checked out in another worktree: git would refuse to delete it, and
    // the other worktree is using it.
    let listed = git_worktree_list(transport, repo).await?;
    if listed
        .iter()
        .any(|entry| entry.branch.as_deref() == Some(reference.as_str()))
    {
        return Ok(true);
    }
    // Commits only the branch holds are kept with it.
    let unshared = unshared_from(
        transport,
        repo,
        std::slice::from_ref(&reference),
        &[branch],
        deadline,
    )
    .await?;
    if !unshared.is_empty() && !checks.discard_branch {
        return Ok(true);
    }
    git_delete_branch(transport, repo, branch).await?;
    Ok(false)
}

/// Whether the local branch `branch` exists in the repository at `repo`.
pub async fn git_branch_exists(
    transport: &dyn Transport,
    repo: &str,
    branch: &str,
) -> Result<bool, VcsError> {
    let reference = format!("refs/heads/{branch}");
    let exists = ["rev-parse", "--verify", "--quiet", reference.as_str()];
    let output = query(transport, repo, &exists, deadline()).await?;
    match output.exit.code {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err(VcsError::Failed {
            message: format!("git could not look up the branch {branch}"),
            stderr: output.stderr_text(),
        }),
    }
}

/// Deletes the local branch `branch` in the repository at `repo`, whatever
/// it holds: whoever calls this has decided that what only it holds may go.
/// `-D`, since `-d` would check its commits only against the checked-out
/// branch.
pub async fn git_delete_branch(
    transport: &dyn Transport,
    repo: &str,
    branch: &str,
) -> Result<(), VcsError> {
    let deleted = git(transport, repo, &["branch", "-D", branch]).await?;
    check(deleted, "git could not delete the branch")
}

/// Whether the git worktree at `path` of the repository at `repo` is gone:
/// git no longer lists it (it keeps a worktree's record, prunable, until it
/// is removed or pruned, even with its folder gone) and nothing is at
/// `path`. The look at the folder shares `workspace.changes`'s cap on
/// blocking reads and is given [`GIT_QUERY_TIMEOUT`].
pub async fn git_worktree_gone(
    transport: &dyn Transport,
    repo: &str,
    path: &str,
) -> Result<bool, VcsError> {
    let listed = git_worktree_list(transport, repo).await?;
    worktree_gone_in(&listed, path).await
}

/// Whether `path` is a folder with nothing in it: a real one, not a link to
/// one. Blocking.
fn empty_real_folder(path: &std::path::Path) -> std::io::Result<bool> {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Ok(false);
    }
    Ok(std::fs::read_dir(path)?.next().is_none())
}

/// Whether `path` is a real folder with nothing in it, for the sweep to
/// tidy away (a project's folder under a set `workspaces.root` once its last
/// workspace is gone). Shares `workspace.changes`'s cap on blocking reads.
pub async fn is_empty_folder(path: &std::path::Path) -> Result<bool, VcsError> {
    let path = path.to_path_buf();
    blocking(deadline(), "looking in a folder", move |_| {
        Ok(empty_real_folder(&path)?)
    })
    .await
}

/// Whether `path` can be looked at: it is there, or the folder above it is,
/// so a missing `path` was removed rather than out of reach (a drive not
/// plugged in, a share that is down). Shares `workspace.changes`'s cap on
/// blocking reads.
pub async fn within_reach(path: &std::path::Path) -> Result<bool, VcsError> {
    let path = path.to_path_buf();
    blocking(deadline(), "looking for a workspace's folder", move |_| {
        if path.try_exists()? {
            return Ok(true);
        }
        Ok(match path.parent() {
            Some(parent) => parent.try_exists()?,
            None => false,
        })
    })
    .await
}

/// Removes `path` when it is a real folder with nothing in it, and says
/// whether it did. The file system's own removal of a folder refuses one
/// that is not empty, so a file written there since the look is never lost.
pub async fn remove_empty_folder(path: &std::path::Path) -> Result<bool, VcsError> {
    let path = path.to_path_buf();
    blocking(deadline(), "removing an empty folder", move |_| {
        if !empty_real_folder(&path)? {
            return Ok(false);
        }
        std::fs::remove_dir(&path)?;
        Ok(true)
    })
    .await
}

/// How [`git_worktree_delete`]'s tries at a workspace's folder run.
#[derive(Clone)]
pub struct FolderTries {
    /// Kept by each try on its thread until the thread returns, which a
    /// file system call that hangs delays past the answer: a delete's
    /// claim, so nothing begins a second removal beside one still stuck.
    pub held: Arc<dyn std::any::Any + Send + Sync>,
    pub settings: TrySettings,
}

/// How long and how often tries at a folder run, apart from what each
/// keeps: a put-back carries these until it has its own hold to give them.
#[derive(Clone)]
pub struct TrySettings {
    /// How long each try may take: [`GIT_TIMEOUT`], as a git call has,
    /// except in tests that let it run out.
    pub limit: Duration,
    /// Where each try stops, on its thread before it touches the folder,
    /// in tests ([`Point::Folder`]).
    pub holds: Holds,
    /// How long tries at the folder go on: [`FOLDER_TRY_WINDOW`]
    /// (PROTO-CORE-API-R113), except in tests that shorten it.
    pub window: Duration,
    /// The wait before the first retry, git's and the folder's:
    /// [`REMOVAL_FIRST_WAIT`], except in tests whose removals keep failing.
    pub first_wait: Duration,
}

impl TrySettings {
    /// The tries every removal makes, as Core's `config` sets them.
    pub fn from_config(config: &crate::CoreConfig) -> TrySettings {
        TrySettings {
            limit: config.folder_removal_limit,
            holds: config.holds.clone(),
            window: config.folder_try_window,
            first_wait: config.removal_first_wait,
        }
    }

    /// These tries, each keeping `held` on its thread.
    pub fn holding(self, held: Arc<dyn std::any::Any + Send + Sync>) -> FolderTries {
        FolderTries {
            held,
            settings: self,
        }
    }
}

/// Deletes the folder at `path` and everything in it, retried while files
/// are busy, as worktree removal is. A link inside is removed, never
/// followed. A folder already gone is not an error. Each try is a blocking
/// job under [`FILE_SYSTEM`]'s cap, given `tries.settings.limit`, so a folder on a
/// drive that stops answering fails the delete rather than hold it for
/// ever, and keeps `tries.held` until its thread returns. Once Core gives
/// up on a try, at its deadline or because the request was dropped, the try
/// begins no further deletion (PROTO-CORE-API-R91): it asks before each one.
pub async fn remove_folder(path: &str, tries: &FolderTries) -> Result<(), VcsError> {
    let call_off = CallOff::default();
    let _called_off_on_return = CallOffOnDrop(call_off.clone());
    let call_off = &call_off;
    let once = || async move {
        let folder = std::path::PathBuf::from(path);
        let call_off = call_off.clone();
        let (held, holds) = (Arc::clone(&tries.held), tries.settings.holds.clone());
        let deadline = Deadline::after(tries.settings.limit);
        blocking(deadline, "deleting the workspace's folder", move |at| {
            let _held = held;
            // In tests, the folder that does not answer.
            holds.stop_blocking(Point::Folder);
            let stop = || call_off.is_called_off() || std::time::Instant::now() >= at;
            match remove_tree(&folder, &stop) {
                Ok(Removal::Removed) => Ok(Ok(())),
                Ok(Removal::CalledOff) => Err(Halt::Expired),
                // Busy files are worth another try.
                Err(e) => Ok(Err(e.to_string())),
            }
        })
        .await
    };
    let failed = |stderr| VcsError::Failed {
        message: format!("the folder {path} could not be deleted"),
        stderr,
    };
    retried_within(
        tries.settings.window,
        tries.settings.first_wait,
        once,
        failed,
    )
    .await
}

/// `e` with git's own words, for the diagnostic log.
fn describe(e: &VcsError) -> String {
    match e {
        VcsError::Failed { message, stderr } if !stderr.is_empty() => {
            format!("{message}: {}", stderr.trim())
        }
        _ => e.to_string(),
    }
}

/// Whether the worktree at `path` has anything `git worktree remove` would
/// refuse over: modified or untracked files. Ignored files do not count.
async fn is_dirty(transport: &dyn Transport, path: &str) -> Result<bool, VcsError> {
    let output = git(transport, path, &["status", "--porcelain"]).await?;
    let output = checked(output, "git status failed")?;
    Ok(output.stdout.iter().any(|line| !line.is_empty()))
}

/// One entry of `git worktree list --porcelain`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WorktreeEntry {
    pub path: String,
    pub locked: bool,
    pub lock_reason: Option<String>,
    /// The folder is gone and only git's record of it remains.
    pub prunable: bool,
    /// The branch checked out there (`refs/heads/<name>`); `None` when the
    /// checkout is detached.
    pub branch: Option<String>,
}

/// The repository's worktrees, the main one included.
pub async fn git_worktree_list(
    transport: &dyn Transport,
    repo: &str,
) -> Result<Vec<WorktreeEntry>, VcsError> {
    // Through `git`, not a deadline: a list that runs out of time stays
    // `Incomplete`, which a removal reads as called off (R91), never as
    // git's removal having run and failed.
    let output = git(transport, repo, &WORKTREE_LIST).await?;
    listed_worktrees(output)
}

/// [`git_worktree_list`] by `deadline`, which other git calls share, as
/// the Clean up survey's do: one that runs out of time is git's failure.
async fn worktree_list(
    transport: &dyn Transport,
    repo: &str,
    deadline: Deadline,
) -> Result<Vec<WorktreeEntry>, VcsError> {
    let output = query(transport, repo, &WORKTREE_LIST, deadline).await?;
    listed_worktrees(output)
}

/// The arguments that list a repository's worktrees.
const WORKTREE_LIST: [&str; 3] = ["worktree", "list", "--porcelain"];

/// The worktrees `git worktree list --porcelain` answered.
fn listed_worktrees(output: Output) -> Result<Vec<WorktreeEntry>, VcsError> {
    let output = checked(output, "git worktree list failed")?;
    Ok(parse_worktree_list(&output.stdout))
}

/// Parses `git worktree list --porcelain`: one block per worktree, blocks
/// separated by blank lines, each starting `worktree <path>` and holding
/// attribute lines such as `locked [<reason>]` and `prunable [<reason>]`.
fn parse_worktree_list(lines: &[String]) -> Vec<WorktreeEntry> {
    let mut entries = Vec::new();
    let mut current: Option<WorktreeEntry> = None;
    for line in lines {
        let (key, value) = match line.split_once(' ') {
            Some((key, value)) => (key, Some(value)),
            None => (line.as_str(), None),
        };
        match key {
            "worktree" => {
                entries.extend(current.take());
                current = Some(WorktreeEntry {
                    path: value.unwrap_or_default().to_string(),
                    ..WorktreeEntry::default()
                });
            }
            "locked" => {
                if let Some(entry) = current.as_mut() {
                    entry.locked = true;
                    entry.lock_reason = value.map(str::to_string);
                }
            }
            "prunable" => {
                if let Some(entry) = current.as_mut() {
                    entry.prunable = true;
                }
            }
            "branch" => {
                if let Some(entry) = current.as_mut() {
                    entry.branch = value.map(str::to_string);
                }
            }
            _ => {}
        }
    }
    entries.extend(current);
    entries
}

/// The entry for `path`.
///
/// git prints each worktree's real path: links and junctions resolved, and
/// `/` separators on Windows. So both sides are canonicalised before they are
/// compared, falling back to the text when a folder no longer exists (a
/// prunable entry, or a path already deleted). This reads the local file
/// system: worktrees are on the local host until remote hosts (M4), whose
/// paths will need the comparison run on that host.
async fn find(entries: &[WorktreeEntry], path: &str) -> Option<WorktreeEntry> {
    let entries = entries.to_vec();
    let path = path.to_string();
    tokio::task::spawn_blocking(move || {
        let key = location_key(&path);
        entries.into_iter().find(|e| location_key(&e.path) == key)
    })
    .await
    .ok()
    .flatten()
}

/// The key under which two spellings of one folder compare equal: the key a
/// project's folder is stored under, or the path's own text for a folder that
/// no longer exists. Blocking.
pub(crate) fn location_key(path: &str) -> String {
    match platform::canonicalize(std::path::Path::new(path)) {
        Ok(canonical) => platform::folder_key(&canonical),
        Err(_) => platform::path_key(path),
    }
}

/// Whether anything exists at `path` on the local file system.
async fn exists(path: &str) -> bool {
    let path = path.to_string();
    tokio::task::spawn_blocking(move || std::path::Path::new(&path).exists())
        .await
        .unwrap_or(true)
}

/// Runs `git -C <dir> <args>` with a fixed environment, under [`GIT_TIMEOUT`].
async fn git(transport: &dyn Transport, dir: &str, args: &[&str]) -> Result<Output, VcsError> {
    git_within(transport, dir, args, &[], GIT_TIMEOUT).await
}

/// Runs `git -C <dir> <args>` with a fixed environment, killing it after
/// `timeout`.
async fn git_within(
    transport: &dyn Transport,
    dir: &str,
    args: &[&str],
    extra_env: &[(&str, &str)],
    timeout: Duration,
) -> Result<Output, VcsError> {
    let mut all = vec!["-C".to_string(), dir.to_string()];
    all.extend(args.iter().map(|a| a.to_string()));
    let env = [
        // English, unlocalised messages: what reaches the user and the logs
        // reads the same everywhere.
        ("LC_ALL", "C"),
        ("LANGUAGE", "C"),
        // Never stop to ask for credentials; there is nobody to answer.
        ("GIT_TERMINAL_PROMPT", "0"),
    ];
    let spec = ProcessSpec {
        program: "git".into(),
        args: all,
        env: env
            .iter()
            .chain(extra_env)
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
        // Which repository git reads is named by its arguments alone, never
        // by what Core inherited (a git hook exports `GIT_DIR`, for one).
        env_remove: [
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_INDEX_FILE",
            "GIT_COMMON_DIR",
            "GIT_OBJECT_DIRECTORY",
        ]
        .map(String::from)
        .to_vec(),
        ..ProcessSpec::default()
    };
    Ok(transport::run(transport, spec, timeout).await?)
}

fn check(output: Output, message: &str) -> Result<(), VcsError> {
    checked(output, message).map(drop)
}

// -- What the Clean up list reads (FLOW-CLEAN-UP-R11, R30) -----------------

/// How long `cleanup.inspect` measures a folder before it stops and leaves
/// its size unsaid (PROTO-CORE-API, Clean up).
pub const MEASURE_LIMIT: Duration = Duration::from_secs(30);

/// How long past [`MEASURE_LIMIT`] a measurement whose read does not answer
/// is waited for before the inspect fails: the walk stops itself at the
/// limit between reads, so only a read that hangs reaches this.
const MEASURE_GRACE: Duration = Duration::from_secs(5);

/// What the Clean up list reads of a project's repository with git.
#[derive(Debug, Clone, Default)]
pub struct Survey {
    /// The key of the repository's own git folder, shared by every
    /// worktree of it: two projects in one repository have the same one.
    pub common: String,
    /// Its local branches named `ersa/…`, without `refs/heads/`.
    pub ersa_branches: Vec<String>,
    /// Its worktrees, the main one and those whose folder is gone included.
    pub worktrees: Vec<WorktreeEntry>,
}

/// Reads what the Clean up list needs of the repository at `repo`; all of
/// it, three git calls, is given [`GIT_QUERY_TIMEOUT`] together.
pub async fn git_cleanup_survey(transport: &dyn Transport, repo: &str) -> Result<Survey, VcsError> {
    let deadline = deadline();
    let common = common_dir(transport, repo, deadline).await?;
    let common = common.display().to_string();
    let common = blocking(deadline, "finding the repository's folder", move |_| {
        Ok(location_key(&common))
    })
    .await?;

    let args = ["for-each-ref", "--format=%(refname)", "refs/heads/ersa/"];
    let output = query(transport, repo, &args, deadline).await?;
    let output = checked(output, "git could not list the branches")?;
    let ersa_branches = output
        .stdout
        .iter()
        .filter_map(|line| line.trim().strip_prefix("refs/heads/"))
        .map(str::to_string)
        .collect();

    Ok(Survey {
        common,
        ersa_branches,
        worktrees: worktree_list(transport, repo, deadline).await?,
    })
}

/// Whether nothing of a worktree at `path` is left: none of `listed`
/// names it, and nothing is at `path`. [`git_worktree_gone`] with the list
/// already read.
pub async fn worktree_gone_in(listed: &[WorktreeEntry], path: &str) -> Result<bool, VcsError> {
    if find(listed, path).await.is_some() {
        return Ok(false);
    }
    let folder = path.to_string();
    let exists = blocking(
        deadline(),
        "looking for the workspace's folder",
        move |_| Ok(std::path::Path::new(&folder).try_exists()?),
    )
    .await?;
    Ok(!exists)
}

/// Whether any of `entries` names the folder at `path`.
pub async fn names_folder(entries: &[WorktreeEntry], path: &str) -> bool {
    find(entries, path).await.is_some()
}

/// What deleting a local branch would lose (FLOW-CLEAN-UP-R30).
#[derive(Debug, Clone, Default)]
pub struct BranchLoss {
    /// The commits it holds that no other local branch and no
    /// remote-tracking branch holds.
    pub unshared: BTreeSet<String>,
    /// Whether merging it into the repository's default branch would change
    /// nothing: it is already there, merged or squashed in. False when the
    /// repository has no default branch.
    pub merged: bool,
    /// The commit it points at; `None` once it is gone.
    pub tip: Option<String>,
}

/// What deleting the branch `branch` of the repository at `repo` would
/// lose; all of it is given [`CHANGES_TIMEOUT`], as `workspace.changes`'s
/// counts are.
pub async fn git_branch_loss(
    transport: &dyn Transport,
    repo: &str,
    branch: &str,
) -> Result<BranchLoss, VcsError> {
    let deadline = Deadline::after(CHANGES_TIMEOUT);
    let tip_ref = format!("refs/heads/{branch}");
    let tip = resolve_commit(transport, repo, &tip_ref, deadline).await?;
    let tips = [tip_ref.clone()];
    let unshared = unshared_from(transport, repo, &tips, &[branch], deadline).await?;
    // The base branch is the one a workspace starts from without a base.
    let merged = match default_branch(transport, repo, deadline).await? {
        Some(base) if tip.is_some() => {
            let base = format!("refs/heads/{base}");
            merges_to_nothing(transport, repo, &base, &tip_ref, deadline).await?
        }
        _ => false,
    };
    Ok(BranchLoss {
        unshared,
        merged,
        tip,
    })
}

/// Whether merging `branch` into `base` would leave `base`'s tree as it
/// is: `branch` is already in it, or what it changes is (a squash merge).
async fn merges_to_nothing(
    transport: &dyn Transport,
    repo: &str,
    base: &str,
    branch: &str,
    deadline: Deadline,
) -> Result<bool, VcsError> {
    // Computes the merge without touching any worktree, index or ref (it
    // writes the merged tree's objects, which git collects later): the
    // merged tree on the first line; exit 1 when it conflicts. Needs git
    // 2.38 or later.
    let args = ["merge-tree", "--write-tree", base, branch];
    let output = query(transport, repo, &args, deadline).await?;
    let merged = match output.exit.code {
        Some(0) => output.stdout.first().map(|line| line.trim().to_string()),
        Some(1) => return Ok(false),
        _ => {
            let output = checked(
                output,
                "git could not merge the branch into the base branch",
            )?;
            output.stdout.first().map(|line| line.trim().to_string())
        }
    };
    let base_tree = format!("{base}^{{tree}}");
    let args = ["rev-parse", "--verify", base_tree.as_str()];
    let output = query(transport, repo, &args, deadline).await?;
    let output = checked(output, "git could not read the base branch")?;
    let base_tree = output.stdout.first().map(|line| line.trim().to_string());
    Ok(merged.is_some() && merged == base_tree)
}

/// The names of the real folders in `path`: not files, links or junctions;
/// none when `path` is not there. Shares `workspace.changes`'s cap on
/// blocking reads.
pub async fn real_folders_in(path: &std::path::Path) -> Result<Vec<String>, VcsError> {
    let path = path.to_path_buf();
    blocking(deadline(), "listing the worktrees folder", move |_| {
        // Nor is `path` itself followed when it is a link (a junction on
        // Windows): what it holds is somewhere else, outside the worktrees
        // root, and Ersa makes nothing there (FLOW-CLEAN-UP-R14).
        match std::fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e.into()),
            Ok(meta) if !meta.is_dir() || meta.file_type().is_symlink() => {
                return Ok(Vec::new());
            }
            Ok(_) => {}
        }
        let entries = match std::fs::read_dir(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            other => other?,
        };
        let mut names = Vec::new();
        for entry in entries {
            let entry = entry?;
            // `symlink_metadata`: a link is never followed, so the folder
            // it points at is never taken for one in here.
            let meta = std::fs::symlink_metadata(entry.path())?;
            if meta.is_dir() && !meta.file_type().is_symlink() {
                names.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
        names.sort();
        Ok(names)
    })
    .await
}

/// What measuring a folder found.
#[derive(Debug, Clone, Default)]
pub struct Measure {
    /// What its files take; `None` when measuring took longer than its
    /// limit.
    pub size_bytes: Option<u64>,
    /// One line per entry read (its path, length and modified time): every
    /// entry when the measuring finished, else the folder's own entries in
    /// name order (FLOW-CLEAN-UP-R31).
    pub evidence: Vec<String>,
    /// Whether every entry directly in the folder was read: false only when
    /// the measuring stopped among them, so `evidence` is not all of them.
    pub own_entries_read: bool,
}

/// What a walk has read of the folder's own entries so far. Kept outside
/// the walk's thread, so that when a read hangs and the thread is given up
/// on, what was read before it still counts.
#[derive(Debug, Default)]
struct OwnEntries {
    /// Each one's name, with the line it gives.
    read: Vec<(std::ffi::OsString, String)>,
    /// Whether all of them were read.
    all: bool,
    /// Whether the walk has begun and not yet returned.
    walking: bool,
}

/// Marks the walk under way from when it begins until it returns, by an
/// answer, an error or a panic: a wait that fails while it is under way
/// gave up on it; one that fails before it began, or after it returned,
/// fails for its own reason.
struct Walking(Arc<std::sync::Mutex<OwnEntries>>);

impl Walking {
    fn begin(own: &Arc<std::sync::Mutex<OwnEntries>>) -> Walking {
        lock(own).walking = true;
        Walking(Arc::clone(own))
    }
}

impl Drop for Walking {
    fn drop(&mut self) {
        lock(&self.0).walking = false;
    }
}

/// Measures the folder at `path`: what its files take, links not followed,
/// for at most `time` (PROTO-CORE-API, Clean up); `None` when there is no
/// folder there. In tests, `depth` stops it as when its time runs out on
/// reaching a folder that many levels down, and `holds` stops the walk on
/// its thread before it reads anything ([`Point::Measure`]).
pub async fn measure_folder(
    path: &str,
    time: Duration,
    depth: Option<usize>,
    holds: Holds,
) -> Result<Option<Measure>, VcsError> {
    let root = std::path::PathBuf::from(path);
    let started = std::time::Instant::now();
    let deadline = Deadline::after(time + MEASURE_GRACE);
    let own = Arc::new(std::sync::Mutex::new(OwnEntries::default()));
    let walked = Arc::clone(&own);
    let measured = blocking(deadline, "measuring the folder", move |_| {
        let _walking = Walking::begin(&walked);
        let own = walked;
        // In tests, the folder that does not answer.
        holds.stop_blocking(Point::Measure);
        let stop = started + time;
        let mut evidence = Vec::new();
        let mut size = 0u64;
        // Breadth first, so the folder's own entries are all read before
        // any deeper one: they are the evidence when the measuring stops.
        let mut folders = std::collections::VecDeque::from([(root.clone(), 0usize)]);
        while let Some((folder, level)) = folders.pop_front() {
            // In tests: here, every entry at the levels above was read.
            if depth.is_some_and(|depth| level >= depth) {
                return Ok(Some(stopped(&own)));
            }
            let entries = match std::fs::read_dir(&folder) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound && level == 0 => {
                    return Ok(None);
                }
                other => other?,
            };
            for entry in entries {
                // Checked before each entry, so stopping among the folder's
                // own leaves at least one of them unread.
                if std::time::Instant::now() >= stop {
                    return Ok(Some(stopped(&own)));
                }
                let entry = entry?;
                let meta = std::fs::symlink_metadata(entry.path())?;
                let modified = meta
                    .modified()
                    .ok()
                    .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |since| since.as_nanos());
                let full = entry.path();
                let relative = full.strip_prefix(&root).unwrap_or(&full);
                let line = format!("{} {} {modified}", relative.display(), meta.len());
                if level == 0 {
                    lock(&own).read.push((entry.file_name(), line.clone()));
                }
                evidence.push(line);
                if meta.file_type().is_symlink() {
                    continue;
                }
                if meta.is_dir() {
                    folders.push_back((full, level + 1));
                } else {
                    size += meta.len();
                }
            }
            if level == 0 {
                lock(&own).all = true;
            }
        }
        Ok(Some(Measure {
            size_bytes: Some(size),
            evidence,
            own_entries_read: true,
        }))
    })
    .await;
    match measured {
        // Given up on at the deadline while a read did not answer: the
        // measuring stopped there, with what it had read of the folder's
        // own entries. A walk that ended in an error, even past the
        // deadline, fails the inspect, as does one that ended just as the
        // wait gave up, and one refused before it began.
        Err(_) if lock(&own).walking => Ok(Some(stopped(&own))),
        other => other,
    }
}

/// What a measuring that stopped before the end found: no size, and the
/// folder's own entries read, in name order whatever order the file system
/// gave them in, then a line saying it stopped, so no finished measuring
/// gives the same evidence (FLOW-CLEAN-UP-R31).
fn stopped(own: &std::sync::Mutex<OwnEntries>) -> Measure {
    let own = lock(own);
    let mut read = own.read.clone();
    read.sort();
    let mut evidence: Vec<String> = read.into_iter().map(|(_, line)| line).collect();
    evidence.push("not measured to the end".to_string());
    Measure {
        size_bytes: None,
        evidence,
        own_entries_read: own.all,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::Gate;

    #[test]
    fn worktree_list_is_parsed() {
        let text = "worktree D:/repo\nHEAD abc\nbranch refs/heads/main\n\n\
                    worktree D:/wt/a\nHEAD def\nbranch refs/heads/a\nlocked on a usb drive\n\n\
                    worktree D:/wt/b\nHEAD 123\ndetached\nlocked\nprunable gitdir file points to non-existent location\n";
        let lines: Vec<String> = text.lines().map(str::to_string).collect();
        let entries = parse_worktree_list(&lines);
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].path, "D:/repo");
        assert!(!entries[0].locked);
        assert!(entries[1].locked);
        assert_eq!(entries[1].lock_reason.as_deref(), Some("on a usb drive"));
        assert!(entries[2].locked && entries[2].lock_reason.is_none());
        assert!(entries[2].prunable);
        assert_eq!(entries[1].branch.as_deref(), Some("refs/heads/a"));
        assert_eq!(entries[2].branch, None);
    }

    // verifies: PROTO-CORE-API-R19
    #[test]
    fn main_comes_before_master() {
        // The socket tests cover each rule alone; this is the one case they
        // don't: both exist, with another branch checked out.
        let text = "refs/heads/main: :\nrefs/heads/master: :\nrefs/heads/x:*:";
        let lines: Vec<String> = text.lines().map(str::to_string).collect();
        assert_eq!(pick_default_branch(&lines).as_deref(), Some("main"));
    }

    /// A transport whose git never answers: its output never ends.
    fn hanging_git() -> ersa_adapter::fake::FakeTransport {
        ersa_adapter::fake::FakeTransport::new(Vec::<String>::new()).stdout_outlives_process()
    }

    /// Asserts `result` is git's failure from running out of time, reached
    /// exactly at the 10-second limit. The clock is paused, so tokio jumps it
    /// to each timer and no test waits ten real seconds.
    fn timed_out_at_ten_seconds<T: std::fmt::Debug>(
        result: Result<T, VcsError>,
        started: tokio::time::Instant,
    ) {
        assert_eq!(started.elapsed(), Duration::from_secs(10));
        match result {
            // `Failed` is what the Core API answers as `vcs_error`.
            // The limit, never the time left (`within 0ns`), in what the
            // client sees as the message and as its `detail`.
            Err(VcsError::Failed { message, stderr }) => {
                assert_eq!(message, "git did not answer within 10 seconds");
                assert_eq!(stderr, "");
            }
            other => panic!("expected a timed-out git failure, got {other:?}"),
        }
    }

    // verifies: PROTO-CORE-API-R19
    #[tokio::test(start_paused = true)]
    async fn finding_the_default_branch_gives_git_ten_seconds() {
        let started = tokio::time::Instant::now();
        let result = git_default_commit(&hanging_git(), "repo", GIT_QUERY_TIMEOUT).await;
        timed_out_at_ten_seconds(result, started);
    }

    /// A worktree list git does not answer in time stays `Incomplete` at
    /// [`GIT_TIMEOUT`], which a removal reads as called off, never as its
    /// own failure (PROTO-CORE-API-R91).
    #[tokio::test(start_paused = true)]
    async fn a_worktree_list_that_runs_out_of_time_is_incomplete() {
        let started = tokio::time::Instant::now();
        let result = git_worktree_list(&hanging_git(), "repo").await;
        assert_eq!(started.elapsed(), GIT_TIMEOUT);
        assert!(
            matches!(&result, Err(VcsError::Incomplete(e)) if e.kind() == std::io::ErrorKind::TimedOut),
            "{result:?}"
        );
    }

    /// Finding the default branch and resolving it share one limit, so a
    /// repository slow to list its branches does not get a second ten
    /// seconds to resolve one.
    // verifies: PROTO-CORE-API-R109
    #[tokio::test(start_paused = true)]
    async fn finding_and_resolving_the_default_branch_get_ten_seconds_together() {
        /// The first git lists `main` after six seconds; the next never answers.
        struct SlowThenHanging(std::sync::atomic::AtomicUsize);
        #[ersa_adapter::async_trait]
        impl Transport for SlowThenHanging {
            async fn spawn(
                &self,
                spec: ProcessSpec,
            ) -> std::io::Result<Box<dyn ersa_adapter::Process>> {
                if self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                    tokio::time::sleep(Duration::from_secs(6)).await;
                    let listing = ersa_adapter::fake::FakeTransport::new(["refs/heads/main:*:"]);
                    return listing.spawn(spec).await;
                }
                hanging_git().spawn(spec).await
            }
        }
        let transport = SlowThenHanging(Default::default());
        let started = tokio::time::Instant::now();
        let result = git_default_commit(&transport, "repo", GIT_QUERY_TIMEOUT).await;
        assert_eq!(transport.0.load(std::sync::atomic::Ordering::SeqCst), 2);
        timed_out_at_ten_seconds(result, started);
    }

    // verifies: PROTO-CORE-API-R19
    #[tokio::test(start_paused = true)]
    async fn resolving_a_base_gives_git_ten_seconds() {
        let started = tokio::time::Instant::now();
        let result = git_resolve_commit(&hanging_git(), "repo", "main", GIT_QUERY_TIMEOUT).await;
        timed_out_at_ten_seconds(result, started);
    }

    // verifies: PROTO-CORE-API-R19
    #[tokio::test(start_paused = true)]
    async fn resolving_a_base_gives_both_git_calls_ten_seconds_together() {
        /// The first git exits 128 after six seconds; the second never answers.
        struct SlowThenHanging(std::sync::atomic::AtomicUsize);
        #[ersa_adapter::async_trait]
        impl Transport for SlowThenHanging {
            async fn spawn(
                &self,
                spec: ProcessSpec,
            ) -> std::io::Result<Box<dyn ersa_adapter::Process>> {
                if self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                    tokio::time::sleep(Duration::from_secs(6)).await;
                    let failing = ersa_adapter::fake::FakeTransport::new(Vec::<String>::new())
                        .with_exit_code(128);
                    return failing.spawn(spec).await;
                }
                hanging_git().spawn(spec).await
            }
        }
        let transport = SlowThenHanging(Default::default());
        let started = tokio::time::Instant::now();
        let result = git_resolve_commit(&transport, "repo", "main@{50}", GIT_QUERY_TIMEOUT).await;
        timed_out_at_ten_seconds(result, started);
    }

    // verifies: PROTO-CORE-API-R48
    #[test]
    fn status_entries_keep_spaces_and_a_renamed_file_s_original_path() {
        // As the transport hands it over: `-z` output, split into lines at
        // the newline inside one path.
        let text = concat!(
            "1 .M N... 100644 100644 100644 aa bb with space.txt\0",
            "2 R. N... 100644 100644 100644 aa aa R100 new name\0old name\0",
            "? line\nbreak\0",
            "! build/\0",
        );
        let lines: Vec<String> = text.split('\n').map(str::to_string).collect();
        let entries = parse_status(&lines);
        let paths: Vec<_> = entries.iter().map(|e| (e.kind, e.path.as_str())).collect();
        assert_eq!(
            paths,
            [
                ('1', "with space.txt"),
                ('2', "new name"),
                ('?', "line\nbreak"),
                ('!', "build/")
            ]
        );
        assert!(entries[1].raw.ends_with("\0old name"));
        assert!(entries[0].folder_differs() && !entries[1].folder_differs());
    }

    // verifies: PROTO-CORE-API-R47
    #[tokio::test(start_paused = true)]
    async fn counting_changes_gives_git_sixty_seconds_in_all() {
        let started = tokio::time::Instant::now();
        let result = git_worktree_changes(&hanging_git(), "repo", "folder", "branch").await;
        assert_eq!(started.elapsed(), Duration::from_secs(60));
        match result {
            Err(VcsError::Failed { message, .. }) => {
                assert!(message.contains("60 seconds"), "{message}")
            }
            other => panic!("expected a timed-out git failure, got {other:?}"),
        }
    }

    // verifies: PROTO-CORE-API-R47
    #[test]
    fn reading_a_file_stops_at_the_deadline() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("big");
        std::fs::write(&file, vec![7u8; 256 * 1024]).unwrap();
        let later = std::time::Instant::now() + Duration::from_secs(60);
        assert!(content_digest(&file, later).is_some());
        // A deadline already passed stops the read before its first chunk.
        assert_eq!(content_digest(&file, std::time::Instant::now()), None);
    }

    /// When each of `retried_within`'s tries began, measured from the first,
    /// and the error it ended with, for a folder whose every try fails.
    async fn tries_that_keep_failing(window: Duration) -> (Vec<Duration>, VcsError) {
        let first = tokio::time::Instant::now();
        let starts = std::sync::Mutex::new(Vec::new());
        let result = retried_within(
            window,
            REMOVAL_FIRST_WAIT,
            || {
                let count = {
                    let mut starts = starts.lock().unwrap();
                    starts.push(first.elapsed());
                    starts.len()
                };
                async move { Ok(Err(format!("in use, try {count}"))) }
            },
            |stderr| VcsError::Failed {
                message: "could not be deleted".into(),
                stderr,
            },
        )
        .await;
        (starts.into_inner().unwrap(), result.unwrap_err())
    }

    /// A folder that stays in use is tried again for 30 seconds from the
    /// first try, none beginning later, and the delete fails with the last
    /// try's reason. The clock is paused, so the test does not wait.
    // verifies: PROTO-CORE-API-R113
    #[tokio::test(start_paused = true)]
    async fn tries_at_a_folder_go_on_for_30_seconds_and_no_longer() {
        let (starts, error) = tries_that_keep_failing(FOLDER_TRY_WINDOW).await;
        let last = *starts.last().unwrap();
        assert_eq!(last, Duration::from_secs(30), "{starts:?}");
        // Waits between them, each at most 2 seconds.
        for pair in starts.windows(2) {
            let wait = pair[1] - pair[0];
            assert!(
                wait > Duration::ZERO && wait <= Duration::from_secs(2),
                "{starts:?}"
            );
        }
        let VcsError::Failed { stderr, .. } = error else {
            panic!("{error:?}");
        };
        assert_eq!(stderr, format!("in use, try {}", starts.len()));
    }

    /// Between the tries at a folder that stays in use, Core waits a quarter
    /// second, then twice as long each time up to 2 seconds, and the wait
    /// that would end past the 30 seconds ends with them, where the last try
    /// begins. The clock is paused, so the test does not wait.
    // verifies: PROTO-CORE-API-R185
    #[tokio::test(start_paused = true)]
    async fn tries_at_a_folder_wait_a_quarter_second_doubling_to_2_seconds() {
        let (starts, _) = tries_that_keep_failing(FOLDER_TRY_WINDOW).await;
        // 0, then 0.25, 0.75, 1.75 and 3.75 seconds: waits of 250, 500,
        // 1000 and 2000 ms; then every 2 seconds to 29.75, and the last at
        // 30, its wait cut short.
        let mut expected: Vec<Duration> = [0, 250, 750, 1750, 3750]
            .map(Duration::from_millis)
            .to_vec();
        while let Some(&last) = expected.last()
            && last + Duration::from_secs(2) <= FOLDER_TRY_WINDOW
        {
            expected.push(last + Duration::from_secs(2));
        }
        expected.push(FOLDER_TRY_WINDOW);
        assert_eq!(starts, expected);
        assert_eq!(REMOVAL_FIRST_WAIT, Duration::from_millis(250));
        assert_eq!(FOLDER_TRY_LONGEST_WAIT, Duration::from_secs(2));
    }

    /// When each of `retried`'s tries began, measured from the first, with
    /// each try's outcome taken in turn from `outcomes`, and how it ended.
    async fn git_tries(
        outcomes: Vec<Result<Result<(), String>, VcsError>>,
    ) -> (Vec<Duration>, Result<(), VcsError>) {
        let first = tokio::time::Instant::now();
        let starts = std::sync::Mutex::new(Vec::new());
        let outcomes = std::sync::Mutex::new(outcomes.into_iter());
        let result = retried(
            REMOVAL_FIRST_WAIT,
            || {
                starts.lock().unwrap().push(first.elapsed());
                let outcome = outcomes.lock().unwrap().next().expect("an outcome per try");
                async move { outcome }
            },
            |stderr| VcsError::Failed {
                message: "git worktree remove failed".into(),
                stderr,
            },
        )
        .await;
        (starts.into_inner().unwrap(), result)
    }

    /// git's removal of a worktree that keeps failing is tried four times,
    /// 250 ms, 500 ms and 1 second apart, and fails with the last try's
    /// reason; one that succeeds is not tried again. The clock is paused.
    // verifies: PROTO-CORE-API-R185
    #[tokio::test(start_paused = true)]
    async fn git_removal_is_tried_four_times_a_quarter_second_doubling_apart() {
        let failing = (1..=5)
            .map(|n| Ok(Err(format!("in use, try {n}"))))
            .collect();
        let (starts, result) = git_tries(failing).await;
        assert_eq!(starts, [0, 250, 750, 1750].map(Duration::from_millis));
        let Err(VcsError::Failed { stderr, .. }) = result else {
            panic!("{result:?}");
        };
        assert_eq!(stderr, "in use, try 4");

        let (starts, result) = git_tries(vec![Ok(Err("in use".into())), Ok(Ok(()))]).await;
        assert_eq!(starts, [0, 250].map(Duration::from_millis));
        assert!(result.is_ok(), "{result:?}");
    }

    /// A try at git's removal that reached its time limit, or in which git
    /// could not be run, is the last.
    // verifies: PROTO-CORE-API-R185
    #[tokio::test(start_paused = true)]
    async fn a_git_removal_that_timed_out_or_could_not_run_is_not_tried_again() {
        for last in [
            VcsError::Incomplete(std::io::Error::from(std::io::ErrorKind::TimedOut)),
            VcsError::Spawn(std::io::Error::from(std::io::ErrorKind::NotFound)),
        ] {
            let (starts, result) = git_tries(vec![Ok(Err("in use".into())), Err(last)]).await;
            assert_eq!(starts, [0, 250].map(Duration::from_millis));
            assert!(
                matches!(result, Err(VcsError::Incomplete(_) | VcsError::Spawn(_))),
                "{result:?}"
            );
        }
    }

    /// A try that ends in an error rather than a reason to try again, as a
    /// try that reached its time limit does, is not tried again.
    // verifies: PROTO-CORE-API-R113
    #[tokio::test(start_paused = true)]
    async fn a_try_at_a_folder_that_reached_its_limit_is_not_tried_again() {
        let tries = std::sync::atomic::AtomicU32::new(0);
        let result = retried_within(
            FOLDER_TRY_WINDOW,
            REMOVAL_FIRST_WAIT,
            || {
                tries.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async {
                    Err(VcsError::Failed {
                        message: "deleting the workspace's folder did not finish".into(),
                        stderr: String::new(),
                    })
                }
            },
            |_| unreachable!("the error is the try's own"),
        )
        .await;
        assert!(result.is_err());
        assert_eq!(tries.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    /// The cap's tests take its places, so they run one at a time.
    static CAP_TESTS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// A try at a folder that Core has given up on deletes nothing after:
    /// it asks before each deletion, and a deadline already passed stops it
    /// before the first. The runtime is dropped before the files are looked
    /// at, which waits for the try's thread to return.
    // verifies: PROTO-CORE-API-R91
    #[test]
    fn a_folder_removal_given_up_on_deletes_nothing_after() {
        let _one_at_a_time = CAP_TESTS.blocking_lock();
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("workspace");
        let files = ["a.txt", "b.txt", "sub/c.txt"];
        for name in files {
            let file = folder.join(name);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, name).unwrap();
        }
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        let path = folder.display().to_string();
        let tries = TrySettings {
            limit: Duration::ZERO,
            holds: Holds::default(),
            window: FOLDER_TRY_WINDOW,
            first_wait: REMOVAL_FIRST_WAIT,
        }
        .holding(Arc::new(()));
        let result = runtime.block_on(remove_folder(&path, &tries));
        drop(runtime);
        let Err(VcsError::Failed { message, .. }) = result else {
            panic!("{result:?}");
        };
        assert_eq!(
            message,
            "deleting the workspace's folder did not finish within 0 seconds"
        );
        for name in files {
            assert!(folder.join(name).exists(), "{name}");
        }
    }

    /// A try at a folder whose file system call hangs past its limit keeps
    /// what it holds, a delete's claim, until the call returns, so a retry
    /// meanwhile is refused rather than start a second removal beside it
    /// (PROTO-CORE-API-R107).
    #[tokio::test(flavor = "multi_thread")]
    async fn a_folder_removal_that_hangs_keeps_its_hold_until_its_thread_returns() {
        let _one_at_a_time = CAP_TESTS.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("workspace");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("a.txt"), "a").unwrap();
        let held = Arc::new(());
        // A folder the file system does not answer for until told to.
        let gate = Arc::new(Gate::default());
        // Lets the try go however the test ends: a try left parked would
        // keep the runtime from shutting down, so a failure would hang.
        struct LetGo(Arc<Gate>);
        impl Drop for LetGo {
            fn drop(&mut self) {
                self.0.go();
            }
        }
        let let_go = LetGo(Arc::clone(&gate));
        let tries = TrySettings {
            limit: Duration::from_millis(50),
            holds: {
                let mut holds = Holds::default();
                holds.set(Point::Folder, Arc::clone(&gate));
                holds
            },
            window: FOLDER_TRY_WINDOW,
            first_wait: REMOVAL_FIRST_WAIT,
        }
        .holding(Arc::clone(&held) as _);
        let path = folder.display().to_string();
        let result = remove_folder(&path, &tries).await;
        drop(tries);
        let Err(VcsError::Failed { message, .. }) = &result else {
            panic!("{result:?}");
        };
        assert!(message.contains("did not finish"), "{message}");
        // Answered, and the stuck try still holds it.
        gate.reached().await;
        assert_eq!(Arc::strong_count(&held), 2);
        drop(let_go);
        // Its thread returns, and only then lets go, having deleted nothing:
        // Core had called it off.
        let waited = std::time::Instant::now();
        while Arc::strong_count(&held) > 1 && waited.elapsed() < Duration::from_secs(10) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(Arc::strong_count(&held), 1);
        assert!(folder.join("a.txt").exists());
    }

    // No requirement names the cap: it keeps a folder that hangs from
    // taking all of Core's blocking threads, as `attachment.inspect`'s does.
    #[tokio::test]
    async fn blocking_reads_past_the_cap_are_refused_not_queued() {
        let _one_at_a_time = CAP_TESTS.lock().await;
        // Eight reads that have not answered hold every place.
        let held = FILE_SYSTEM.try_acquire_many(8).unwrap();
        let result = blocking(deadline(), "reading", |_| Ok(())).await;
        assert!(matches!(result, Err(VcsError::Busy)), "{result:?}");
        // workspace.changes fails only with `vcs_error`.
        let answered = crate::api::ApiError::from(VcsError::Busy);
        assert_eq!(
            answered.0.data.as_ref().map(|d| d.kind),
            Some(ersa_protocol::core_api::ErrorKind::VcsError),
            "{answered:?}"
        );
        drop(held);
        assert!(blocking(deadline(), "reading", |_| Ok(())).await.is_ok());
    }

    #[tokio::test]
    async fn a_job_keeps_its_place_until_its_thread_returns() {
        let _one_at_a_time = CAP_TESTS.lock().await;
        let free = || FILE_SYSTEM.available_permits();
        assert_eq!(free(), 8);
        // A read the file system does not answer until told to.
        let (answer, hung) = std::sync::mpsc::channel::<()>();
        let short = Deadline::after(Duration::from_millis(50));
        let result = blocking(short, "reading", move |_| {
            let _ = hung.recv();
            Ok(())
        })
        .await;
        assert!(matches!(result, Err(VcsError::Failed { .. })), "{result:?}");
        // Answered at its deadline, the job still holds its place.
        assert_eq!(free(), 7);
        answer.send(()).unwrap();
        // Its thread returns, and only then gives the place back.
        let waited = std::time::Instant::now();
        while free() < 8 && waited.elapsed() < Duration::from_secs(10) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(free(), 8);
    }

    #[tokio::test]
    async fn git_never_reads_a_repository_named_by_inherited_variables() {
        /// Keeps the spec of the one process it is asked to start.
        struct Recording(std::sync::Mutex<Option<ProcessSpec>>);
        #[ersa_adapter::async_trait]
        impl Transport for Recording {
            async fn spawn(
                &self,
                spec: ProcessSpec,
            ) -> std::io::Result<Box<dyn ersa_adapter::Process>> {
                *self.0.lock().unwrap() = Some(spec.clone());
                ersa_adapter::fake::FakeTransport::new(Vec::<String>::new())
                    .spawn(spec)
                    .await
            }
        }
        let transport = Recording(Default::default());
        git(&transport, "repo", &["status"]).await.unwrap();
        let spec = transport.0.lock().unwrap().take().unwrap();
        for name in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"] {
            assert!(spec.env_remove.iter().any(|n| n == name), "{name}");
        }
    }

    #[test]
    fn locked_errors_name_the_reason() {
        let e = VcsError::Locked {
            reason: Some("in use".into()),
        };
        assert_eq!(e.to_string(), "the worktree is locked: in use");
        assert!(e.is_refusal());
        assert!(VcsError::Dirty.is_refusal());
    }

    /// The order the file system gives a folder's own entries in does not
    /// reach what a measuring that stopped found (FLOW-CLEAN-UP-R31): the
    /// socket tests can't vary it, since NTFS always lists by name.
    #[test]
    fn a_stopped_measuring_takes_the_folders_own_entries_in_name_order() {
        let read = |names: [&str; 3]| {
            let read = names
                .iter()
                .map(|name| (name.into(), format!("{name} 1 2")))
                .collect();
            let own = OwnEntries {
                read,
                all: true,
                walking: false,
            };
            stopped(&std::sync::Mutex::new(own))
        };
        let one = read(["b", "a", "c"]);
        let other = read(["c", "b", "a"]);
        assert_eq!(one.evidence, other.evidence);
        assert_eq!(
            one.evidence,
            ["a 1 2", "b 1 2", "c 1 2", "not measured to the end"]
        );
        assert_eq!(one.size_bytes, None);
    }
}
