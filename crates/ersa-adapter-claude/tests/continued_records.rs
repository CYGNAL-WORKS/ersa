//! A conversation the CLI carried on under several records lists once, on
//! its newest record, which names the others (PROTO-CLAUDE-CODE-STREAM,
//! Session record; R93 to R95; ADR 0042).
//!
//! No recording holds a `derived-from` entry whole (Conformance), so these
//! records are built in a scratch Claude home from what the 2.1.330
//! `structure` fixtures name: each record's entry kinds in the order they
//! first appear, the field paths stamped with the record's own id or naming
//! another record's, and each conversation's first and latest times. Entries
//! the rule does not read are cut to their kind, as the fixtures cut them.

use std::fs;
use std::path::Path;
use std::sync::Arc;

use ersa_adapter::Adapter;
use ersa_adapter::fake::FakeTransport;
use ersa_adapter_claude::ClaudeAdapter;
use ersa_adapter_claude::record::{encoded_cwd, list_records};
use serde_json::{Value, json};

const CWD: &str = r"C:\work\repo";

/// Stand-in session ids, by the fixtures' record names.
const R1: &str = "00000000-0000-4000-8000-000000000001";
const R2: &str = "00000000-0000-4000-8000-000000000002";
const R3: &str = "00000000-0000-4000-8000-000000000003";
const R4: &str = "00000000-0000-4000-8000-000000000004";
const R5: &str = "00000000-0000-4000-8000-000000000005";
const R6: &str = "00000000-0000-4000-8000-000000000006";
/// A session no record of the folder holds, as fixture 03's original and
/// fixture 04's starter are not held by theirs.
const ELSEWHERE: &str = "00000000-0000-4000-8000-0000000000ee";

/// One record of a scratch folder: its session id and its lines.
struct Record {
    id: &'static str,
    lines: Vec<Value>,
}

/// A scratch Claude home holding `records` in `CWD`'s directory.
fn home_with(records: &[Record]) -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join("projects").join(encoded_cwd(CWD));
    fs::create_dir_all(&dir).unwrap();
    for record in records {
        let text: String = record
            .lines
            .iter()
            .map(|line| line.to_string() + "\n")
            .collect();
        fs::write(dir.join(format!("{}.jsonl", record.id)), text).unwrap();
    }
    home
}

/// An entry cut to its kind, stamped with `stamp`, as the fixtures keep the
/// entries the rule does not read.
fn kind(kind: &str, stamp: &str) -> Value {
    json!({"type": kind, "sessionId": stamp})
}

/// A conversation entry: a prompt (`user`) or a reply (`assistant`) at `at`.
fn said(kind: &str, stamp: &str, cwd: &str, at: &str) -> Value {
    let message = if kind == "assistant" {
        json!({"id": format!("msg-{at}"), "model": "claude-opus", "role": kind,
               "content": [{"type": "text", "text": "words"}]})
    } else {
        json!({"role": kind, "content": "words"})
    };
    json!({"type": kind, "uuid": format!("{stamp}-{at}"), "sessionId": stamp,
           "cwd": cwd, "timestamp": at, "entrypoint": "claude-desktop",
           "message": message})
}

/// A `derived-from` entry stamped with `stamp`, whose `sessions` items name
/// `ids`; the last item's `started` is `stamp`, as in the owner's later
/// records and the suggested task.
fn derived_from(stamp: &str, ids: &[&str]) -> Value {
    let mut sessions: Vec<Value> = ids
        .iter()
        .map(|id| json!({"id": id, "started": null}))
        .collect();
    if let Some(last) = sessions.last_mut() {
        last["started"] = json!(stamp);
    }
    json!({"type": "derived-from", "sessionId": stamp, "sessions": sessions})
}

/// A `system/compact_boundary` entry stamped with `stamp`.
fn boundary(stamp: &str, cwd: &str) -> Value {
    json!({"type": "system", "subtype": "compact_boundary", "sessionId": stamp,
           "cwd": cwd, "timestamp": "2026-11-24T17:52:19.000Z"})
}

/// A record the CLI started to carry a compacted conversation on, in the
/// shape of fixture 01's r2, r3 and r5: its kinds in their order, ahead of
/// its first conversation entry a `derived-from` naming `names` and a
/// compaction boundary, both stamped with its own id, then its conversation
/// from `first` to `latest`.
fn continuing(id: &'static str, names: &[&str], cwd: &str, first: &str, latest: &str) -> Record {
    Record {
        id,
        lines: vec![
            kind("custom-title", id),
            kind("agent-name", id),
            kind("mode", id),
            kind("atis-latch", id),
            kind("tools-used", id),
            derived_from(id, names),
            kind("file-history-snapshot", id),
            kind("queue-operation", id),
            boundary(id, cwd),
            kind("data-flow-records", id),
            kind("attachment", id),
            said("user", id, cwd, first),
            said("assistant", id, cwd, latest),
            kind("system", id),
            kind("last-prompt", id),
            kind("bridge-session", id),
        ],
    }
}

/// A conversation's first record, in the shape of fixture 01's r1 and
/// fixture 05: the conversation first, and only after its first entry a
/// `derived-from` naming the record itself and a compaction boundary.
fn first_compacted(id: &'static str, first: &str, latest: &str) -> Record {
    Record {
        id,
        lines: vec![
            kind("queue-operation", id),
            said("user", id, CWD, first),
            kind("attachment", id),
            kind("last-prompt", id),
            said("assistant", id, CWD, first),
            kind("bridge-session", id),
            derived_from(id, &[id]),
            boundary(id, CWD),
            said("assistant", id, CWD, latest),
        ],
    }
}

/// A record never compacted, in the shape of fixture 01's r4 and r6.
fn plain(id: &'static str, first: &str, latest: &str) -> Record {
    Record {
        id,
        lines: vec![
            kind("queue-operation", id),
            said("user", id, CWD, first),
            kind("attachment", id),
            kind("relocated", id),
            said("assistant", id, CWD, latest),
        ],
    }
}

/// Each listed record's id and its earlier records.
fn listed(home: &Path) -> Vec<(String, Vec<String>)> {
    list_records(home, CWD)
        .unwrap()
        .into_iter()
        .map(|record| (record.backend_session_id, record.earlier_records))
        .collect()
}

fn row(id: &str, earlier: &[&str]) -> (String, Vec<String>) {
    (
        id.to_string(),
        earlier.iter().map(|id| id.to_string()).collect(),
    )
}

/// The owner's project folder, fixture 01, with each conversation's times:
/// r1, r2, r3 and r5 are one conversation, r4 and r6 conversations of
/// their own. Each later record names every earlier one, and r3 and r5 name
/// themselves too (`derived-from.sessions[].id` among their own fields).
fn owner_project() -> Vec<Record> {
    vec![
        first_compacted(R1, "2026-11-23T17:48:29.752Z", "2026-11-24T20:03:14.369Z"),
        continuing(
            R2,
            &[R1],
            CWD,
            "2026-11-24T17:52:19.432Z",
            "2026-11-24T20:20:13.306Z",
        ),
        continuing(
            R3,
            &[R1, R2, R3],
            CWD,
            "2026-11-24T17:52:19.432Z",
            "2026-11-27T22:43:08.076Z",
        ),
        plain(R4, "2026-11-26T20:54:13.528Z", "2026-11-26T20:57:39.410Z"),
        continuing(
            R5,
            &[R1, R2, R3, R5],
            CWD,
            "2026-11-26T23:16:03.869Z",
            "2026-11-30T19:01:22.347Z",
        ),
        plain(R6, "2026-11-30T18:53:12.360Z", "2026-11-30T18:55:57.191Z"),
    ]
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R93
// verifies: PROTO-CLAUDE-CODE-STREAM-R94
// verifies: PROTO-CLAUDE-CODE-STREAM-R95
#[test]
fn the_owners_four_records_list_once_on_the_newest() {
    let home = home_with(&owner_project());
    assert_eq!(
        listed(home.path()),
        [row(R4, &[]), row(R5, &[R1, R2, R3]), row(R6, &[])]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R94
// verifies: PROTO-CLAUDE-CODE-STREAM-R95
#[tokio::test]
async fn the_adapter_reports_a_records_earlier_records_to_core() {
    let home = home_with(&owner_project());
    let adapter = ClaudeAdapter::new().with_claude_home(home.path().to_path_buf());
    let records = adapter
        .list_records(Arc::new(FakeTransport::new(Vec::<String>::new())), CWD)
        .await
        .unwrap();
    let reported: Vec<(&str, &str, Vec<&str>)> = records
        .iter()
        .map(|record| {
            (
                record.backend_session_id.as_str(),
                record.cwd.as_str(),
                record.earlier_records.iter().map(String::as_str).collect(),
            )
        })
        .collect();
    assert_eq!(
        reported,
        [
            (R4, CWD, vec![]),
            (R5, CWD, vec![R1, R2, R3]),
            (R6, CWD, vec![])
        ]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R94
#[test]
fn an_earlier_record_the_folder_no_longer_holds_is_still_reported() {
    // The CLI's retention removed r1 and r2; r3's file is still there.
    let mut records = owner_project();
    records.retain(|record| ![R1, R2].contains(&record.id));
    let home = home_with(&records);
    assert_eq!(
        listed(home.path()),
        [row(R4, &[]), row(R5, &[R1, R2, R3]), row(R6, &[])]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R93
#[test]
fn ersas_own_forks_of_compacted_conversations_join_nothing() {
    // Fixtures 00 and 02: a fork made with Ersa's command line starts with
    // a compaction boundary of its own, but holds no `derived-from` entry,
    // and its repeated replies name the original in `requestSessionId`.
    let fork = |id: &'static str, original: &str, at: &str| {
        let mut reply = said("assistant", id, CWD, at);
        reply["requestSessionId"] = json!(original);
        Record {
            id,
            lines: vec![
                kind("ai-title", id),
                kind("mode", id),
                kind("session-owner", id),
                kind("atis-latch", id),
                kind("queue-operation", id),
                boundary(id, CWD),
                said("user", id, CWD, at),
                reply,
                kind("attachment", id),
                kind("last-prompt", id),
            ],
        }
    };
    let original = |id: &'static str| Record {
        id,
        lines: vec![
            kind("session-owner", id),
            said("user", id, CWD, "2026-12-01T10:00:00.000Z"),
            said("assistant", id, CWD, "2026-12-01T10:00:01.000Z"),
            boundary(id, CWD),
        ],
    };
    let home = home_with(&[
        original(R1),
        fork(R2, R1, "2026-12-01T10:00:02.000Z"),
        original(R3),
        fork(R4, R3, "2026-12-01T10:00:03.000Z"),
    ]);
    assert_eq!(
        listed(home.path()),
        [row(R1, &[]), row(R2, &[]), row(R3, &[]), row(R4, &[])]
    );
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R93
#[test]
fn claude_desktops_fork_lists_beside_its_original() {
    // Fixtures 05 (the original) and 03 (its fork): the fork is a copy of
    // the original's file, so it holds the original's `derived-from` and
    // compaction boundary, stamped with the original's id and after the
    // copied conversation's first entry, then an entry of its own.
    let original = first_compacted(R1, "2026-12-02T10:00:00.000Z", "2026-12-02T10:00:05.000Z");
    let mut lines = original.lines.clone();
    lines.push(derived_from(R2, &[R2]));
    lines.push(said("user", R2, CWD, "2026-12-02T10:00:09.000Z"));
    let fork = Record { id: R2, lines };
    let home = home_with(&[original, fork]);
    assert_eq!(listed(home.path()), [row(R1, &[]), row(R2, &[])]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R93
#[test]
fn a_suggested_task_with_no_compaction_joins_nothing() {
    // Fixture 04: a leading `derived-from` of its own naming the session
    // that started it, and no compaction boundary at all. Its starter is
    // held here too, so only the missing boundary keeps them apart.
    let starter = plain(R1, "2026-12-02T10:00:00.000Z", "2026-12-02T10:00:01.000Z");
    let task = Record {
        id: R2,
        lines: vec![
            derived_from(R2, &[R1, R2]),
            kind("queue-operation", R2),
            said("user", R2, CWD, "2026-12-02T10:01:00.000Z"),
            said("assistant", R2, CWD, "2026-12-02T10:01:01.000Z"),
        ],
    };
    let home = home_with(&[starter, task]);
    assert_eq!(listed(home.path()), [row(R1, &[]), row(R2, &[])]);

    // Nor does a task whose starter the folder doesn't hold report it.
    let lone = Record {
        id: R3,
        lines: vec![
            derived_from(R3, &[ELSEWHERE, R3]),
            said("user", R3, CWD, "2026-12-02T10:02:00.000Z"),
        ],
    };
    let home = home_with(&[lone]);
    assert_eq!(listed(home.path()), [row(R3, &[])]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R93
#[test]
fn the_marks_must_both_carry_the_records_own_id() {
    let earlier = plain(R1, "2026-11-24T10:00:00.000Z", "2026-11-24T10:00:01.000Z");
    let later = |derived_stamp: &str, boundary_stamp: &str| Record {
        id: R2,
        lines: vec![
            derived_from(derived_stamp, &[R1]),
            boundary(boundary_stamp, CWD),
            said("user", R2, CWD, "2026-11-25T10:00:00.000Z"),
        ],
    };
    for (derived_stamp, boundary_stamp) in [(R1, R2), (R2, R1), (ELSEWHERE, ELSEWHERE)] {
        let home = home_with(&[
            plain(R1, "2026-11-24T10:00:00.000Z", "2026-11-24T10:00:01.000Z"),
            later(derived_stamp, boundary_stamp),
        ]);
        assert_eq!(
            listed(home.path()),
            [row(R1, &[]), row(R2, &[])],
            "derived-from stamped {derived_stamp}, boundary {boundary_stamp}"
        );
    }
    // Both stamped with its own id, it joins.
    let home = home_with(&[earlier, later(R2, R2)]);
    assert_eq!(listed(home.path()), [row(R2, &[R1])]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R93
#[test]
fn the_marks_count_only_ahead_of_the_first_conversation_entry() {
    let earlier = || plain(R1, "2026-11-24T10:00:00.000Z", "2026-11-24T10:00:01.000Z");
    // The boundary after the first prompt: no join.
    let late = Record {
        id: R2,
        lines: vec![
            derived_from(R2, &[R1]),
            said("user", R2, CWD, "2026-11-25T10:00:00.000Z"),
            boundary(R2, CWD),
        ],
    };
    let home = home_with(&[earlier(), late]);
    assert_eq!(listed(home.path()), [row(R1, &[]), row(R2, &[])]);

    // The same after the first reply.
    let late = Record {
        id: R2,
        lines: vec![
            said("assistant", R2, CWD, "2026-11-25T10:00:00.000Z"),
            derived_from(R2, &[R1]),
            boundary(R2, CWD),
        ],
    };
    let home = home_with(&[earlier(), late]);
    assert_eq!(listed(home.path()), [row(R1, &[]), row(R2, &[])]);

    // A subagent's entry is not the conversation: the marks after it count.
    let mut sidechain = said("user", R2, CWD, "2026-11-25T09:00:00.000Z");
    sidechain["isSidechain"] = json!(true);
    let joined = Record {
        id: R2,
        lines: vec![
            sidechain,
            derived_from(R2, &[R1]),
            boundary(R2, CWD),
            said("user", R2, CWD, "2026-11-25T10:00:00.000Z"),
        ],
    };
    let home = home_with(&[earlier(), joined]);
    assert_eq!(listed(home.path()), [row(R2, &[R1])]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R93
#[test]
fn the_shape_is_looked_for_in_the_first_megabyte_only() {
    const LIMIT: usize = 1024 * 1024;
    // A record whose marks sit behind one long entry: the boundary line
    // ends at `end` bytes into the file.
    let record = |end: usize| {
        let derived = derived_from(R2, &[R1]).to_string() + "\n";
        let bound = boundary(R2, CWD).to_string() + "\n";
        let frame = json!({"type": "attachment", "sessionId": R2, "cwd": CWD, "pad": ""})
            .to_string()
            + "\n";
        let pad = "x".repeat(end - frame.len() - derived.len() - bound.len());
        let filler = json!({"type": "attachment", "sessionId": R2, "cwd": CWD, "pad": pad});
        Record {
            id: R2,
            lines: vec![
                filler,
                derived_from(R2, &[R1]),
                boundary(R2, CWD),
                said("user", R2, CWD, "2026-11-25T10:00:00.000Z"),
            ],
        }
    };
    let earlier = || plain(R1, "2026-11-24T10:00:00.000Z", "2026-11-24T10:00:01.000Z");

    // The boundary's line ends on the last byte of the first megabyte.
    let home = home_with(&[earlier(), record(LIMIT)]);
    assert_eq!(listed(home.path()), [row(R2, &[R1])]);

    // One byte further, the line is cut by the bound and not read.
    let home = home_with(&[earlier(), record(LIMIT + 1)]);
    assert_eq!(listed(home.path()), [row(R1, &[]), row(R2, &[])]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R93
// verifies: PROTO-CLAUDE-CODE-STREAM-R94
#[test]
fn records_of_another_working_folder_continue_nothing_here() {
    // `C:\work-repo` files its records in the same directory as `CWD`.
    let other = r"C:\work-repo";
    assert_eq!(encoded_cwd(other), encoded_cwd(CWD));
    let elsewhere = |id: &'static str, at: &str| Record {
        id,
        lines: vec![kind("queue-operation", id), said("user", id, other, at)],
    };
    // r2 ran in the other folder and continues r1, which ran here.
    let home = home_with(&[
        plain(R1, "2026-11-24T10:00:00.000Z", "2026-11-24T10:00:01.000Z"),
        continuing(
            R2,
            &[R1],
            other,
            "2026-11-25T10:00:00.000Z",
            "2026-11-25T10:00:01.000Z",
        ),
    ]);
    assert_eq!(listed(home.path()), [row(R1, &[]), row(R2, &[])]);

    // r3 ran here and continues r2, which ran in the other folder and
    // continues r1: r3 continues neither r2 nor, through it, r1.
    let home = home_with(&[
        plain(R1, "2026-11-24T10:00:00.000Z", "2026-11-24T10:00:01.000Z"),
        continuing(
            R2,
            &[R1],
            other,
            "2026-11-25T10:00:00.000Z",
            "2026-11-25T10:00:01.000Z",
        ),
        continuing(
            R3,
            &[R2],
            CWD,
            "2026-11-26T10:00:00.000Z",
            "2026-11-26T10:00:01.000Z",
        ),
    ]);
    assert_eq!(
        listed(home.path()),
        [row(R1, &[]), row(R2, &[]), row(R3, &[])]
    );
    // And a record of the other folder is never another's earlier record.
    let home = home_with(&[
        elsewhere(R1, "2026-11-24T10:00:00.000Z"),
        continuing(
            R2,
            &[R1],
            CWD,
            "2026-11-25T10:00:00.000Z",
            "2026-11-25T10:00:01.000Z",
        ),
    ]);
    assert_eq!(listed(home.path()), [row(R1, &[]), row(R2, &[])]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R94
#[test]
fn a_record_last_active_after_the_one_that_continues_it_is_not_earlier() {
    // Written to again after the conversation was carried on (ADR 0042:
    // newer work is never hidden), or at the very same time.
    for latest in ["2026-11-26T10:00:00.000Z", "2026-11-25T10:00:01.000Z"] {
        let home = home_with(&[
            plain(R1, "2026-11-24T10:00:00.000Z", latest),
            continuing(
                R2,
                &[R1],
                CWD,
                "2026-11-25T10:00:00.000Z",
                "2026-11-25T10:00:01.000Z",
            ),
        ]);
        assert_eq!(
            listed(home.path()),
            [row(R1, &[]), row(R2, &[])],
            "r1 last active {latest}"
        );
    }
    // A moment before, it is.
    let home = home_with(&[
        plain(R1, "2026-11-24T10:00:00.000Z", "2026-11-25T10:00:00.999Z"),
        continuing(
            R2,
            &[R1],
            CWD,
            "2026-11-25T10:00:00.000Z",
            "2026-11-25T10:00:01.000Z",
        ),
    ]);
    assert_eq!(listed(home.path()), [row(R2, &[R1])]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R94
#[test]
fn a_last_activity_that_cant_be_read_joins_nothing() {
    // A conversation entry whose time does not parse gives no last activity.
    let untimed = |mut record: Record| {
        for line in &mut record.lines {
            if line["timestamp"].is_string() {
                line["timestamp"] = json!("yesterday");
            }
        }
        record
    };
    let earlier = || plain(R1, "2026-11-24T10:00:00.000Z", "2026-11-24T10:00:01.000Z");
    let later = || {
        continuing(
            R2,
            &[R1],
            CWD,
            "2026-11-25T10:00:00.000Z",
            "2026-11-25T10:00:01.000Z",
        )
    };
    // The continued record's.
    let home = home_with(&[untimed(earlier()), later()]);
    assert_eq!(listed(home.path()), [row(R1, &[]), row(R2, &[])]);
    // The continuing record's own: it reports none, not even one the
    // folder no longer holds.
    let mut gone = continuing(
        R2,
        &[R1, ELSEWHERE],
        CWD,
        "2026-11-25T10:00:00.000Z",
        "2026-11-25T10:00:01.000Z",
    );
    gone = untimed(gone);
    let home = home_with(&[earlier(), gone]);
    assert_eq!(listed(home.path()), [row(R1, &[]), row(R2, &[])]);
    // Both readable: joined.
    let home = home_with(&[earlier(), later()]);
    assert_eq!(listed(home.path()), [row(R2, &[R1])]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R94
#[test]
fn the_walk_goes_through_earlier_records_only() {
    // r3 names only r2, and r2 names r1: r3's earlier records are both.
    let chain = |r2_latest: &str| {
        vec![
            plain(R1, "2026-11-24T10:00:00.000Z", "2026-11-24T10:00:01.000Z"),
            continuing(R2, &[R1], CWD, "2026-11-25T10:00:00.000Z", r2_latest),
            continuing(
                R3,
                &[R2],
                CWD,
                "2026-11-26T10:00:00.000Z",
                "2026-11-26T10:00:01.000Z",
            ),
        ]
    };
    let home = home_with(&chain("2026-11-25T10:00:01.000Z"));
    assert_eq!(listed(home.path()), [row(R3, &[R1, R2])]);

    // When r2 was written to after r3, r2 is no earlier record of r3, and
    // the walk does not go on through it: r1 is r2's alone.
    let home = home_with(&chain("2026-11-27T10:00:00.000Z"));
    assert_eq!(listed(home.path()), [row(R2, &[R1]), row(R3, &[])]);
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R93
#[test]
fn a_record_that_names_no_working_folder_is_of_no_folder() {
    // r2 has the shape and continues r1, and r3 continues r2, but none of
    // r2's entries names a working folder: it continues nothing and nothing
    // continues it. It is not listed either, as before (R92).
    let mut placeless = continuing(
        R2,
        &[R1],
        CWD,
        "2026-11-25T10:00:00.000Z",
        "2026-11-25T10:00:01.000Z",
    );
    for line in &mut placeless.lines {
        if let Some(entry) = line.as_object_mut() {
            entry.remove("cwd");
        }
    }
    let home = home_with(&[
        plain(R1, "2026-11-24T10:00:00.000Z", "2026-11-24T10:00:01.000Z"),
        placeless,
        continuing(
            R3,
            &[R2],
            CWD,
            "2026-11-26T10:00:00.000Z",
            "2026-11-26T10:00:01.000Z",
        ),
    ]);
    assert_eq!(listed(home.path()), [row(R1, &[]), row(R3, &[])]);
}

/// Whether record r2, which ran in `spelled`, continues r1, which ran in
/// `CWD`: the listing in `CWD`'s directory.
fn joined_across(spelled: &str) -> bool {
    let home = home_with(&[
        plain(R1, "2026-11-24T10:00:00.000Z", "2026-11-24T10:00:01.000Z"),
        continuing(
            R2,
            &[R1],
            spelled,
            "2026-11-25T10:00:00.000Z",
            "2026-11-25T10:00:01.000Z",
        ),
    ]);
    let listed = listed(home.path());
    assert!(
        listed == [row(R2, &[R1])] || listed == [row(R1, &[]), row(R2, &[])],
        "{listed:?}"
    );
    listed.len() == 1
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R93
#[test]
fn working_folders_compare_as_the_host_compares_folders() {
    // A trailing separator, the host's own, names the same folder on every
    // host.
    assert!(joined_across(&format!(
        "{CWD}{}",
        std::path::MAIN_SEPARATOR
    )));
    // On Windows, letter case aside and `/` taken as `\`.
    #[cfg(windows)]
    for spelled in [
        r"C:\work\repo\",
        r"c:\work\repo",
        r"C:\WORK\Repo",
        "C:/work/repo",
        "c:/work/repo/",
    ] {
        assert!(joined_across(spelled), "{spelled}");
    }
    // Elsewhere a file system tells letter case apart.
    #[cfg(unix)]
    assert!(!joined_across(r"c:\work\repo"));
    // A folder whose name only encodes like this one's is another.
    assert!(!joined_across(r"C:\work-repo"));
}

// verifies: PROTO-CLAUDE-CODE-STREAM-R94
#[test]
fn a_record_hidden_from_the_list_still_hides_its_earlier_records() {
    // R94 leaves out an earlier record of any record read, an SDK run's
    // (R79) included, though the run itself is not listed.
    let mut run = continuing(
        R2,
        &[R1],
        CWD,
        "2026-11-25T10:00:00.000Z",
        "2026-11-25T10:00:01.000Z",
    );
    for line in &mut run.lines {
        if line.get("cwd").is_some() {
            line["entrypoint"] = json!("sdk-cli");
        }
    }
    let home = home_with(&[
        plain(R1, "2026-11-24T10:00:00.000Z", "2026-11-24T10:00:01.000Z"),
        run,
    ]);
    assert_eq!(listed(home.path()), []);
}
