//! Tests' git is sealed from the configuration of whoever runs them
//! (ARCH-CORE, Verification): a global hook or commit signing in the user's
//! home reaches neither a test's own git nor the git of a Core a test starts.
//!
//! A hostile home ([`sealed::hostile_home`]) fails every commit and every
//! worktree. The first test shows it bites git that is not sealed; the last
//! runs an ordinary test, which commits through the test support and has its
//! Core make a worktree, in a child process that inherits that home.
//!
//! Sealed git never starts git's automatic maintenance, and the repository
//! the test support copies from its template is the same as one made for
//! real. These tests make their repositories for real, since what they
//! check is how a repository is made.

mod support;

use std::collections::BTreeMap;
use std::io;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;

use ersa_adapter::{Process, ProcessSpec, Transport};
use ersa_core::transport::LocalTreeTransport;
use ersa_core::{CommandTransport, Server};
use serde_json::{Value, json};
use support::{
    Client, Templates, fresh_git_repo, fresh_git_repo_on, git, git_repo_on, kind, sealed, start,
    tempdir, test_config, unique_endpoint,
};

/// Core's command transport with `env` added to every process it starts, as
/// if Core had inherited it.
struct Inherited {
    env: BTreeMap<String, String>,
    inner: LocalTreeTransport,
}

#[ersa_adapter::async_trait]
impl Transport for Inherited {
    async fn spawn(&self, mut spec: ProcessSpec) -> io::Result<Box<dyn Process>> {
        spec.env.extend(self.env.clone());
        self.inner.spawn(spec).await
    }
}

/// Adds a repository under `dir` as a project and asks for a workspace in
/// it, which runs `git worktree add` and so the post-checkout hook.
async fn create_workspace(client: &mut Client, dir: &Path) -> Value {
    let repo = dir.join("repo");
    fresh_git_repo(&repo);
    let project = client
        .result(
            "project.add",
            json!({ "host_id": "local", "path": repo.display().to_string(), "trusted": false }),
        )
        .await;
    client
        .call("workspace.create", json!({ "project_id": project["id"] }))
        .await
}

/// The check is real: git that is not sealed reads the hostile home, both
/// a test's own commit and a Core's worktree.
#[tokio::test(flavor = "multi_thread")]
async fn a_hostile_home_reaches_git_that_is_not_sealed() {
    let dir = tempdir();
    let hostile = sealed::hostile_home(dir.path());

    let repo = dir.path().join("repo");
    fresh_git_repo(&repo);
    std::fs::write(repo.join("change.txt"), "a change\n").unwrap();
    let git = || {
        let mut git = Command::new("git");
        git.arg("-C").arg(&repo).envs(&hostile);
        git.args([
            "-c",
            "user.name=Ersa Tests",
            "-c",
            "user.email=tests@ersa.invalid",
        ]);
        git
    };
    assert!(
        git()
            .args(["add", "change.txt"])
            .status()
            .unwrap()
            .success()
    );
    let commit = git().args(["commit", "--quiet", "-m", "a change"]).status();
    assert!(
        !commit.unwrap().success(),
        "the hostile home stops a commit"
    );

    // A Core bound here, not through the test support, so not sealed.
    let endpoint = unique_endpoint();
    let mut config = test_config(&dir.path().join("data"), &endpoint);
    config.command_transport = Some(CommandTransport(Arc::new(Inherited {
        env: hostile,
        inner: LocalTreeTransport::for_commands(),
    })));
    let server = Server::bind_with(config, Vec::new()).await.expect("bind");
    let task = tokio::spawn(server.run());
    let mut client = Client::connect(&endpoint).await;
    client.hello().await;
    let response = create_workspace(&mut client, &dir.path().join("core")).await;
    assert_eq!(kind(&response["error"]), "vcs_error", "{response:#}");
    client.result("core.shutdown", json!({})).await;
    task.await.unwrap().unwrap();
}

/// An ordinary test: the test support commits a repository and its Core
/// makes a worktree of it.
#[tokio::test(flavor = "multi_thread")]
async fn a_test_commits_and_its_core_makes_a_worktree() {
    let core = start().await;
    let mut client = core.client().await;
    let response = create_workspace(&mut client, core.dir.path()).await;
    assert!(response.get("result").is_some(), "{response:#}");
}

/// The same test, run where git would read the hostile home: the test
/// support's git and its Core's git are sealed, so it passes.
#[test]
fn a_test_and_its_core_ignore_a_global_hook_and_signing() {
    sealed::passes_in_a_hostile_home("a_test_commits_and_its_core_makes_a_worktree");
}

/// A commit through sealed git starts no `git maintenance`: git's trace of
/// the commit, which records every process it starts, names none.
#[test]
fn sealed_git_never_starts_maintenance() {
    let dir = tempdir();
    let repo = dir.path().join("repo");
    fresh_git_repo(&repo);
    std::fs::write(
        repo.join("change.txt"),
        "a change
",
    )
    .unwrap();
    git(&repo, &["add", "change.txt"]);

    let trace = dir.path().join("trace.json");
    let status = sealed::git_command(&repo)
        .env("GIT_TRACE2_EVENT", &trace)
        .args(["commit", "--quiet", "-m", "a change"])
        .status()
        .unwrap();
    assert!(status.success());
    let events = std::fs::read_to_string(&trace).unwrap();
    // The trace is real: it recorded the commit itself. (By its command
    // name: the program is `git` here and `git.exe` on some machines.)
    assert!(
        events.contains(r#""event":"cmd_name""#) && events.contains(r#""name":"commit""#),
        "{events}"
    );
    let children: Vec<&str> = events
        .lines()
        .filter(|event| event.contains(r#""event":"child_start""#))
        .collect();
    assert!(
        !children.iter().any(|child| child.contains("maintenance")),
        "the commit started git's maintenance: {children:#?}"
    );
}

/// The files of the repository at `dir`, relative to it, leaving out git's
/// objects, whose names depend on when the commit was made.
fn files(dir: &Path) -> Vec<String> {
    fn walk(root: &Path, dir: &Path, found: &mut Vec<String>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let relative = path.strip_prefix(root).unwrap();
            if relative.starts_with(Path::new(".git").join("objects")) {
                continue;
            }
            if path.is_dir() {
                walk(root, &path, found);
            } else {
                found.push(relative.display().to_string());
            }
        }
    }
    let mut found = Vec::new();
    walk(dir, dir, &mut found);
    found.sort();
    found
}

/// A template that holds no commit, as one restored damaged from a cache
/// is, is made again on its first use in a binary, not copied as it is.
#[test]
fn a_damaged_template_is_made_again() {
    let dir = tempdir();
    // One binary makes the template.
    let template = Templates::in_folder(dir.path().to_path_buf()).repo("main");
    std::fs::remove_file(template.join(".git/HEAD")).expect("damage the template");

    // The next binary to ask for it finds it damaged.
    let again = Templates::in_folder(dir.path().to_path_buf()).repo("main");
    assert_eq!(again, template);
    assert_eq!(
        git(&again, &["symbolic-ref", "HEAD"]).trim(),
        "refs/heads/main"
    );
    assert_eq!(git(&again, &["log", "--format=%s"]).trim(), "initial");
}

/// A repository copied from the test support's template is the same as one
/// made for real with `git init`, `add` and `commit`: the same branch,
/// configuration, files and one commit of the same tree and message, nothing
/// uncommitted. And two copies share no object store: an object written in
/// one is not in the other.
#[test]
fn a_copied_repository_is_the_same_as_a_fresh_one() {
    for branch in ["main", "trunk"] {
        let dir = tempdir();
        let fresh = dir.path().join("fresh");
        fresh_git_repo_on(&fresh, branch);
        let copy = dir.path().join("copy");
        git_repo_on(&copy, branch);

        assert_eq!(
            git(&copy, &["symbolic-ref", "HEAD"]).trim(),
            format!("refs/heads/{branch}")
        );
        for args in [
            &["symbolic-ref", "HEAD"][..],
            &["config", "--local", "--list"],
            &["status", "--porcelain", "--untracked-files=all"],
            &["rev-parse", "HEAD^{tree}"],
            &["log", "--format=%s %an <%ae> %cn <%ce> %P"],
            &["for-each-ref", "--format=%(refname)"],
        ] {
            assert_eq!(
                git(&copy, args),
                git(&fresh, args),
                "git {args:?} on {branch}"
            );
        }
        assert_eq!(git(&copy, &["status", "--porcelain"]), "");
        assert_eq!(files(&copy), files(&fresh), "on {branch}");

        // No store of its own borrowed from elsewhere.
        assert!(!copy.join(".git/objects/info/alternates").exists());
        let other = dir.path().join("other");
        git_repo_on(&other, branch);
        std::fs::write(
            copy.join("only-here.txt"),
            "only in one copy
",
        )
        .unwrap();
        let object = git(&copy, &["hash-object", "-w", "only-here.txt"]);
        let object = object.trim();
        assert!(git(&copy, &["cat-file", "-t", object]).trim() == "blob");
        let found = sealed::git_command(&other)
            .args(["cat-file", "-e", object])
            .status()
            .unwrap();
        assert!(!found.success(), "a copy sees another copy's object");
    }
}
